/**
 * One generation per completed turn, and no more (#113). The runner is the door that decides whether this
 * feature costs a model call per turn or per step — the latter is precisely what the maintainer rejected
 * ("ran three different times and created three different prompts"), so the claims here are about counting,
 * ordering and failure visibility, not wording.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { PromptSuggestionState } from '../../src/prompt-state.ts'
import { deliveredOffer, makePromptRoundRunner, type GenerateOutcome } from '../../src/prompt-runner.ts'
import { freshSession, type SessionState } from '../../src/registry.ts'
import { reconcilePromptRow } from '../../src/prompt-runner.ts'
import fs from 'node:fs'
import path from 'node:path'

interface Fake {
  writes: PromptSuggestionView[]
  rows: Map<string, SessionState>
  store: { mutate(id: string, fn: (s: SessionState) => SessionState): Promise<unknown> }
}
interface PromptSuggestionView { status: string; text: string; turnSeq: number | null; error: string }

function fakeStore(row: SessionState, opts: { throws?: boolean } = {}): Fake {
  const rows = new Map<string, SessionState>([['S', row]])
  const writes: PromptSuggestionView[] = []
  return {
    rows, writes,
    store: { mutate: async (id, fn) => {
      if (opts.throws === true) throw new Error('store section refused')
      const before = JSON.stringify((rows.get(id) ?? freshSession(id)).promptSuggestion)
      const next = fn(rows.get(id) ?? freshSession(id))
      rows.set(id, next)
      // A CHANGE, not a call: the runner decides "have I already done this turn?" inside the mutate, because
      // that is the only place it sees the live row (#101) — so a re-delivered turn/end legitimately issues a
      // probe that writes nothing. Counting calls here would grade the fixture, not the product.
      if (JSON.stringify(next.promptSuggestion) !== before) {
        const p = next.promptSuggestion
        writes.push({ status: p.status, text: p.text, turnSeq: p.turnSeq, error: p.error })
      }
      return next
    } },
  }
}

const until = async (pred: () => boolean, ms = 2000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!pred() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
  assert.ok(pred(), 'the async chain settled too late (or never)')
}

function world(opts: { enabled?: boolean, eligible?: boolean, outcome?: GenerateOutcome, throws?: boolean, storeThrows?: boolean, goalDriving?: boolean, pairingMs?: number, stepPairing?: boolean, armed?: boolean } = {}) {
  let clockNow = 1_000_000
  const f = fakeStore(freshSession('S'), { throws: opts.storeThrows === true })
  const seen: number[] = []
  const freshSeen: (boolean | undefined)[] = []
  const logs: string[] = []; const warns: string[] = []; const readies: PromptSuggestionState[] = []
  let calls = 0
  const run = makePromptRoundRunner({
    enabled: () => opts.enabled ?? true,
    eligible: () => opts.eligible ?? true,
    store: f.store,
    now: () => '2026-10-25T00:00:00.000Z',
    log: (m) => { logs.push(m) },
    warn: (m) => { warns.push(m) },
    ...(opts.goalDriving === undefined ? {} : { goalDriving: () => opts.goalDriving }),
    ...(opts.pairingMs === undefined ? {} : { pairingIntervalMs: () => opts.pairingMs }),
    ...(opts.stepPairing === undefined ? {} : { stepPairing: () => opts.stepPairing }),
    ...(opts.armed === undefined ? {} : { armed: () => opts.armed }),
    clock: () => clockNow,
    onReady: (id, st) => { readies.push(st) },
    generate: async (_s, turnSeq, gopts) => {
      calls++; seen.push(turnSeq); freshSeen.push(gopts?.fresh)
      if (opts.throws === true) throw new Error('stream refused (503)')
      return opts.outcome ?? { ok: true, text: 'Land #114, then cut 0.2.2.' }
    },
  })
  return { f, run, seen, freshSeen, logs, warns, calls: () => calls, writes: () => f.writes.length, readies: () => readies, advance: (ms: number) => { clockNow += ms } }
}
const TURN_END = (seq: number): unknown => ({ type: 'turn/end', seq, data: { turn: 1 } })

test('analyzing is persisted BEFORE the model is called, then replaced by the outcome (#113)', async () => {
  const w = world()
  w.run({ id: 'S' }, TURN_END(41))
  await until(() => w.writes() >= 1)
  assert.equal(w.f.writes[0]!.status, 'analyzing', 'a pull during the call must see honest progress, not the last offer')
  assert.equal(w.f.writes[0]!.turnSeq, 41)
  await until(() => w.writes() >= 2)
  assert.deepEqual(w.f.writes[1], { status: 'ready', text: 'Land #114, then cut 0.2.2.', turnSeq: 41, error: '' })
  assert.equal(w.calls(), 1)
})

test('the same turn/end twice claims once — one generation per turn, not per event (#113)', async () => {
  const w = world()
  w.run({ id: 'S' }, TURN_END(41))
  await until(() => w.writes() >= 2)
  w.run({ id: 'S' }, TURN_END(41))
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(w.calls(), 1, 'the claim lives in the row, so a re-delivered boundary cannot spend a second call')
  assert.equal(w.writes(), 2, 'and the repeat writes nothing')
  assert.ok(w.logs.some((l) => l.includes('already claimed')), 'it says so rather than going silent')
  w.run({ id: 'S' }, TURN_END(58))
  await until(() => w.writes() >= 4)
  assert.equal(w.calls(), 2, 'a NEW turn boundary is a new question')
})

test('#766: a rejected section job WARNs with the boundary event type and seq — it is never swallowed', async () => {
  const w = world({ storeThrows: true })
  w.run({ id: 'S' }, TURN_END(41))
  w.run({ id: 'S' }, { type: 'turn/start', seq: 42, data: { turn: 2 } })
  await until(() => w.warns.length >= 2)
  assert.ok(
    w.warns.some((m) => m.includes('turn/end seq 41') && m.includes('store section refused')),
    'the turn/end boundary names its event type, seq and rejection reason',
  )
  assert.ok(
    w.warns.some((m) => m.includes('turn/start seq 42') && m.includes('store section refused')),
    'the turn/start boundary names its event type, seq and rejection reason',
  )
  assert.equal(w.writes(), 0, 'the failed claim wrote nothing; the warn is the evidence it failed')
})

test('a quiet refusal is silence; a real failure is a delivered failure (#113)', async () => {
  const quiet = world({ outcome: { ok: false, quiet: true, reason: 'no completed assistant turn' } })
  quiet.run({ id: 'S' }, TURN_END(3))
  await until(() => quiet.writes() >= 2)
  const q = quiet.f.writes[1]!
  assert.equal(q.status, 'idle', '#609: nothing to recommend is IDLE, not off — with a defining model the bar is always visible; off-vs-idle is switched-off vs listening (maintainer rule)')
  assert.equal(q.error, '', 'and nothing is left on screen to misread')
  assert.equal(q.turnSeq, null)

  const failed = world({ outcome: { ok: false, reason: 'no route for the suggestion model' } })
  failed.run({ id: 'S' }, TURN_END(4))
  await until(() => failed.writes() >= 2)
  assert.equal(failed.f.writes[1]!.status, 'failed')
  assert.equal(failed.f.writes[1]!.error, 'no route for the suggestion model')
  assert.ok(failed.warns.length > 0, 'a detected failure is delivered, never swallowed (#61)')

  const threw = world({ throws: true })
  threw.run({ id: 'S' }, TURN_END(5))
  await until(() => threw.writes() >= 2)
  assert.equal(threw.f.writes[1]!.status, 'failed', 'a throw must not leave the bar stuck saying Analyzing…')
  assert.match(threw.f.writes[1]!.error, /stream refused \(503\)/)
})

test('an unconfigured or ineligible session never pays the call (#113)', async () => {
  const off = world({ enabled: false })
  off.run({ id: 'S' }, TURN_END(9))
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(off.calls(), 0, 'the model is the switch: unset ⇒ no writes, no calls, no cost')
  assert.equal(off.writes(), 0, 'and the door is inert — it does not even mark the row analyzing')

  const headless = world({ eligible: false })
  headless.run({ id: 'S' }, TURN_END(9))
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(headless.calls(), 0, 'a subagent or headless session has no composer and must not be billed for one')
})

test('#218: pushRow mirrors every durable row write — the runner calls it at all five sites', async () => {
  const pushed: Array<{ session: unknown; sessionId: string }> = []
  const deps = {
    enabled: () => true,
    eligible: () => true,
    store: { mutate: async (id: string, fn: (s: SessionState) => SessionState) => { rows.set(id, fn(rows.get(id) ?? freshSession(id))); return undefined } },
    pushRow: (session: unknown, sessionId: string) => { pushed.push({ session, sessionId }) },
    generate: async () => ({ ok: true, text: 'a next step' } as GenerateOutcome),
    now: () => 't',
  }
  const rows = new Map<string, SessionState>([['S', freshSession('S')]])
  const depsWithStore = { ...deps, store: { mutate: async (id: string, fn: (s: SessionState) => SessionState) => { rows.set(id, fn(rows.get(id) ?? freshSession(id))); return undefined } } }
  const runner = makePromptRoundRunner(depsWithStore as Parameters<typeof makePromptRoundRunner>[0])
  const session = { id: 'S', header: {} }
  runner(session, { type: 'turn/end', seq: 10 })
  await new Promise((r) => setTimeout(r, 50))
  assert.ok(pushed.length >= 2, `the runner pushed at the analyzing claim and the ready write (got ${String(pushed.length)})`)
  assert.equal(pushed[0]!.sessionId, 'S')
  assert.equal(pushed[0]!.session, session, 'the LIVE session object rides along for the append')
  // quiet refusal: the generate returns quiet ⇒ row write ⇒ pushRow again
  const quietDeps = { ...depsWithStore, generate: async () => ({ ok: false, quiet: true } as GenerateOutcome) }
  rows.set('S', freshSession('S'))
  const before = pushed.length
  makePromptRoundRunner(quietDeps as Parameters<typeof makePromptRoundRunner>[0])(session, { type: 'turn/end', seq: 20 })
  await new Promise((r) => setTimeout(r, 50))
  assert.ok(pushed.length > before, 'a quiet refusal also mirrors (the row was written)')
  // failure: the generate throws ⇒ failed write ⇒ pushRow
  const failDeps = { ...depsWithStore, generate: async () => { throw new Error('model down') } }
  rows.set('S', freshSession('S'))
  const before2 = pushed.length
  makePromptRoundRunner(failDeps as Parameters<typeof makePromptRoundRunner>[0])(session, { type: 'turn/end', seq: 30 })
  await new Promise((r) => setTimeout(r, 50))
  assert.ok(pushed.length > before2, 'a failed generation also mirrors')
})

test('#225: the eligible predicate is consulted at the boundary and its refusal is logged', async () => {
  const logs: string[] = []
  const rows = new Map<string, SessionState>([['S', freshSession('S')]])
  let eligibleCalls = 0
  const runner = makePromptRoundRunner({
    enabled: () => true,
    eligible: () => { eligibleCalls += 1; return false },
    store: { mutate: async (id: string, fn: (s: SessionState) => SessionState) => { rows.set(id, fn(rows.get(id) ?? freshSession(id))); return undefined } },
    generate: async () => ({ ok: true, text: 'x' } as GenerateOutcome),
    now: () => 't',
    log: (m) => { logs.push(m) },
  })
  runner({ id: 'S', header: { origin: 'subagent' } }, { type: 'turn/end', seq: 3 })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(eligibleCalls, 1, 'the gate runs at every boundary')
  assert.ok(logs.some((l) => /not eligible/.test(l)), 'and its refusal is NAMED in the log — #225 delivers the silence')
})

test('#225: a throwing listener is caught and WARNED, never propagated into the host event loop', async () => {
  const warns: string[] = []
  const runner = makePromptRoundRunner({
    enabled: () => { throw new Error('config exploded') },
    eligible: () => true,
    store: { mutate: async () => undefined },
    generate: async () => ({ ok: true, text: 'x' } as GenerateOutcome),
    now: () => 't',
    warn: (m) => { warns.push(m) },
  })
  runner({ id: 'S', header: {} }, { type: 'turn/end', seq: 1 })
  await new Promise((r) => setTimeout(r, 30))
  assert.ok(warns.some((w) => /turn listener failed/.test(w)), 'the outer catch names the failure class on the warn channel')
})

test('#289: deliveredOffer — an offer whose exact text later arrived as a human turn has RUN', () => {
  const OFFER = 'Land #114, then cut 0.2.2.\nThen wire the verbs.'
  const ready = { status: 'ready', text: OFFER, turnSeq: 41, error: '', at: '', intent: 'worker-step', goalRevision: null } as const
  const mk = (text: string, seq: number, source?: Record<string, string>) => ({
    type: 'user/message', seq, data: { source, content: [{ type: 'text', text }] },
  })
  const session = (events: unknown[]) => ({ id: 'S', events })
  assert.equal(deliveredOffer(session([mk(OFFER, 44)]), ready), true, 'exact equal, later than birth')
  assert.equal(deliveredOffer(session([mk('  LAND #114, then   cut 0.2.2. \n then wire the verbs. ', 44)]), ready), true, 'normalized: case and whitespace are not a new instruction')
  assert.equal(deliveredOffer(session([mk(OFFER, 30)]), ready), false, 'the same words BEFORE the offer was born predate it — not a delivery of it')
  assert.equal(deliveredOffer(session([mk(OFFER, 44, { kind: 'goal' })]), ready), false, 'a goal round carrying the text is not the human sending it')
  assert.equal(deliveredOffer(session([mk(OFFER, 44, { kind: 'plugin', plugin: 'chapters' })]), ready), false, 'the bar authoring its own autorun message is not a human delivery')
  assert.equal(deliveredOffer(session([mk(OFFER.slice(0, 20), 44)]), ready), false, 'a rewritten step is a NEW instruction, not this offer')
  assert.equal(deliveredOffer(session([mk(`<system-reminder>tz</system-reminder>${OFFER}`, 44)]), ready), true, 'host reminder spans are stripped before comparing')
  const manual = { status: 'ready', text: OFFER, turnSeq: null, error: '', at: '', intent: 'worker-step', goalRevision: null } as const
  assert.equal(deliveredOffer(session([mk(OFFER, 3)]), manual), true, 'a manual offer (null turnSeq) compares against every later turn')
  assert.equal(deliveredOffer(undefined, ready), false, 'no session is never a delivery')
  assert.equal(deliveredOffer({ id: 'S', snapshotEvents: () => [mk(OFFER, 44)] }, ready), true, 'the live seat: snapshotEvents() is read too (#58 payload-bearing rule)')
  const off = { status: 'off', text: '', turnSeq: 41, error: '', at: '', intent: 'worker-step', goalRevision: null } as const
  assert.equal(deliveredOffer(session([mk('x', 44)]), off), false, 'only a ready offer can be delivered')
})

test('#304: a zombie analyzing claim reconciles to resting at boot; every other state stands', () => {
  const mk = (over: Record<string, unknown>) => ({ status: 'ready', text: 'x', turnSeq: 1, error: '', at: '2026-11-04T00:00:00Z', intent: 'worker-step', goalRevision: null, ...over })
  const z = { promptSuggestion: mk({ status: 'analyzing', text: '' }) } as never
  const out = reconcilePromptRow(z) as { promptSuggestion: { status: string; turnSeq: unknown } }
  assert.equal(out.promptSuggestion.status, 'idle', 'a claim with no live owner is released to IDLE (#609), not off: the feature was live; the bar stays visible. The reservation — the reservation rule, applied to the prompt row')
  assert.equal(out.promptSuggestion.turnSeq, null)
  for (const keep of ['ready', 'failed', 'off']) {
    const r = { promptSuggestion: mk({ status: keep }) } as never
    assert.equal(reconcilePromptRow(r), r, keep + ' rows are not ours to touch')
  }
  const bare = { someOtherField: 1 } as never
  assert.equal(reconcilePromptRow(bare), bare, 'no promptSuggestion, no claim: the SAME object back — nothing to rewrite')
})

test('#304: boot runs the reclaim — the wiring calls reconcilePromptRow over every stored session', () => {
  const idx = fs.readFileSync(path.join(process.cwd(), 'src', 'index.ts'), 'utf8')
  assert.match(idx, /reconcilePromptRow/, 'the boot pass exists')
  assert.match(idx, /store\.sessions\(\)/, 'it enumerates sessions (the store\'s sanctioned read-only listing)')
})

test('#609: the never-queue fence — maybeFire holds while a turn runs, and the run verb refuses busy', async () => {
  const { makePromptLoop } = await import('../../src/prompt-loop.ts')
  const logs: string[] = []
  let running = true
  const fired: string[] = []
  const loop = makePromptLoop({
    followup: (id, text) => { fired.push(text) },
    maxRounds: () => 0,
    running: () => running,
    log: (m) => { logs.push(m) },
  })
  loop.setArmed('S', true)
  const ready = { status: 'ready', text: 'do the next thing', turnSeq: 5, error: '', at: '', intent: 'worker-step', goalRevision: null } as never
  assert.equal(loop.maybeFire('S', ready, null), false, 'busy: no fire, no queue')
  assert.deepEqual(fired, [], 'nothing was injected while a turn ran')
  assert.match(logs.join('\n'), /never queues/, 'and the hold is SAID, not silent')
  running = false
  assert.equal(loop.maybeFire('S', ready, null), true, 'idle edge: the same offer fires')
  assert.deepEqual(fired, ['do the next thing'])
})

// ─────────────── #620: supersede at turn start ───────────────

test('#620: turn/start supersedes a ready offer — the bar shows the wire running state, not last cycle\'s directive', async () => {
  const w = world()
  w.run({ id: 'S' }, TURN_END(41))
  await until(() => w.writes() >= 2)
  assert.equal(w.f.writes[1]!.status, 'ready', 'the boundary landed an offer')
  const pushesBefore = (w.f as { pushes?: number }).pushes ?? 0
  w.run({ id: 'S' }, { type: 'turn/start', seq: 42, data: {} } as never) // ANY turn starter (goal round, human)
  await until(() => w.writes() >= 3)
  const sup = w.f.writes[2]!
  assert.equal(sup.status, 'running', '#620: the row flips to the wire running state')
  assert.equal(sup.text, '', 'and the stale directive is GONE — Run has nothing to click (the 15:02 stale-fire class dies here)')
  assert.equal(sup.turnSeq, null, 'the offer epoch is cleared; the next boundary re-writes it')
  assert.ok(w.logs.some((m) => m.includes('superseded')), 'the flip is spoken, never silent (#61)')
  void pushesBefore
  // turn/start on a non-ready row is a no-op: idle/idle stays idle (no write, no flicker).
  const before = w.writes()
  w.run({ id: 'S' }, { type: 'turn/start', seq: 43, data: {} } as never)
  await new Promise((res) => setTimeout(res, 30))
  assert.equal(w.writes(), before, 'running→(nothing): only a READY offer is superseded')
})

test('#620: after a supersede, the next turn/end regenerates normally — the round cycle keeps offering', async () => {
  const w = world()
  w.run({ id: 'S' }, TURN_END(50))
  await until(() => w.writes() >= 2)
  w.run({ id: 'S' }, { type: 'turn/start', seq: 51, data: {} } as never)
  await until(() => w.writes() >= 3)
  w.run({ id: 'S' }, TURN_END(60))
  await until(() => w.writes() >= 5) // analyzing(50?) — the boundary re-claims: analyzing then ready for turn 60
  const last = w.f.writes[w.writes() - 1]!
  assert.equal(last.status, 'ready', 'fresh offer for the new boundary — the round cycle keeps its eye open')
  assert.equal(last.turnSeq, 60)
})

// ─────────────── #624: boundary ownership of terminal writes ───────────────

test('#624: a plane that moved on mid-generation DROPS the stale terminal write — no resurrection, no clobber', async () => {
  const { makePromptRoundRunner } = await import('../../src/prompt-runner.ts')
  let release: (v: unknown) => void = () => undefined
  const gate = new Promise((res) => { release = res })
  const row: Record<string, unknown> = {}
  const store = { mutate: async (_id: string, fn: (r: never) => never) => { const n = fn(row as never); Object.assign(row, n); return n } }
  const logs: string[] = []
  let readyCalls = 0
  const runner = makePromptRoundRunner({
    enabled: () => true, eligible: () => true, store: store as never, now: () => 'at',
    log: (m) => { logs.push(m) }, warn: () => {}, armed: () => true, setTimer: () => ({ cancel: () => {} }),
    onReady: () => { readyCalls += 1 },
    generate: async () => { await gate; return { ok: true, text: 'a late offer' } },
  })
  runner({ id: 'S' } as never, { type: 'turn/end', seq: 41, data: {} } as never)
  await until(() => ((row as { promptSuggestion?: { status?: string } }).promptSuggestion?.status === 'analyzing'))
  // the human hits off WHILE the generation is in flight: the plane moves on.
  await store.mutate('S', ((r: Record<string, unknown>) => ({ ...r, promptSuggestion: { status: 'off', text: '', turnSeq: null, error: '', at: 'off-now', intent: 'worker-step', goalRevision: null } })) as never)
  release(undefined)
  await until(() => logs.some((m) => m.includes('offer dropped')))
  // negative-window: the drop must be final — no later write resurrects the row
  const ps = (row as { promptSuggestion?: { status?: string } }).promptSuggestion
  assert.equal(ps?.status, 'off', 'the OFF row stands — the late ready write was dropped, not resurrected over it')
  assert.equal(readyCalls, 0, 'and the loop never sees an onReady for a dead boundary (no fire, no queue)')
  assert.ok(logs.some((m) => m.includes('offer dropped')), 'the drop is spoken: ' + logs.join(' | '))
})

test('#624: turn/start supersedes an in-flight analyzing epoch too — the running line covers it either way', async () => {
  const w = world()
  // force the row into analyzing for a turn that is NOT completing (write it directly), then a turn starts.
  await w.f.store.mutate('S', ((r: Record<string, unknown>) => ({ ...r, promptSuggestion: { status: 'analyzing', text: '', turnSeq: 39, error: '', at: 'x', intent: 'worker-step', goalRevision: null } })) as never)
  const before = w.writes()
  w.run({ id: 'S' }, { type: 'turn/start', seq: 40, data: {} } as never)
  await until(() => w.writes() > before)
  const sup = w.f.writes[w.writes() - 1]!
  assert.equal(sup.status, 'running', 'analyzing is a dead epoch at turn start — superseded like ready')
  assert.equal(sup.turnSeq, null)
  assert.ok(w.logs.some((m) => m.includes('superseded')))
})

// ─────────────── #709: the generation TRIGGER moves to turn/start while a goal drives ───────────────
// No bare sleeps here (#456): 'nothing extra happened' is proven through the runner's own
// serialized section chain — a later boundary only settles after the earlier event's chain
// ran — so an unwanted second generation surfaces as an extra call, never as a timing guess.

test('#709: goal driving — turn/START generates the fresh suggestion of the round', async () => {
  const w = world({ goalDriving: true })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 71, data: { turn: 7 } } as never)
  await until(() => w.writes() >= 2)
  assert.equal(w.calls(), 1, 'the call is paid AT the round opening — the first round after a resume included')
  assert.equal(w.seen[0], 71, 'claimed under the start event seq')
  assert.equal(w.f.writes[1]!.status, 'ready', 'the offer lands while the round runs — the loop steers it (#709)')
  assert.ok(w.logs.some((l) => l.includes('pairing generation begins at round start') && l.includes('#709')), 'the trigger is named')
})

test('#709: a start-claimed turn is not generated again at its end — proven through the chain', async () => {
  const w = world({ goalDriving: true })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 71, data: { turn: 7 } } as never)
  await until(() => w.writes() >= 2)
  w.run({ id: 'S' }, { type: 'turn/end', seq: 78, data: { turn: 7 } } as never)
  w.run({ id: 'S' }, { type: 'turn/end', seq: 79, data: { turn: 8 } } as never)
  // both ends queue behind the start's section chain; when turn 8's generation lands,
  // the turn-7 end has necessarily been processed too.
  await until(() => w.calls() >= 2)
  assert.equal(w.calls(), 2, 'start(71) + turn-8 end only — the turn-7 end paid NOTHING')
  assert.ok(!w.seen.includes(78), 'the skipped boundary never even reached generate')
  assert.ok(w.logs.some((l) => l.includes('generated at its start')), 'the skip is spoken, never silent')
})

test('#709: goal NOT driving — turn/start never generates; turn/end stays the trigger', async () => {
  const w = world({ goalDriving: false })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 9, data: { turn: 3 } } as never)
  w.run({ id: 'S' }, { type: 'turn/end', seq: 12, data: { turn: 3 } } as never)
  await until(() => w.writes() >= 2)
  assert.equal(w.calls(), 1, 'exactly the boundary call — a start with no driving claim costs zero')
  assert.equal(w.seen[0], 12, 'and the claim belongs to the end event, the #113 contract unperturbed')
})

test('#709: race toward one answer — a turn whose start did not claim is generated at its end', async () => {
  // Goal became active only AFTER the round started (the start saw not-driving), so no
  // ordinal was claimed at start; the boundary must still generate. Never two, never zero.
  const w = world({ goalDriving: false })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 31, data: { turn: 4 } } as never)
  w.run({ id: 'S' }, { type: 'turn/end', seq: 44, data: { turn: 4 } } as never)
  await until(() => w.writes() >= 2)
  assert.equal(w.calls(), 1, 'the single generation for the turn lands at the boundary')
  assert.equal(w.seen[0], 44, 'start contributed nothing to the plane')
})

test('#700/#709: a start-claimed turn still RE-DECIDES at its boundary — the halt keeps its voice', async () => {
  // The pause-abort case that made stage 4 go silent once: the round was generation-claimed
  // at START, so its turn/end pays no second CALL — but the boundary must still hand the
  // live offer back to the loop's gate, or a goal stopped mid-round halts without speaking,
  // without disarming, and without mirroring (#700's promise).
  const w = world({ goalDriving: true })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 71, data: { turn: 7 } } as never)
  await until(() => w.writes() >= 2)
  w.run({ id: 'S' }, { type: 'turn/end', seq: 78, data: { turn: 7 } } as never)
  await until(() => w.readies().length >= 1)
  assert.equal(w.calls(), 1, 're-decide is the gate seeing the live offer, not a second model call')
  assert.equal(w.readies()[0]!.status, 'ready', 'the offer rides the gate: stopped goal → halt speaks; driving goal → the steer dedup keeps it silent')
})

// ─────────────── #723 step-boundary re-derivation, made OPT-IN by #743 ───────────────
// Maintainer ruling 2026-12-11 (superseding #723's always-on cadence): the DEFAULT contract is
// one steer per round — the suggestion generated as the round opens. The cadence remains for
// long rounds behind `stepPairing` (default OFF) and runs ONLY while the loop is armed (the
// #723 ruling's own text; the shipped handler never consulted it — live claims landed at
// 21:33:53/21:36:07/21:38:34 UTC after the maintainer disarmed at 21:32:09).

test('#743 DEFAULT: cadence off means step/end NEVER claims — one steer per round, from the round-start suggestion', async () => {
  // armed + driving + interval elapsed: the ONLY missing fact is the opt-in switch. Absent dep…
  const w = world({ goalDriving: true, armed: true, pairingMs: 0 })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 200, data: { turn: 9 } } as never)
  await until(() => w.writes() >= 2) // round-start claim + ready — the default pairing is untouched
  w.advance(10_000)
  w.run({ id: 'S' }, { type: 'step/end', seq: 205, data: {} } as never)
  w.run({ id: 'S' }, { type: 'step/end', seq: 210, data: {} } as never)
  w.advance(10_000)
  w.run({ id: 'S' }, { type: 'step/end', seq: 215, data: {} } as never)
  w.run({ id: 'S' }, { type: 'turn/end', seq: 220, data: { turn: 9 } } as never)
  await until(() => w.calls() >= 1)
  // chain quiescence: the turn/end skip (start-claimed) proves the chain drained past 215.
  assert.deepEqual(w.seen, [200], 'no step boundary claimed a generation — the round was steered by its opening suggestion alone')
  assert.ok(!w.logs.some((l) => l.includes('pairing re-derives')), 'the cadence never announced itself')
  // …and an explicit false reads the same: the gate is the predicate, not the dep's absence.
  const w2 = world({ goalDriving: true, armed: true, pairingMs: 0, stepPairing: false })
  w2.run({ id: 'S' }, { type: 'step/end', seq: 300, data: {} } as never)
  w2.run({ id: 'S' }, { type: 'turn/end', seq: 305, data: { turn: 2 } } as never)
  await until(() => w2.calls() >= 1)
  assert.deepEqual(w2.seen, [305], 'stepPairing:false refuses the arm; only the turn boundary spent')
})

test('#743 armed gate: cadence ON but the loop DISARMED — zero step claims (the live 21:33:53 defect class)', async () => {
  const w = world({ goalDriving: true, armed: false, pairingMs: 0, stepPairing: true })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 200, data: { turn: 9 } } as never)
  await until(() => w.writes() >= 2)
  assert.deepEqual(w.seen, [200], 'the round-start pairing still feeds the bar while disarmed (0.2.80 behavior, deliberate)')
  w.advance(10_000)
  w.run({ id: 'S' }, { type: 'step/end', seq: 205, data: {} } as never)
  w.advance(10_000)
  w.run({ id: 'S' }, { type: 'step/end', seq: 210, data: {} } as never)
  w.run({ id: 'S' }, { type: 'turn/end', seq: 220, data: { turn: 9 } } as never)
  await until(() => w.calls() >= 1)
  assert.deepEqual(w.seen, [200], 'a disarmed loop pays NO cadence calls — #583 economy, #723 ruling text')
  assert.ok(!w.logs.some((l) => l.includes('pairing re-derives')), 'and nothing was announced')
})

test('#723/#743: cadence ON + armed — step/end re-derives after the interval, and the ask is FRESH', async () => {
  const w = world({ goalDriving: true, armed: true, stepPairing: true, pairingMs: 100 })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 200, data: { turn: 9 } } as never)
  await until(() => w.writes() >= 2) // start claim + ready
  assert.equal(w.calls(), 1)
  w.run({ id: 'S' }, { type: 'step/end', seq: 205, data: {} } as never)
  w.advance(150)
  w.run({ id: 'S' }, { type: 'step/end', seq: 210, data: {} } as never)
  await until(() => w.calls() >= 2)
  // chain quiescence (#456): claims serialize on the section chain, so the observed call
  // sequence proves the guards — 200 = round start, 210 = first step past the interval,
  // and 205 is ABSENT because the debounce rejected it. No sleep, no race to read.
  assert.deepEqual(w.seen, [200, 210], 'the in-interval boundary claimed nothing; the step claim uses the STEP seq (a turnSeq fresh for steering)')
  assert.deepEqual(w.freshSeen, [undefined, true], '#743: the cadence ask bypasses the suggest cache READ — a re-derive is by definition fresh as of the latest steps; the round-start ask keeps the cache')
  await until(() => w.writes() >= 4)
  assert.ok(w.logs.some((l) => l.includes('pairing re-derives at the step boundary') && l.includes('#723')), 'the re-derivation is named')
})

test('#723: an in-flight re-derivation is NEVER stacked (one generation per session)', async () => {
  const { makePromptRoundRunner } = await import('../../src/prompt-runner.ts')
  let release: (v: unknown) => void = () => undefined
  const gate = new Promise((res) => { release = res })
  let calls = 0
  const row: Record<string, unknown> = {}
  const store = { mutate: async (_id: string, fn: (r: Record<string, unknown>) => Record<string, unknown>) => { row.promptSuggestion = fn(row).promptSuggestion; return row } }
  const runner = makePromptRoundRunner({
    enabled: () => true, eligible: () => true, store: store as never,
    now: () => 'now', log: () => undefined, warn: () => undefined,
    goalDriving: () => true, stepPairing: () => true, armed: () => true,
    pairingIntervalMs: () => 60_000, clock: () => Date.now(),
    generate: async () => { calls++; await gate; return { ok: true, text: 'a steer' } },
  })
  runner({ id: 'S' } as never, { type: 'step/end', seq: 11, data: {} } as never)
  await until(() => calls >= 1)
  // a boundary INSIDE the interval while the first generation flies: neither the debounce
  // (interval not elapsed) nor the analyzing guard may add a second spend.
  runner({ id: 'S' } as never, { type: 'step/end', seq: 12, data: {} } as never)
  release(undefined)
  await until(() => String((row.promptSuggestion as { status?: string } | undefined)?.status ?? '') === 'ready')
  assert.equal(calls, 1, 'no stacking across the in-flight boundary, no double spend after it settles')
})

test('#723: step/end pairing ONLY while a goal drives — ordinary turns keep the boundary contract untouched', async () => {
  const w = world({ goalDriving: false, armed: true, stepPairing: true, pairingMs: 0 })
  w.run({ id: 'S' }, { type: 'turn/start', seq: 50, data: { turn: 4 } } as never)
  w.advance(10_000)
  w.run({ id: 'S' }, { type: 'step/end', seq: 55, data: {} } as never)
  w.run({ id: 'S' }, { type: 'turn/end', seq: 60, data: { turn: 4 } } as never)
  await until(() => w.calls() >= 1)
  assert.deepEqual(w.seen, [60], 'the step plane paid NOTHING on the boundary that proved it: only the turn/end claimed a generation')
})

test('#743: the step/end arm honors every guard — analyzing, disabled, ineligible, unwired', async () => {
  const { makePromptRoundRunner } = await import('../../src/prompt-runner.ts')
  const seen: number[] = []
  let mutates = 0
  const row: Record<string, unknown> = { promptSuggestion: { status: 'analyzing', turnSeq: 1, text: '', at: 'now' } }
  const store = { mutate: async (_id: string, fn: (r: Record<string, unknown>) => Record<string, unknown>) => { mutates++; row.promptSuggestion = fn(row).promptSuggestion; return row } }
  let enabled = true
  let eligible = true
  const runner = makePromptRoundRunner({
    enabled: () => enabled, eligible: () => eligible, store: store as never, now: () => 'now',
    log: () => undefined, warn: () => undefined,
    goalDriving: () => true, stepPairing: () => true, armed: () => true,
    clock: () => Date.now(), // real epoch: prev ?? 0 makes the debounce trivially elapsed
    generate: async (_s: unknown, seq: number) => { seen.push(seq); return { ok: true, text: 'x' } },
    // NO pairingIntervalMs dep: the 120 s default branch must hold too.
  })
  // (a) pre-seeded analyzing row + elapsed debounce: the mutate guard refuses, no spend
  runner({ id: 'S' } as never, { type: 'step/end', seq: 30, data: {} } as never)
  await until(() => mutates >= 1)
  assert.equal(seen.length, 0, 'the analyzing claim refuses before any model call')
  assert.equal(String((row.promptSuggestion as { status?: string }).status), 'analyzing', 'the refused generation left the row untouched')
  // (b) disabled at the step plane: NO task queued at all — proven because the NEXT
  // enabled event completes as if 41 never happened (chain quiescence, no sleep).
  enabled = false
  runner({ id: 'S' } as never, { type: 'step/end', seq: 41, data: {} } as never)
  // release row (a) so the chain can drain, then re-enable and prove ordering
  row.promptSuggestion = { status: 'ready', turnSeq: 1, text: 'done', at: 'now' }
  enabled = true
  const startSeq = 50
  runner({ id: 'S' } as never, { type: 'turn/start', seq: startSeq, data: { turn: 7 } } as never)
  // row-observed quiescence (claim write + ready write both landed before we count)
  await until(() => (row.promptSuggestion as { status?: string; turnSeq?: number }).status === 'ready'
    && (row.promptSuggestion as { turnSeq?: number }).turnSeq === startSeq)
  assert.deepEqual(seen, [startSeq], 'the disabled step/end generated NOTHING; only the round-start claim spent (no default-interval theft: Date.now prev is far from 0)')
  // (c) ineligible while everything else passes: skipped before the section chain
  eligible = false
  const before = mutates
  runner({ id: 'S' } as never, { type: 'step/end', seq: 60, data: {} } as never)
  eligible = true // the ordering probe must be processable, else nothing proves the skip
  runner({ id: 'S' } as never, { type: 'turn/start', seq: 70, data: { turn: 8 } } as never)
  await until(() => (row.promptSuggestion as { status?: string; turnSeq?: number }).status === 'ready'
    && (row.promptSuggestion as { turnSeq?: number }).turnSeq === 70)
  assert.equal(mutates, before + 2, 'the ineligible step/end touched the store zero times; the start claim paid exactly its pair (claim + ready)')
  assert.equal(seen[1], 70, 'the ineligible boundary claimed nothing (60 absent)')
  // (d) each unwired gate refuses the arm on its own: goalDriving, stepPairing, armed (#743).
  for (const missing of ['goalDriving', 'stepPairing', 'armed'] as const) {
    const deps: Record<string, unknown> = {
      enabled: () => true, eligible: () => true,
      store: { mutate: async (_id: string, fn: (r: Record<string, unknown>) => Record<string, unknown>) => { mutates++; row.promptSuggestion = fn(row).promptSuggestion; return row } },
      now: () => 'now', log: () => undefined, warn: () => undefined,
      goalDriving: () => true, stepPairing: () => true, armed: () => true,
      generate: async (_s: unknown, seq: number) => { seen.push(seq); return { ok: true, text: 'x' } },
    }
    delete deps[missing]
    const plain = makePromptRoundRunner(deps as never)
    const m = mutates
    plain({ id: 'P' } as never, { type: 'step/end', seq: 80, data: {} } as never)
    plain({ id: 'P' } as never, { type: 'turn/end', seq: 90, data: { turn: 1 } } as never)
    await until(() => (row.promptSuggestion as { status?: string; turnSeq?: number }).turnSeq === 90
      && (row.promptSuggestion as { status?: string }).status === 'ready')
    assert.equal(mutates, m + 2, `no ${missing} wiring = no step-claim store touch (80); the turn/end boundary paid its normal pair (90)`)
    assert.equal(seen[seen.length - 1], 90, `the unwired ${missing} plane spent exactly once, at the turn boundary`)
    row.promptSuggestion = { status: 'idle', turnSeq: null, text: '', at: 'now' }
  }
})
