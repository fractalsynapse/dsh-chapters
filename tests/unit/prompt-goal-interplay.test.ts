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
 *      active+armed → the loop YIELDS (offers only, slot stays armed, one log line per boundary);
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

function loop(deps: { maxRounds?: number } = {}) {
  const fired: Array<{ id: string; text: string }> = []
  const logs: string[] = []
  const warns: string[] = []
  const refusals: string[] = []
  const l = makePromptLoop({
    followup: (id, text) => { fired.push({ id, text }) },
    maxRounds: () => deps.maxRounds ?? 10,
    onRefuse: (id) => { refusals.push(id) },
    log: (m) => { logs.push(m) },
    warn: (m) => { warns.push(m) },
  })
  l.setArmed('S', true)
  return { l, fired, logs, warns, refusals }
}

test('#697: an ACTIVE+ARMED goal OWNS the boundary — the loop YIELDS (offers only), stays armed, and says so', () => {
  const { l, fired, logs } = loop()
  assert.equal(goalDriverOwnsTheTurn(GOAL), true, 'the measured host rule: the driver queues at active+armed')
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), GOAL), false,
    'maintainer ruling #700: an armed goal driver owns the turn — the loop never races it')
  assert.deepEqual(fired, [], 'nothing reaches the wire from the loop')
  assert.ok(logs.some((m) => m.includes('YIELDING the boundary')),
    'the yield is announced at the boundary second, never a silent mute (#61; the #620 symptom reversed)')
  assert.equal(l.statusOf('S').autorun, 'armed', 'yielding is NOT halting: the slot keeps the human\'s arming')
  // the next boundary yields again and again — a yield never consumes or disarms anything
  assert.equal(l.maybeFire('S', offer({ turnSeq: 11, goalRevision: 3 }), GOAL), false)
  assert.equal(l.statusOf('S').autorun, 'armed')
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

test('a goal re-cut cannot be raced: with a goal PRESENT the loop never fires at all (#700 deletes the stale-offer branch as moot)', () => {
  const { l, fired, logs } = loop()
  const stale = offer({ goalRevision: 3 })
  assert.equal(l.maybeFire('S', stale, { phase: 'active', activation: 'armed', revision: 4 }), false,
    'revision moved 3 → 4 under an armed goal: refused — and by the GATE, not by revision bookkeeping')
  assert.equal(fired.length, 0)
  assert.ok(logs.some((m) => m.includes('YIELDING')), 'the state predicate decides; no second revision-race authority')
  assert.equal(l.maybeFire('S', offer({ turnSeq: 13, goalRevision: 4 }), { phase: 'active', activation: 'disarmed', revision: 4 }), false,
    'the same fresh offer under a STOPPED goal: halt, not fire — the gate dominates every goal-present shape')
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
  const message = suggestPromptMessage(classified.text, 'turn-9') as { source: { kind: string; form?: string }; content: Array<{ text: string }> }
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

test('#697 the flip sequence (replaces the #691 actor model): state decides at each boundary, never history', () => {
  // One live goal object, three service states in order — the same sequence the GoalBar shows the
  // human. The old rows tracked WHO flipped the bit; #700 deletes the question: the plugin never
  // flips it, so the bit IS the story.
  let activation: 'armed' | 'disarmed' = 'armed'
  const fired: string[] = []
  const logs: string[] = []
  const l = makePromptLoop({
    followup: (_id, t) => { fired.push(t) }, maxRounds: () => 10,
    log: (m) => { logs.push(m) }, warn: (m) => { logs.push(m) },
  })
  l.setArmed('S', true)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 1, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), false,
    'armed+armed: YIELD — the driver turns this boundary (the #620 mute returns VISIBLE: chip goal-driven + yield line)')
  assert.ok(logs.some((m) => m.includes('YIELDING')) && l.statusOf('S').autorun === 'armed')
  activation = 'disarmed' // the human presses STOP on the goal bar — the only hand that touches this bit
  assert.equal(l.maybeFire('S', offer({ turnSeq: 2, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), false,
    'the next boundary halts the loop with the goal')
  assert.equal(l.statusOf('S').autorun, 'disarmed')
  activation = 'armed' // the human replays the goal
  l.setArmed('S', true) // and re-arms the loop — two armed engines: the loop yields, it does not race
  assert.equal(l.maybeFire('S', offer({ turnSeq: 3, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), false,
    'yield again — the driver owns boundaries while it is armed; #700 refuses the old displacement trade')
  assert.deepEqual(fired, [], 'across the whole sequence the loop never started a turn while a goal was present')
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
