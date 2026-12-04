/**
 * `/chapters-prompt run` — the bar's Run button is a command, not a keystroke (#113).
 *
 * Why this plane owns it: the composer-write path (`inputActions.setDraft`) is accepted by the host and does
 * not put text in the editor on this build — measured twice — while the plugin's one dependable human-authored
 * submission is the same follow-up autorun already uses. So Run must go through the command plane, and that
 * path has to refuse in the two ways that matter: with no session scope, and with nothing on screen. A Run
 * that silently did neither would look like a dead button, which is the failure this feature has spent a day
 * producing from other causes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8')

const src = read('src/commands.ts')

test('the prompt command carries a run verb', () => {
  assert.match(src, /if \(verb === 'run'\) \{/, 'the verb exists at all')
})

test('run refuses without a session scope rather than guessing one', () => {
  const block = src.slice(src.indexOf("if (verb === 'run') {"), src.indexOf("if (verb === 'autorun') {"))
  assert.ok(block.includes("run needs a session scope"), `it says why: ${block.slice(0, 80)}`)
  assert.match(block, /return \{ kind: 'error'/, 'and it returns an error, not a success with nothing done')
})

test('run refuses when there is no offer on screen, through the bar access', () => {
  // The refusal lives behind bar.runNow — asserted there so the command and the store cannot disagree about
  // what "nothing to run" means.
  const idx = src.indexOf("if (verb === 'run') {")
  const block = src.slice(idx, src.indexOf("if (verb === 'autorun') {"))
  assert.match(block, /config\.prompt\.bar\.runNow\(runId, sessObjRun\)/, 'it delegates to the single submission path — #289 added the live-session parameter so runNow can refuse a delivered offer')
  assert.match(block, /cannot run: /, 'the failure keeps the reason, verbatim, so the bar can show it')
})

test('the interface declares runNow so no caller can invent its own shape', () => {
  const txt = read('src/prompt-state.ts')
  // #194: the declaration gained the optional live-session parameter (the push transport's append
  // needs the host's Session object; every mutation site holds one). The lock follows the contract,
  // which was updated docs-first — the point of the row is that callers cannot invent shapes, and
  // the shape it pins is the one docs/contract.md now names.
  assert.match(txt, /runNow\(sessionId: string, session\?: unknown\): Promise<\{ ok: boolean; text\?: string; reason\?: string \}>/,
    'the declaration is part of PromptBarAccess, not a cast at the call site')
})

test('one submission path serves both autorun and the human keystroke', () => {
  const idx = read('src/index.ts')
  assert.match(idx, /const submitOffer = \(sessionId: string, text: string, turnSeq: number \| null\): void => \{/, 'the shared body exists once')
  assert.match(idx, /followup: submitOffer,/, 'autorun uses it')
  assert.match(idx, /submitOffer\(sessionId, st\.text, st\.turnSeq\)/, 'Run uses it')
  assert.ok(!/agent\.followup\(suggestPromptMessage/.test(idx.split('const submitOffer')[1].slice(600)),
    'and there is no second copy of the follow-up call hidden in another arm')
})

test('#285: a successful run consumes its offer in the same breath it submits it', () => {
  const idx = read('src/index.ts')
  const block = idx.slice(idx.indexOf('runNow: async'), idx.indexOf('setAutorun:'))
  assert.ok(block.includes('submitOffer(sessionId, st.text, st.turnSeq)'), 'submit first — never consume an offer the submit never fired')
  assert.match(block, /promptSuggestion: \{ \.\.\.noSuggestion, status: 'idle'/, /* #609 */ 'then mutate the row to the resting vocabulary (state verb renders it idle: enabled, next offer at the next completed turn)')
  assert.match(block, /promptRow\.mutate\(sessionId/, 'through the shared-row mutate, never a snapshot')
  // #289 added a REFUSE-and-retire mutate BEFORE submit (a delivered offer); the success-path order
  // contract is submit-first, consume-after, measured against the LAST mutate in the block.
  assert.ok(block.indexOf('submitOffer') < block.lastIndexOf('promptRow.mutate'), 'the ORDER is the contract')
})

test('#285: the refused run does NOT consume — a failure keeps the offer on screen', () => {
  const idx = read('src/index.ts')
  const block = idx.slice(idx.indexOf('runNow: async'), idx.indexOf('setAutorun:'))
  // the no-offer refusal returns before any write:
  assert.ok(block.indexOf("'there is no offer on screen to run'") < block.indexOf('promptRow.mutate'),
    'refusal path returns before the consume — nothing is retired that did not run')
})

test('#285: the dock folds the run-success as its own local running edge (edgeless hosts need truth too)', () => {
  const dock = read('src/client/prompt-dock.ts')
  assert.match(dock, /else dispatch\(\{ t: 'running', running: true \} as PromptBarEvent\)/,
    'the click authored the turn — the fold is knowledge, not a host signal (#221 hosts never publish one)')
})

test('#289: runNow refuses a delivered offer before it can ever fire again', () => {
  const idx = read('src/index.ts')
  const block = idx.slice(idx.indexOf('runNow: async'), idx.indexOf('setAutorun:'))
  assert.match(block, /deliveredOffer\(session, st\)/, 'the delivered check gates the seam')
  assert.ok(block.indexOf('deliveredOffer(session, st)') < block.indexOf('submitOffer(sessionId'), 'refusal precedes submission — a delivered offer never fires')
  assert.match(block, /already sent as your own turn/, 'and the refusal names what happened')
})

// #518: the consumed offer must be DEAD in every surface the moment Run succeeds — the row, the
// projection fold, and the browser's disk cache. Both halves are wiring facts; the maintainer's
// ghost bar proved the old arrangement (fold "rides the next write", cache never written) resurrects
// an executed instruction with live buttons after one reload.
test('#518: runNow mirrors the consumption into the push fold in the same breath as the row mutate', () => {
  const src = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  const runBlock = src.slice(src.indexOf('runNow: async'), src.indexOf('setAutorun:'))
  const mutate = runBlock.indexOf("promptSuggestion: { ...noSuggestion, status: 'idle' as const } })) as never)") /* #609 */
  const mirror = runBlock.indexOf('if (session !== undefined) pushBar(session, sessionId)')
  assert.ok(mutate >= 0 && mirror > mutate, 'the immediate pushBar rides AFTER the mutate and BEFORE the ok return — a mirror after the return is unreachable, before it mirrors the un-consumed row')
  assert.ok(mirror < runBlock.indexOf('return { ok: true'), 'same call, same breath')
})

test('#518: the dock persists the consumed state on a successful run — reload cannot resurrect the ghost', () => {
  const dock = readFileSync(path.join(ROOT, 'src', 'client', 'prompt-dock.ts'), 'utf8')
  const runBlock = dock.slice(dock.indexOf('const run = useCallback'), dock.indexOf('if (!shouldAutoFire(state)) return'))
  assert.ok(runBlock.includes("writePersisted(sessionId, runEntry)"), 'run() writes the disk cache, not just memory — the #251 mirror is what cold mounts read')
  assert.ok(runBlock.includes("status: 'idle'"), '#609: the persisted consumed shape is IDLE — a reload shows the listening bar, never a hidden one (the maintainer rule: model set = bar visible)')
})

test('#613: no client-side auto-fire remains — the server loop is the single firing authority', () => {
  const dock = readFileSync(path.join(ROOT, 'src', 'client', 'prompt-dock.ts'), 'utf8')
  assert.ok(!dock.includes('shouldAutoFire('), 'the dock never evaluates the fire predicate — nothing in the client can submit a turn by itself')
  assert.ok(!/useEffect\(\(\) => \{[^}]*\brun\(\)/.test(dock), 'no effect fires run(); run() exists only behind the human button')
  // the authority itself, server-side: the boundary path keeps its full gate
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  assert.ok(idx.includes('promptLoop.maybeFire(sessionId, state, promptLoop.goalSignal(sessionId))'), 'onReady fires through maybeFire against the LIVE goal signal — the one fence that holds running, budget, goal precedence and intent')
  const bar = readFileSync(path.join(ROOT, 'src', 'client', 'prompt-bar.ts'), 'utf8')
  assert.ok(bar.includes('export function shouldAutoFire'), 'the predicate survives as documented vocabulary (the #613 fold history lives in these rules)')
})

test('#697: the boundary listener TAKES nothing — takeover vocabulary is gone, and goal/change mirrors before the runner call', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  for (const word of ['takeoverAtBoundary', 'displaceGoal', 'restoreGoal', 'g626'])
    assert.ok(!idx.includes(word), `the deleted seam must not linger in the door: '${word}'`)
  const mirror = idx.indexOf("pushBar(session, sidG)", idx.indexOf("if (event?.type === 'goal/change')"))
  const run = idx.indexOf('promptRunner(session as never, event as never)')
  assert.ok(mirror > 0 && run > mirror, 'the goal flip reaches the bar in the same listener pass, at once (#700)')
})

test('#697 goalSignal is a LIVE GoalView read — the chip and the gate share that one source', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  const a = idx.indexOf('goalSignal: (sessionId: string) => {')
  assert.ok(a > 0)
  const seg = idx.slice(a, a + 2400)
  assert.match(seg, /ctx\.get\('goals'\)/, 'the service, never a log fold — activation is process-local')
  assert.match(seg, /view\.activation === 'armed' \? 'armed' : 'disarmed'/, 'the bit is read as the GoalBar shows it')
})

test('#723 byte-pin: setAutorun re-presents the live offer to the gate on arming (the 1-second race, measured live)', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  const seg = idx.slice(idx.indexOf('setAutorun:'), idx.indexOf('disarmHuman:'))
  assert.ok(seg.includes('if (on)') && seg.includes('promptRow.get(sessionId)') && seg.includes('promptLoop.maybeFire(sessionId, st, promptLoop.goalSignal(sessionId))'),
    'arming reads the live row and re-enters the SAME gate — never a second decision path')
  assert.ok(seg.includes("st.intent === 'goal-edit'"), 'the re-present respects the re-cut hold before the gate ever sees it')
})

test('#697 channels and seams: the loop logs to the VISIBLE console.error channel and wires goalSignal+onRefuse (no displacement seams)', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  const loopDeps = idx.slice(idx.indexOf('const promptLoop = makePromptLoop('), idx.indexOf('promptRunner(session as never'))
  assert.match(loopDeps, /log: \(m\) => \{ diagnosticNote\(ctx\.logger, 'prompt:loop', m\); console\.error/,
    'the loop deps must log where the maintainer can READ them — ctx.logger.info was a dead channel (#626 forensics, still binding)')
  assert.match(loopDeps, /goalSignal: \(sessionId: string\)/, 'the state gate seam is wired')
  assert.match(loopDeps, /onRefuse:/, 'and the halt mirror seam beside it')
  assert.ok(!loopDeps.includes('displaceGoal') && !loopDeps.includes('restoreGoal'), 'the displacement seams are deleted, not dormant')
})
