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

test('#649 -> #658: the fold hydrates; the mount poll it once preceded is DELETED', () => {
  const dock = read('src/client/prompt-dock.ts')
  const fold = dock.indexOf('snapshotProjectionFold(sessionSnapshot)')
  assert.ok(fold > 0, 'the fold effect exists in the dock')
  assert.equal(dock.indexOf('pulled.current'), -1, '#658: no mount-poll once-flag survives — the ordering claim became an absence claim')
  assert.equal(dock.indexOf('if (pulled.current) return'), -1, 'and the poll branch itself is gone, not merely unreached')
  const seg = dock.slice(fold, fold + 1600)
  assert.match(seg, /pushLiveRef\.current = true/, 'a folded value means push mode: it only ever meant hydrate')
  assert.doesNotMatch(seg, /clearTimeout\(edgeTimer\.current\)/, '#658: the staleness-confirm edge timer it once retired no longer exists')
  assert.match(seg, /if \(key === foldKeyRef\.current\) return/, 'content dedupe survives: re-reads are cheap, dispatches deduped')
  assert.match(dock.slice(fold - 2200, fold), /const foldKeyRef = useRef<string>\(''\)/, 'the content key lives beside it')
  assert.doesNotMatch(seg, /\}, \[sessionSnapshot\]\)/, 'NO object-reference dep — the host mutates the snapshot in place')
  assert.match(seg, /folded row from the session object layer/, 'F7 witness: the hydrating channel names itself')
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
  const bar = read('src/client/prompt-bar.ts')
  assert.match(dock, /chipFor\(goalKnown \?\? null, state\.autorun === 'armed'\)/, 'render reads the PRECEDENCE *and* the actor flag (#696 — the chip names who drives)')
  assert.match(dock, /useProjectionHook\('goal'\)/, "#665b: the host's own goal seat is the primary source — immediate on /goal, the same value GoalBar renders")
  assert.match(dock, /resolveSessionGoal\(goalSeat, rowGoalCell, state\.sessionGoal\)/, '#852: the dock resolves the goal through the ONE pure helper shared by the chip and the button-hiding gate')
  assert.match(bar, /seatGoal !== undefined \? seatGoal : rowGoal !== undefined \? rowGoal : folded/, '#682 three-channel chain: seat -> row cell -> folded field; each undefined means only THAT channel is silent')
  // #665c: the seat value nests the snapshot under .goal (measured host types); an unreadable
  // seat shape degrades to `undefined` = fall back to the folded field, never to a blank pill.
  assert.match(bar, /\(cell as \{ goal\?: unknown \}\)\.goal \?\? cell/, 'unwrap the measured nested shape in ONE parser used by both seat and row cells (a flat cell still works)')
  assert.match(bar, /if \(phase === '' \|\| !Number\.isFinite\(revision\) \|\| revision < 0\) return undefined/, 'an unparseable seat is UNKNOWN -> fallback, never invented (the witness caught the flat-read bug: pill silently absent on 0.2.71)')
  assert.match(dock, /dsh-chapters_promptChip--\$\{chip\.tone\}/, 'tone class from the pure rule')
  assert.match(bar, /folded\.revision === baseGoal\.revision/, '#697: seat/row cells omit activation by design — it is borrowed from the pushed record ONLY while both describe the same goal')
  assert.match(dock, /goalDrivesTurn\(goalKnown\)/, '#852: the same resolved goal hides Run/Autorun while the goal drives')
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
  const bar = read('src/client/prompt-bar.ts')
  assert.match(dock, /listRowCell\(props\.sessions, sessionId, PROMPT_PROJECTION_KEY\)/, 'the prompt cell is read at render (content-keyed effect below)')
  assert.match(dock, /rowKeyRef\.current = rkey\n\s+pushLiveRef\.current = true/, 'a row value flips pushLive — the floor never starts on an SSE-dead tab')
  assert.match(bar, /seatGoal !== undefined \? seatGoal : rowGoal !== undefined \? rowGoal : folded/, 'three-channel precedence, each undefined meaning only THAT channel is silent')
  const entry = read('src/client/index.ts')
  assert.match(entry, /sessions,\n\s*\}\),/, 'the entry injects the list store into the dock props')
})
