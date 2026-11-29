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
  assert.match(idx, /const submitOffer = \(sessionId: string, text: string\): void => \{/, 'the shared body exists once')
  assert.match(idx, /followup: submitOffer,/, 'autorun uses it')
  assert.match(idx, /submitOffer\(sessionId, st\.text\)/, 'Run uses it')
  assert.ok(!/agent\.followup\(suggestPromptMessage/.test(idx.split('const submitOffer')[1].slice(600)),
    'and there is no second copy of the follow-up call hidden in another arm')
})

test('#285: a successful run consumes its offer in the same breath it submits it', () => {
  const idx = read('src/index.ts')
  const block = idx.slice(idx.indexOf('runNow: async'), idx.indexOf('setAutorun:'))
  assert.ok(block.includes('submitOffer(sessionId, st.text)'), 'submit first — never consume an offer the submit never fired')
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

test('#626: the turn/end handler calls takeoverAtBoundary BEFORE promptRunner (the race is decided by ordering)', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  const take = idx.indexOf("promptLoop.takeoverAtBoundary(session.id, g626)")
  const run = idx.indexOf('promptRunner(session as never, event as never)')
  assert.ok(take > 0, 'the boundary takeover must exist in the listener')
  assert.ok(run > take, 'and sit BEFORE the runner call — after it, the offer-latency problem returns')
  assert.match(idx.slice(take - 800, take), /event\?\.type === 'turn\/end'/, 'the takeover fires on the turn/end event specifically')
})

test('#626 boundary takeover is a LIVE GoalView read and degrades LOUDLY (J1 dev-run forensics 09:12Z: no TAKING, no warn — a silent skip)', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  const take = idx.indexOf('promptLoop.takeoverAtBoundary(session.id, g626)')
  assert.ok(take > 0)
  const seg = idx.slice(take, take + 700)
  assert.match(seg, /catch \(error: unknown\)/, 'the seam try/catch must bind the error')
  assert.match(seg, /boundary takeover could not evaluate the goal/, 'and log it — the dev run skipped the takeover in total silence, which is how F4 hid for a release')
})

test('#626 channels and seams: the loop logs to the VISIBLE console.error channel and wires restoreGoal (dev-instance forensics)', () => {
  const idx = readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8')
  const loopDeps = idx.slice(idx.indexOf("const promptLoop = makePromptLoop("), idx.indexOf('promptLoop = makePromptLoop(') + 9000)
  assert.match(loopDeps, /log: \(m\) => \{ diagnosticNote\(ctx\.logger, 'prompt:loop', m\); console\.error\(`\[chapters-prompt\] \$\{m\}`\)/,
    'the loop deps must log where the maintainer can READ them — ctx.logger.info was a dead channel and made a working takeover look broken (J1 run 2/3)')
  assert.match(loopDeps, /restoreGoal: \(sessionId: string\)/, 'the hand-back seam is wired beside displaceGoal')
  assert.match(loopDeps, /goals\.resume\(agent, \{ id: view\.id, revision: view\.revision \}\)/, 'through the host\'s own resume door — never a raw activation poke')
})
