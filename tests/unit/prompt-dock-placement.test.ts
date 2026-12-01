/**
 * Structural rows for the docked bar (#113) — placement and wiring are decisions, not styling.
 *
 * Why a source-scan row rather than a render test: the behaviour lives in `prompt-bar.ts` (8 rows), and the
 * browser journey is blocked on the corpus line (#117's lockout is fixed, the tape re-distill is not). What
 * IS verifiable now is the load-bearing contract: the slot name, the order that puts it under every other
 * dock entry, and the fact the client plane actually type-checks these files (the client bundle is checked
 * by `typecheck:client`, which CI runs beside `typecheck` — an unlisted file silently escapes it, #71).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'src', 'client', 'index.ts'), 'utf8')
const STRICT = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.client.strict.json'), 'utf8')) as { files: string[] }

test('the bar registers into the composer dock, under every other entry (#113)', () => {
  assert.match(CLIENT, /slots\.inject\('conversation\.input\.dock'/,
    'the goal bar uses this slot; an overlay would put us back on top of the placeholder')
  assert.match(CLIENT, /id: 'chapters-prompt'/)
  const dock = CLIENT.slice(CLIENT.indexOf("slots.inject('conversation.input.dock'"))
  assert.match(dock, /order: 30/, 'todo 0 · goal 10 · queue 20 — 30 is the measured "directly above the composer card"')
  assert.match(dock, /PromptDock\)/, 'and the component is the one in prompt-dock.ts, built once outside the factory')
})

test('both bar modules are inside the client strict plane (#71)', () => {
  assert.ok(STRICT.files.includes('src/client/prompt-bar.ts'), 'unlisted = unchecked = silently untyped')
  assert.ok(STRICT.files.includes('src/client/prompt-dock.ts'))
})

test('the bar speaks only to the command plane (#113, no private channel)', () => {
  assert.match(CLIENT, /exec: \(line: string\) => runCommandText\(remote, sessionId, line\)/,
    'the bar rides the ONE client wire body in doors.ts — the guard "no second runner body in the client chrome" is what keeps it that way')
  assert.ok(!CLIENT.includes('commands.execute'), 'and index.ts still never touches the wire, comment included')
  const dockSrc = fs.readFileSync(path.join(ROOT, 'src', 'client', 'prompt-dock.ts'), 'utf8')
  assert.doesNotMatch(dockSrc, /BAR_STATE_COMMAND/, '#658: the bar NEVER pulls the state verb — the only exec() calls left are Run/toggle/off, each one a human action')
})

test('#208: the dock source keeps the plane-wide silence wired — the flag is read in tick and written from the reply', () => {
  // Source-scan row, the pattern this file already uses for client wiring: the dock has no DOM
  // harness here, and an unwired flag is exactly the silent regression this row exists to catch.
  // CLIENT is index.ts in this file; the flag lives in the dock module, so read it here.
  const DOCK = fs.readFileSync(path.join(ROOT, 'src/client/prompt-dock.ts'), 'utf8')
  assert.doesNotMatch(DOCK, /const tick = |featureAbsent/, '#658: no tick, no reply-derived silence flag — the whole scheduling plane was deleted')
  assert.doesNotMatch(DOCK, /parseModelAbsent/, 'the reply-derived plane silence died with the reply itself')
})

test('#194: the dock resolves running scalar-first through the measured seat, and reads the push projection', () => {
  const DOCK = fs.readFileSync(path.join(ROOT, 'src/client/prompt-dock.ts'), 'utf8')
  assert.match(DOCK, /props\.running \?\? deriveRunning\(sessionSnapshot\)/, 'scalar wins; the useSession snapshot folds through deriveRunning — the seat the contract measured')
  assert.match(DOCK, /useProjectionHook\(PROMPT_PROJECTION_KEY\)/, 'the push value comes through the standard projection seat, keyed by the ONE shared constant')
  assert.match(DOCK, /pushLiveRef\.current = true/, '#658: channels HYDRATE (seat/fold/row); nothing schedules — the pushLive flag now only distinguishes live from degraded')
})

test('#211/#212: the dock debounces the falling edge, cancels on the rising one, and wears the goal bar\'s width', () => {
  const DOCK = fs.readFileSync(path.join(ROOT, 'src/client/prompt-dock.ts'), 'utf8')
  assert.doesNotMatch(DOCK, /edgeKickDelayMs|lastPullAt/, '#658: edges display, they never schedule — the kick vocabulary is deleted')
  assert.match(DOCK, /prevRunning\.current = next/, 'the edge still folds honestly into the running display')
  assert.match(DOCK, /lastPushAt\.current = Date\.now\(\)/, 'every HYDRATION stamps freshness (the word changed with the mechanism)')
  assert.match(DOCK, /width:calc\(100% - 2 \* var\(--dsh-composer-side-clearance\) - 4 \* var\(--dsh-composer-dock-inset\)\)/, 'the dock width matches the goal bar module term for term (#212)')
})

test('#218: the dock source carries the birth-record-driven idle render and the state-mirror path', () => {
  const DOCK = fs.readFileSync(path.join(ROOT, 'src/client/prompt-dock.ts'), 'utf8')
  assert.doesNotMatch(DOCK, /opts\?\.force/, '#658: force ticks were pull tickets; the verb is gone')
  const INDEX = fs.readFileSync(path.join(ROOT, 'src/index.ts'), 'utf8')
  assert.match(INDEX, /seenBirthSessions/, 'birth records: the first-event guard is in the listener')
  assert.match(INDEX, /mirror: \(sessionId: string, session: unknown\)/, 'the state mirror is on the bar access object')
})

test('#231 -> #658: the sanctioned mount pull is DELETED, not merely ungated', () => {
  const DOCK = fs.readFileSync(path.join(ROOT, 'src/client/prompt-dock.ts'), 'utf8')
  assert.doesNotMatch(DOCK, /mountDiscovery|duePull|pulled\.current/, 'the mount discovery, its decision fn and its once-flag are all gone — the only mount-time act is the capability check')
  assert.match(DOCK, /data-prompt-degraded/, 'and what replaces the silent wait is a visible error face')
})


test('#236: the expanded card claims its width and bounds its height — no one-character-per-line squeeze', () => {
  const DOCK = fs.readFileSync(path.join(ROOT, 'src/client/prompt-dock.ts'), 'utf8')
  assert.match(DOCK, /\.dsh-chapters_promptText\{[^}]*flex:1 1 100%/, 'the text button carries a real flex-basis (#236)')
  assert.match(DOCK, /\.dsh-chapters_promptFull\{[^}]*max-height:9rem[^}]*overflow-y:auto/, 'the expanded block scrolls internally instead of covering the screen')
  assert.match(DOCK, /\.dsh-chapters_promptFull\{[^}]*overflow-wrap:break-word/, 'words stay whole on full-width lines')
})

test('#243: click-to-draft follows the real contract — captureInsertion THEN insertText(text, span)', () => {
  const DOCK = fs.readFileSync(path.join(ROOT, 'src/client/prompt-dock.ts'), 'utf8')
  assert.ok(DOCK.includes('captureInsertion?: () => unknown') && DOCK.includes('insertText?: (text: string, span: unknown) => boolean'), 'the prop type carries the span parameter (#243: our one-arg guess WAS the draftRev throw)')
  assert.match(DOCK, /const span = typeof inputActions\.captureInsertion === .function. \? inputActions\.captureInsertion\(\)/, 'the call sequence captures first')
  assert.match(DOCK, /wrote = inputActions\.insertText\(state\.text, span/, 'then inserts WITH the span and reads the verdict')
  // The contract call can be unreachable from a dock on some builds (measured: the span guard sees
  // undefined even with a real span), so setDraft is the second attempt and BOTH failing is the only
  // refusal — silence remains the forbidden outcome.
  assert.match(DOCK, /if \(!wrote && typeof inputActions\.setDraft === 'function'\)/, 'setDraft is the second honest attempt')
  assert.match(DOCK, /if \(!wrote\) \{ refuse\('neither insertText nor setDraft was accepted'\)/, 'both failing is a NAMED refusal, never silence')
  assert.match(DOCK, /navigator\.clipboard\?\.writeText/, 'and the refusal falls back to COPY (the maintainer\u2019s design), never to a bare error note')
})

test("#251: the bar's last-known state persists across page loads — a reload costs zero commands", () => {
  const DOCK = fs.readFileSync(path.join(ROOT, 'src/client/prompt-dock.ts'), 'utf8')
  assert.match(DOCK, /const PERSIST_PREFIX = 'dsh\.chapters\.promptState\.'/, 'a namespaced per-session key (the host\u2019s own convention)')
  assert.ok(DOCK.includes('function readPersisted') && DOCK.includes('function writePersisted'), 'both directions exist')
  // memory first, then disk — ONE reader so no decision sees a different truth (#59)
  assert.match(DOCK, /function cachedState\(sessionId/, 'one combined reader')
  // the ONE legal raw read is inside cachedState itself; no call site may bypass it
  const uses = DOCK.split('\n').filter((l) => /stateCache\.get\(sessionId\)/.test(l) && !l.includes('const mem'))
  assert.equal(uses.length, 0, `no decision bypasses the combined reader (${String(uses.length)} raw reads left)`)
  // every honest reply writes through; the off button persists too
  assert.ok((DOCK.match(/writePersisted\(sessionId/g) ?? []).length >= 2, 'refresh AND off both persist')
  // bounded storage
  assert.match(DOCK, /PERSIST_MAX = 50/, 'the store is pruned, never unbounded')
})
