/**
 * Autorun is a loop with a budget and an off switch (#113), and every rule here is copied from the host goal
 * driver's observed semantics rather than invented: starts disarmed, one fire per offer, a human takes the
 * wheel, and a cap that cannot be re-armed past.
 */
import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { makePromptLoop, suggestPromptMessage, SUGGESTED_ID_PREFIX } from '../../src/prompt-loop.ts'
import type { PromptSuggestionState } from '../../src/prompt-state.ts'

const ready = (turnSeq: number, text = 'Run the plane.'): PromptSuggestionState =>
  ({ status: 'ready', text, turnSeq, error: '', at: 'now' })

function world(opts: { maxRounds?: number } = {}) {
  const fired: Array<{ id: string; text: string }> = []
  const logs: string[] = []
  const warns: string[] = []
  const loop = makePromptLoop({
    followup: (id, text) => { fired.push({ id, text }) },
    maxRounds: () => opts.maxRounds ?? 3,
    log: (m) => { logs.push(m) },
    warn: (m) => { warns.push(m) },
  })
  return { loop, fired, logs, warns }
}

test('nothing fires until a human arms it, and arming alone fires nothing (#113)', () => {
  const w = world()
  assert.equal(w.loop.maybeFire('S', ready(10)), false, 'disarmed by construction — a restart cannot resume a loop')
  assert.equal(w.loop.statusOf('S').autorun, 'disarmed')
  w.loop.setArmed('S', true)
  assert.equal(w.fired.length, 0, 'arming is a promise about the NEXT offer, not a trigger for a stale one')
  assert.equal(w.loop.maybeFire('S', ready(10)), true, 'and the offer on screen is then fair game')
  assert.equal(w.fired[0]!.text, 'Run the plane.')
})

test('one offer fires exactly once, however many pulls ask (#113)', () => {
  const w = world()
  w.loop.setArmed('S', true)
  const offer = ready(10)
  w.loop.maybeFire('S', offer)
  w.loop.maybeFire('S', offer)
  w.loop.maybeFire('S', offer)
  assert.equal(w.fired.length, 1, 'a retry storm would be the same bug the ghost had, one layer down')
  w.loop.maybeFire('S', ready(24))
  assert.equal(w.fired.length, 2, 'a NEW turn is a new offer')
})

test('a human prompt disarms the loop; the budget survives re-arming (#113)', () => {
  const w = world({ maxRounds: 2 })
  w.loop.setArmed('S', true)
  w.loop.maybeFire('S', ready(1))
  w.loop.maybeFire('S', ready(2))
  assert.equal(w.loop.statusOf('S').fired, 2)
  assert.equal(w.loop.disarmForHuman('S'), 'disarmed')
  assert.equal(w.loop.maybeFire('S', ready(3)), false, 'nothing fires after the human took over')
  assert.ok(w.logs.some((l) => l.includes('human prompt')), 'and it says why')

  w.loop.setArmed('S', true)
  const warnsBefore = w.warns.length
  assert.equal(w.loop.maybeFire('S', ready(4)), false, 're-arming does not buy a fresh budget')
  assert.equal(w.warns.length, warnsBefore + 1, 'the cap reports itself instead of silently going quiet')
  assert.match(w.warns[warnsBefore]!, /promptMaxRounds/)
})

test("#522: fired prompts ride the human lane with an [auto] marker — the maintainer's delegation, superseding #113 (policy flip recorded, not deleted)", () => {
  const data = suggestPromptMessage('Land #114.', 'session-41', 41)
  assert.equal(data.role, 'user')
  // #718: the id is UNIQUE per message — `suggested-<session>-t<turnSeq>` — because the live
  // conversation fold is id-keyed and twelve rows under one id made new messages relocate old
  // nodes instead of appearing (the maintainer's disappeared suggestion rows). Producer identity stays
  // the PREFIX every listener checks with startsWith.
  assert.equal(data.id, 'suggested-session-41-t41', 'identified AND unique per round')
  assert.ok(data.id.startsWith('suggested-'), 'the #532 prefix rule holds')
  assert.notEqual(suggestPromptMessage('Land #114.', 'session-41', 42).id, data.id, 'the next round is a different message')
  assert.ok(String(suggestPromptMessage('x', 'session-41', null).id).startsWith('suggested-session-41-t'), 'a null seq still mints a prefixed unique id')
  // #113's old policy was kind 'plugin:dsh-chapters' + form 'notice' — legal, and invisible on every
  // host surface, which produced three UI defects in one day (#518/#520/#521). #522: the principal's
  // own lane, provenance in the text. The trade (goal-edit authority inside fired turns) is accepted
  // on the issue; goal-edit OFFERS still never auto-fire, and 'goal' kind stays forbidden.
  assert.equal((data.source as Record<string, string>).kind, 'user', 'the delegation decision, verbatim on #522')
  assert.equal((data.source as Record<string, string>).form, undefined, 'no form field on a human-lane message')
  assert.deepEqual(data.content, [{ type: 'text', text: '[auto] Land #114.' }], 'the marker is part of the message')
  assert.notEqual((data.source as Record<string, string>).kind, 'goal', 'nor impersonate the goal driver — that line did not move')

  // NOTE, kept because it records a correction: an earlier version of this row asserted that an empty id
  // throws. It cannot — the id is composed as `suggested-${id}-t${turnSeq}`, so it is never empty the caller
  // passes. That is a fabricated failing case, the exact habit this repo keeps having to root out, so the
  // real protection here is that `assertKernelAcceptedUserMessage` runs at all: it refused my invented
  // `form: 'prompt-suggestion'` and forces any future variant to fail at the authorship boundary instead of
  // at row admission inside the host.
})

// #188 — the budget is a governor for open-ended iteration, not a guillotine for a goal.
test('#697: with a goal PRESENT the budget is never reached — the gate decides every boundary first (#700 supersedes the goal-bounded suspension)', () => {
  const fired: string[] = []
  const loop = makePromptLoop({
    followup: (id, text) => { fired.push(`${id}:${text}`) },
    maxRounds: () => 2,
    log: () => undefined, warn: () => undefined,
  })
  loop.setArmed('s1', true)
  const offer = (n: number): PromptSuggestionState => ({ status: 'ready', text: `step ${n}`, turnSeq: n, error: '', at: 'now', intent: 'worker-step', goalRevision: 1 })
  const activeGoal = { phase: 'active' as const, activation: 'armed' as const, revision: 1 }
  // #700: an armed goal is driven by ITS OWN driver; the loop yields and the cap never counts
  // a yielded boundary — the old row fired two rounds and suspended the cap past them.
  assert.equal(loop.maybeFire('s1', offer(1), activeGoal), false, 'yielded: the driver turns, the loop does not')
  assert.equal(loop.maybeFire('s1', offer(2), activeGoal), false)
  assert.equal(loop.maybeFire('s1', offer(3), activeGoal), false, 'three boundaries, zero of the two-round cap spent')
  assert.equal(loop.statusOf('s1').autorun, 'armed', 'yielding never consumes or disarms the slot')
  assert.deepEqual(fired, [], 'the goal is pursued — by the driver, with fixed rounds and its own max_goal_rounds bound')
  assert.equal(loop.maybeFire('s1', offer(4), { phase: 'active', activation: 'disarmed', revision: 1 }), false, 'a stopped goal HALTS the slot outright')
  assert.equal(loop.statusOf('s1').autorun, 'disarmed')
  loop.setArmed('s1', true)
  assert.equal(loop.maybeFire('s1', offer(5), null), true, 'no goal: the loop drives, and the cap governs THIS loop')
  assert.equal(loop.maybeFire('s1', offer(6), null), true)
  assert.equal(loop.maybeFire('s1', offer(7), null), false, 'cap spent (2 of 2): open-ended iteration stops, as before')
  assert.equal(fired.length, 2)
})

test('#852: an active+armed goal with prompt suggestions enabled is effectively armed without a click; it neither fires a turn nor writes activation', () => {
  const fired: string[] = []
  let goal: { phase: 'active' | 'paused' | 'blocked' | 'complete'; activation: 'armed' | 'disarmed'; revision: number } | null =
    { phase: 'active', activation: 'armed', revision: 1 }
  let enabled = true
  const loop = makePromptLoop({
    followup: (id, text) => { fired.push(`${id}:${text}`) },
    maxRounds: () => 2,
    goalSignal: () => goal,
    promptEnabled: () => enabled,
    log: () => undefined, warn: () => undefined,
  })
  const offer = (n: number): PromptSuggestionState => ({ status: 'ready', text: `step ${n}`, turnSeq: n, error: '', at: 'now', intent: 'worker-step', goalRevision: 1 })
  assert.equal(loop.statusOf('S').autorun, 'armed', 'active+armed + enabled prompts is the automatic arm')
  assert.equal(loop.maybeFire('S', offer(1), goal), false, 'the goal driver starts the round; the loop still starts no turn')
  assert.equal(fired.length, 0)
  assert.equal(loop.disarmForHuman('S'), 'armed', 'a typed prompt clears the manual switch, not the goal automatic authorization')
  assert.equal(loop.setArmed('S', false).autorun, 'armed', 'autorun off cannot override the active goal automatic mode')
  assert.equal(loop.statusOf('S').autorun, 'armed')

  goal = { phase: 'paused', activation: 'armed', revision: 2 }
  assert.equal(loop.statusOf('S').autorun, 'disarmed', 'paused goal ends the automatic arm; the manual switch is already off')
  goal = { phase: 'active', activation: 'disarmed', revision: 3 }
  assert.equal(loop.statusOf('S').autorun, 'disarmed', 'a stopped goal is not an automatic arm')
  goal = { phase: 'active', activation: 'armed', revision: 4 }
  enabled = false
  assert.equal(loop.statusOf('S').autorun, 'disarmed', 'prompt suggestions switched off end it too')
  enabled = true
  assert.equal(loop.statusOf('S').autorun, 'armed', 'suggestions back on: the live goal authorizes again')
  loop.setArmed('S', true)
  goal = null
  assert.equal(loop.statusOf('S').autorun, 'armed', 'the manual arm survives once the goal is cleared')
})

test('with NO goal the budget governs exactly as before', () => {
  const loop = makePromptLoop({ followup: () => {}, maxRounds: () => 1, goalSignal: () => null })
  loop.setArmed('s2', true)
  const offer = (n: number): PromptSuggestionState => ({ status: 'ready', text: `step ${n}`, turnSeq: n, error: '', at: '', intent: 'worker-step', goalRevision: null })
  assert.equal(loop.maybeFire('s2', offer(1), null), true)
  assert.equal(loop.maybeFire('s2', offer(2), null), false, 'open-ended iteration stays bounded')
})


// #505: the maintainer's rule — no wall nobody can raise. cap <= 0 is UNLIMITED by contract.
test('#505: maxRounds 0 fires past every old ceiling until a real brake (human, off, ceiling>0) stops it', () => {
  const w = world({ maxRounds: 0 })
  w.loop.setArmed('S', true)
  for (let i = 1; i <= 30; i++) {
    assert.equal(w.loop.maybeFire('S', ready(i)), true, `round ${String(i)} still fires — no 24-wall`)
  }
  assert.equal(w.loop.statusOf('S').fired, 30)
  assert.ok(w.logs.some((l: string) => l.includes('of ∞')), 'the log states the truth it ran with')
  assert.equal(w.loop.disarmForHuman('S'), 'disarmed', 'the human remains a brake — unlimited is not unreachable')
})

test('#522: the marker is applied exactly once and only at message construction', () => {
  const once = suggestPromptMessage('[auto] already marked.', 's1')
  assert.equal((once.content as [{ text: string }])[0].text, '[auto] already marked.', 'never [auto] [auto]')
  const clean = suggestPromptMessage('plain offer', 's2')
  assert.equal((clean.content as [{ text: string }])[0].text, '[auto] plain offer')
})

// #532: the self-disarm landmine. Since #522 fired prompts are user-kind user/messages; the
// human-typed listener must key on the PRODUCER ID, not the kind, or autorun disarms itself
// after its first fire. These rows pin both arms of the distinction.
test('#532: fired prompts carry the suggested- producer prefix; suggestPromptMessage is the only minter', () => {
  const m = suggestPromptMessage('Do the next step.', 'sess-9') as { id: string; source: { kind: string } }
  assert.ok(m.id.startsWith(SUGGESTED_ID_PREFIX), `producer identity present (${m.id})`)
  assert.equal(m.source.kind, 'user', '#522 visibility stands — the fix must NOT undo the lane choice')
})

test('#532: the disarm listener excludes suggested- ids — code-shaped, one site, humans still disarm', () => {
  const idx = readFileSync(new URL('../../src/index.ts', import.meta.url), 'utf8')
  const code = idx.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  assert.equal(code.split('promptBar.disarmHuman(').length - 1, 1, 'ONE disarm site — no second listener that could re-introduce the landmine')
  const site = code.slice(code.indexOf("event?.type === 'user/message' && event.data?.source?.kind === 'user'"), code.indexOf('promptBar.disarmHuman('))
  // #743: the inline prefix check became the shared predicate — the cache key and the director-input
  // cut ask the same question, and three inline copies are three drift chances (#59).
  assert.ok(site.includes('isSuggestedProducer('), 'the exclusion predicate rides the same condition as the kind check')
})
