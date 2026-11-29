#!/usr/bin/env node
/**
 * External-app proof (#629): a real-model turn through the SDK gateway from OUTSIDE
 * the container, using ONLY the Node runtime (global WebSocket, Node >= 22) — the same
 * wire connector.ts speaks. This is what any consumer application does:
 *
 *   GATEWAY_TOKEN=<secret> node dev/install/external-proof.mjs ["optional prompt"]
 *
 * Env: GATEWAY_URL (default ws://127.0.0.1:8765), GATEWAY_TOKEN (required),
 *      PROOF_PROVIDER (default qwen-token-plan), PROOF_MODEL (default qwen3.8-flash),
 *      PROOF_PROMPT (or argv[2]).
 *
 * Wire facts (MEASURED live, this file was the proof): events arrive as
 * `session.event` with params { sessionId, event: { type, data } } — the event is
 * NESTED under params.event, NOT flat; assistant text lives at
 * params.event.data.message.content[] (block array, text block .text); idle is a
 * separate `session.status` notification with params.status === 'idle'.
 *
 * Exit 0 = a complete initialize → prompt → assistant-text → idle roundtrip against
 * the user's real provider. Live and non-deterministic by design — never a CI gate
 * (deterministic rows: tests/unit/dev-install-sdk-service.test.ts); this is the
 * reality check the failure-review demands before UI/UX claims.
 */
const url = process.env.GATEWAY_URL ?? 'ws://127.0.0.1:8765'
const token = process.env.GATEWAY_TOKEN ?? ''
if (token === '') { console.error('proof: GATEWAY_TOKEN required'); process.exit(1) }
const provider = process.env.PROOF_PROVIDER ?? 'qwen-token-plan'
const model = process.env.PROOF_MODEL ?? 'qwen3.8-flash'
const prompt = process.argv[2] ?? process.env.PROOF_PROMPT ?? 'Reply with exactly the word: PROOF_OK'
if (typeof WebSocket !== 'function') { console.error('proof: needs Node >= 22 (global WebSocket)'); process.exit(1) }

const ws = new WebSocket(url, ['dsh-auth.' + token])
let nextId = 1
const pending = new Map()
let settled = false
let sawAssistant = false
let idleSeen = false
const texts = []
const sessionId = `proof-${Date.now()}`

const fail = (why) => { console.error('proof: FAIL — ' + why); try { ws.close() } catch { /* gone */ } process.exit(1) }
const send = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++
  pending.set(id, { resolve, reject, method })
  ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }))
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('timeout waiting for ' + method)) } }, 90_000)
}).catch((error) => { fail(String(error instanceof Error ? error.message : error)) })

const finish = () => {
  settled = true
  if (!sawAssistant) { fail('idle reached with no assistant text') }
  console.log(`proof: PASS — external app → gateway → harness → ${provider}/${model} → answer (${String(texts.join('').length)} chars), one roundtrip`)
  send('shutdown').catch(() => undefined).finally(() => { try { ws.close() } catch { /* closed */ } process.exit(0) })
}

ws.onmessage = (frame) => {
  let msg
  try { msg = JSON.parse(String(frame.data)) } catch { return }
  if (typeof msg.id === 'number' && pending.has(msg.id)) {
    const h = pending.get(msg.id); pending.delete(msg.id)
    if (msg.error) { fail(`${h.method}: ${JSON.stringify(msg.error)}`); return }
    h.resolve(msg.result ?? {})
    return
  }
  if (msg.method === 'session.event') {
    // measured shape: params = { sessionId, event: { type, data } }
    const ev = msg.params?.event ?? msg.params // tolerate a future flat wire too
    if (ev?.type === 'assistant/message' && Array.isArray(ev.data?.message?.content)) {
      for (const b of ev.data.message.content) if (b.type === 'text' && typeof b.text === 'string') { sawAssistant = true; texts.push(b.text) }
    }
  } else if (msg.method === 'session.status') {
    const p = msg.params ?? {}
    if (p.sessionId === sessionId && p.status === 'idle' && sawAssistant && !settled) finish()
    else if (p.status === 'idle' && !sawAssistant && !settled) { idleSeen = true; /* keep waiting briefly for a late assistant frame */ setTimeout(() => { if (!settled) finish() }, 2000) }
  }
}
ws.onerror = () => fail('socket error')
ws.onclose = (e) => { if (!settled) fail(`socket closed before idle (code ${String(e.code)})`) }
ws.onopen = async () => {
  try {
    await send('initialize', { cwd: '/workspace', provider, model })
    console.log(`proof: initialize OK (provider ${provider}, model ${model})`)
    await send('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text: prompt }] })
    console.log('proof: prompt accepted, streaming…')
    setTimeout(() => { if (!settled) fail('no idle within 4 minutes') }, 240_000)
  } catch { /* fail() already ran */ }
}
