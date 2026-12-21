/**
 * #194 rows: the push transport's pure core. The seams are probe-measured facts
 * (spikes/push-probe/FINDINGS.md); these rows keep the code honest to them.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PROMPT_RECORD_TYPE, PROMPT_PROJECTION_KEY, promptRecordPayload, foldPromptRecord,
  promptProjectionDefinition, resolvePushWriter, registerPromptProjection, HOST_RECORD_PACKAGES,
} from '../../src/prompt-push.ts'

const facts = { status: 'ready' as const, text: 'ship it', turnSeq: 7, error: '', intent: 'worker-step' as const, goalRevision: null, autorun: 'disarmed' as const, at: 't1' }

test('the payload is versioned and carries the bar\'s durable facts verbatim', () => {
  const p = promptRecordPayload(facts)
  assert.equal(p.v, 1)
  assert.equal(p.status, 'ready')
  assert.equal(p.turnSeq, 7)
  assert.deepEqual({ ...p, v: undefined }, { ...facts, v: undefined })
})

test('the fold is last-wins for our records and blind to everything else', () => {
  const one = promptRecordPayload(facts)
  const two = promptRecordPayload({ ...facts, status: 'failed', error: 'boom', at: 't2' })
  assert.equal(foldPromptRecord(null, { type: PROMPT_RECORD_TYPE, data: one }), one)
  assert.equal(foldPromptRecord(one, { type: PROMPT_RECORD_TYPE, data: two }), two, 'a newer record replaces the whole state')
  assert.equal(foldPromptRecord(two, { type: 'turn/end', data: {} }), two, 'host events are not ours')
  assert.equal(foldPromptRecord(two, { type: PROMPT_RECORD_TYPE, data: { v: 2, status: 'ready' } }), two, 'a future version never folds into a lie')
  assert.equal(foldPromptRecord(two, null), two)
})

test('the projection definition is shaped like the host exemplar and folds through the same function', () => {
  const def = promptProjectionDefinition() as { key: string; init: () => unknown; apply: (s: unknown, e: unknown) => unknown; wire: { view: (s: unknown) => unknown }; stateVersion: number }
  assert.equal(def.key, PROMPT_PROJECTION_KEY)
  assert.equal(def.init(), null)
  const folded = def.apply(null, { type: PROMPT_RECORD_TYPE, data: promptRecordPayload(facts) })
  assert.deepEqual(folded, promptRecordPayload(facts))
  assert.equal(def.wire.view(folded), folded, 'the client sees the payload whole')
  assert.equal(def.stateVersion, 3, '#697: value shape gained sessionGoal — bumped so folds re-derive')
  // #697 (the wire-schema lesson): the zod object STRIPS unlisted keys. If sessionGoal is
  // ever missing from promptPayloadSchema, every record on disk stays right while the
  // client fold goes blind — the exact chip-silent bug the dev legs chased for a day.
  const cellProbe = def.stateSchema.safeParse({ ...promptRecordPayload({ ...facts,
    sessionGoal: { phase: 'active', revision: 4, objective: 'o', activation: 'armed' } }), })
  assert.equal(cellProbe.success, true, 'the schema accepts the goal cell')
  assert.deepEqual(cellProbe.data.sessionGoal, { phase: 'active', revision: 4, objective: 'o', activation: 'armed' }, 'and CARRIES it to the wire')
  // #218: REAL zod schemas — the duck-typed `{parse}` shapes passed the server fold but were an
  // unverified risk on the client wire validation; assert the schemas are actual zod objects.
  const def2 = promptProjectionDefinition() as { stateSchema: { safeParse: (v: unknown) => { success: boolean } }; wire: { viewSchema: { safeParse: (v: unknown) => { success: boolean } } } }
  const payload = promptRecordPayload(facts)
  assert.equal(def2.stateSchema.safeParse(payload).success, true, 'the state schema accepts a real payload')
  assert.equal(def2.stateSchema.safeParse(null).success, true, 'and a null state (init)')
  assert.equal(def2.wire.viewSchema.safeParse(payload).success, true, 'the wire schema accepts the view')
  assert.equal(def2.wire.viewSchema.safeParse({ v: 2, status: 'ready' }).success, false, 'and rejects a foreign shape — validation is real')
})

test('resolvePushWriter: the host-anchored recipe, and every failure degrades to null — never a throw', async () => {
  const specs: string[] = []
  const ok = await resolvePushWriter({
    anchor: '/host/bin/dsh',
    requireFn: () => ({ resolve: (spec) => {
      specs.push(spec)
      assert.ok((HOST_RECORD_PACKAGES as readonly string[]).includes(spec), `only known host-record providers are tried, got ${spec}`)
      return `/host/node_modules/${spec}/lib/index.js`
    } }),
    importFn: async () => ({ appendPluginRecord: (session, type, data) => { assert.equal(type, PROMPT_RECORD_TYPE); return 42 } }),
  })
  assert.ok(ok !== null, 'a resolving host yields a writer')
  assert.equal(ok!.append({ id: 's' }, promptRecordPayload(facts)), true)
  assert.equal(specs[0], '@deepseek-ai/dsh-session-store', 'split-generation provider is tried before the monolithic one')

  const logs: string[] = []
  const absent = await resolvePushWriter({
    anchor: '/host/bin/dsh',
    requireFn: () => ({ resolve: () => '/old/dsh-session.js' }),
    importFn: async () => ({}),
    log: (m) => { logs.push(m) },
  })
  assert.equal(absent, null, 'a pre-0.2.1 host has no export — null, and the log says why')
  assert.match(logs[0]!, /absent/)

  const threw = await resolvePushWriter({ anchor: '/x', requireFn: () => { throw new Error('cannot resolve') } })
  assert.equal(threw, null, 'a resolution failure is a fallback, not a crash')

  const badAppend = await resolvePushWriter({
    anchor: '/host/bin/dsh',
    requireFn: () => ({ resolve: () => '/host/dsh-session.js' }),
    importFn: async () => ({ appendPluginRecord: () => { throw new Error('Receiver must be an instance of class Session') } }),
  })
  assert.ok(badAppend !== null)
  assert.equal(badAppend!.append({}, promptRecordPayload(facts)), false, 'a rejected append reports false; the row write already landed and the confirm-pull covers the gap')
})

test('#768: split-kernel host — appendPluginRecord is in dsh-session-store, not the types-only dsh-session', async () => {
  const resolved: string[] = []
  const w = await resolvePushWriter({
    anchor: '/host/bin/dsh',
    requireFn: () => ({ resolve: (spec) => {
      resolved.push(spec)
      if (spec === '@deepseek-ai/dsh-session-store') return '/host/node_modules/@deepseek-ai/dsh-session-store/lib/index.js'
      if (spec === '@deepseek-ai/dsh-session') return '/host/node_modules/@deepseek-ai/dsh-session/lib/index.js'
      throw new Error(`unexpected ${spec}`)
    } }),
    importFn: async (file) => {
      if (file.includes('dsh-session-store')) return { appendPluginRecord: () => 7 }
      // The 0.3.0-rc.4 types-only package: module resolves, export is gone.
      return {}
    },
  })
  assert.ok(w !== null, 'the split host yields a writer instead of null')
  assert.equal(w!.append({}, promptRecordPayload(facts)), true)
  assert.deepEqual(resolved, ['@deepseek-ai/dsh-session-store'], 'the first provider wins before the old package is consulted')
})

test('#768: monolithic host — the session-store specifier is absent, dsh-session provides the writer', async () => {
  const w = await resolvePushWriter({
    anchor: '/host/bin/dsh',
    requireFn: () => ({ resolve: (spec) => {
      if (spec === '@deepseek-ai/dsh-session-store') throw new Error('MODULE_NOT_FOUND')
      if (spec === '@deepseek-ai/dsh-session') return '/host/node_modules/@deepseek-ai/dsh-session/lib/index.js'
      throw new Error(`unexpected ${spec}`)
    } }),
    importFn: async () => ({ appendPluginRecord: () => 3 }),
  })
  assert.ok(w !== null, 'the monolithic host still resolves through dsh-session')
  assert.equal(w!.append({}, promptRecordPayload(facts)), true)
})

test('#768: registerPromptProjection awaits the registration handle and reads through it', async () => {
  let settled = false
  let legacyCalls = 0
  const reader = await registerPromptProjection({
    register: () => Promise.resolve().then(() => {
      settled = true
      return { stateOf: (s: unknown) => `handle:${String((s as { id?: string }).id)}` }
    }),
    stateOf: () => { legacyCalls += 1; return 'legacy' },
  })
  assert.equal(settled, true, 'the reader is published only after the awaitable registration settles')
  assert.equal(reader?.stateOf({ id: 's1' }), 'handle:s1')
  assert.equal(legacyCalls, 0, 'the handle read is preferred; the deprecated two-arg service read is not used')
})

test('#768: registerPromptProjection keeps the legacy stateOf(session, key) fallback and null without a seat', async () => {
  const calls: unknown[] = []
  const legacy = await registerPromptProjection({
    register: () => undefined,
    stateOf: (session, key) => { calls.push([session, key]); return 'old-read' },
  })
  assert.equal(legacy?.stateOf({ id: 'old' }), 'old-read')
  assert.deepEqual(calls, [[{ id: 'old' }, PROMPT_PROJECTION_KEY]])
  assert.equal(await registerPromptProjection(undefined), null)
  assert.equal(await registerPromptProjection({ stateOf: () => 'no-register' }), null)
})

test('#218: the writer recipe covers the default-export arm and the append-failure log', async () => {
  // the default-export arm: some hosts re-export appendPluginRecord under mod.default
  const viaDefault = await resolvePushWriter({
    anchor: '/host/bin/dsh',
    requireFn: () => ({ resolve: () => '/host/dsh-session.js' }),
    importFn: async () => ({ default: { appendPluginRecord: () => 99 } }) as unknown as Record<string, unknown>,
  })
  assert.ok(viaDefault !== null, 'a default-exported appendPluginRecord is accepted')
  assert.equal(viaDefault!.append({}, promptRecordPayload(facts)), true)

  // the append-failure arm logs (seams.log) — the #61 discipline for a degraded push
  const logs: string[] = []
  const badAppend = await resolvePushWriter({
    anchor: '/host/bin/dsh',
    requireFn: () => ({ resolve: () => '/host/dsh-session.js' }),
    importFn: async () => ({ appendPluginRecord: () => { throw new Error('boom') } }),
    log: (m) => { logs.push(m) },
  })
  assert.ok(badAppend !== null)
  assert.equal(badAppend!.append({}, promptRecordPayload(facts)), false)
  assert.ok(logs.some((m) => /append failed/.test(m)), 'the append failure is logged, not swallowed')
})

test('#218: the anchor fallback and the no-seams production path both resolve or degrade', async () => {
  // anchor fallback: process.execPath when argv[1] is absent (some embedded hosts)
  const viaExecPath = await resolvePushWriter({
    anchor: undefined,
    requireFn: () => ({ resolve: () => '/host/dsh-session.js' }),
    importFn: async () => ({ appendPluginRecord: () => 1 }),
  })
  assert.ok(viaExecPath !== null, 'an undefined anchor falls back to the exec path seam')
  // absent-log: a caller that passes no log is not crashed on the failure arm
  const silent = await resolvePushWriter({ requireFn: () => { throw new Error('nope') } })
  assert.equal(silent, null, 'a resolution failure with no log seam degrades to null silently')
})

test('#225: the fold refuses a record whose payload is not an object, and a v-mismatched one', () => {
  assert.equal(foldPromptRecord(null, { type: PROMPT_RECORD_TYPE, data: 'string-payload' }), null, 'a non-object payload never folds')
  assert.equal(foldPromptRecord(null, { type: PROMPT_RECORD_TYPE, data: { v: 2, status: 'ready' } }), null, 'a foreign version is ignored — forward-compat discipline')
  const good = foldPromptRecord(null, { type: PROMPT_RECORD_TYPE, data: promptRecordPayload(facts) })
  assert.ok(good !== null)
  assert.equal(foldPromptRecord(good, { type: 'other/kind', data: {} }), good, 'unrelated events pass through untouched')
})

// ── #482: the dedup predicate — content decides, presentation metadata never does ──
import { offerRecordIsRedundant } from '../../src/prompt-push.ts'

const offer = (over: Partial<PromptPushPayload> = {}): PromptPushPayload => ({
  v: 1, status: 'ready', text: 'Investigate the stagingPrefix divergence and unify it.',
  turnSeq: 26159, error: '', intent: 'worker-step', goalRevision: null,
  autorun: 'disarmed', at: '2026-11-23T06:00:00.000Z', ...over,
})

test('#482: an identical unconsumed offer is a restatement — redundant, timeline stays a singleton', () => {
  assert.equal(offerRecordIsRedundant(offer(), offer({ turnSeq: 26161, at: '2026-11-23T07:30:00.000Z' })), true,
    'same content at a newer turn/at: exactly the dormant-revisit pile-up, suppressed')
})

test('#482: a genuinely different next step is never suppressed — content is the boundary', () => {
  assert.equal(offerRecordIsRedundant(offer(), offer({ text: 'Now fix the failing nightly report job.' })), false)
})

test('#482: state transitions ride — analyzing/ready/failed/off and consumption-shaped changes are information', () => {
  for (const over of [{ status: 'analyzing' as const }, { status: 'failed' as const, error: 'boom' }, { status: 'off' as const }, { autorun: 'armed' as const }, { intent: 'goal-edit' as const }, { goalRevision: 3 }]) {
    assert.equal(offerRecordIsRedundant(offer(), offer(over)), false, `${JSON.stringify(over)} changes meaning`)
  }
})

test('#482: nothing is ever redundant against no-record, and unknown shapes never justify a suppression', () => {
  assert.equal(offerRecordIsRedundant(null, offer()), false, 'the first record always rides (#218 birth holds)')
  assert.equal(offerRecordIsRedundant(undefined, offer()), false)
  assert.equal(offerRecordIsRedundant({ v: 2, status: 'ready' } as unknown as PromptPushPayload, offer()), false,
    'a projection state we cannot read is not evidence that this record is a duplicate')
})

// ─────────────── #643: the PATH-shim anchor (global npm installs) ───────────────

test('#643: the default anchor is REALPATHED before resolution (the /usr/local/bin/dsh shape)', async () => {
  // Production default: `process.argv[1] ?? process.execPath`, realpathed when no seam anchor is
  // injected. A PATH shim sits OUTSIDE the package tree, so the raw walk misses the host's nested
  // @deepseek-ai/dsh-session closure — the dev container's exact `Cannot find module` (issue #643),
  // while the maintainer's flat ~/node_modules/.bin shape coincidentally resolved. Prove the rule
  // end-to-end through the seam spy: what requireFn RECEIVES must be the realpath, not the raw argv.
  const os = await import('node:os')
  const path = await import('node:path')
  const fs = await import('node:fs')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '643-anchor-'))
  try {
    const pkgDir = path.join(root, 'lib', 'node_modules', '@deepseek-ai', 'dsh')
    fs.mkdirSync(path.join(pkgDir, 'lib'), { recursive: true })
    const binjs = path.join(pkgDir, 'lib', 'bin.js')
    fs.writeFileSync(binjs, '')
    const shim = path.join(root, 'bin', 'dsh')
    fs.mkdirSync(path.dirname(shim), { recursive: true })
    fs.symlinkSync(binjs, shim)
    const seen: string[] = []
    const w = await resolvePushWriter({
      requireFn: (a: string) => { seen.push(a); return () => { throw new Error('stop after capture') } },
    })
    void w
    // The default anchor is the TEST RUNNER's argv (not our shim) — so assert the FUNCTION of the
    // production line on the value it actually used: it must equal realpathSync of that raw path.
    assert.equal(seen.length, 1, 'requireFn got exactly one anchor')
    assert.equal(seen[0], fs.realpathSync(seen[0]), 'the anchor handed to require.resolve is a realpath (a shim would arrive dereferenced; a raw PATH-shim argv would not equal its own realpath)')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('#643: an injected seam anchor stays VERBATIM (tests own their witness)', async () => {
  const fake = '/tmp/643-explicit-anchor-shim'
  const seen: string[] = []
  const w = await resolvePushWriter({
    anchor: fake,
    requireFn: (a: string) => { seen.push(a); return () => { throw new Error('stop') } },
  })
  void w
  assert.deepEqual(seen, [fake], 'seam anchors are never rewritten — determinism over cleverness')
})

test('#643: the realpath line is IN the shipped resolution path (byte pin)', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../../src/prompt-push.ts', import.meta.url), 'utf8')
  assert.match(src, /anchor = seams\?\.realpathFn === undefined \? realpathSync\(rawAnchor\) : seams\.realpathFn\(rawAnchor\)/, 'the default anchor is realpathed before resolution (seam-overridable for tests)')
  assert.match(src, /if \(seams\?\.anchor === undefined\)/, 'only the DEFAULT gets dereferenced; seam anchors stay verbatim')
})

test('#643: a failing realpath keeps the RAW anchor (loud walk, never a silent skip)', async () => {
  const seen: string[] = []
  const w = await resolvePushWriter({
    realpathFn: () => { throw new Error('ENOENT shim vanished') },
    requireFn: (a: string) => { seen.push(a); return () => { throw new Error('stop') } },
  })
  void w
  assert.equal(seen.length, 1)
  assert.equal(seen[0], process.argv[1], 'the raw argv anchor survives — the resolution walk then fails LOUDLY into the pull floor, as before #643')
})
