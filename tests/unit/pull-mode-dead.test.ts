/**
 * #658 — the pull-mode deletion guard. Written BEFORE the surgery: this file is the
 * executable definition of "gone". The maintainer's rule, verbatim: "I NEVER want to see
 * polling in this plugin again… I'd rather see an error than pull mode covering for a bug."
 * Every row fails until the corresponding machinery is DELETED (not disabled, not gated
 * to zero — deleted), and each row names the exact resurrection it blocks.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8')
const DOCK = read('src/client/prompt-dock.ts')
const BAR = read('src/client/prompt-bar.ts')

test('#658 the state command is issued nowhere in the client except nowhere-at-all: BAR_STATE_COMMAND is deleted', () => {
  assert.doesNotMatch(DOCK, /BAR_STATE_COMMAND/, 'the dock must not reference the state command AT ALL — user-typed /chapters-prompt state rides the command plane, never this import')
  assert.doesNotMatch(BAR, /export const BAR_STATE_COMMAND/, 'the constant itself goes — a surviving export is a surviving invitation')
})

test('#658 no timer in the dock can reach a wire read: refresh/tick/spacing machinery is deleted, not dormant', () => {
  assert.doesNotMatch(DOCK, /const refresh = /, 'refresh() — the pull executor — must not exist')
  assert.doesNotMatch(DOCK, /const tick = /, 'tick() — the scheduler body — must not exist')
  assert.doesNotMatch(DOCK, /spacingNow|pollSpacingFor|mountPullDecision|duePull/, 'the cadence vocabulary must be gone, not zeroed')
  assert.doesNotMatch(DOCK, /setTimeout\(\(\) => \{ void tick|setTimeout\(\(\) => \{ void refresh/, 'no setTimeout may schedule a wire read')
  assert.doesNotMatch(DOCK, /retryFirstPull|FIRST_PULL_RETRY/, 'the first-pull retry loop must not exist in any form')
})

test('#658 the staleness-confirm and edge-kick timers are deleted; edges only ever hydrate from channels', () => {
  assert.doesNotMatch(DOCK, /edgeTimer|PUSH_CONFIRM_GRACE_MS|edgeKickDelayMs/, 'the confirm machinery is gone; a dead channel is an ERROR state, never a re-read')
  assert.doesNotMatch(BAR, /ACTIVE_POLL_MS|QUIET_POLL_MS|configureQuietHeartbeat/, 'the heartbeat vocabulary is deleted from the client')
})

test('#658 the degraded state is a VISIBLE error, not silence and not a poll', () => {
  assert.match(DOCK, /push transport unavailable/i, 'the bar must SAY it has no channel — the maintainer: an error over a cover')
  assert.match(DOCK, /dsh-chapters_promptError|promptDegraded/, 'the error renders through the existing error face, not a new quiet path')
})

test('#658 the server-side heartbeat knob is deleted with its client vocabulary', () => {
  const idx = read('src/index.ts')
  const cmd = read('src/commands.ts')
  assert.doesNotMatch(idx, /promptQuietHeartbeatSec/, 'the config key goes — a dead knob is a lying knob')
  assert.doesNotMatch(cmd, /heartbeat:/, 'the state readout no longer carries a heartbeat line')
})

test('#658 no channel at all renders the ERROR face — never a poll, never silence', () => {
  assert.match(DOCK, /sessions === undefined[\s\S]{0,120}useProjection === undefined|useProjection === undefined[\s\S]{0,120}sessions === undefined/, 'capability detection: both channels absent is the error trigger')
})

test('#658 the site docs speak push-only — the promise outranks the local rule', () => {
  const DOC = read('site/src/content/docs/concepts/prompt-recommendations.md')
  assert.doesNotMatch(DOC, /The client \*\*pulls\*\*|paced fallback|pull schedule above/,
    'no page re-teaches a schedule as current behavior — the deleted machinery may be NAMED as deleted, never promised as live')
  assert.match(DOC, /push-only \(#658\)|There is no pull mechanism/, 'and the transport page states the new promise by name')
})

test('#658 the hydration channels SURVIVE: seat, snapshot fold, list row cell — deletion must not blind the bar', () => {
  assert.match(DOCK, /useProjectionHook\(PROMPT_PROJECTION_KEY\)/, 'the seat effect stays')
  assert.match(DOCK, /snapshotProjectionFold\(sessionSnapshot\)/, 'the snapshot fold stays')
  assert.match(DOCK, /listRowCell\(props\.sessions, sessionId, PROMPT_PROJECTION_KEY\)/, 'the list-row cell stays')
  assert.match(DOCK, /pushIsFresher|lastPushAt/, 'push freshness bookkeeping stays — it feeds the error state, not a poll')
})
