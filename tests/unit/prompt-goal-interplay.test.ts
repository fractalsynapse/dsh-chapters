import { readFileSync } from 'node:fs'
import path from 'node:path'
const ROOT = path.resolve(import.meta.dirname, '..', '..')
/**
 * Goals and suggested prompts must behave like they were built for one another (#113).
 *
 * The maintainer's workflow, which these rows are the contract for: a large model reads the session and
 * re-cuts the goal over time, a small worker executes, and autorun keeps the process moving between those
 * re-cuts. That only works if the two loops never fight for the same turn and never overstep the authority
 * the host split between them. Both rules are measured facts about host 0.2.0-rc.2, not preferences:
 *
 *  - `dsh-goal-round-driver` queues its own round on idle when `phase==='active' && activation==='armed'`
 *    (`dsh-goal-round-driver/src/index.ts:107`). #620 (maintainer ruling, live 2026-11-29): while autorun is
 *    ARMED, this loop TAKES that boundary — it re-asserts the displacement (`GoalService.disarm`, durable
 *    goal unchanged) and fires the fresh directive, replacing the fixed round. The host coordinates the race
 *    itself: its `readyToDrive` skips the round when a next-turn message is already queued (`competingQueued`),
 *    and `drivable()` reads the activation this seam clears. The old yield-forever rule made armed autorun
 *    mute beside an active goal — the feature the maintainer built specifically to replace the fixed round.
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
import { promptBarReducer, initialBarState, shouldAutoFire } from '../../src/client/prompt-bar.ts'

const offer = (over: Partial<PromptSuggestionState> = {}): PromptSuggestionState => ({
  status: 'ready', text: 'Run the eight-leg replay and report.', turnSeq: 10, error: '', at: 'now',
  intent: 'worker-step', goalRevision: null, ...over,
})
const GOAL = { phase: 'active' as const, activation: 'armed' as const, revision: 3 }

function loop(deps: { maxRounds?: number, displace?: (id: string) => boolean } = {}) {
  const fired: Array<{ id: string; text: string }> = []
  const logs: string[] = []
  const warns: string[] = []
  const l = makePromptLoop({
    followup: (id, text) => { fired.push({ id, text }) },
    maxRounds: () => deps.maxRounds ?? 10,
    ...(deps.displace === undefined ? {} : { displaceGoal: deps.displace }),
    log: (m) => { logs.push(m) },
    warn: (m) => { warns.push(m) },
  })
  l.setArmed('S', true)
  return { l, fired, logs, warns }
}

test('#620: an armed goal driver does NOT own the next turn — an armed loop takes it, and says so', () => {
  const { l, fired, logs } = loop()
  assert.equal(goalDriverOwnsTheTurn(GOAL), true)
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), GOAL), true,
    'maintainer ruling: autorun armed + goal active = the loop DRIVES, replacing the fixed round')
  assert.equal(fired.length, 1)
  assert.ok(logs.some((m) => m.includes('TAKING the next turn from the goal driver')),
    'the takeover is announced, never a silent snitch of the boundary (#61)')
  assert.ok(logs.some((m) => m.includes('competing-prompt fence') || m.includes('disarmed')),
    'and it names how the host fence makes this safe, seam present or not')

  // A driver that is NOT armed is the same ordinary fire.
  assert.equal(l.maybeFire('S', offer({ turnSeq: 10, goalRevision: 3 }), { ...GOAL, activation: 'disarmed' }), false,
    'one turn per offer still holds (same turnSeq already fired)')
  assert.equal(l.maybeFire('S', offer({ turnSeq: 11, goalRevision: 3 }), { ...GOAL, activation: 'disarmed' }), false,
    // #691 FLIP: the old row here asserted 'fresh boundary, still drives' for active+disarmed.
    // The maintainer's live loop fired 30 minutes of [auto] turns on exactly that shape.
    '#691: a DISARMED goal authorizes nothing at a fresh boundary')
  assert.equal(l.maybeFire('S', offer({ turnSeq: 12, goalRevision: 3 }), { phase: 'paused', activation: 'disarmed', revision: 3 }), false,
    // #691: still true of the FENCE (a disarmed driver does not compete) — but the
    // authorization gate refuses the fire itself, which is the point of this issue.
    '#691: paused+disarmed refuses at the gate')
})

test('a goal edit is never auto-run — Run is the human\'s keystroke, and the only one the host authorises', () => {
  const { l, fired, logs } = loop()
  const cut = offer({ intent: 'goal-edit', text: 'Narrow the goal to the eight remaining defects.', goalRevision: 3 })
  assert.equal(l.maybeFire('S', cut, null), false, 'no goal active still does not auto-run a re-cut')
  assert.equal(l.maybeFire('S', cut, { phase: 'paused', activation: 'armed', revision: 3 }), false)
  assert.equal(fired.length, 0)
  assert.ok(logs.some((m) => /re-cuts the goal/.test(m) && /keystroke/.test(m)),
    `the reason must name the authority boundary, not just refuse: ${logs.join(' | ')}`)
  // The loop is NOT disarmed by holding one offer: the next worker step still runs on its own.
  assert.equal(l.statusOf('S').autorun, 'armed')
  assert.equal(l.maybeFire('S', offer({ turnSeq: 12, goalRevision: 3 }), { phase: 'paused', activation: 'armed', revision: 3 }), true)
})

test('a goal re-cut invalidates the outstanding offer rather than executing last cycle\'s directive', () => {
  const { l, fired, logs } = loop()
  const stale = offer({ goalRevision: 3 })
  assert.equal(l.maybeFire('S', stale, { phase: 'active', activation: 'armed', revision: 4 }), false,
    'revision moved 3 → 4: the objective the offer was written for no longer exists')
  assert.equal(fired.length, 0)
  assert.ok(logs.some((m) => /stale offer/.test(m) && /revision 3/.test(m) && /now 4/.test(m)),
    `the numbers are stated: ${logs.join(' | ')}`)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 13, goalRevision: 4 }), { phase: 'active', activation: 'armed', revision: 4 }), true,
    'and the fresh offer, cut against the new revision, goes straight through')
  assert.equal(fired.length, 1)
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
  // The old row pinned kind 'plugin:dsh-chapters' with the words "kind user would launder goal-edit
  // authority" — #113's policy. #522 supersedes it by maintainer decision: the delegation IS the
  // product, and the authority that remains lives in the OFFER gate (goal-edit offers are never
  // auto-fired — rows below hold that unchanged), not in a hidden kind field.
  assert.equal(message.source.kind, 'user', 'human lane, marked')
  assert.equal(message.source.form, undefined, 'no form on a human-lane message')
  assert.equal(message.content[0]!.text, '[auto] narrow the objective to the replay failures', 'GOAL: protocol prefix still never reaches the worker; the marker is provenance, not protocol')
})



test('#620: the full director cycle: while autorun is armed EVERY boundary is taken from the fixed driver, one turn per offer', () => {
  const { l, fired, logs } = loop()
  const armedGoal = GOAL
  let turnsStarted = 0
  for (const [turnSeq, revision] of [[30, 3], [31, 3], [32, 4]] as Array<[number, number]>) {
    const state = offer({ turnSeq, goalRevision: revision })
    if (l.maybeFire('S', state, armedGoal)) turnsStarted += 1
  }
  assert.equal(turnsStarted, 2, '#620: fresh boundaries belong to the armed loop — one-per-offer is the only hold (turn 32 fires once; the loop never retries a fired offer)')
  assert.ok(fired.length >= 1)
  assert.equal(logs.filter((m) => m.includes('TAKING')).length, 3, 'each takeover is reported, once per boundary')
})

test('arming the director loop DISPLACES the goal\'s own continuation — it does not stand aside', () => {
  // The maintainer\'s rule, quoted in docs/contract.md: prompt autorun "can either introduce or replace the
  // autorun by the goal if it is running". My first pass yielded to an armed goal instead, which made the two
  // features mutually exclusive — with a goal armed, a director\'s autorun would have quietly done nothing.
  const disarmed: string[] = []
  const l = makePromptLoop({
    followup: () => undefined,
    maxRounds: () => 10,
    displaceGoal: (id) => { disarmed.push(id); return true },
    log: () => undefined,
  })
  const state = l.setArmed('S', true)
  assert.equal(state.displaced, true, 'the caller is told a handover happened, so the message can name it')
  assert.deepEqual(disarmed, ['S'])
  // …and with the driver disarmed but the goal still ACTIVE as an objective, firing is allowed: the suggestion
  // carries the goal (it was generated from goal/change), it does not compete with it.
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), { phase: 'active', activation: 'armed', revision: 3 }), true)
})

test('#620: without the disarm seam the loop still fires — the host\'s competing-prompt fence makes the queued suggestion win', () => {
  const fired: string[] = []
  const l = makePromptLoop({ followup: (id) => { fired.push(id) }, maxRounds: () => 10, log: () => undefined })
  const state = l.setArmed('S', true)
  assert.equal(state.displaced, false, 'no seam is reported, not faked')
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), GOAL), true,
    'goal-round-driver readyToDrive (src/index.ts:116) skips its own round once a next-turn message is queued — the suggestion lands first, the fixed round stands down; a double-claim merges into one turn, never two queued turns')
  assert.equal(fired.length, 1)
})

test('displacement changes nothing durable: the goal stays the objective the next offer is built from', () => {
  // `GoalService.disarm` is chosen precisely because the host documents it as "without changing durable goal
  // phase or revision". The offer stream must therefore still read the live objective after a handover.
  const { l, fired } = loop({ displace: () => true })
  l.setArmed('S', true)
  assert.equal(l.maybeFire('S', offer({ goalRevision: 3 }), { phase: 'active', activation: 'armed', revision: 3 }), true)
  assert.equal(fired.length, 1)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 31, goalRevision: 4 }), { phase: 'active', activation: 'armed', revision: 4 }), true,
    'and a human goal edit (revision 3 → 4) keeps the loop alive on the NEW objective')
  assert.equal(fired.length, 2)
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

// ─────────────── #626: the race, driven on measured latencies ───────────────

test('#626 TIMELINE: boundary-time displacement wins the race the ready-time branch loses (+200ms driver vs +4.7s offer)', async () => {
  // The LIVE host state this row models, measured 06:25:07 (issue #626):
  //   t+0      turn/end event reaches plugin listeners
  //   t+200ms  goal driver (status idle) checks drivable(): active && ARMED -> injects
  //   t+4.7s   the suggestion model call resolves; ready-time code runs
  // In 0.2.65 the only decision sat at t+4.7s — after the driver had already
  // injected and started its turn. This row drives the sequence in that order
  // against one live goal object, the host\'s own data shape.
  const goal = { phase: 'active' as const, activation: 'armed' as const, revision: 3 }
  const order: string[] = []
  const fired: string[] = []
  const logs: string[] = []
  const l = makePromptLoop({
    followup: (_id, text) => { fired.push(text); order.push('fire') },
    maxRounds: () => 10,
    displaceGoal: () => { goal.activation = 'disarmed'; order.push('displace'); return true },
    log: (m) => { logs.push(m) }, warn: (m) => { logs.push(m) },
  })
  l.setArmed('S', true) // displaces once at arm time (setArmed behavior, unchanged)
  order.length = 0
  goal.activation = 'armed' // the human pressed goal PLAY after arming — the live re-arm that muted 0.2.65

  // t+0: the boundary handler (wired in index.ts) runs takeover BEFORE generation starts.
  assert.equal(l.takeoverAtBoundary('S', goal), true, 'armed + owner: the boundary is taken')
  assert.ok(logs.some((m) => m.includes('TAKING the boundary from the goal driver at turn end')), 'spoken at the boundary second (#61)')

  // t+200ms: the driver\'s own gate, evaluated on the live state, as goal-round-driver does:
  const drivable = goal.phase === 'active' && goal.activation === 'armed'
  assert.equal(drivable, false, 'drivable() now reads disarmed — the fixed round cannot queue')
  assert.ok(order[0] === 'displace', 'displacement happened BEFORE any fire (the whole fix is ordering)')

  // t+4.7s: the offer lands; maybeFire sees the idle edge and drives.
  const took = l.maybeFire('S', offer({ turnSeq: 41, goalRevision: 3 }), { ...goal, activation: 'armed' as const })
  order.push('offer-decision')
  assert.equal(took, true, 'the loop takes the idle edge it pre-claimed')
  assert.deepEqual(fired, ['Run the eight-leg replay and report.'])
  assert.equal(order[0], 'displace', 'displacement is FIRST, at the boundary')
  assert.ok(order.indexOf('fire') > order.indexOf('displace'), 'the fire lands AFTER — at the offer, into an edge nobody else claimed')
  assert.equal(fired.length, 1, 'exactly one turn started, never a retry storm')
})

test('#626: takeoverAtBoundary touches nothing it should not — unarmed loops, non-owning goals, and it degrades loudly without the seam', () => {
  const GOAL = { phase: 'active' as const, activation: 'armed' as const, revision: 1 }
  // unarmed: never displaces (a paused loop is the human\'s, not a stealth driver)
  const disarms: string[] = []
  const cold = makePromptLoop({ followup: () => undefined, maxRounds: () => 5, displaceGoal: () => { disarms.push('x'); return true }, log: () => undefined })
  assert.equal(cold.takeoverAtBoundary('S', GOAL), false, 'disarmed loop must NOT displace the driver')
  assert.deepEqual(disarms, [])
  // owner absent: paused / disarmed / no goal are all no-ops
  const l2 = makePromptLoop({ followup: () => undefined, maxRounds: () => 5, displaceGoal: () => { disarms.push('x'); return true }, log: () => undefined })
  l2.setArmed('S', true)
  disarms.length = 0
  assert.equal(l2.takeoverAtBoundary('S', { ...GOAL, activation: 'disarmed' }), false)
  assert.equal(l2.takeoverAtBoundary('S', { phase: 'paused', activation: 'disarmed', revision: 1 }), false)
  assert.equal(l2.takeoverAtBoundary('S', null), false)
  assert.deepEqual(disarms, [], 'no needless seam calls when nobody owns the boundary')
  // seam missing: still announces the takeover, returns true, never throws
  const warns: string[] = []
  const l3 = makePromptLoop({ followup: () => undefined, maxRounds: () => 5, log: (m) => { warns.push(m) } })
  l3.setArmed('S', true)
  assert.equal(l3.takeoverAtBoundary('S', GOAL), true, 'armed + owner with no seam: the boundary decision is still made (the queued suggestion wins by the host fence)')
  assert.ok(warns.some((m) => m.includes('competing-prompt fence')))
})

// ─────────────── #626 hand-back: a taken boundary + GOAL: hold must not orphan the goal ───────────────

test('#626 hand-back: takeover at the boundary, then a goal-edit offer — the driver is re-armed LOUDLY, once', () => {
  const goal = { phase: 'active' as const, activation: 'armed' as const, revision: 7 }
  const logs: string[] = []
  const restores: number[] = []
  const l = makePromptLoop({
    followup: () => undefined, maxRounds: () => 10,
    displaceGoal: () => { goal.activation = 'disarmed'; return true },
    restoreGoal: () => { restores.push(1); goal.activation = 'armed'; return true },
    log: (m) => { logs.push(m) }, warn: (m) => { logs.push(m) },
  })
  l.setArmed('S', true) // displaces at arm time (0.2.65 behavior)...
  goal.activation = 'armed' // ...then the human presses goal play — the live re-arm sequence
  assert.equal(l.takeoverAtBoundary('S', goal), true)
  assert.equal(goal.activation, 'disarmed', 'the boundary was taken')
  const took = l.maybeFire('S', offer({ turnSeq: 42, goalRevision: 7, intent: 'goal-edit' }), { ...goal })
  assert.equal(took, false, 'a GOAL: step still waits for the human keystroke (#113 stands)')
  assert.deepEqual(restores, [1], 'exactly one hand-back — the take is undone, not stacked')
  assert.ok(logs.some((m) => m.includes('HANDING the boundary back to the goal driver')), 'the hand-back is spoken, not silent (#61)')
  assert.equal(goal.activation, 'armed', 'the fixed round stands again — no orphaned objective')
  // and it is ONE-SHOT: a second held goal-edit must not re-arm what is already handed back
  const took2 = l.maybeFire('S', offer({ turnSeq: 43, goalRevision: 7, intent: 'goal-edit' }), { ...goal })
  assert.equal(took2, false)
  assert.deepEqual(restores, [1], 'the flag cleared — the loop only undoes a take it actually holds')
})

test('#626 hand-back: never arms what the loop did not take — plain holds, never-taken sessions, and disarmed goals', () => {
  const restores: number[] = []
  const l = makePromptLoop({
    followup: () => undefined, maxRounds: () => 10,
    restoreGoal: () => { restores.push(1); return true },
    log: () => undefined, warn: () => undefined,
  })
  l.setArmed('S', true)
  // goal-edit offer WITHOUT a prior takeoverAtBoundary: the driver owns its own state; hands off
  assert.equal(l.maybeFire('S', offer({ turnSeq: 5, goalRevision: 1, intent: 'goal-edit' }), { phase: 'active', activation: 'armed', revision: 1 }), false)
  assert.deepEqual(restores, [], 'no take, no hand-back — a human-disarmed goal must stay disarmed')
})

test('#626 hand-back: a fired (non-goal-edit) offer clears the take — later holds never resurrect the driver', () => {
  const goal = { phase: 'active' as const, activation: 'armed' as const, revision: 2 }
  const restores: number[] = []
  const fired: string[] = []
  const l = makePromptLoop({
    followup: (_id, text) => { fired.push(text) }, maxRounds: () => 10,
    displaceGoal: () => { goal.activation = 'disarmed'; return true },
    restoreGoal: () => { restores.push(1); return true },
    log: () => undefined, warn: () => undefined,
  })
  l.setArmed('S', true)
  l.takeoverAtBoundary('S', goal)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 9, goalRevision: 2 }), { ...goal }), true, 'the taken boundary is DRIVEN by the loop (J1 shape)')
  assert.equal(fired.length, 1)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 10, goalRevision: 2, intent: 'goal-edit' }), { ...goal }), false)
  assert.deepEqual(restores, [], 'the take was spent by the fire; the hold has nothing to undo')
})

test('#691 human stop AFTER re-arm: armed sighting stales our claim, the next disarmed halts the loop', () => {
  // The full actor sequence against one slot, in service order:
  //  1. arm the loop WITH a seam → the loop displaces the driver; it owns the disarmed state → fires.
  //  2. service later reports ARMED (human pressed goal-play) → our claim goes stale — the code
  //     comment promises 'a disarmed signal after this is a human stop'; without the clearing this
  //     row fails (it caught the bug at writing time).
  //  3. service reports DISARMED again, no displacement by us since → refuse, name it, self-disarm.
  let activation: 'armed' | 'disarmed' = 'armed'
  const fired: string[] = []
  const logs: string[] = []
  const l = makePromptLoop({
    followup: (_id, t) => { fired.push(t) }, maxRounds: () => 10,
    displaceGoal: () => { activation = 'disarmed'; return true },
    log: (m) => { logs.push(m) }, warn: (m) => { logs.push(m) },
  })
  l.setArmed('S', true)
  assert.equal(activation, 'disarmed', 'the arm displaced the driver')
  assert.equal(l.maybeFire('S', offer({ turnSeq: 1, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), true,
    'loop-owned disarm keeps the flow (the #620 ruling survives #691)')
  activation = 'armed' // the human replays
  assert.equal(l.maybeFire('S', offer({ turnSeq: 2, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), true,
    'armed fires plainly')
  activation = 'disarmed' // the human stops it
  assert.equal(l.maybeFire('S', offer({ turnSeq: 3, goalRevision: 1 }), { phase: 'active', activation, revision: 1 }), false,
    '#691: after a plain ARMED sighting, a disarmed signal is the HUMAN stopping — halt')
  assert.ok(logs.some((m) => /DISARMED/.test(m) && /NOT firing/.test(m)), `names the switch: ${logs.join(' | ').slice(0, 200)}`)
  assert.equal(l.statusOf('S').autorun, 'disarmed', 'and the slot goes with it')
})

test('#696: a refusal notifies the mirror seam at the decision moment', () => {
  // The chip must read 'loop off' the SECOND the gate self-disarms, not whenever the next
  // offer happens to push — the human's stop deserves a same-second answer. The seam is
  // deps.onRefuse: called exactly once per refusing decision, before return, with the id.
  const refusals: string[] = []
  const l = makePromptLoop({
    followup: () => undefined, maxRounds: () => 10,
    onRefuse: (id) => { refusals.push(id) },
    log: () => undefined, warn: () => undefined,
  })
  l.setArmed('S', true)
  const fired = l.maybeFire('S', offer({ turnSeq: 1, goalRevision: 1 }), { phase: 'active', activation: 'disarmed', revision: 1 })
  assert.equal(fired, false)
  assert.deepEqual(refusals, ['S'], 'the refusal echoed to the mirror seam')
  // the refusal disarmed the slot (that is the #691 rule) — a further call CANNOT fire,
  // and must not notify again: the seam speaks on REFUSING DECISIONS, not on armed-check bails.
  assert.equal(l.maybeFire('S', offer({ turnSeq: 2, goalRevision: 1 }), { phase: 'active', activation: 'armed', revision: 1 }), false,
    'self-disarm stuck: no re-fire without a human re-arm')
  assert.deepEqual(refusals, ['S'], 'the armed-check bail is not a refusal — no second echo')
  // re-arm (the human acts) and an ARMED goal: the fire passes, the seam stays silent
  l.setArmed('S', true)
  assert.equal(l.maybeFire('S', offer({ turnSeq: 3, goalRevision: 1 }), { phase: 'active', activation: 'armed', revision: 1 }), true)
  assert.deepEqual(refusals, ['S'], 'ordinary fires never noise the mirror seam')
})

test('#696 byte-pin: the index door WIRES onRefuse to the bar mirror (a seam without a caller is documentation — F12)', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  assert.ok(idx.includes('onRefuse:') && idx.includes('pushBar(sess, sessionId)'), 'index wires the refusal to pushBar — the chip flip is delivered, not intended')
})

// ─────────────── #684 (F12): the fire path consults the goal ───────────────

test('#684: a BLOCKED goal refuses the fire, disarms the slot, and says why — the predicate finally has its caller', () => {
  const logs: string[] = []
  const fired: string[] = []
  const l = makePromptLoop({
    followup: (_id, t) => { fired.push(t) }, maxRounds: () => 10,
    log: (m) => { logs.push(m) }, warn: (m) => { logs.push(m) },
  })
  l.setArmed('S', true)
  const took = l.maybeFire('S', offer({ turnSeq: 5, goalRevision: 26 }), { phase: 'blocked', activation: 'disarmed', revision: 26 })
  assert.equal(took, false, 'a blocked goal authorizes nothing')
  assert.deepEqual(fired, [], 'nothing reached the wire')
  assert.ok(logs.some((m) => m.includes('the goal is blocked') && m.includes('autorun serves the goal, not the clock')), 'the refusal is LOUD and names the authority gap (#61)')
  assert.equal(l.statusOf('S').autorun, 'disarmed', 'the slot disarms to match the bar — one predicate, both sides (F12: a mirror that disagrees is a bug)')
  // and it STAYS disarmed: the next boundary cannot re-fire without a human re-arm
  assert.equal(l.maybeFire('S', offer({ turnSeq: 6, goalRevision: 26 }), { phase: 'blocked', activation: 'disarmed', revision: 26 }), false)
  assert.ok(logs.filter((m) => m.includes('NOT firing for S — the goal is blocked')).length === 1, 'the second boundary refuses silently-by-arms, not by re-gating — the slot is already disarmed')
})

test('#684+#691: complete refuses like blocked; PAUSED+armed fires; armed active fires; disarmed refuses; unknown phases refuse', () => {
  const mk = () => {
    const fired: string[] = []
    const l = makePromptLoop({ followup: (_id, t) => { fired.push(t) }, maxRounds: () => 10, log: () => undefined, warn: () => undefined })
    l.setArmed('S', true)
    return { l, fired }
  }
  { const { l, fired } = mk()
    assert.equal(l.maybeFire('S', offer({ turnSeq: 5 }), { phase: 'complete', activation: 'disarmed', revision: 1 }), false)
    assert.equal(l.statusOf('S').autorun, 'disarmed', 'complete disarms too')
    assert.deepEqual(fired, []) }
  { const { l: lA, fired: fA } = mk()
    // #691: paused fires ONLY while armed (the #188 reversible hold survives); paused+DISARMED
    // refuses and self-disarms — the old row here fired on it, same hole as the live case.
    assert.equal(lA.maybeFire('S', offer({ turnSeq: 5 }), { phase: 'paused', activation: 'armed', revision: 1 }), true,
      'paused+armed still fires')
    assert.equal(fA.length, 1)
    assert.equal(lA.statusOf('S').autorun, 'armed', 'paused+armed does NOT disarm') }
  { const { l, fired } = mk()
    assert.equal(l.maybeFire('S', offer({ turnSeq: 5 }), { phase: 'paused', activation: 'disarmed', revision: 1 }), false,
      '#691: paused+disarmed authorizes nothing')
    assert.deepEqual(fired, [])
    assert.equal(l.statusOf('S').autorun, 'disarmed', 'the refusal self-disarms the slot') }
  { const { l, fired } = mk()
    // #691 — THE regression this file exists for: the maintainer's live loop fired [auto]
    // turns on 2026-12-01 at 18:57:08Z against exactly this signal shape (phase active,
    // activation disarmed = GoalBar 'inactive'). The old row asserted true here; the
    // maintainer symptom contradicted the design, so the design was the bug.
    assert.equal(l.maybeFire('S', offer({ turnSeq: 5 }), { phase: 'active', activation: 'disarmed', revision: 1 }), false,
      '#691: active+disarmed must NOT advance an inactive goal')
    assert.deepEqual(fired, [], 'nothing reaches the wire')
    assert.equal(l.statusOf('S').autorun, 'disarmed', 'refused AND self-disarmed, like blocked')
    // and it STAYS disarmed — no re-fire without a human re-arm
    assert.equal(l.maybeFire('S', offer({ turnSeq: 6 }), { phase: 'active', activation: 'disarmed', revision: 1 }), false)
    assert.deepEqual(fired, []) }
  { const { l } = mk()
    assert.equal(l.maybeFire('S', offer({ turnSeq: 5 }), { phase: 'quantum', activation: 'armed', revision: 1 }), false, 'an unrecognized phase is NEVER a license to fire — unknown means stop, loudly')
    assert.equal(l.statusOf('S').autorun, 'disarmed') }
})

test('#684 byte-pin: the predicate has its fire-path caller (a predicate with zero callers is documentation, not a gate — F12)', () => {
  const loop = readFileSync(path.join(ROOT, 'src', 'prompt-loop.ts'), 'utf8')
  // #691: the paused-EXCEPTION at the call site is GONE — paused+armed passes the predicate
  // itself; a call-site exception would sneak paused+disarmed past the human's stop.
  // #691: the pin follows the real gate — two-field phase/activation authority with the
  // actor exception, and NO paused- or take-based escape from a human stop.
  // #691b (F12 guard): the 0.2.75 first cut inlined the phase/activation test and left
  // goalAuthorizesAutorun an import-with-no-caller — the exact shape the pin exists to catch.
  // The wiring is restored; the pin now demands BOTH the predicate call and the phase helper.
  assert.ok(loop.includes('goalAuthorizesAutorun(goal)') && loop.includes('goalPhaseAlive(goal)'), 'maybeFire consults the shared predicate and the shared phase rule — pin fails if either is inlined away (F12)')
  assert.ok(!loop.includes("goal.phase !== 'paused'"), '#691: the old paused-EXCEPTION at the call site must never come back')
  const state = readFileSync(path.join(ROOT, 'src', 'prompt-state.ts'), 'utf8')
  assert.match(state, /goalAuthorizesAutorun\(goal: \{ phase: string; activation\?: string \} \| null\)/, 'the predicate accepts both goal views — one rule, no second copy')
})
