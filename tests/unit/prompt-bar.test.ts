/**
 * The Suggested Next Step bar's decisions, pure and un-React'd (#113) — the same discipline as
 * `prompt-ghost.ts` had, and the same reason: everything the maintainer complained about (firing at the
 * wrong time, shouting a refusal, an offer that can't be read or acted on) is a DECISION, and a decision
 * belongs where a row can pin it.
 *
 * State split mirrors the goal bar exactly: `status`/`text`/`turnSeq` are the server's durable facts,
 * `autorun`/`expanded` are process-local intent and are never persisted.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { barLabel, barVisible, rowTooltip, initialBarState, parseBarAutorun, promptBarReducer, shouldAutoFire, stateFromCache, pushEventsOf, deriveRunning, chipFor, goalDrivesTurn, resolveSessionGoal, listRowCell, snapshotProjectionFold } from '../../src/client/prompt-bar.ts'

test('labels and visibility: analyzing, ready, failed, and the silence cases', () => {
  let s = promptBarReducer(initialBarState(), { t: 'polled', status: 'analyzing' })
  assert.equal(barLabel(s), 'Analyzing situation…')
  assert.equal(barVisible(s), true, 'the bar appears as soon as work is in flight — that is the goal bar behavior')

  s = promptBarReducer(s, { t: 'polled', status: 'ready', text: 'Land #114 and cut 0.2.2.', turnSeq: 41 })
  assert.equal(barLabel(s), null, '#850: ordinary ready offers carry no status label — the prompt is the state')

  const failed = promptBarReducer(s, { t: 'polled', status: 'failed', error: 'model call failed (503)', turnSeq: 41 })
  assert.equal(barLabel(failed), null, 'failed carries no label either; the error span is the delta')
  assert.equal(failed.error, 'model call failed (503)', 'a detected failure is a DELIVERED failure (#61) — never a blank row')

  assert.equal(barVisible(promptBarReducer(s, { t: 'polled', status: 'off' })), false, 'off renders nothing')
})

test('expanding is a reading action; collapsing keeps the offer, and only an armed bar may auto-fire', () => {
  let s = promptBarReducer({ ...initialBarState('armed'), status: 'ready', text: 'Do the thing.', turnSeq: 7 }, { t: 'polled', status: 'ready', text: 'Do the thing.', turnSeq: 7 })
  // The row that pins the DEFAULT is the one that matters: a fresh bar is never armed (#113 spec — nothing
  // autoruns that a human did not opt into). Expanding is orthogonal to that.
  assert.equal(initialBarState().autorun, 'disarmed', 'disarmed by construction; `armed` must be opted into')
  s = promptBarReducer(s, { t: 'expand' })
  assert.equal(s.expanded, true)
  assert.equal(shouldAutoFire({ ...s, running: false }), true, 'armed + ready + idle fires; the component then does setDraft→submit')

  const collapsed = promptBarReducer(s, { t: 'collapse' })
  assert.equal(collapsed.expanded, false, 'collapsing keeps the offer — it does not dismiss it')
  assert.equal(collapsed.text, 'Do the thing.', 'and keeps its text: dismissal is a different event entirely')
})

test('autorun fires only when armed, ready, idle, and not hiding this turn', () => {
  const ready = { ...initialBarState(), status: 'ready' as const, text: 'Go.', turnSeq: 9 }
  assert.equal(shouldAutoFire({ ...ready, running: false }), false, 'disarmed by default — nothing autoruns a human did not opt into')
  assert.equal(shouldAutoFire({ ...ready, autorun: 'armed', running: false }), true)
  assert.equal(shouldAutoFire({ ...ready, autorun: 'armed', running: true }), false, 'never while a turn is running')
  assert.equal(shouldAutoFire({ ...ready, autorun: 'armed', running: false, hiddenTurnSeq: 9 }), false, 'a suspended offer stays suspended')
})

test('a human prompt suspends autorun and hides that offer, but later turns still suggest', () => {
  let s = promptBarReducer({ ...initialBarState('armed'), status: 'ready', text: 'Go.', turnSeq: 9 }, { t: 'polled', status: 'ready', text: 'Go.', turnSeq: 9 })
  s = promptBarReducer(s, { t: 'human/prompt' })
  assert.equal(s.autorun, 'disarmed', 'the human took the wheel — autorun yields until re-armed')
  assert.equal(s.hiddenTurnSeq, 9, 'the offer that was on screen is dismissed, not left dangling')
  const next = promptBarReducer(s, { t: 'polled', status: 'ready', text: 'Continue?', turnSeq: 12 })
  assert.equal(barVisible(next), true, 'a NEW turn is a fresh offer')
  assert.equal(next.autorun, 'disarmed', 'and it does not silently re-arm')
})

test('the goal completes: autorun disarms itself, per spec', () => {
  const armed = { ...initialBarState('armed'), status: 'ready' as const, text: 'Go.', turnSeq: 3 }
  const done = promptBarReducer(armed, { t: 'goal', phase: 'complete' })
  assert.equal(done.autorun, 'disarmed', 'the suggestion loop served a purpose; when the purpose ends, it stops')
  assert.equal(shouldAutoFire({ ...armed, running: false, goalPhase: 'complete' }), false)
  assert.equal(promptBarReducer(armed, { t: 'goal', phase: 'active' }).autorun, 'armed', 'an active goal runs ALONGSIDE it, not instead of it')
})

test('off hides and keeps the model, so back-on is one action', () => {
  const on = { ...initialBarState('armed'), status: 'ready' as const, text: 'Go.', turnSeq: 3 }
  const off = promptBarReducer(on, { t: 'off' })
  assert.equal(barVisible(off), false)
  assert.equal(off.status, 'off')
  assert.equal(off.text, null, 'the stale offer is dropped, not kept out of sight to be resumed later')
})



/**
 * Autorun's idle edge, derived from the hook shape the dock actually receives (#113).
 *
 * The gate must fail SAFE: `unknown` means "do not start a turn the human did not ask for", and conflating
 * unknown with idle would let the loop fire blind. These rows exist because my first implementation waited for
 * a scalar `props.running` that no host supplies, so the feature reported itself unavailable forever.
 */
test('deriveRunning folds every host shape, and keeps unknown unknown', async () => {
  const { deriveRunning } = await import('../../src/client/prompt-bar.ts')
  assert.equal(deriveRunning('running'), true)
  assert.equal(deriveRunning('idle'), false)
  assert.equal(deriveRunning({ status: 'streaming' }), true)
  assert.equal(deriveRunning({ state: 'waiting' }), false)
  assert.equal(deriveRunning({ running: true }), true)
  assert.equal(deriveRunning(undefined), undefined, 'absent hook result is unknown, never idle')
  assert.equal(deriveRunning(null), undefined)
  assert.equal(deriveRunning('something else entirely'), undefined, 'an unrecognized word is not evidence of idle')
  assert.equal(deriveRunning({}), undefined)
})

test('#188: a BLOCKED goal disarms autorun and blocks firing, exactly like a completed one — both planes stop together', () => {
  const armed = promptBarReducer({ ...initialBarState('armed'), status: 'ready', text: 'step', turnSeq: 1 }, { t: 'goal', phase: 'blocked' })
  assert.equal(armed.autorun, 'disarmed', 'a loop firing offers at a blocked goal outlived its purpose')
  assert.equal(armed.goalPhase, 'blocked')
  const ready = { ...initialBarState('armed'), status: 'ready' as const, text: 'step', turnSeq: 1, goalPhase: 'blocked' as const }
  assert.equal(shouldAutoFire(ready), false, 'and the fire predicate agrees with the reducer')
})



test('#282: a turn start clears the offer, collapses, and shows the running line', () => {
  const ready = { ...initialBarState(), status: 'ready' as const, text: 'run the tests', turnSeq: 5, expanded: true }
  const r = promptBarReducer(ready, { t: 'running', running: true })
  assert.equal(r.running, true)
  assert.equal(r.text, null, 'the offer is gone — acting on a stale suggestion is how a bar lies')
  assert.equal(r.expanded, false, 'and collapsed')
  assert.equal(barLabel(r), 'Agent running…', 'the shortened running line (#850)')
  assert.equal(barVisible(r), true, 'the running line shows even with empty text')
  const back = promptBarReducer(r, { t: 'running', running: false })
  assert.equal(back.running, false)
  assert.equal(back.text, null, 'stays cleared until a fresh poll lands the new offer')
  const same = promptBarReducer(r, { t: 'running', running: true })
  assert.equal(same, r, 'idempotent: a repeat edge returns the SAME object — no render-loop fuel')
  const offBar = promptBarReducer({ ...initialBarState(), status: 'off' as const }, { t: 'running', running: true })
  assert.equal(barVisible(offBar), false, 'an OFF session never shows the running line — not relevant, not visible (#208 stands)')
})

test('#285: polled is supreme over the local running fold — edgeless hosts can never be stranded in it', () => {
  const running = promptBarReducer({ ...initialBarState(), status: 'ready' as const, text: 'x', turnSeq: 1 }, { t: 'running', running: true })
  assert.equal(running.running, true)
  const idle = promptBarReducer(running, { t: 'polled', status: 'idle' })
  assert.equal(idle.running, false, 'the run-consumed row pulled back as idle ends the running line')
  const analyzed = promptBarReducer(running, { t: 'polled', status: 'analyzing' })
  assert.equal(analyzed.running, false, 'and a generation already underway replaces it')
  const ready = promptBarReducer(running, { t: 'polled', status: 'ready', text: 'next step', turnSeq: 2 })
  assert.equal(ready.running, false, 'the fresh offer replaces the running line')
  assert.equal(ready.text, 'next step', 'and Run is armed for the NEW step only')
  const off = promptBarReducer(running, { t: 'polled', status: 'off' })
  assert.equal(off.running, false, 'even the off arm retires it — no half-state survives a wire answer')
})

test('#203: stateFromCache folds cached wire events back through the SAME reducer — no second fold path to drift', () => {
  const st = stateFromCache({ t: 'polled', status: 'ready', text: 'ship it', turnSeq: 7, intent: 'worker-step' }, 'armed')
  assert.equal(st.status, 'ready')
  assert.equal(st.text, 'ship it')
  assert.equal(st.turnSeq, 7)
  assert.equal(st.intent, 'worker-step')
  assert.equal(st.autorun, 'armed')
  const off = stateFromCache({ t: 'polled', status: 'off' }, null)
  assert.equal(off.status, 'off')
  assert.equal(off.autorun, 'disarmed')
})



test('#194: a pushed payload becomes the same reducer events the pull path uses — and nothing unrecognised ever folds', () => {
  const good = { v: 1, status: 'ready', text: 'ship it', turnSeq: 9, error: '', intent: 'goal-edit', autorun: 'armed' }
  const evs = pushEventsOf(good)
  assert.ok(evs !== null)
  const st = promptBarReducer(promptBarReducer(initialBarState(), evs.polled), evs.autorun)
  assert.equal(st.status, 'ready')
  assert.equal(st.text, 'ship it')
  assert.equal(st.turnSeq, 9)
  assert.equal(st.intent, 'goal-edit', 'a pushed GOAL: classification still holds the offer for the keystroke')
  assert.equal(st.autorun, 'armed')
  assert.equal(pushEventsOf({ v: 2, status: 'ready', text: 'x' }), null, 'a future version never folds')
  assert.equal(pushEventsOf(null), null)
  assert.equal(pushEventsOf({ v: 1, status: 'bogus', text: 'x' }), null, 'an unknown status is ignored, not guessed at')
  // analyzing with no text is honest progress, not a malformed push — the earlier draft of this row
  // asserted a value against ITSELF (a tautology is a row that can never fail, which is worse than no row)
  const analyzing = pushEventsOf({ v: 1, status: 'analyzing' })
  assert.ok(analyzing !== null)
  assert.deepEqual(analyzing.polled, { t: 'polled', status: 'analyzing' })
})

test('#194: deriveRunning folds the useSession snapshot — the seat the contract names', () => {
  // The precedence expression itself (scalar → snapshot → unknown) lives in the dock as ONE
  // expression, pinned by the source-scan row in prompt-dock-placement.test.ts; these arms pin the
  // snapshot fold. A second pure helper for the same decision was removed — #59.
  assert.equal(deriveRunning({ running: true }), true)
  assert.equal(deriveRunning({ running: false }), false)
  assert.equal(deriveRunning(undefined), undefined, 'no snapshot: unknown stays unknown')
})



test('#218: pushEventsOf arms — turnSeq/error defaults and the goalRevision field ride the payload', () => {
  const evs = pushEventsOf({ v: 1, status: 'failed', text: '', turnSeq: 5, error: 'the model call failed', intent: 'worker-step', goalRevision: 3, autorun: 'armed' })
  assert.ok(evs !== null)
  const st = promptBarReducer(promptBarReducer(initialBarState(), evs.polled), evs.autorun)
  assert.equal(st.status, 'failed')
  assert.ok((st.error ?? '').includes('model call'), 'the error rides the pushed event')
  assert.equal(st.autorun, 'armed')
  const noTurn = pushEventsOf({ v: 1, status: 'ready', text: 'x' })
  assert.ok(noTurn !== null, 'a payload without turnSeq/goalRevision is still accepted (defaults)')
  const st2 = promptBarReducer(initialBarState(), noTurn.polled)
  assert.equal(st2.turnSeq, null, 'absent turnSeq defaults to null')
  assert.equal(pushEventsOf(undefined), null)
  assert.equal(pushEventsOf('string'), null)
  assert.ok(pushEventsOf({ v: 1, status: 'ready', text: 'x', intent: 'bogus' } as unknown) !== null, 'an unknown intent defaults to worker-step — the payload gate is version + status, not every field')
})







test('#243: the click-to-expand contract — expand never hides, and a re-pull of the same row keeps it visible', () => {
  // The maintainer's report: clicking the prompt text made the WHOLE bar disappear. Ruled in here:
  // the reducer path must be innocent — expand flips a flag; `polled` with the SAME facts keeps the
  // row visible; only off/dismiss-empty-ready hide. If this stays green while the field fails, the
  // fault is render-side (stale bundle or a throw), which is what #243's reproduction plan checks.
  const ready = { t: 'polled', status: 'ready', text: 'run the tests', turnSeq: 12 } as const
  let s = promptBarReducer(initialBarState(), ready)
  assert.equal(barVisible(s), true, 'a ready offer renders')
  s = promptBarReducer(s, { t: 'expand' })
  assert.equal(barVisible(s), true, 'expanding keeps it rendering')
  // a sanctioned re-read of the same durable row after the click (the state verb answers from peekRow)
  s = promptBarReducer(s, ready)
  assert.equal(barVisible(s), true, 're-folding the identical row does not hide the bar')
  assert.equal(s.text, 'run the tests', 'and the offer survives the click intact')
})

test('#300: a goal-edit offer REPLACES the label text — the row has one message slot', () => {
  const goalEdit = { ...initialBarState(), status: 'ready' as const, text: 're-cut the objective', turnSeq: 3, intent: 'goal-edit' as const }
  assert.equal(barLabel(goalEdit), 'Goal edit — run it yourself', 'the label slot carries the protocol fact')
  const worker = { ...goalEdit, intent: 'worker-step' as const }
  assert.equal(barLabel(worker), null, '#850: ordinary ready offers carry no label — the goal-edit text owns the slot when it applies')
  const running = { ...goalEdit, running: true }
  assert.ok(barLabel(running) !== 'Goal edit — run it yourself', 'the running line still outranks: while a turn runs, that IS the message')
})


test('#309: rowTooltip states the click outcome AND the empty-composer precondition, per state', () => {
  assert.equal(rowTooltip(false, false), 'Click to expand the full suggested prompt', 'collapsed: the reading invite')
  assert.equal(rowTooltip(false, true), 'Click to expand the full suggested prompt', 'collapsed: the composer state is invisible until it matters')
  assert.equal(rowTooltip(true, false), 'Click to send this prompt to the chat input for editing', 'expanded + empty: the gesture, unchanged')
  assert.equal(rowTooltip(true, true), 'Clear existing prompt to send this prompt to chat input', 'expanded + occupied: the precondition, named')
})


// ─────────────── #429: the FIRST-PULL bounded retry — the promise the comments made, as code ───────────────
//
// The flake, measured (2026-11-19): prompt-revival failed the mount-pull seam assertion twice — once
// in a local CHAIN run, once in CI's chain (both loaded contexts) — while the SAME head passed 10/10
// solo locally, passed on CI re-run, and #427's identical code passed CI. The mechanism hides in a
// silent early return: refresh() exits at `exec === undefined` BEFORE any pull when the dock mounts
// during composer-verb hydration; no wire node, no answer, and under the quiet cadence (#229)
// NOTHING ever asks the mount again. Two comments describe the missing mechanism (:240 'Retry ceiling
// for the FIRST pull only, in attempts and spacing', :410 'Retry until SOMETHING answers') — prose
// with no code is how a starved bar becomes a mystery leg failure. These rows pin the ONE predicate;
// the dock wiring row lives in wiring-truth, because 'a gate you only read is a gate you have not
// tested'.




// #497: the retry loop was the THIRD writer of the maintainer's reload pair (log: command/run
// 'chapters-prompt state' 23s after mount on 0.2.48 — the mount tick was correctly silent, the
// retry chased an answer the projection already owned). The predicate now knows both truths.

test('#620: the WIRE running state renders the #282 sentence from the row, not only the local overlay', () => {
  const s = promptBarReducer(initialBarState(null), { t: 'polled', status: 'running', turnSeq: null } as never)
  assert.equal(s.status, 'running', 'the polled fold carries it')
  assert.equal(s.text, null, 'no offer text on a running row')
  assert.equal(barVisible(s), true, 'visible — running is not off')
  assert.equal(barLabel(s), 'Agent running…', 'same words as the overlay — one sentence, two sources (#850)')
})

// ─────────────── #665 goal chip ───────────────

test('#665/#697/#700 chipFor: BAR TRUTH — goal state outranks the slot; the loop words live only where no goal exists', () => {
  // #700 (maintainer ruling, third escalation): \"It said loop-driven when I stopped it.\" The
  // chip now renders the GOAL's word whenever a goal is present; the plugin never writes the
  // goal's activation, so 'disarmed' has exactly one author — the human — and the word for it
  // is 'goal stopped'. The split mirrors the server gate (goalDriverOwnsTheTurn) by name.
  const G = (phase: string, activation?: 'armed' | 'disarmed') => ({ phase, revision: 24, objective: 'x', ...(activation === undefined ? {} : { activation }) })
  assert.deepEqual(chipFor(G('active', 'armed'), true), { word: 'goal-driven', tone: 'warn' }, 'active+armed: the DRIVER turns; a slot armed alongside only offers — the goal word outranks it')
  assert.deepEqual(chipFor(G('active', 'armed'), false), { word: 'goal-driven', tone: 'warn' }, 'the slot flag cannot demote an active armed goal')
  assert.deepEqual(chipFor(G('active', 'disarmed'), true), { word: 'goal stopped', tone: 'danger' }, 'THE REPORTED LIE: a stopped goal with the slot still armed must NEVER read loop-driven')
  assert.deepEqual(chipFor(G('active', 'disarmed'), false), { word: 'goal stopped', tone: 'danger' }, 'and never loop off — the goal is what is stopped here, not the loop')
  assert.equal(chipFor(G('active'), true), null, 'activation unknown (old record, no service read): silence, never a guessed word')
  assert.deepEqual(chipFor(G('paused'), true), { word: 'paused', tone: 'danger' }, 'paused keeps its own goal word — also halts the loop (#700 deletes the #684 paused exception)')
  assert.deepEqual(chipFor(G('blocked'), true), { word: 'blocked', tone: 'danger' }, 'blocked keeps its word regardless of the loop flag')
  assert.deepEqual(chipFor(G('complete'), false), { word: 'completed', tone: 'success' }, 'completed stays green')
  assert.deepEqual(chipFor(null, true), { word: 'loop-driven', tone: 'warn' }, 'no goal: the slot IS the truth — #700 gives the no-goal pill its word back')
  assert.deepEqual(chipFor(null, false), { word: 'loop off', tone: 'idle' }, 'no goal, disarmed: the honest gray')
  assert.equal(chipFor(G('unknown-future'), true), null, 'a phase this version does not know renders silence')
})

test('#852: goalDrivesTurn hides the manual actions exactly when the resolved goal is active+armed', () => {
  const G = (phase: string, activation?: 'armed' | 'disarmed') => ({ phase, revision: 24, objective: 'x', ...(activation === undefined ? {} : { activation }) })
  assert.equal(goalDrivesTurn(G('active', 'armed')), true, 'a started active goal owns the rounds')
  assert.equal(goalDrivesTurn(G('active', 'disarmed')), false, 'a stopped goal returns the buttons')
  assert.equal(goalDrivesTurn(G('paused')), false, 'paused returns the buttons')
  assert.equal(goalDrivesTurn(G('blocked')), false, 'blocked returns the buttons')
  assert.equal(goalDrivesTurn(G('complete')), false, 'completed returns the buttons')
  assert.equal(goalDrivesTurn(G('active')), false, 'unknown activation is never guessed (buttons stay visible)')
  assert.equal(goalDrivesTurn(null), false, 'no goal: all controls available')
  assert.equal(goalDrivesTurn(undefined), false, 'unknown goal channel: all controls available')
})

test('#852/#697: resolveSessionGoal prefers seat -> row -> folded and borrows activation only on matching phase+revision', () => {
  const folded = { phase: 'active', revision: 3, objective: 'obj', activation: 'armed' as const }
  const seat = { goal: { phase: 'active', revision: 3, objective: 'obj' } }
  assert.deepEqual(resolveSessionGoal(seat, undefined, folded), folded, 'seat lacks activation: borrowed from the pushed record when it describes the same goal')
  assert.deepEqual(resolveSessionGoal(seat, undefined, { ...folded, revision: 2 }), { phase: 'active', revision: 3, objective: 'obj' }, 'stale revision never lends activation across a re-cut')
  assert.deepEqual(resolveSessionGoal({ ...seat, goal: { phase: 'paused', revision: 3, objective: 'obj' } }, undefined, folded), { phase: 'paused', revision: 3, objective: 'obj' }, 'stale phase never lends activation')
  assert.deepEqual(resolveSessionGoal(undefined, { phase: 'active', revision: 4, objective: 'row', activation: 'armed' }, folded), { phase: 'active', revision: 4, objective: 'row', activation: 'armed' }, 'row cell can carry activation itself')
  assert.equal(resolveSessionGoal(null, undefined, folded), null, 'authoritative no-goal seat beats a stale folded goal')
})


test('#665: the reducer stores the goal and the terminal phases disarm autorun — the SAME rule as the goal event', () => {
  const armed = { ...initialBarState('armed'), status: 'idle' as const }
  const s1 = promptBarReducer(armed, { t: 'polled', status: 'idle', sessionGoal: { phase: 'active', revision: 9, objective: 'o' } })
  assert.deepEqual(s1.sessionGoal, { phase: 'active', revision: 9, objective: 'o' })
  assert.equal(s1.autorun, 'armed', 'active goals run ALONGSIDE autorun (#203 stands)')
  const s2 = promptBarReducer(s1, { t: 'polled', status: 'idle', sessionGoal: { phase: 'complete', revision: 9, objective: 'o' } })
  assert.equal(s2.autorun, 'disarmed', 'a completed goal stops the loop that served it')
  assert.equal(s2.goalPhase, 'complete', 'the legacy goalPhase field rides the same fold — no second truth')
})

test('#665: push payload sessionGoal rides the polled event; legacy records leave the chip untouched', () => {
  const evs = pushEventsOf({ v: 1, status: 'ready', text: 't', turnSeq: 3, error: '', intent: 'worker-step', goalRevision: null, autorun: 'armed', at: 'x', sessionGoal: { phase: 'paused', revision: 3, objective: 'obj' } })
  assert.deepEqual((evs?.polled as { sessionGoal?: unknown }).sessionGoal, { phase: 'paused', revision: 3, objective: 'obj' })
  const legacy = pushEventsOf({ v: 1, status: 'ready', text: 't', turnSeq: 3, error: '', intent: 'worker-step', goalRevision: null, autorun: 'armed', at: 'x' })
  assert.equal('sessionGoal' in (legacy?.polled as object), false, 'undefined on old records = NO CHANGE, never null')
})
