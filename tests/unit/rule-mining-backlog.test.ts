/**
 * #795 — the live-session defect the isolated P1 rows missed.
 *
 * The store carries a large historical backlog. The active session's chapters must be
 * considered first (newest sessions lead when no active session is known), and a chapter
 * whose annotation is already current must still be mined when it has no current mining
 * receipt. A failing older chapter cannot starve the active session.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createEnrichWiring, type EnrichWiringDeps } from '../../src/enrich-wire.ts'
import { sha256 } from '../../src/render.ts'
import { withMutate } from '../fake-store.ts'

async function pump(w: { isDraining(): boolean }): Promise<void> {
  for (let i = 0; i < 400 && w.isDraining(); i += 1) for (let j = 0; j < 6; j += 1) await Promise.resolve()
}

const miningPrompt = (prompt: string): boolean => /STANDING ORDERS/.test(prompt)
const annotationAnswer = '{"title":"Enriched title","summary":"Model summary sentence here.","topics":["auth"]}'
const minedAnswer = '{"rules":[{"text":"Always run the focused tests before opening a pull request.","category":"testing","quote":"","basis":"inferred"}]}'

interface SessionSpec {
  id: string
  sentinel?: string
  annotated?: boolean
}

function makeSession(ws: string, spec: SessionSpec): { id: string; state: Record<string, unknown> } {
  const rel = `.dsh-chapters/${spec.id}/chapters/001-topic.md`
  const body = `# Topic ${spec.id}\n\n**User:** always run the focused tests before opening a pull request${spec.sentinel ?? ''}\n\n**Assistant:** done\n`
  const generated = spec.annotated === true
    ? 'generated:\n  title:\n    - by: model\n      model: p/m1\n      at: 2026-12-22T00:00:00.000Z\n'
    : ''
  const text = `---\ntitle: "Enriched title"\nsummary: "Model summary sentence here."\ntopics: ["auth"]\n${generated}---\n${body}`
  fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true })
  fs.writeFileSync(path.join(ws, rel), text)
  const row = {
    number: 1, path: rel, title: spec.annotated === true ? 'Enriched title' : 'legacy fragment',
    summary: spec.annotated === true ? 'Model summary sentence here.' : 'deterministic summary text',
    topics: spec.annotated === true ? ['auth'] : ['src/a.ts'], sha256: sha256(text),
    startSeq: 0, endSeq: 5, estimatedTokens: 10, messages: 4,
    ...(spec.annotated === true ? { generated: { title: [{ by: 'model', model: 'p/m1', at: '2026-12-22T00:00:00.000Z' }] } } : {}),
  }
  return { id: spec.id, state: { cwd: ws, chapters: [row] } }
}

function harness(specs: SessionSpec[], opts: { activeSession?: string } = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ew-795-'))
  const sessions = specs.map((spec) => makeSession(ws, spec))
  const rows = new Map(sessions.map((s) => [s.id, s.state]))
  const settings = new Map<string, string>()
  const store = withMutate({
    get: async (id: string) => rows.get(id),
    put: async (id: string, next: { chapters: unknown[] }) => { rows.get(id)!.chapters = next.chapters },
    sessions: () => rows.entries(),
    getSetting: (k: string) => settings.get(k),
    putSetting: async (k: string, v: string) => { settings.set(k, v) },
  }) as unknown as EnrichWiringDeps['store']
  const fetches: string[] = []
  const mined: string[] = []
  const deps: EnrichWiringDeps = {
    store,
    cwd: () => ws,
    activeSessionId: () => opts.activeSession,
    config: { enabled: true, model: 'p/m1', trigger: 'manual', idleMs: 10, batchCap: 5, mineRules: true, mineCap: 3, rulesAutoActivate: true },
    fetch: async (prompt) => {
      fetches.push(prompt.includes('OLD_FAIL') ? 'old-fail' : (miningPrompt(prompt) ? 'mining' : 'annotation'))
      if (prompt.includes('OLD_FAIL')) throw new Error('older chapter model failure')
      return miningPrompt(prompt) ? minedAnswer : annotationAnswer
    },
    conversationRoute: () => ({ provider: 'p', model: 'm1' }),
    onMinedRules: async (args) => {
      mined.push(args.sessionId)
      return { written: 1, stated: 0, inferred: 1, pending: 0, ids: ['h1/001'] }
    },
    harnessId: 'h1',
    log: () => undefined,
    warn: () => undefined,
    setTimer: (fn) => { const t = setTimeout(fn, 100_000); return { cancel: () => clearTimeout(t) } },
  }
  const receipts = (): Record<string, unknown>[] => {
    const f = path.join(ws, '.dsh-chapters', 'rule-mining', 'h1', 'receipts.jsonl')
    if (!fs.existsSync(f)) return []
    return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
  }
  return { ws, deps, fetches, mined, receipts, dispose: () => fs.rmSync(ws, { recursive: true, force: true }) }
}

test('#795: active session rules are mined before an older failing backlog head', async () => {
  const h = harness([
    { id: 'session-old-fail', sentinel: ' OLD_FAIL' },
    { id: 'session-active' },
  ], { activeSession: 'session-active' })
  try {
    const w = createEnrichWiring(h.deps)
    w.runNow(h.ws, 1)
    await pump(w)
    assert.deepEqual(h.mined, ['session-active'], 'the active session was mined first')
    assert.deepEqual(h.fetches, ['mining', 'annotation'], 'no older failing chapter was fetched')
    assert.equal(h.receipts().length, 1)
    assert.equal(h.receipts()[0]!.session, 'session-active')
  } finally { h.dispose() }
})

test('#795: newest session leads when no active session id is known', async () => {
  const h = harness([
    { id: 'session-old-fail', sentinel: ' OLD_FAIL' },
    { id: 'session-newest' },
  ])
  try {
    const w = createEnrichWiring(h.deps)
    w.runNow(h.ws, 1)
    await pump(w)
    assert.deepEqual(h.mined, ['session-newest'], 'newest-first fallback avoids starvation')
    assert.deepEqual(h.fetches, ['mining', 'annotation'])
  } finally { h.dispose() }
})

test('#795: an already-annotated chapter with no mining receipt is still mined, idempotently', async () => {
  const h = harness([{ id: 'session-annotated', annotated: true }])
  try {
    const w = createEnrichWiring(h.deps)
    assert.equal(await w.pendingCount(), 1, 'no receipt means mining work is pending')
    w.runNow(h.ws, 1)
    await pump(w)
    assert.deepEqual(h.mined, ['session-annotated'], 'mining ran despite a current annotation')
    assert.deepEqual(h.fetches, ['mining'], 'no annotation call was needed')
    assert.equal(h.receipts().length, 1)
    assert.equal(await w.pendingCount(), 0, 'a fresh receipt closes the mining work')
    w.runNow(h.ws, 1)
    await pump(w)
    assert.deepEqual(h.mined, ['session-annotated'], 'the receipt skipped a second mining call')
    assert.deepEqual(h.fetches, ['mining'], 'nothing re-ran')
  } finally { h.dispose() }
})
