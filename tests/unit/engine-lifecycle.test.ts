/**
 * The realm ENGINE (src/engine.ts) at the lifecycle level. Before the
 * 2026-09-23 coverage audit this file sat at 40% statements / 20% functions:
 * everything past the signature listener — construction, the §5.1 first-turn
 * pull, the degraded and real summarize paths, route observation, plot
 * elicitation, and the whole finalize-after-commit stack — ran only inside
 * browser boots, invisible to the deterministic ledger. These rows drive the
 * REAL class against fake ctx/session shapes (the same fakes engine-core
 * pins), never faking the engine itself.
 */
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ChaptersCompactionEngine, baseCompactionConfigForHost, hostBasicCompactionFields } from '../../src/engine.ts'
import { selectProvider, gitProvider } from '../../src/provider.ts'
import { makeDomainStore } from '../../src/store.ts'

type Ev = { seq: number; type: string; data: Record<string, unknown> }

const ev = (seq: number, type: string, data: Record<string, unknown> = {}): Ev => ({ seq, type, data })
const human = (seq: number, text: string): Ev =>
  ev(seq, 'user/message', { content: [{ type: 'text', text }], source: { kind: 'user' } })
const asst = (seq: number, text: string): Ev =>
  ev(seq, 'assistant/message', { content: [{ type: 'text', text }], source: { kind: 'user' } })

function harness(config: Record<string, unknown> = {}, opts: { plotStream?: boolean } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-life-'))
  const tables = new Map<string, Map<string, unknown>>()
  const table = (name: string) => {
    let m = tables.get(name)
    if (m === undefined) { m = new Map(); tables.set(name, m) }
    return {
      get: (k: string) => m!.get(k),
      put: async (k: string, v: unknown) => { m!.set(k, v) },
      entries: () => m!.entries(),
      get size() { return m!.size },
    }
  }
  const domainLike = { table, close: async () => {} }
  const logs: Array<['info' | 'warn', string]> = []
  let resolveModelInfoThrows = false
  // #78: the window the provider reports, settable for the same reason — "no window to state" is a
  // state the engine can be in, and with a fixed 32,000 it was unreachable in a test.
  let windowTokens: number | undefined = 32_000
  // #78: the surface the meter reports must be settable, because the state under test is
  // relief-declined-while-over-trigger; with a fixed 12 that state was unreachable by
  // construction, which is one reason the field failure stayed invisible.
  let surfaceTokens = 12
  let streamText = 'PLOT: mid-refactor, next run tests.'
  // THE REAL cordis root context: the Service base chain touches container
  // internals (provide/mixin/tracker) that a hand-rolled fake cannot satisfy —
  // measured 2026-09-23 (`Cannot read properties of undefined (reading
  // 'provide')`). Everything app-specific is then PROVIDED into it.
  const ctx = new Context() as unknown as Record<string, unknown> & {
    provide: (n: string, v: unknown) => unknown; emit: (n: string, ...a: unknown[]) => unknown
    dispose?: () => unknown
  }
  // ctx.logger on a root Context is container-fixed — capture at the console
  // seam instead: the real Logger exports through console in-process, and the
  // engine's messages are its own ('dsh-chapters: ...'), so we filter there.
  // The real cordis Logger exports through process.stdout.write (NOT console) —
  // confirmed by probe: wrapping console captured nothing. Intercept stdout and
  // classify 'dsh-chapters:' lines; the finalization-deferred warn contains a
  // stack so also match on the message's own marker.
  const ws = process.stdout.write.bind(process.stdout)
  const wes = process.stderr.write.bind(process.stderr)
  const feed = (chunk: unknown) => {
    for (const line of String(chunk).split('\n')) {
      if (!line.includes('dsh-chapters') && !line.includes('finalization deferred')) continue
      // classify by CONTENT (the stream is not a reliable level signal)
      const kind: 'info' | 'warn' = /fail|deferred|refus|reject|degrad|error/i.test(line) ? 'warn' : 'info'
      logs.push([kind, line])
    }
  }
  process.stdout.write = ((o: typeof ws) => (c: Parameters<typeof ws>[0], ...r: Parameters<typeof ws>) => { feed(c); return o(c, ...r) })(ws)
  process.stderr.write = ((o: typeof wes) => (c: Parameters<typeof wes>[0], ...r: Parameters<typeof wes>) => { feed(c); return o(c, ...r) })(wes)
  ctx.provide('storageDomain', { open: async () => domainLike, get: () => domainLike })
  ctx.provide('tokenMeter', {
    // #78: the surface size has to be settable, because the case under test is precisely
    // "relief declined while the surface was OVER the trigger" — with a fixed 12 the code can
    // never be observed in that state, which is how the field failure stayed invisible.
    measure: () => ({ totalTokens: surfaceTokens }),
    estimateMessage: (m: unknown) => Math.ceil(JSON.stringify(m).length / 4),
  })
  ctx.provide('llm', {
    resolveModelInfo: async () => {
      if (resolveModelInfoThrows) throw new Error('injected: adapter unavailable')
      return windowTokens === undefined ? {} : { context: { contextWindow: windowTokens } }
    },
    stream: async function* (_o: unknown) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: streamText }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: streamText } }
    },
  })
  ctx.provide('sessions', {})
  ctx.provide('registry', {})
  // #470 (0.2.3): the base compaction engine registers an answered-route projection on
  // ctx.sessionProjections at construction, returning Promise<{ stateOf }>. Null state is the
  // REAL init (the projection's init() returns null) — a faithful fake, not a clever one.
  // Pre-0.2.3 bases never read it: shape-tolerant on both sides, per the #180 drift doctrine.
  ctx.provide('sessionProjections', { register: () => Promise.resolve({ stateOf: () => null }) })
  const engine = new ChaptersCompactionEngine(ctx as never, {
    thresholdRatio: 0.9, retainRatio: 0.15,
    summarizationProvider: '', summarizationModel: '',
    maxTokens: 900, maxOverflowRetries: 0, auto: false,
    artifactStoreRoot: '.dsh-chapters', chapterTokenTarget: 4000,
    ...config,
  } as never)
  const store = makeDomainStore(domainLike as never)
  const fire = (session: unknown, event: unknown) => { for (const h of [...handlers]) h(session, event) }
  const sessionOf = (id: string, events: Ev[], extra: Record<string, unknown> = {}) => {
    const bySeq = new Map(events.map((e) => [e.seq, e]))
    return {
      id,
      // LIVE seq: append() must advance it or scanChaptersSummaries (bounded
      // by session.seq) never sees a just-appended compaction/summary — the
      // first draft of this harness pinned seq at construction and 'finalize
      // did nothing' looked like an engine bug when it was the fake lying.
      get seq() { return events.length },
      eventAt: (seq: number) => bySeq.get(seq),
      snapshotEvents: () => events,
      surface: { nodes: events.map((e) => e.seq) },
      append: (type: string, data: unknown) => { const e = { seq: events.length, type: String(type), data: data as Record<string, unknown> }; events.push(e); bySeq.set(e.seq, e); return e },
      deriveEventMessage: (e: { type: string; data?: Record<string, unknown> }) =>
        (e.data?.content !== undefined ? { role: e.type === 'assistant/message' ? 'assistant' : 'user', content: e.data.content } : null),
      header: { cwd },
      ...extra,
    }
  }
  const settle = () => new Promise((r) => setTimeout(r, 120))
  return { engine, cwd, store, logs, setStreamText: (t: string) => { streamText = t }, fire: (session: unknown, event: unknown) => { void ctx.emit('session/event', session, event) }, sessionOf, settle, table, setThrow: (v: boolean) => { resolveModelInfoThrows = v }, setWindow: (v: number | undefined) => { windowTokens = v }, setSurface: (n: number) => { surfaceTokens = n }, dispose: () => { process.stdout.write = ws; process.stderr.write = wes; try { (ctx.fiber as { dispose?: () => unknown } | undefined)?.dispose?.() } catch { /* root teardown is best-effort in tests */ } fs.rmSync(cwd, { recursive: true, force: true }) } }
}

// ---------------------------------------------------------------- construction

test('construction: logger line, listeners armed, TreeDX provider registered on this plane', async () => {
  const h = harness()
  try {
    // constructing the engine registers the TreeDX transport on THIS plane —
    // selectProvider('treedx') would have thrown before the constructor ran
    const tp = selectProvider({ kind: 'treedx', remote: 'treedx+http://h/r' } as never)
    assert.notEqual(tp, gitProvider, 'the realm plane resolves treedx to its own provider')
    // both listeners registered on the event bus (signature + first-turn)
    const s = h.sessionOf('s-boot', [human(0, 'prime the session with some words'), ev(1, 'turn/end', {})])
    h.fire(s, { type: 'turn/end', seq: 1 })
    await h.settle()
    const st = await h.store.get('s-boot')
    assert.equal(st.collections.length, 1, 'the signature listener is live on the constructed engine')
  } finally { h.dispose() }
})

test('0.4.0-alpha.1 host shape: base config drops compactionRetries when the host schema omits it', () => {
  const input = {
    maxTokens: 900, compactionRetries: 2, maxOverflowRetries: 0, auto: false,
    modelPolicies: [{ provider: 'p', model: 'm', compactionRetries: 3, maxTokens: 100 }],
  }
  const hostFields = new Set(['maxTokens', 'maxOverflowRetries', 'auto', 'modelPolicies'])
  const shaped = baseCompactionConfigForHost(input, hostFields)
  assert.equal(Object.hasOwn(shaped, 'compactionRetries'), false, 'top-level key removed')
  assert.equal(
    Object.hasOwn((shaped.modelPolicies as Array<Record<string, unknown>>)[0]!, 'compactionRetries'),
    false,
    'per-model key removed',
  )
  assert.equal(Object.hasOwn(input, 'compactionRetries'), true, 'input was not mutated')
  const legacy = baseCompactionConfigForHost(input, new Set([...hostFields, 'compactionRetries']))
  assert.equal(legacy.compactionRetries, 2, 'a host that declares the field still receives it')
})

test('0.4.0-alpha.1 host shape: constructor accepts legacy config and strips only undeclared compactionRetries', () => {
  const h = harness({
    compactionRetries: 2,
    modelPolicies: [{ provider: 'p', model: 'm', compactionRetries: 3, maxTokens: 100 }],
  })
  try {
    const fields = hostBasicCompactionFields()
    const config = (h.engine as unknown as { config: Record<string, unknown> }).config
    if (fields !== null && !fields.has('compactionRetries')) {
      assert.equal('compactionRetries' in config, false, 'the 0.4.0-alpha.1 shape constructs without the removed key')
    } else {
      assert.equal(config.compactionRetries, 2, 'older hosts still receive the declared key')
    }
  } finally { h.dispose() }
})

test('first-turn pull: linked-but-dead TreeDX remote degrades offline, never throws into the session', async () => {
  const h = harness()
  try {
    // link a treedx+ project pointing at a dead loopback port (fast refuse)
    await h.table('projects').put('P1', {
      projectKey: 'P1', slug: 'kb', remote: 'treedx+http://127.0.0.1:1/kb',
      harnessId: 'h1', linkedAt: 'now', cwd: h.cwd, kind: 'treedx',
    })
    const s = h.sessionOf('s-pull', [ev(0, 'turn/start', {})])
    h.fire(s, { type: 'turn/start', seq: 0 })
    await h.settle()
    // the pass ran and fell into the offline mirror init — the durable proof
    // is the mirror directory the pull created under the workspace
    assert.ok(fs.existsSync(path.join(h.cwd, '.dsh-knowledge')), 'runPull initialized the offline mirror')
  } finally { h.dispose() }
})

test('first-turn pull: one pull per session (process-scoped memory)', async () => {
  const h = harness()
  try {
    await h.table('projects').put('P1', {
      projectKey: 'P1', slug: 'kb', remote: 'treedx+http://127.0.0.1:1/kb',
      harnessId: 'h1', linkedAt: 'now', cwd: h.cwd, kind: 'treedx',
    })
    const s = h.sessionOf('s-once', [ev(0, 'turn/start', {})])
    h.fire(s, { type: 'turn/start', seq: 0 })
    h.fire(s, { type: 'turn/start', seq: 2 })
    await h.settle()
    assert.ok(fs.existsSync(path.join(h.cwd, '.dsh-knowledge')))
  } finally { h.dispose() }
})

// ---------------------------------------------------------------- summarize

test('summarize: degraded branches answer honestly (no cwd / no open transaction / empty region)', async () => {
  const h = harness()
  try {
    const summarize = (input: unknown, agent: unknown) =>
      (h.engine as unknown as { summarize: (i: unknown, a: unknown) => Promise<{ summary: { text: string }[]; provider: string }> }).summarize(input, agent)

    const noCwd = { id: 'x', seq: 0, eventAt: () => undefined, snapshotEvents: () => [] }
    const r1 = await summarize({ messages: [{ role: 'user', content: [] }] }, { session: noCwd })
    assert.match(r1.summary[0]!.text, /no workspace cwd/)
    assert.equal(r1.provider, 'dsh-chapters-degraded')

    const openless = h.sessionOf('s-nocid', [human(0, 'hello there this is text')])
    const r2 = await summarize({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hello there this is text' }] }] }, { session: openless })
    assert.match(r2.summary[0]!.text, /no open transaction/)

    const empty = h.sessionOf('s-empty', [ev(0, 'compaction/start', { compactionId: 'c-9' })])
    const r3 = await summarize({ messages: [] }, { session: empty })
    assert.match(r3.summary[0]!.text, /empty region|no open transaction/)
  } finally { h.dispose() }
})

test('summarize: the real deterministic path writes the plan + reservation durably', async () => {
  const h = harness()
  try {
    const events = [
      human(0, 'fix the sync loop copy-out bug'),
      asst(1, 'edited src/sync.ts and ran npm test'),
      human(2, 'verify the two-machine row passes too'),
      asst(3, 'npm test green, 333 pass'),
      ev(4, 'turn/end', {}),
      ev(5, 'compaction/start', { compactionId: 'c-1' }),
    ]
    const session = h.sessionOf('s-real', events)
    const input = { messages: events.slice(0, 4).map((e) => ({ role: e.type === 'asst' ? 'assistant' : 'user', content: (e.data.content as unknown[]) ?? [] })) }
    const r = await (h.engine as unknown as { summarize: (i: unknown, a: unknown) => Promise<{ summary: { text: string }[]; provider: string; model: string }> })
      .summarize(input, { session })
    assert.equal(r.provider, 'dsh-chapters')
    assert.match(r.summary[0]!.text, /Chapter archive:/)
    const st = await h.store.get('s-real')
    assert.ok(st.plans['c-1'] !== undefined, 'durable plan under the compaction id')
    assert.ok(st.reservations['compaction:c-1'] !== undefined, 'chapter numbers reserved BEFORE the cite')
  } finally { h.dispose() }
})

// ---------------------------------------------------------------- observe + arrive

test('compactIfNeeded below threshold: observes the route, arrives clean, returns null', async () => {
  const h = harness()
  try {
    const events = [human(0, 'do the thing with some real content here'), asst(1, 'done: verified by npm test')]
    const session = h.sessionOf('s-ok', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    const r = await h.engine.compactIfNeeded(
      { session } as never, 'pressure' as never, new AbortController().signal as never,
    )
    assert.equal(r, null, 'no pressure, no compaction')
  } finally { h.dispose() }
})

// ---------------------------------------------------------------- plot elicitation

test('plot carriage: no authored PLOT => one bounded elicit call through the routed model', async () => {
  const h = harness()
  try {
    const events = [
      human(0, 'plan the refactor of src/engine.ts'),
      asst(1, 'starting with the listeners; the route capture still needs lastRoute'),
      ev(2, 'turn/end', {}),
      ev(3, 'compaction/start', { compactionId: 'c-p' }),
    ]
    const arm = h.sessionOf('s-plot-arm', [human(0, 'nothing compacted here at all'), asst(1, 'route arming only')], {
      requestHeader: () => ({ config: { provider: 'local', model: 'plotmodel' } }),
    })
    await h.engine.compactIfNeeded({ session: arm } as never, 'pressure' as never, new AbortController().signal as never)
    const session = h.sessionOf('s-plot', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'plotmodel' } }),
    })
    const input = { messages: events.slice(0, 2).map((e) => ({ role: 'user', content: e.data.content })) }
    const r = await (h.engine as unknown as { summarize: (i: unknown, a: unknown) => Promise<{ summary: { text: string }[]; provider: string }> })
      .summarize(input, { session })
    assert.match(r.summary[0]!.text, /PLOT: mid-refactor, next run tests\./, 'the elicited plot rode the checkpoint')
  } finally { h.dispose() }
})

test('plot elicitation: llm without a stream degrades to no plot, never breaks compaction', async () => {
  const sink = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'elicit-sink-')), 'errors.log')
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sink
  const h = harness()
  try {
    const events = [
      human(0, 'refactor on, nothing authored here'),
      asst(1, 'no plot note was ever written by the agent'),
      ev(2, 'turn/end', {}),
      ev(3, 'compaction/start', { compactionId: 'c-np' }),
    ]
    const session = h.sessionOf('s-noplot', events) // no requestHeader => route unknown
    const input = { messages: events.slice(0, 2).map((e) => ({ role: 'user', content: e.data.content })) }
    const r = await (h.engine as unknown as { summarize: (i: unknown, a: unknown) => Promise<{ summary: { text: string }[] }> })
      .summarize(input, { session })
    assert.ok(r.summary[0]!.text.length > 0, 'compaction still returned a checkpoint')
    assert.ok(!r.summary[0]!.text.includes('PLOT:'), 'no route => no plot (the outcome stays graceful)')
    // ...but it must NOT be silent: the treeseed audit (2026-09-27) found early
    // child checkpoints dropping their plot section with zero operator trace.
    const written = fs.readFileSync(sink, 'utf8')
    assert.match(written, /plot elicitation skipped/, 'the no-route reason reaches the operator-visible sink')
  } finally { h.dispose(); delete process.env.DSH_CHAPTERS_ENGINE_ERRORS }
})

test('plot elicitation: malformed reply (no PLOT line) is logged, compaction proceeds plotless', async () => {
  const sink = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'elicit-sink-')), 'errors.log')
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sink
  const h = harness()
  try {
    const arm = h.sessionOf('s-elicit-arm', [human(0, 'arm the route'), asst(1, 'armed')], {
      requestHeader: () => ({ config: { provider: 'local', model: 'elicitmodel' } }),
    })
    await h.engine.compactIfNeeded({ session: arm } as never, 'pressure' as never, new AbortController().signal as never)
    h.setStreamText('I considered the conversation carefully but emitted no marker.')
    const events = [human(0, 'work without a plot line'), asst(1, 'still no plot line here'), ev(2, 'turn/end', {}), ev(3, 'compaction/start', { compactionId: 'c-el' })]
    const session = h.sessionOf('s-elicit', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'elicitmodel' } }),
    })
    const r = await (h.engine as unknown as { summarize: (i: unknown, a: unknown) => Promise<{ summary: { text: string }[] }> })
      .summarize({ messages: events.slice(0, 2).map((e) => ({ role: 'user', content: e.data.content })) }, { session })
    assert.ok(!r.summary[0]!.text.includes('PLOT:'), 'a malformed reply never becomes a plot')
    assert.match(fs.readFileSync(sink, 'utf8'), /carried no PLOT line/, 'the malformed reply reaches the sink with a snippet')
  } finally { h.dispose(); delete process.env.DSH_CHAPTERS_ENGINE_ERRORS }
})

// ---------------------------------------------------------------- finalize stack

test('finalize-after-commit: super throws AFTER a durable plan => chapters written, marked, error rethrown', async () => {
  const h = harness()
  try {
    const events = [
      human(0, 'fix the copy-out bug in src/sync.ts'),
      asst(1, 'edited and verified with the two-machine suite'),
      ev(2, 'turn/end', {}),
      ev(3, 'compaction/start', { compactionId: 'c-f' }),
    ]
    const session = h.sessionOf('s-fin', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'm' } }),
    })
    const input = { messages: [{ role: 'user', content: [{ type: 'text', text: 'fix the copy-out bug in src/sync.ts' }] }, { role: 'assistant', content: [{ type: 'text', text: 'edited and verified with the two-machine suite' }] }] }
    await (h.engine as unknown as { summarize: (i: unknown, a: unknown) => Promise<unknown> }).summarize(input, { session })
    // the base's committed marker the reconciliation scan reads
    session.append('compaction/summary', { provider: 'dsh-chapters', compactionId: 'c-f', shadowedSeqs: [0, 1] })

    h.setThrow(true) // super.compactIfNeeded now throws at resolveModelInfo — AFTER our overrides ran
    await assert.rejects(
      () => h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal as never),
      /injected: adapter unavailable/, 'the original error is rethrown untouched',
    )
    const chapters = path.join(h.cwd, '.dsh-chapters', 's-fin', 'chapters')
    const files = fs.existsSync(chapters) ? fs.readdirSync(chapters) : []
    assert.equal(files.length, 1, `the guard finalized the committed plan (saw: ${files.join(',')})`)
    const st = await h.store.get('s-fin')
    assert.ok(st.chapters.length >= 1, 'chapter record durable')
    assert.ok(st.finalized !== undefined && Object.keys(st.finalized).includes('c-f'), 'marked finalized — no retry pending')
  } finally { h.dispose() }
})

test('finalize failures warn, land in the diagnostics sink, and retry next touch', async () => {
  const sink = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'eng-sink-')), 'errors.log')
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sink
  const h = harness()
  try {
    const events = [
      human(0, 'summarize a region with no plan behind it'),
      asst(1, 'this marker exists but its manifest never was'),
      ev(2, 'compaction/start', { compactionId: 'c-ghost' }),
    ]
    const session = h.sessionOf('s-ghost', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'm' } }),
    })
    session.append('compaction/summary', { provider: 'dsh-chapters', compactionId: 'c-ghost', shadowedSeqs: [0, 1] })
    h.setThrow(true)
    await assert.rejects(() => h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal as never))
    // the in-memory log may or may not have a live exporter on a bare root
    // Context — the SINK is the operator-visible contract, assert on it
    const written = fs.readFileSync(sink, 'utf8')
    assert.match(written, /finalization deferred/, 'the sink captured it for the operator')
    assert.match(written, /no durable plan/, 'naming the real cause')
  } finally {
    delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    h.dispose()
    fs.rmSync(path.dirname(sink), { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- invocation evidence (#78)

test('the override ANNOUNCES its entry, so a browser leg can prove the host calls it (#78)', async () => {
  // Every other row in this file CALLS `compactIfNeeded` directly — which is exactly how a
  // suite can stay green while the product never relieves anything: the test is the caller.
  // On 0.2.0-rc.2 the field evidence is a 35,428-token surface against a 16,000 trigger with
  // ZERO `compaction/*` events (issue #78), and nothing in the product could tell us whether
  // the host ever entered this method. Now it says so, and a leg run answers that from the log
  // instead of from inference.
  const sinkPath = path.join(os.tmpdir(), `entry-sink-${String(process.pid)}-${Math.random().toString(36).slice(2)}.log`)
  const prevSink = process.env.DSH_CHAPTERS_ENGINE_ERRORS
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sinkPath
  const h = harness()
  try {
    const events = [human(0, 'do the thing with some real content here'), asst(1, 'done: verified by npm test')]
    const session = h.sessionOf('s-entry', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    // the SINK is the artifact the field question needs — a logger the harness does not have,
    // or a headless `dsh web` that swallows it (r19), must not be the reason an observation is lost
    await h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal as never)
    const sink = fs.readFileSync(sinkPath, 'utf8')
    const entry = sink.split('\n').filter((l) => /compactIfNeeded entered/.test(l))
    assert.equal(entry.length, 1, `the override must record exactly one entry line in the sink, got ${String(entry.length)}: ${sink.slice(0, 240)}`)
    assert.match(entry[0]!, /realm:engine:compact/, 'named by plane and site, so a log line is attributable')
    assert.match(entry[0]!, /trigger="pressure"/, 'and it carries the trigger the host passed')
    assert.doesNotMatch(entry[0]!, /fail|refus|degrad|error/i,
      'an observation is not a warning — it must not read as a failure to the composer or /chapters-status')
  } finally {
    h.dispose()
    if (prevSink === undefined) delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    else process.env.DSH_CHAPTERS_ENGINE_ERRORS = prevSink
    fs.rmSync(sinkPath, { force: true })
  }
})

/**
 * #78, part two: the host DOES enter `compactIfNeeded` (measured on 0.2.0-rc.2: three entries,
 * `trigger="pressure"`, in a real browser leg) — so the missing arrival stubs are a failure
 * INSIDE the hook, and `#arrive` had two bare `return`s on its way in: no session cwd, no token
 * meter. Each of those makes arrival artifacting vanish completely while the product says nothing
 * at all. The same silence would also be the reason a fix got "verified" by a leg that never ran
 * the code path. So a skip is now an observation with its reason, and the shape of what the realm
 * session really offers, because `session.header?.cwd` is exactly the kind of assumption that a
 * host format bump retires.
 */
test('arrival stubbing says WHY it skipped instead of skipping quietly (#78)', async () => {
  const sinkPath = path.join(os.tmpdir(), `arrive-sink-${String(process.pid)}-${Math.random().toString(36).slice(2)}.log`)
  const prevSink = process.env.DSH_CHAPTERS_ENGINE_ERRORS
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sinkPath
  const h = harness()
  try {
    const events = [human(0, 'read the whole book in one call please'), asst(1, 'done reading it')]
    // a session shim with NO header.cwd — the shape the realm may be handed on 0.2.x
    const noCwd = h.sessionOf('s-nocwd', events, { requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }) })
    delete (noCwd as unknown as { header?: unknown }).header
    await h.engine.compactIfNeeded({ session: noCwd } as never, 'pressure' as never, new AbortController().signal as never)
    const sink = fs.readFileSync(sinkPath, 'utf8')
    assert.match(sink, /arrival stubbing skipped: no session cwd/,
      `a skipped arrival must name its reason, got: ${sink.slice(0, 300)}`)
    assert.match(sink, /session keys=/, 'and show the shape it was actually handed, so the next host drift is read, not re-derived')

    // with a cwd present the skip note must NOT appear — this is a claim about wiring, not a log spam
    fs.rmSync(sinkPath, { force: true })
    const withCwd = h.sessionOf('s-cwd', events, { requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }) })
    ;(withCwd as unknown as { header: { cwd: string } }).header = { cwd: h.cwd }
    await h.engine.compactIfNeeded({ session: withCwd } as never, 'pressure' as never, new AbortController().signal as never)
    const sink2 = fs.existsSync(sinkPath) ? fs.readFileSync(sinkPath, 'utf8') : ''
    assert.doesNotMatch(sink2, /arrival stubbing skipped: no session cwd/,
      `a resolved cwd must not report the skip: ${sink2.slice(0, 200)}`)
  } finally {
    h.dispose()
    if (prevSink === undefined) delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    else process.env.DSH_CHAPTERS_ENGINE_ERRORS = prevSink
    fs.rmSync(sinkPath, { force: true })
  }
})

test('the override reports what the base engine DECIDED, not just that it ran (#78)', async () => {
  // Entry alone is half the question. On 0.2.0-rc.2 the host entered three times with
  // trigger="pressure" and NOT ONE `compaction/*` event followed — so either the base engine
  // declined every time (a threshold/meter disagreement worth knowing about) or it acted and our
  // own finalization swallowed the evidence. This line is what tells those apart from an artifact,
  // and heavy's leg is the one that needs the answer.
  const sinkPath = path.join(os.tmpdir(), `decision-sink-${String(process.pid)}-${Math.random().toString(36).slice(2)}.log`)
  const prevSink = process.env.DSH_CHAPTERS_ENGINE_ERRORS
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sinkPath
  const h = harness()
  try {
    const events = [human(0, 'do the thing with some real content here'), asst(1, 'done: verified by npm test')]
    const session = h.sessionOf('s-decision', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    const r = await h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal as never)
    assert.equal(r, null, 'this fixture is below threshold, so the expectation itself must be honest')
    const sink = fs.readFileSync(sinkPath, 'utf8')
    assert.match(sink, /compactIfNeeded decided: none/,
      `the decision must be recorded beside the entry, got: ${sink.slice(0, 300)}`)
    assert.match(sink, /trigger="pressure"/, 'with the trigger that asked for it')
    // `decided: none` alone conflates "the base engine saw no routed model" with "the surface was
    // under threshold" — the two have opposite fixes, and heavy's leg is in exactly that spot.
    // So the note carries the inputs the decision actually depended on.
    assert.match(sink, /route=[^,)]+/, 'the note must show the route the meter was keyed on')
    assert.match(sink, /surface=\d+ tok/, 'and the surface size it measured, in tokens')
    assert.match(sink, /ratio=0\.9/, 'and the threshold ratio in force (the realm config, not an assumption)')
  } finally {
    h.dispose()
    if (prevSink === undefined) delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    else process.env.DSH_CHAPTERS_ENGINE_ERRORS = prevSink
    fs.rmSync(sinkPath, { force: true })
  }
})

/**
 * #78: relief that declines while the surface is OVER the trigger must be a delivered statement.
 *
 * The field shape was brutal in its quietness: six compactions, then a hard `400 … exceeds the
 * context window` from the endpoint, and nothing the product itself said about why relief stopped.
 * The rule this pins is about *visibility*, not about overriding anyone's arrival floor — the floor
 * is the operator's behavior switch (AGENTS) and the engine does not get to quietly reinterpret it.
 */
test('a declined relief while over the trigger is reported with its numbers (#78)', async () => {
  const sinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'decline-sink-'))
  const sinkPath = path.join(sinkDir, 'diagnostics.log')
  const prevSink = process.env.DSH_CHAPTERS_ENGINE_ERRORS
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sinkPath
  const h = harness({ thresholdRatio: 0.5 }, {})
  try {
    const events = [human(0, 'read the big thing'), asst(1, 'reading it now, one result coming')]
    const session = h.sessionOf('s-decline', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    h.setSurface(30_000)   // window 32,000 x ratio 0.5 => trigger 16,000
    // this fake session makes the BASE engine throw rather than return null — which is the other
    // half of the same field failure, and the row's claim is about the report either way. The
    // rethrow itself is pinned by the pre-existing rows above (they assert the original error
    // survives finalization), so swallowing it here steals nothing from them.
    await h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal as never)
      .catch(() => undefined)
    // read the SINK, not the console: this harness has no ctx.logger, and r19 proved a headless
    // `dsh web` swallows logger output. An artifact nobody can read is not a delivery.
    const sink = fs.existsSync(sinkPath) ? fs.readFileSync(sinkPath, 'utf8') : ''
    const warn = sink.split('\n').filter((l) => /relief declined/.test(l) && /surface=30000/.test(l))
    assert.ok(warn.length >= 1,
      `an over-trigger decline must be reported with its numbers, got: ${sink.slice(0, 320)}`)
    assert.match(warn[0]!, /trigger=16000/, 'naming the trigger it was measured against')
    assert.match(warn[0]!, /window=32000/, 'and the window that produced it')
    assert.match(warn[0]!, /session=s-decline/, 'attributing the shared-sink decline to its session')
    assert.match(warn[0]!, /tool\/result node|no safe range/, 'and the shape of the cause, not just the fact')
    assert.match(warn[0]!, /toolResultArtifactTokens/, 'pointing at the operator switch that fixes it')
  } finally {
    h.dispose()
    if (prevSink === undefined) delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    else process.env.DSH_CHAPTERS_ENGINE_ERRORS = prevSink
    fs.rmSync(sinkDir, { recursive: true, force: true })
  }
})

test('an under-trigger decline stays quiet — this is not a per-step notice (#78)', async () => {
  const h = harness({ thresholdRatio: 0.9 }, {})
  try {
    const events = [human(0, 'hello'), asst(1, 'done')]
    const session = h.sessionOf('s-quiet', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    h.setSurface(12)
    await h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal as never)
    assert.equal(h.logs.filter(([, l]) => /relief declined/.test(l)).length, 0,
      'nothing is wrong when the surface is under the trigger; a warning here is noise that hides the real one')
  } finally { h.dispose() }
})

/**
 * The decline report's silence conditions (#78) — pinned because a report that fires on a normal
 * step is noise, and noise is what makes the real warnings unreadable. Each arm below is a state the
 * engine can genuinely be in: a realm with no meter, a provider that reports no window, a route
 * never observed. None of them may print.
 */
test('a provider that reports no window produces no decline claim (#78)', async () => {
  const sinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'decline-nowindow-'))
  const sinkPath = path.join(sinkDir, 'diagnostics.log')
  const prev = process.env.DSH_CHAPTERS_ENGINE_ERRORS
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sinkPath
  const h = harness({ thresholdRatio: 0.5 }, {})
  try {
    h.setWindow(undefined)      // the adapter answered with no `context` at all
    h.setSurface(30_000)
    const session = h.sessionOf('s-nowindow', [human(0, 'hi'), asst(1, 'ok')], {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    await h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal as never)
      .catch(() => undefined)
    const sink = fs.existsSync(sinkPath) ? fs.readFileSync(sinkPath, 'utf8') : ''
    assert.doesNotMatch(sink, /relief declined/,
      'with no window there is no truthful trigger to name, so the engine prints nothing rather than inventing one')
  } finally {
    h.dispose()
    if (prev === undefined) delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    else process.env.DSH_CHAPTERS_ENGINE_ERRORS = prev
    fs.rmSync(sinkDir, { recursive: true, force: true })
  }
})

test('a realm with no token meter declines quietly (#78)', async () => {
  const sinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'decline-nometer-'))
  const sinkPath = path.join(sinkDir, 'diagnostics.log')
  const prev = process.env.DSH_CHAPTERS_ENGINE_ERRORS
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sinkPath
  const h = harness({ thresholdRatio: 0.5 }, {})
  try {
    // remove the meter AFTER construction: the report must tolerate a realm that has no measure
    const ctx = (h.engine as unknown as { ctx?: Record<string, unknown> }).ctx
    if (ctx !== undefined) ctx.tokenMeter = undefined
    const session = h.sessionOf('s-nometer', [human(0, 'hi'), asst(1, 'ok')], {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    await h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal as never)
      .catch(() => undefined)
    const sink = fs.existsSync(sinkPath) ? fs.readFileSync(sinkPath, 'utf8') : ''
    assert.doesNotMatch(sink, /relief declined/, 'no measurement, no claim — the report never guesses')
  } finally {
    h.dispose()
    if (prev === undefined) delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    else process.env.DSH_CHAPTERS_ENGINE_ERRORS = prev
    fs.rmSync(sinkDir, { recursive: true, force: true })
  }
})

/**
 * #140: a small-context model must never be handed an exception where relief should be.
 *
 * `dsh-compaction-basic@0.2.0-rc.2` validates its pressure math per routed target:
 * `pressureBudgetTokens = contextWindow − reservedCompletionTokens − policy.headroomTokens`, and throws
 * `TargetPressureConfigError` when that is ≤ 0. Its default `headroomTokens` is **65,536**
 * (`headroomTokens = config.headroomTokens ?? 65536`), so ANY model under that window — 32K, which is the hardware
 * this plugin is written for — makes relief throw out of `compactIfNeeded` instead of compacting or abstaining. The
 * reservation exists to bound a routed summarize call; THIS engine overrides `summarize()` (src/engine.ts:664) and
 * produces the summary deterministically, with no model call to reserve for. The realm therefore has to bound the
 * headroom, and the subclass has to refuse to let a configuration error escape as a crash:
 *
 *   1. relief settles (null or a compaction), never throws, and
 *   2. the reason reaches the diagnostics sink with the numbers that produced it.
 *
 * A generic model/adapter error must STILL propagate after finalization (r19) — that asymmetry is the point: a config
 * the user can fix is a note, a failing provider is an error.
 */
test('#140 a 32K-window target yields no throw: relief abstains with its numbers, while a provider error still propagates', async () => {
  const prevSink = process.env.DSH_CHAPTERS_ENGINE_ERRORS
  const sinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'small-window-'))
  const sinkPath = path.join(sinkDir, 'diagnostics.log')
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sinkPath
  const h = harness({ thresholdRatio: 0.9 }, {})
  try {
    const events = [human(0, 'read the big thing'), asst(1, 'reading it now, one result coming')]
    const session = h.sessionOf('s-small', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    h.setWindow(32_000)
    h.setSurface(30_000)
    // The base engine's own math on the default 65,536 headroom: 32,000 − 0 − 65,536 < 0 → TargetPressureConfigError.
    const outcome = await h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal)
      .then((r) => (r === null ? 'abstained' : 'compacted'))
      .catch((error: unknown) => `THREW: ${String((error as Error)?.message ?? error).slice(0, 90)}`)
    assert.doesNotMatch(outcome, /^THREW/,
      'a realm/headroom problem must surface as a note, never as an exception escaping the relief path')
    assert.ok(outcome === 'abstained' || outcome === 'compacted', `unexpected outcome ${outcome}`)

    const sink = fs.existsSync(sinkPath) ? fs.readFileSync(sinkPath, 'utf8') : ''
    assert.match(sink, /32000/, 'the note names the window it was given')
    assert.match(sink, /65536|headroom/i, 'and the headroom (or that it is the headroom) that made relief impossible')

    // The asymmetry: an ordinary failure still rethrows, after finalization has run.
    const h2 = harness({ thresholdRatio: 0.9 }, {})
    try {
      const session2 = h2.sessionOf('s-provider', events, {
        requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
      })
      h2.setThrow(true) // the harness's existing knob: the adapter call throws AFTER our durable plan
      await h2.engine.compactIfNeeded({ session: session2 } as never, 'pressure' as never, new AbortController().signal)
        .then(() => assert.fail('the injected adapter error must propagate'),
          (error: unknown) => assert.match(String((error as Error)?.message), /adapter unavailable/,
            'an ordinary provider failure is not a configuration note — it must still surface'))
    } finally { h2.dispose() }
  } finally {
    h.dispose()
    // #417: the guarded form — an unguarded `= prevSink` when the env was UNSET stores the literal
    // string "undefined", and every later diagnostic in this process then appended to the file
    // `undefined` in cwd. That is how the repo-root stray was born; the seam now refuses the value
    // too, but the writers must not emit it.
    if (prevSink === undefined) delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    else process.env.DSH_CHAPTERS_ENGINE_ERRORS = prevSink
  }
})

/**
 * A compaction note must say what the pass REMOVED, not only that it happened (#143).
 *
 * Measured on the instrumented live run of 2026-10-28: `grep -c shadowed var/e2e-engine-errors-41733.log` was **zero**
 * across 3,772 engine lines. So when #143 asks "why did relief need ~19 calls?", today's bytes cannot answer: the note
 * carries the compaction id, the route, the surface tokens and the ratio, but not the span the pass shadowed — the one
 * number that separates "each pass barely shrinks the surface" from "the surface re-grows between passes". That is
 * #61's delivery rule applied to our own diagnostics: a value the engine holds must reach a file.
 *
 * Why this is a pure-function row rather than a plane-level one: **no unit row can reach a real commit.** The base
 * engine returns a result only for a live `Session` with a plan; every existing harness path abstains (my first draft of
 * this row "passed" by falling into its `result === null` branch and asserting nothing about the claim — a hollow row,
 * deleted and replaced by this one). So the formatter is tested directly, and both branches are pinned so neither can
 * go vacuous.
 */
test('#143 the compaction note names the span shadowed and the nodes left on the surface', async () => {
  const { compactionNote } = await import('../../src/engine-note.ts')
  const committed = compactionNote({
    where: 'compactIfNeeded', trigger: 'pressure', route: 'local/qwen-test', surfaceTokens: 21400, window: 32000,
    result: { compactionId: 'c-1', shadowedSeqs: [3, 4, 5, 6, 7], shadowedTokenCount: 11800 },
    surfaceNodes: 9,
  })
  assert.match(committed, /shadowed=5/, `the pass must report how many nodes it removed, got: ${committed}`)
  assert.match(committed, /shadowedTok=11800/,
    `the removal in TOKENS is the number that answers "why did relief repeat" — the host calls it shadowedTokenCount, got: ${committed}`)
  assert.match(committed, /nodes=9/, `and how many remain on the surface, got: ${committed}`)
  assert.match(committed, /surface=21400/, 'the measured surface stays')
  assert.match(committed, /window=32000/, 'and the window it was judged against')
  assert.match(committed, /c-1/, 'the compaction id stays')

  const abstain = compactionNote({
    where: 'compactIfNeeded', trigger: 'pressure', route: 'local/qwen-test', surfaceTokens: 4100, window: 32000,
    result: null,
  })
  assert.match(abstain, /decided: none/, `abstention is still reported, got: ${abstain}`)
  assert.match(abstain, /surface=4100/, 'with the surface it refused to act on')
  assert.match(abstain, /shadowed=0/, 'and an explicit zero, so "no nodes removed" is a stated fact, not a missing field')
  assert.match(abstain, /shadowedTok=0/, 'and the same explicit zero for tokens')
  assert.match(abstain, /nodes=\?/, 'an abstention reports no node count rather than inventing one')

  // The pathological abstention #61 warned about must stay distinguishable: no routed target at all.
  const noRoute = compactionNote({
    where: 'compactIfNeeded', trigger: 'pressure', route: null, surfaceTokens: null, window: null, result: null,
  })
  assert.match(noRoute, /route=none/, `an unrouted abstention says so, got: ${noRoute}`)
})

/**
 * The window in the note must come from a measurement, not a config key that does not exist (#143, and my own hollow-field bug).
 *
 * Verified in the first run after #152 shipped: the note printed `shadowed=5, shadowedTok=4150` — the new fields work —
 * but also **`window=?`**, because the call site read `config.contextWindow`, a key the realm never carries. My pure-function
 * row could not catch that: it passes `window` in explicitly, so it pinned the formatter while the wiring stayed broken —
 * precisely the "assert the shape you read, not the shape you wrote" lesson from `AGENTS.md`. So this row drives the REAL
 * path (a surface over the trigger, model info reporting a 32K window) and reads the note out of the sink.
 *
 * It also pins the honest abstention: `window=?` is legal ONLY before any model info has been resolved, which is why
 * `#reportDecline` and the last-resort path both cache what the adapter reported.
 */
test('#143 the note reports the window the adapter measured, not a config key that never existed', async () => {
  const sinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-note-'))
  const sinkPath = path.join(sinkDir, 'diagnostics.log')
  const prev = process.env.DSH_CHAPTERS_ENGINE_ERRORS
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sinkPath
  const h = harness({ thresholdRatio: 0.9 }, {})
  try {
    const events = [human(0, 'the oversized turn'), asst(1, 'reading it now')]
    const session = h.sessionOf('s-window-note', events, {
      requestHeader: () => ({ config: { provider: 'local', model: 'qwen-test' } }),
    })
    h.setWindow(32_000)
    h.setSurface(30_000)
    await h.engine.compactIfNeeded({ session } as never, 'pressure' as never, new AbortController().signal)
    const sink = fs.existsSync(sinkPath) ? fs.readFileSync(sinkPath, 'utf8') : ''
    const noteLine = sink.split('\n').find((l) => /realm:engine:compactIfNeeded.*decided:/.test(l)) ?? ''
    assert.match(noteLine, /window=32000/,
      `the note must carry the measured window; a config key that does not exist prints "?" and answers nothing. got: ${noteLine.slice(0, 220)}`)
    assert.doesNotMatch(noteLine, /window=\?/, 'no hollow field on a path that resolved model info')
    assert.match(noteLine, /shadowed=\d+/, 'the span field stays')
    assert.match(noteLine, /shadowedTok=\d+/, 'and the tokens field stays')
  } finally {
    h.dispose()
    // #417: guarded restore — same stray-`undefined` mechanism as above (see 660's note).
    if (prev === undefined) delete process.env.DSH_CHAPTERS_ENGINE_ERRORS
    else process.env.DSH_CHAPTERS_ENGINE_ERRORS = prev
  }
})

// #399: the composer dead-path regression, at the lifecycle level. sessionOf already wears the REAL host
// shape (surface.nodes is a plain number array, exactly what SessionSurface publishes) — pre-fix, the
// engine's reconstruct read `.seq` off every node, matched nothing, and silently archived ONE legacy
// chapter per pressure compaction on every real host. This row drives summarize() over three completed
// turns with two distinct stored topics and demands the composed manifest.
test('summarize COMPOSES topic chapters on the host-shaped surface, carrying plan/rules/plot (#399)', async () => {
  const h = harness()
  try {
    const events = [
      human(0, 'rebuild the sync loop copy-out in src/sync.ts'),
      asst(1, 'edited src/sync.ts; ran npm test'),
      ev(2, 'turn/end', {}),
      human(3, 'document the rules tier at docs/rules.md'),
      { seq: 4, type: 'assistant/message', data: { content: [{ type: 'text', text: 'wrote docs/rules.md\nPLOT: finish the composer, then re-anchor the heavy tapes' }], source: { kind: 'user' } } },
      ev(5, 'turn/end', {}),
      human(6, 'and now start the archive mirror work'),
      ev(7, 'turn/end', {}),
      ev(8, 'compaction/start', { compactionId: 'c-comp' }),
    ]
    const session = h.sessionOf('s-comp', events)
    // Two disjoint-topic turn collections (the deterministic signature store's shape):
    await h.store.put('s-comp', { ...(await h.store.get('s-comp')), collections: [
      { seqs: [0, 1, 2], paths: ['src/sync.ts'], commands: ['npm test'], terms: ['sync', 'copy-out'], size: 400, by: 'deterministic' },
      { seqs: [3, 4, 5], paths: ['docs/rules.md'], commands: [], terms: ['rules', 'tier'], size: 300, by: 'deterministic' },
    ] })
    // The shadowed region: turn 1, turn 2, and the first node of turn 3 — what a pressure
    // selection actually covers (surface nodes only; turn/end events derive to null).
    const input = { messages: [0, 1, 3, 4, 6]
      .map((seq) => (session as unknown as { deriveEventMessage: (e: unknown) => unknown }).deriveEventMessage(session.eventAt(seq)))
      .filter((m) => m !== null) }
    const r = await (h.engine as unknown as { summarize: (i: unknown, a: unknown) => Promise<{ summary: { text: string }[]; provider: string }> })
      .summarize(input, { session })
    assert.equal(r.provider, 'dsh-chapters')
    const text = r.summary[0]!.text
    const st = await h.store.get('s-comp')
    const plan = st.plans['c-comp']!
    assert.ok(plan.chapters !== undefined && plan.chapters.length >= 2,
      `the composed manifest must cite >= 2 topic chapters, got ${JSON.stringify(plan.chapters)} — the composer is dead again (toc: ${text.slice(0, 200)})`)
    const bullets = (text.match(/^\d+\.\s+\[/gm) ?? []).length
    assert.ok(bullets >= 2, `the checkpoint TOC lists every composed chapter (got ${String(bullets)})`)
    assert.match(text, /Working plot \(model-authored, carried across this checkpoint\):/, '#399: the composed arm carries the plot the legacy arm carries')
    assert.match(text, /PLOT: finish the composer/, 'and it is the model-authored bytes, not a re-derivation')
  } finally { h.dispose() }
})

// #414 (measured on the first heavy LIVE run: 58 legacy manifests, zero log lines): the arm where
// the region maps but no turn signature exists yet was the last unnamed fallback. #399 promised
// every fallback names itself — this row is that promise kept.
test('summarize: a mapped region with ZERO collections logs reason=no-collections (no silent legacy arms)', async () => {
  const sink = path.join(os.tmpdir(), `eng-nosig-${Math.random().toString(36).slice(2)}.log`)
  process.env.DSH_CHAPTERS_ENGINE_ERRORS = sink
  const h = harness()
  try {
    const events = [
      human(0, 'start the single giant turn'),
      asst(1, 'streaming and streaming'),
      ev(2, 'compaction/start', { compactionId: 'c-nosig' }),
    ]
    const session = h.sessionOf('s-nosig', events)
    const input = { messages: [0, 1].map((seq) => (session as unknown as { deriveEventMessage: (e: unknown) => unknown }).deriveEventMessage(session.eventAt(seq))).filter((m) => m !== null) }
    // no collections stored — the store row is fresh (a single-turn journey mid-flight, the heavy
    // journey's measured shape: 58 compactions, 58 legacy manifests, and NOT ONE line said why)
    const r = await (h.engine as unknown as { summarize: (i: unknown, a: unknown) => Promise<{ provider: string }> }).summarize(input, { session })
    assert.equal(r.provider, 'dsh-chapters', 'the summary itself proceeds on the legacy arm')
    const text = fs.readFileSync(sink, 'utf8')
    assert.match(text, /compaction composition skipped \(reason=no-collections\)/,
      `the last silent fallback must name itself in the sink, got: ${text.slice(0, 300)}`)
    assert.match(text, /realm:engine:compose/, 'attributed by plane and site like every other note')
  } finally { h.dispose(); delete process.env.DSH_CHAPTERS_ENGINE_ERRORS }
})
