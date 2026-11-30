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
import { snapshotProjectionFold, pushEventsOf } from '../../src/client/prompt-bar.ts'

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
  const seg = dock.slice(fold, fold + 700)
  assert.match(seg, /pushLiveRef\.current = true/, 'a folded value means push mode: the floor never starts')
  assert.match(seg, /clearTimeout\(edgeTimer\.current\)/, 'and it retires a pending staleness confirm — the answer already arrived')
  assert.match(seg, /\[sessionSnapshot\]/, 'the effect keys on the snapshot the host already streams')
})

test('#649 rider: the state readout names the offer binding and the session goal as two facts', () => {
  const cmd = read('src/commands.ts')
  assert.match(cmd, /no pending offer \(\$\{sess\}\)/, 'no offer: the line says so AND names the session goal')
  assert.match(cmd, /offer cut against rev \$\{String\(st\.goalRevision\)\}/, 'an offer: the binding is stated as a binding')
  assert.match(cmd, /session goal: \$\{g\.phase\} rev \$\{String\(g\.revision\)\} \$\{g\.activation\}/, 'the goal fact comes from the live read (goalOf), phase+rev+activation')
  const idx = read('src/index.ts')
  assert.match(idx, /goalOf: \(sessionId: string\) => promptLoop\.goalSignal\(sessionId\)/, 'wired to the ONE goal predicate the loop already uses — no second reader')
})
