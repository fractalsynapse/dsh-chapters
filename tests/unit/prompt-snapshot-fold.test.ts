/**
 * #649 — the session object-layer fold: the bar's row can arrive through the host's retained
 * `projectionValues` even when the /plugins/events SSE died at page load (the maintainer's live
 * Firefox; dsh-client-hmr opens its EventSource without onerror/reconnect). These rows test the
 * PURE fold (the repo's client doctrine: behavior in prompt-bar.ts, wiring pinned by scan).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { snapshotProjectionFold, pushEventsOf, listRowCell } from '../../src/client/prompt-bar.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8')

const payload = { v: 1, status: 'ready', text: 'run the eight-leg replay', turnSeq: 21, error: '', at: 'x', intent: 'worker-step', goalRevision: 4, autorun: 'armed' }

test('#649: the fold reads projectionValues.chaptersPrompt through the SAME reducer shape the seat feeds', () => {
  const snap = { projectionValues: { chaptersPrompt: payload } }
  const evs = snapshotProjectionFold(snap)
  assert.deepEqual(evs, pushEventsOf(payload), 'one fold, one vocabulary — the seat and the snapshot cannot disagree')
  assert.equal(evs?.polled.t, 'polled')
  assert.equal(evs?.autorun.on, true, 'armed arrives through the fold too (the bar must not render disarmed over an armed loop)')
})

test('#649: unreadable is UNKNOWN, never invented — absent fields fold to null (the floor stands)', () => {
  assert.equal(snapshotProjectionFold(undefined), null)
  assert.equal(snapshotProjectionFold(null), null)
  assert.equal(snapshotProjectionFold({}), null, 'no projectionValues: a host that retains nothing')
  assert.equal(snapshotProjectionFold({ projectionValues: {} }), null, 'retains, but chaptersPrompt never written: no offer yet')
  assert.equal(snapshotProjectionFold({ projectionValues: { chaptersPrompt: 'garbage' } }), null, 'a corrupt cell is unknown, not a state')
  assert.equal(snapshotProjectionFold({ projectionValues: { chaptersPrompt: { v: 2, status: 'ready' } } }), null, 'a foreign envelope version is not ours to fold')
})

test('#649: the dock wires the fold BEFORE the mount poll and retires the confirm like the seat does', () => {
  const dock = read('src/client/prompt-dock.ts')
  const fold = dock.indexOf('snapshotProjectionFold(sessionSnapshot)')
  const mount = dock.indexOf('if (pulled.current) return')
  assert.ok(fold > 0, 'the fold effect exists in the dock')
  assert.ok(mount > fold, 'and it sits BEFORE the mount poll — pushLive must be set before the first tick decides anything (the seat effect\'s own rule)')
  const seg = dock.slice(fold, fold + 1600) // #656: the effect grew (content key + witness); the scan window follows
  assert.match(seg, /pushLiveRef\.current = true/, 'a folded value means push mode: the floor never starts')
  assert.match(seg, /clearTimeout\(edgeTimer\.current\)/, 'and it retires a pending staleness confirm — the answer already arrived')
  // #656: the OLD wiring keyed the effect on [sessionSnapshot] — a mutated object, so the fold
  // ran once at mount (cell possibly empty) and never again. The effect must re-read EVERY
  // render and dedupe on CONTENT.
  assert.match(seg, /if \(key === foldKeyRef\.current\) return/, 'content dedupe: re-reads are free, changes dispatch')
  assert.match(dock.slice(fold - 2200, fold), /const foldKeyRef = useRef<string>\(''\)/, 'the key lives in a ref declared before the effect (survives renders, no state churn)')
  assert.doesNotMatch(seg, /\}, \[sessionSnapshot\]\)/, 'NO object-reference dep — the host mutates the snapshot in place (#656: the live tab kept pulling because the effect never re-ran)')
  assert.match(seg, /folded row from the session object layer/, 'F7 witness: the hydrating channel is readable in the console, once per mount')
})

test('#649 rider: the state readout names the offer binding and the session goal as two facts', () => {
  const cmd = read('src/commands.ts')
  assert.match(cmd, /no pending offer \(\$\{sess\}\)/, 'no offer: the line says so AND names the session goal')
  assert.match(cmd, /offer cut against rev \$\{String\(st\.goalRevision\)\}/, 'an offer: the binding is stated as a binding')
  assert.match(cmd, /session goal: \$\{g\.phase\} rev \$\{String\(g\.revision\)\} \$\{g\.activation\}/, 'the goal fact comes from the live read (goalOf), phase+rev+activation')
  const idx = read('src/index.ts')
  assert.match(idx, /goalOf: \(sessionId: string\) => promptLoop\.goalSignal\(sessionId\)/, 'wired to the ONE goal predicate the loop already uses — no second reader')
})

test('#665: the dock renders the pill beside the glyph with hover objective and the three host state tokens', () => {
  const dock = read('src/client/prompt-dock.ts')
  assert.match(dock, /chipFor\(goalKnown \?\? null\)/, 'render reads the PRECEDENCE, not one field')
  assert.match(dock, /useProjectionHook\('goal'\)/, "#665b: the host's own goal seat is the primary source — immediate on /goal, the same value GoalBar renders")
  assert.match(dock, /seatGoal !== undefined \? seatGoal : rowGoal !== undefined \? rowGoal : state\.sessionGoal/, '#682 three-channel chain: seat -> row cell -> folded field; each undefined means only THAT channel is silent')
  // #665c: the seat value nests the snapshot under .goal (measured host types); an unreadable
  // seat shape degrades to `undefined` = fall back to the folded field, never to a blank pill.
  assert.match(dock, /\(cell as \{ goal\?: unknown \}\)\.goal \?\? cell/, 'unwrap the measured nested shape in ONE parser used by both seat and row cells (a flat cell still works)')
  assert.match(dock, /if \(phase === '' \|\| !Number\.isFinite\(revision\) \|\| revision < 0\) return undefined/, 'an unparseable seat is UNKNOWN -> fallback, never invented (the witness caught the flat-read bug: pill silently absent on 0.2.71)')
  assert.match(dock, /dsh-chapters_promptChip--\$\{chip\.tone\}/, 'tone class from the pure rule')
  assert.match(dock, /Session goal \(rev .*\):\\n\$\{g\.objective\}/, 'hover carries the WHOLE objective (#188: the pill is layout, the title is the fact)')
  for (const tok of ['--dsw-alias-state-warn-primary)', '--dsw-alias-state-error-primary)', '--dsw-alias-state-success-primary)']) {
    assert.ok(dock.includes(tok), `CSS uses the host token ${tok} — measured in the installed theme, not invented`)
  }
})

// ─────────────── #682: the LIST-ROW cell — the card-free fallback channel ───────────────

test('#682 listRowCell reads the measured byId shape and treats every miss as UNKNOWN', () => {
  const cell = { v: 1, status: 'ready', text: 'x', turnSeq: 3, error: '', intent: 'worker-step', goalRevision: null, autorun: 'armed', at: 't' }
  const sessions = { list: { getSnapshot: () => ({ byId: { 'S-1': { projectionValues: { chaptersPrompt: cell, goal: { goal: { phase: 'active', revision: 9, objective: 'o' } } } } } }) } }
  assert.deepEqual(listRowCell(sessions, 'S-1', 'chaptersPrompt'), cell)
  assert.deepEqual(listRowCell(sessions, 'S-1', 'goal'), { goal: { phase: 'active', revision: 9, objective: 'o' } }, 'the row returns the cell AS STORED (nested) — parsing is the caller\'s single parseGoalCell, one shape rule')
  assert.equal(listRowCell(sessions, 'S-2', 'chaptersPrompt'), undefined, 'unknown session: UNKNOWN')
  assert.equal(listRowCell(undefined, 'S-1', 'chaptersPrompt'), undefined, 'no store: UNKNOWN')
  const boom = { list: { getSnapshot: () => { throw new Error('store torn down') } } }
  assert.equal(listRowCell(boom, 'S-1', 'chaptersPrompt'), undefined, 'a throwing store is UNKNOWN, never a crash in the render path')
})

test('#682: the dock hydrates pushLive from the row cell and the goal precedence is seat -> row -> folded', () => {
  const dock = read('src/client/prompt-dock.ts')
  assert.match(dock, /listRowCell\(props\.sessions, sessionId, PROMPT_PROJECTION_KEY\)/, 'the prompt cell is read at render (content-keyed effect below)')
  assert.match(dock, /rowKeyRef\.current = rkey\n\s+pushLiveRef\.current = true/, 'a row value flips pushLive — the floor never starts on an SSE-dead tab')
  assert.match(dock, /seatGoal !== undefined \? seatGoal : rowGoal !== undefined \? rowGoal : state\.sessionGoal/, 'three-channel precedence, each undefined meaning only THAT channel is silent')
  const entry = read('src/client/index.ts')
  assert.match(entry, /sessions,\n\s*\}\),/, 'the entry injects the list store into the dock props')
})
