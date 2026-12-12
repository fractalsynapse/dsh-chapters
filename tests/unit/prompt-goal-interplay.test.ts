import { readFileSync } from 'node:fs'
import path from 'node:path'
const ROOT = path.resolve(import.meta.dirname, '..', '..')
/**
 * Goals and suggested prompts must behave like they were built for one another (#113).
 *
 * The maintainer's workflow, which these rows are the contract for: a large model reads the session and
 * re-cuts the goal over time, a small worker executes, and autorun keeps the process moving between those
 * re-cuts. #697/#700 (bar truth FINAL, maintainer ruling 2026-12-01, superseding #620/#684/#691/#696 on
 * this seam) settled HOW the two loops share the turn boundary:
 *
 *  - The plugin NEVER writes the goal's activation. No displacement at arm time, no takeover at the
 *    boundary, no hand-back: 'inactive' on the GoalBar has exactly one author — the human. The host rule
 *    is measured: `dsh-goal-round-driver` queues its own round on idle when `phase==='active' &&
 *    activation==='armed'` (`dsh-goal-round-driver/src/index.ts:107`). That predicate is
 *    `goalDriverOwnsTheTurn`, and it is the ONLY authority test in the fire path.
 *  - A PRESENT goal owns the loop absolutely, by STATE, never by history:
 *      active+armed → the driver STARTS the turns; the loop STEERS each running round with the
 *                     fresh suggestion via the host's steer lane (#709; slot stays armed);
 *      present, anything else → the loop HALTS — refuses LOUDLY, self-disarms, mirrors the flip at once;
 *      no goal → the #113 suggestion loop fires.
 *    The earlier actor bookkeeping (#691) kept firing after a human stop — the live 2026-12-01 incident:
 *    a 29-minute [auto] run under a bar reading 'inactive'. The #620 displacement that could fake that
 *    bar state is deleted outright.
 *  - `dsh-tool-goal`'s `requireDirectHuman` gates goal create/edit/pause/resume on a `user/message` with
 *    `source.kind==='user'` in the open turn (`:49-65`), so an autorun (plugin-kinded) message CANNOT re-cut
 *    a goal. A `GOAL:` offer is therefore held for the human's keystroke, and Run stays enabled for it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { makePromptLoop, suggestPromptMessage } from '../../src/prompt-loop.ts'
import { classifyOffer, goalDriverOwnsTheTurn } from '../../src/prompt-state.ts'
import { foldGoalFromLog, goalRearmDecision } from '../../src/goal-carriage.ts'
import type { PromptSuggestionState } from '../../src/prompt-state.ts'

const offer = (over: Partial<PromptSuggestionState> = {}): PromptSuggestionState => ({
  status: 'ready', text: 'Run the eight-leg replay and report.', turnSeq: 10, error: '', at: 'now',
  intent: 'worker-step', goalRevision: null, ...over,
})
const GOAL = { phase: 'active' as const, activation: 'armed' as const, revision: 3 }

function loop(deps: { maxRounds?: number, steer?: (id: string, text: string) => void, running?: boolean } = {}) {
  const fired: Array<{ id: string; text: string }> = []
  const logs: string[] = []
  const warns: string[] = []
  const refusals: string[] = []
  const l = makePromptLoop({
    followup: (id, text) => { fired.push({ id, text }) },
    maxRounds: () => deps.maxRounds ?? 10,
    onRefuse: (id) => { refusals.push(id) },
    ...(deps.steer === undefined ? {} : { steer: deps.steer }),
    ...(deps.running === undefined ? {} : { running: () => deps.running }),
    log: (m) => { logs.push(m) },
    warn: (m) => { warns.push(m) },
  })
  l.setArmed('S', true)
  return { l, fired, logs, warns, refusals }
}

test('#709: an ACTIVE+ARMED goal starts the turns; the loop STEERS the running round, stays armed, says so', () => {
  const steered: Array<{ id: string; text: string }> = []
  const { l, fired, logs } = loop({ steer: (id, text) => { steered.push({ id, text }) }, running: true })
  assert.equal(goalDriverOwnsTheTurn(GOAL), true, 'the measured host rule: the driver queues at active+armed')
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), GOAL), false,
    'the turn belongs to the goal round — the loop never starts one beside an armed goal (#700 absolutes stand)')
  assert.deepEqual(fired, [], 'and it never QUEUES one either: no next-turn message on the steer path')
  assert.deepEqual(steered, [{ id: 'S', text: 'Run the eight-leg replay and report.' }],
    'the fresh suggestion joined the RUNNING round through the host steer lane (maintainer pairing)')
  assert.ok(logs.some((m) => m.includes('STEERED the running goal round')),
    'the steer is announced, never silent (#61)')
  assert.equal(l.statusOf('S').autorun, 'armed', 'steering never consumes or disarms the slot')
  // one steer per suggestion: re-presenting the same turnSeq must not double the message
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), GOAL), false)
  assert.equal(steered.length, 1, 'one steer per suggestion')
  // #743 FLIPPED ROW — this row encoded the old contract ("the NEXT suggestion steers the next
  // round" for ANY new turnSeq). The live timestamps that forced the flip: SAIP cd372e57,
  // 21:30:01 and 21:32:25 UTC 2026-12-11 — two near-identical steers inside ONE unfinished turn,
  // because cadence re-derivations carry fresh step seqs. Same round + same text is now
  // suppressed; the NEXT round (noteRound at turn/start) is owed its steer again.
  assert.equal(l.maybeFire('S', offer({ turnSeq: 11, goalRevision: 3 }), GOAL), false)
  assert.equal(steered.length, 1, 'an identical directive never re-steers the same round (#743)')
  l.noteRound('S')
  assert.equal(l.maybeFire('S', offer({ turnSeq: 11, goalRevision: 3 }), GOAL), false)
  assert.equal(steered.length, 2, 'the next round is owed its steer even when the text repeats (#743)')
  assert.equal(l.statusOf('S').autorun, 'armed')
})

// #743 (maintainer ruling 2026-12-11): "we need to do something about the sameness." The gate is
// exact-normalized-match per round — fuzzy similarity would invent suppressions (#289's rule).
test('#743: identical text is suppressed inside a round, different text steers, a new round resets the memory', () => {
  const steered: string[] = []
  const { l, logs } = loop({ steer: (_id, text) => { steered.push(text) }, running: true })
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3, text: 'Run the full test suite.' }), GOAL), false)
  assert.deepEqual(steered, ['Run the full test suite.'])
  // same round, a cadence re-derivation's fresh offer seq, identical advice → suppressed
  assert.equal(l.maybeFire('S', offer({ turnSeq: 11, goalRevision: 3, text: 'Run the full test suite.' }), GOAL), false)
  assert.equal(steered.length, 1, 'the drumbeat is dead: one directive per round, not one per interval')
  assert.ok(logs.some((m) => m.includes("identical to this round's last delivered steer")), 'the suppression is loud, never silent (#61)')
  // case/whitespace folding: a regeneration that only drifted in spacing is still the same directive
  assert.equal(l.maybeFire('S', offer({ turnSeq: 12, goalRevision: 3, text: 'run the FULL  test suite.' }), GOAL), false)
  assert.equal(steered.length, 1)
  // genuinely different advice passes the SAME gate — sameness is the gate, not freshness
  assert.equal(l.maybeFire('S', offer({ turnSeq: 13, goalRevision: 3, text: 'Commit Phase 1 and open Phase 2.' }), GOAL), false)
  assert.equal(steered.length, 2)
  // a new round owes its steer even when the directive repeats (noteRound rides turn/start)
  l.noteRound('S')
  assert.equal(l.maybeFire('S', offer({ turnSeq: 20, goalRevision: 3, text: 'Commit Phase 1 and open Phase 2.' }), GOAL), false)
  assert.equal(steered.length, 3, 'once per TURN: every round gets its steer (#743 contract)')
})

test('#743: a failed steer never poisons the sameness memory — delivery first, mark after', () => {
  let broken = true
  const steered: string[] = []
  const l = makePromptLoop({
    followup: () => undefined, maxRounds: () => 10,
    steer: (_id, text) => { if (broken) throw new Error('lane gone'); steered.push(text) },
    running: () => true, log: () => undefined, warn: () => undefined,
  })
  l.setArmed('S', true)
  l.maybeFire('S', offer({ goalRevision: 3, text: 'Land the fix.' }), GOAL)
  assert.deepEqual(steered, [], 'the throw left nothing delivered')
  broken = false
  l.maybeFire('S', offer({ turnSeq: 11, goalRevision: 3, text: 'Land the fix.' }), GOAL)
  assert.deepEqual(steered, ['Land the fix.'], 'the retry delivers: only a SUCCESSFUL steer writes the text memory')
})

test('#709: a GOAL: suggestion never rides the steer lane — a re-cut waits for the keystroke (#113 stands)', () => {
  const steered: string[] = []
  const { l, fired, logs } = loop({ steer: (id) => { steered.push(id) }, running: true })
  const cut = offer({ intent: 'goal-edit', text: 'Narrow the goal to the eight remaining defects.', goalRevision: 3 })
  assert.equal(l.maybeFire('S', cut, GOAL), false)
  assert.deepEqual(steered, [], 'steering a re-cut would launder goal-edit authority into a running round — refused')
  assert.deepEqual(fired, [])
  assert.ok(logs.some((m) => m.includes('NOT steering') && /re-cuts the goal/.test(m)), `named: ${logs.join(' | ')}`)
  assert.equal(l.statusOf('S').autorun, 'armed', 'holding one offer does not disarm the loop')
})

test('#709: steer only joins a RUNNING round — an idle moment starts nothing (no queue, no turns)', () => {
  const steered: string[] = []
  const { l, fired } = loop({ steer: (id) => { steered.push(id) }, running: false })
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), GOAL), false)
  assert.deepEqual(steered, [], 'no running turn to join')
  assert.deepEqual(fired, [], 'and never-queue forbids parking it into a future turn')
})

test('#709: a failed steer does not consume the offer — delivery first, mark after', () => {
  const { l } = loop({ steer: () => { throw new Error('no steer lane for session') }, running: true })
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), GOAL), false)
  const steeredAgain: string[] = []
  // a later present with a WORKING lane must still deliver (the offer was not swallowed)
  const l2 = makePromptLoop({ followup: () => undefined, maxRounds: () => 10, steer: (id) => { steeredAgain.push(id) }, running: () => true, log: () => undefined, warn: () => undefined })
  l2.setArmed('S', true)
  assert.equal(l2.maybeFire('S', offer({ goalRevision: 3 }), GOAL), false)
  assert.deepEqual(steeredAgain, ['S'], 'steer retried because the first attempt never delivered')
})

test('a goal edit is never auto-run — Run is the human\'s keystroke, and the only one the host authorises (#113 stands)', () => {
  const { l, fired, logs } = loop()
  const cut = offer({ intent: 'goal-edit', text: 'Narrow the goal to the eight remaining defects.', goalRevision: 3 })
  assert.equal(l.maybeFire('S', cut, null), false, 'no goal: the intent gate still holds a re-cut for the human')
  assert.equal(fired.length, 0)
  assert.ok(logs.some((m) => /re-cuts the goal/.test(m) && /keystroke/.test(m)),
    `the reason must name the authority boundary, not just refuse: ${logs.join(' | ')}`)
  assert.equal(l.statusOf('S').autorun, 'armed', 'holding one offer does not disarm the loop')
  // With a goal PRESENT the gate decides FIRST and the intent branch is unreachable — the #700
  // precedence: a paused goal halts the loop whether the offer is a re-cut or a worker step.
  assert.equal(l.maybeFire('S', cut, { phase: 'paused', activation: 'armed', revision: 3 }), false)
  assert.ok(logs.some((m) => m.includes('the goal is stopped (paused/armed)')), 'the halt names the phase pair (#700)')
  assert.equal(l.statusOf('S').autorun, 'disarmed', 'a present-but-not-owning goal halts the loop, edit offer or not')
})

test('a goal re-cut cannot be raced: under an armed goal the loop never fires, and a revision-stale steer is dropped (#709)', () => {
  const steered: string[] = []
  const { l, fired, logs } = loop({ steer: (id) => { steered.push(id) }, running: true })
  const stale = offer({ goalRevision: 3 })
  assert.equal(l.maybeFire('S', stale, { phase: 'active', activation: 'armed', revision: 4 }), false,
    'revision moved 3 → 4 under an armed goal: refused')
  assert.equal(fired.length, 0)
  assert.deepEqual(steered, [], 'a stale directive must not steer the round that was cut against the NEW revision')
  assert.ok(logs.some((m) => m.includes('dropping a stale offer') && m.includes('#709')), `named: ${logs.join(' | ')}`)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 13, goalRevision: 4 }), { phase: 'active', activation: 'disarmed', revision: 4 }), false,
    'the same fresh offer under a STOPPED goal: halt, not fire — the gate dominates every goal-present shape')
  assert.ok(logs.some((m) => m.includes('the goal is stopped (active/disarmed)')), 'the halt still names the pair (#700)')
})

test('no goal at all: the suggestion stands alone and governs the worker', () => {
  const { l, fired } = loop()
  assert.equal(goalDriverOwnsTheTurn(null), false)
  assert.equal(l.maybeFire('S', offer(), null), true)
  assert.equal(fired.length, 1, 'the loop works without a goal, as the maintainer required')
  assert.equal(l.maybeFire('S', offer(), null), false, 'but still one turn per offer')
})

test("#522: a director re-cut survives authorship — clean bytes to the worker, human lane with the [auto] marker (policy flip recorded, not deleted)", () => {
  const classified = classifyOffer('GOAL: narrow the objective to the replay failures')
  assert.equal(classified.intent, 'goal-edit')
  assert.equal(classified.text, 'narrow the objective to the replay failures', 'the worker never sees the protocol prefix')
  const message = suggestPromptMessage(classified.text, 'turn-9', 9) as { source: { kind: string; form?: string }; content: Array<{ text: string }> }
  // #113's kind-based gate was superseded by maintainer decision in #522; the authority that remains
  // lives in the OFFER gate (goal-edit offers with no goal are never auto-fired — row above holds
  // that unchanged), not in a hidden kind field.
  assert.equal(message.source.kind, 'user', 'human lane, marked')
  assert.equal(message.source.form, undefined, 'no form on a human-lane message')
  assert.equal(message.content[0]!.text, '[auto] narrow the objective to the replay failures', 'GOAL: protocol prefix still never reaches the worker; the marker is provenance, not protocol')
})

test('#700 supersedes #620: arming NEVER touches the goal driver — setArmed flips the slot and NOTHING else (byte-pin)', () => {
  // The displacement machinery was the fabricator of 'inactive': every incident on this seam
  // started with two components owning one boolean. It is DELETED, and the deletion is pinned —
  // vocabulary may not creep back (failure-review: one predicate per fact, writers ledger).
  const src = readFileSync(path.join(ROOT, 'src', 'prompt-loop.ts'), 'utf8')
  for (const word of ['displaceGoal', 'restoreGoal', 'takeoverAtBoundary', 'boundaryTaken', 'displacedByLoop', 'sawArmed', 'TAKING'])
    assert.ok(!src.includes(word), `#620 machinery survived in prompt-loop.ts: '${word}'`)
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  assert.ok(!idx.includes('takeoverAtBoundary') && !idx.includes('displaceGoal') && !idx.includes('restoreGoal'),
    'the index door wires no displacement seams')
  const { l } = loop()
  const st = l.setArmed('S', true)
  assert.equal(st.autorun, 'armed')
  assert.equal('displaced' in st, false, 'the arm reply cannot claim a handover that no longer exists')
})

test('#697 halt: a stopped goal ends the loop by ITSELF — refuse LOUD, self-disarm, mirror once, no keystroke', () => {
  // The maintainer's absolute: 'the problem is that I had to press stop at all'. One press on
  // the GOAL bar must end the loop — the loop's own disarm is ours to take, instantly.
  const { l, fired, logs, refusals } = loop()
  assert.equal(l.maybeFire('S', offer({ turnSeq: 1, goalRevision: 1 }), { phase: 'active', activation: 'disarmed', revision: 1 }), false)
  assert.deepEqual(fired, [], 'nothing reached the wire')
  assert.ok(logs.some((m) => m.includes('the goal is stopped') && m.includes('active/disarmed') && m.includes('no human keystroke needed')),
    `the refusal names the state pair and the no-keystroke rule: ${logs.join(' | ').slice(0, 220)}`)
  assert.equal(l.statusOf('S').autorun, 'disarmed', 'the slot halts WITH the goal (one predicate, both sides)')
  assert.deepEqual(refusals, ['S'], 'the mirror seam echoes the refusing decision exactly once, at the decision moment')
  // a further boundary bails on the armed check — no second echo, no second line: the slot is already honest
  assert.equal(l.maybeFire('S', offer({ turnSeq: 2, goalRevision: 1 }), { phase: 'active', activation: 'disarmed', revision: 1 }), false)
  assert.deepEqual(refusals, ['S'], 'the armed-check bail is not a refusing decision')
  // re-arming the loop by hand does NOT resurrect it under a still-stopped goal — STATE, not history
  l.setArmed('S', true)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 3, goalRevision: 1 }), { phase: 'active', activation: 'disarmed', revision: 1 }), false)
  assert.equal(l.statusOf('S').autorun, 'disarmed', 'a re-armed loop halts again at the next boundary — no actor bookkeeping')
})

test('#709 the flip sequence: state decides at each boundary — steer while armed, halt when stopped', () => {
  // One live goal object, three service states in order — the same sequence the GoalBar shows
  // the human. The plugin never writes the bit, so the bit IS the story; what the loop DOES
  // with it is the pairing: steer the running round while armed, halt when you stop it.
  let activation: 'armed' | 'disarmed' = 'armed'
  let running = true
  const fired: string[] = []
  const steered: number[] = []
  const logs: string[] = []
  const l = makePromptLoop({
    followup: (_id, t) => { fired.push(t) }, maxRounds: () => 10,
    steer: () => { steered.push(1) }, running: () => running,
    log: (m) => { logs.push(m) }, warn: (m) => { logs.push(m) },
  })
  l.setArmed('S', true)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 1, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), false,
    'the loop never starts turns under an armed goal — the goal round leads')
  assert.equal(steered.length, 1, 'armed+armed: the suggestion STEERS the running round (#709 pairing)')
  assert.deepEqual(fired, [], 'no next-turn message queued')
  assert.equal(l.statusOf('S').autorun, 'armed')
  activation = 'disarmed' // the human presses STOP on the goal bar — the only hand that touches this bit
  assert.equal(l.maybeFire('S', offer({ turnSeq: 2, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), false,
    'the next boundary halts the loop with the goal')
  assert.equal(l.statusOf('S').autorun, 'disarmed')
  activation = 'armed' // the human replays the goal
  l.setArmed('S', true) // and re-arms the loop
  assert.equal(l.maybeFire('S', offer({ turnSeq: 3, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), false)
  assert.equal(steered.length, 2, 'steer again under the replayed goal — the pairing resumes, still no takeover')
  assert.deepEqual(fired, [], 'across the whole sequence the loop never STARTED a turn while a goal was present')
})

test('#718: a delivered steer retires the row through the wiring — and only AFTER delivery', () => {
  const delivered: Array<{ id: string; turnSeq: number | null }> = []
  const mk = (fail: boolean) => {
    const l = makePromptLoop({
      followup: () => undefined, maxRounds: () => 10,
      steer: () => { if (fail) throw new Error('no steer lane for session') },
      offerDelivered: (id, turnSeq) => { delivered.push({ id, turnSeq }) },
      running: () => true, log: () => undefined, warn: () => undefined,
    })
    l.setArmed('S', true)
    return l
    }
  mk(false).maybeFire('S', offer({ turnSeq: 12, goalRevision: 3 }), GOAL)
  assert.deepEqual(delivered, [{ id: 'S', turnSeq: 12 }], 'delivery reports the exact claim it landed')
  delivered.length = 0
  mk(true).maybeFire('S', offer({ turnSeq: 13, goalRevision: 3 }), GOAL)
  assert.deepEqual(delivered, [], 'a steer that threw RETIRES NOTHING — the offer stays deliverable')
  // the index side: the retire must exist and be wired, guarded on the same claim
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  assert.ok(idx.includes('offerDelivered: markOfferDelivered'), 'wired')
  const m = idx.slice(idx.indexOf('const markOfferDelivered'), idx.indexOf('const markOfferDelivered') + 900)
  assert.ok(m.includes("cur.status !== 'ready'") && m.includes('cur.turnSeq !== turnSeq'), 'guarded: only the delivered claim retires')
  assert.ok(m.includes("status: 'running' as const"), 'retire mirrors supersede vocabulary')
})

test('#696: yields never notify the mirror; halts do — the seam speaks when the bar truth CHANGES', () => {
  const { l, refusals } = loop()
  assert.equal(l.maybeFire('S', offer({ turnSeq: 1, goalRevision: 1 }), GOAL), false, 'yield')
  assert.deepEqual(refusals, [], 'a yield changes nothing on the bar — no push, no record, no noise')
  assert.equal(l.maybeFire('S', offer({ turnSeq: 2, goalRevision: 1 }), { ...GOAL, activation: 'disarmed' }), false, 'halt')
  assert.deepEqual(refusals, ['S'], 'the halt flips slot AND chip — mirrored at the decision moment')
  // the halt self-disarmed the slot (that IS the halting); only the human's re-arm restores the loop
  l.setArmed('S', true)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 3 }), null), true, 'no goal: the loop fires')
  assert.deepEqual(refusals, ['S'], 'ordinary fires never noise the mirror seam')
})

test('#696 byte-pin: the index door WIRES onRefuse to the bar mirror (a seam without a caller is documentation — F12)', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  assert.ok(idx.includes('onRefuse:') && idx.includes('pushBar(sess, sessionId)'), 'index wires the refusal to pushBar — the chip flip is delivered, not intended')
})

test('#684+#700: BLOCKED, COMPLETE and PAUSED goals all HALT — the paused exception is deleted (#684 superseded on this point)', () => {
  const mk = () => {
    const fired: string[] = []
    const logs: string[] = []
    const l = makePromptLoop({ followup: (_id, t) => { fired.push(t) }, maxRounds: () => 10, log: (m) => { logs.push(m) }, warn: () => undefined })
    l.setArmed('S', true)
    return { l, fired, logs }
  }
  for (const [phase, activation] of [
    ['blocked', 'disarmed'], ['complete', 'disarmed'], ['paused', 'armed'], ['paused', 'disarmed'],
    ['active', 'disarmed'], ['quantum', 'armed'],
  ] as Array<['blocked' | 'complete' | 'paused' | 'active' | 'quantum', 'armed' | 'disarmed']>) {
    const { l, fired, logs } = mk()
    assert.equal(l.maybeFire('S', offer({ turnSeq: 5, goalRevision: 1 }), { phase, activation, revision: 1 }), false,
      `'${phase}/${activation}' authorizes nothing — a present goal that does not own the boundary HALTS the loop`)
    assert.deepEqual(fired, [], `${phase}/${activation}: nothing reached the wire`)
    assert.equal(l.statusOf('S').autorun, 'disarmed', `${phase}/${activation}: the refusal self-disarms — one predicate, both sides`)
    assert.ok(logs.some((m) => m.includes('the goal is stopped')), `${phase}/${activation}: the halt is LOUD and names the pair`)
  }
})

test('#697 budget: the round cap governs the NO-GOAL loop only — with a goal present the gate decides before it', () => {
  const { l, fired, logs } = loop({ maxRounds: 2 })
  for (const t of [1, 2, 3, 4]) {
    const r = l.maybeFire('S', offer({ turnSeq: t, goalRevision: 1 }), GOAL)
    assert.equal(r, false, `boundary ${String(t)}: yielded to the driver, budget untouched`)
  }
  assert.deepEqual(fired, [], 'the suggestion cap never counts a yielded boundary — and never disarms the slot beside an armed goal')
  assert.ok(!logs.some((m) => m.includes('after')), 'no budget stop was reached')
  assert.equal(l.statusOf('S').autorun, 'armed', 'the loop stays armed for the goal-less days')
})

test('#697 byte-pin: the gate calls goalDriverOwnsTheTurn — one predicate, live caller, paused exception gone (F12)', () => {
  const src = readFileSync(path.join(ROOT, 'src', 'prompt-loop.ts'), 'utf8')
  assert.ok(src.includes('goalDriverOwnsTheTurn(goal)'), 'maybeFire consults the measured host rule — a predicate with no caller is documentation, not a gate')
  assert.ok(!src.includes('goalAuthorizesAutorun(goal)') && !src.includes('goalPhaseAlive(goal)'),
    'the #684 paused-exception pair must not be CALLED again (the tombstone comment may name it): it authorized fires at a paused bar')
  const state = readFileSync(path.join(ROOT, 'src', 'prompt-state.ts'), 'utf8')
  assert.ok(!state.includes('export function goalAuthorizesAutorun') && !state.includes('export function goalPhaseAlive'),
    'the deleted pair stays deleted — one predicate per decision (#59)')
  assert.ok(state.includes('#697/#700'), 'the tombstone naming the supersession rides the file')
})

test('#743 byte-pin: every new gate has its WIRED consumer — a predicate with zero callers is documentation (F12)', () => {
  // 1. The sameness gate lives in the loop's steer path and is fed by the turn/start wiring.
  const loopSrc = readFileSync(path.join(ROOT, 'src', 'prompt-loop.ts'), 'utf8')
  assert.ok(loopSrc.includes('s.steeredText === norm'), 'the steer path consults the per-round text memory')
  assert.ok(loopSrc.includes('export function isSuggestedProducer'), 'the producer predicate is exported from the identity module')
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  assert.ok(idx.includes("event?.type === 'turn/start') promptLoop.noteRound(session.id)"),
    'noteRound has a LIVE caller at turn/start — without it the suppression would stick across rounds')
  assert.ok(idx.includes('isSuggestedProducer('), 'the disarm listener uses the shared predicate, not an inline copy')
  assert.ok(idx.includes('stepPairing: () => prompt.stepPairing().enabled'),
    'the runner gate reads the ONE resolver (override > config) — never a second reading of the setting')
  // 2. The cadence arm consults BOTH new gates before any claim.
  const runnerSrc = readFileSync(path.join(ROOT, 'src', 'prompt-runner.ts'), 'utf8')
  assert.ok(runnerSrc.includes('deps.stepPairing?.() !== true') && runnerSrc.includes('deps.armed?.(sid) !== true'),
    'step/end claims nothing unless the cadence is opted in AND the loop is armed (#723 ruling text, #743)')
  assert.ok(runnerSrc.includes('runAttempt(session, stepSeq, true)'), 'the cadence ask is FRESH — it bypasses the cache read')
  // 3. The cache key and the director input both skip plugin-authored messages.
  const promptSrc = readFileSync(path.join(ROOT, 'src', 'prompt.ts'), 'utf8')
  assert.ok(promptSrc.includes('if (isSuggestedProducer(data)) continue'),
    'lastHumanTurnSeq never counts our own [steer]/[auto] as the human turn (the self-invalidation loop)')
  assert.ok(promptSrc.includes('human: isHumanAuthored(data) && !suggested'),
    'the director-input cut cannot start at our own previous steer')
  assert.ok(promptSrc.includes('...(suggested ? { suggested: true } : {})'),
    'the producer flag rides the tail entry — conditional, so the #340 rows keep their exact shape')
  assert.ok(promptSrc.includes('ALREADY DELIVERED — never re-issue it'),
    'the assembly labels a prior suggestion as one, and the reply rules forbid re-issuing it')
})

test('#697 propagation: the pushed record and the dock chip carry the activation the gate reads (chip == gate by construction)', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  assert.ok(idx.includes('activation: gSig.activation'), 'pushBar rides the SERVICE signal — the same read maybeFire gates on')
  assert.ok(idx.includes("event?.type === 'goal/change'"), 'a goal mutation mirrors to the bar at ONCE, not at the next boundary')
  const push = readFileSync(path.join(ROOT, 'src', 'prompt-push.ts'), 'utf8')
  assert.ok(push.includes("activation?: 'armed' | 'disarmed'"), 'the record type can say it')
  assert.ok(push.includes('sameGoalCell(prev.sessionGoal, next.sessionGoal)'), 'the goal cell is CONTENT — a Pause flip can never be deduped away')
  const bar = readFileSync(path.join(ROOT, 'src', 'client', 'prompt-bar.ts'), 'utf8')
  assert.ok(bar.includes("'goal-driven'") && bar.includes('goal stopped') && bar.includes('loop-driven') && bar.includes('loop off'),
    'the four #700 words live in the chip predicate')
  const dock = readFileSync(path.join(ROOT, 'src', 'client', 'prompt-dock.ts'), 'utf8')
  assert.ok(dock.includes('foldedGoal.revision === baseGoal.revision'), 'seat/row cells borrow activation only from a record describing the SAME goal')
})

// ─────────────── #138: the seam carries budgets without the model; the /goal command does not ───────────────

test('#138: the birth seam passes maxGoalRounds through the service create — the no-model budget, pinned at our boundary', () => {
  // The shape here is the CONTRACT, not a re-test of #349's door: dsh-goal's create signature is the
  // only host-side path that bounds rounds WITHOUT asking a model to call a tool (#138's failed
  // attempt 4: the model answered in prose; a tape cannot depend on that). Our re-arm reads the cap
  // off the folded parent signature and passes it whole; a host rename of the field must turn THIS
  // row red, not silently re-arm children unbounded at 256.
  const goal = foldGoalFromLog([
    { type: 'goal/change', seq: 0, data: { operation: 'create', goal: { id: 'g', revision: 2, objective: 'Ship the widget', phase: 'active', maxGoalRounds: 7 } } },
  ] as never[])
  assert.ok(goal !== null)
  const d = goalRearmDecision(goal)
  assert.equal(d.rearm, true)
  const payload = { objective: goal.objective, ...(goal.maxGoalRounds !== undefined ? { maxGoalRounds: goal.maxGoalRounds } : {}) }
  assert.deepEqual(payload, { objective: 'Ship the widget', maxGoalRounds: 7 }, 'the budget rides whole — the seam IS the no-model bound')
  // and an unbounded parent stays unbounded (the default 256 belongs to the host's resolveCreateGoal,
  // never invented here):
  const none = foldGoalFromLog([
    { type: 'goal/change', seq: 0, data: { operation: 'create', goal: { id: 'g', revision: 1, objective: 'X', phase: 'active' } } },
  ] as never[])
  assert.ok(none !== null)
  const p2 = { objective: none.objective, ...(none.maxGoalRounds !== undefined ? { maxGoalRounds: none.maxGoalRounds } : {}) }
  assert.equal(p2.maxGoalRounds, undefined, 'absence carried as absence — no fabricated number at the seam')
})
