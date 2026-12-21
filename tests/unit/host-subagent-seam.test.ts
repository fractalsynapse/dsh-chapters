/**
 * Host-drift gate for the subagent lifecycle seam (issue #47).
 *
 * Door 5 leans on three published host facts. None is in our type system, so a
 * host rename would otherwise turn into silently-missing archives, not a red row:
 *
 *   F1  the emitter still publishes `subagent/start` / `subagent/end` through the
 *       service (`observeRun` / `emitLifecycle`), with `end` carrying
 *       `stopReason` (+ optional `lastAssistantMessage`) — our subscription surface.
 *   F2  `childSessionMeta` still stamps the child header with `parentSession` and
 *       `origin: "subagent"` — our gate and our lineage frontmatter.
 *   F3  the disposal ordering: the foreground path AWAITS the run result before it
 *       disposes (`settleForegroundRun`), which is why the listener's synchronous
 *       snapshot at `end` sees a live handle (measured in the removed subagent-end probe).
 *
 * L4 upstream-watch style: text-pin the installed bundles; resolve from the repo,
 * walking to the global install like Node itself does (the dev box has it at
 * ~/node_modules). If NOTHING resolves, the rows are unmeasured — named SKIP,
 * never silent (the host-seed-contract precedent).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'

const require_ = createRequire(import.meta.url)

function readInstalled(pkg: string, rel = 'lib/index.js'): { text: string } | { missing: string } {
  for (const p of [`${pkg}/${rel}`, `${pkg}`]) {
    try {
      const entry = require_.resolve(p)
      const file = p.endsWith(rel) ? entry : require_.resolve(`${pkg}/${rel}`)
      return { text: fs.readFileSync(file, 'utf8') }
    } catch { /* try the next candidate / next resolution root */ }
  }
  // The pinned hermetic install before any home-directory guess: both CI jobs install it, so the gate either
  // runs everywhere the pin exists or says so loudly — it must not silently abstain on a runner while a
  // developer's ~/node_modules keeps it green locally (measured: 19 CI-only skips, and an 85% branch gate
  // missed at 84.99% because those skipped rows took their branches out of the denominator).
  try {
    const pinned = require_('path').join(process.cwd(), 'dev/dsh-host-lock/node_modules', pkg, rel)
    if (fs.existsSync(pinned)) return { text: fs.readFileSync(pinned, 'utf8') }
  } catch { /* fall through to the profile-global tree */ }
  // Node resolution walked parents already; last try: the profile-global tree.
  try {
    const dir = process.env.HOME + '/node_modules/' + pkg + '/' + rel
    return { text: fs.readFileSync(dir, 'utf8') }
  } catch {
    return { missing: `${pkg}/${rel} not resolvable from this machine` }
  }
}

const subagent = readInstalled('@deepseek-ai/dsh-subagent')
const tool = readInstalled('@deepseek-ai/dsh-tool-subagent')
const skip = (r: { text?: string; missing?: string }): string | false => (r.text !== undefined ? false : `SKIP — ${r.missing}`)

test(`${subagent.text !== undefined ? 'RUN' : 'SKIP'} — the seam publishes subagent/start and subagent/end`, { skip: skip(subagent) }, () => {
  assert.ok(subagent.text !== undefined)
  // #661 re-anchor (0.2.0-rc.2 -> 0.2.2-rc.5): the call site renamed emit( -> emitLifecycle(.
  // Event NAMES and payloads are unchanged (measured: both literals sit once each in the
  // installed dsh-subagent bundle, emitted through this.host.emitLifecycle).
  assert.match(subagent.text, /emitLifecycle\("subagent\/start"/, 'F1: the emitter stopped naming subagent/start through emitLifecycle — or renamed again')
  assert.match(subagent.text, /emitLifecycle\("subagent\/end"/, 'F1: same for subagent/end')
  assert.match(subagent.text, /stopReason/, 'F1: the terminal payload lost stopReason')
})

test(`${subagent.text !== undefined ? 'RUN' : 'SKIP'} — childSessionMeta still stamps parentSession + origin`, { skip: skip(subagent) }, () => {
  assert.ok(subagent.text !== undefined)
  const at = subagent.text.indexOf('function childSessionMeta')
  assert.ok(at >= 0, 'F2: childSessionMeta was renamed — find the new stamp site before trusting the gate')
  const body = subagent.text.slice(at, at + 900) // window, not brace-matching: spread-ternaries own the first }
  assert.match(body, /parentSession:\s*parentHeader\.id/, 'F2: header.parentSession is gone — lineage frontmatter would dangle')
  assert.match(body, /origin:\s*"subagent"/, 'F2: header.origin marker is gone — the gate predicate needs re-deriving')
})

test(`${subagent.text !== undefined ? 'RUN' : 'SKIP'} — the teardown path settles the result BEFORE disposing`, { skip: skip(subagent) }, async () => {
  assert.ok(subagent.text !== undefined)
  // #661 re-anchor: settleForegroundRun moved out of dsh-tool-subagent into dsh-subagent's
  // finishDisposal (the tool bundle no longer holds any dispose site). Same fact, new house:
  // the run's outcome is awaited/captured (run.result | captureLocalResult) BEFORE any
  // handle.dispose()/run.dispose() call — which is why a listener at subagent/end still saw
  // a settled result while the handle was live (measured in the removed subagent-end probe).
  const at = subagent.text.indexOf('async finishDisposal(')
  assert.ok(at >= 0, 'F3: finishDisposal renamed — re-derive the settle-vs-dispose ordering before trusting the settlement door')
  const body = subagent.text.slice(at, at + 1400)
  // The stop=true external arm PRE-schedules a deferred dispose (Promise.resolve().then) — that
  // is cancellation, not the foreground fact. The foreground (local) arm must settle the output
  // (captureLocalResult) BEFORE awaiting handle disposal.
  const execution = body.search(/captureLocalResult\(activation\)/)
  const dispose = body.search(/await activation\.handle\.dispose\(\)/)
  assert.ok(execution >= 0 && dispose >= 0 && execution < dispose,
    'F3: dispose now precedes capturing the local result — subagent/end may fire after the handle is dead')
})

/**
 * F4 (#58) — the OTHER arm's ordering. F3 pins the *foreground* path, which settles before
 * disposing; a **continuable** child is disposed first, and `settle` is what emits
 * `subagent/end`. So for a continuable child the live handle is always gone at the event and
 * the durable read is not a fallback — it is the only arm. The SAIP field data is 12/12
 * `mode: "continuable"` children archived hollow, which is what this row now guards: if the
 * host ever inverts this, the fast path must not be trusted either without re-measuring.
 */
test(`${subagent.text !== undefined ? 'RUN' : 'SKIP'} — the continuable path disposes BEFORE emitting end`, { skip: skip(subagent) }, () => {
  assert.ok(subagent.text !== undefined)
  // #661 re-anchor: observer.settle( is gone; the emission itself is the marker — and the
  // disposal sits BESIDE it in finishDisposal: handle/run dispose -> resident.delete ->
  // emitLifecycle("subagent/end"). Measured order in the installed 0.2.2-rc.5 bundle.
  const at = subagent.text.indexOf('this.resident.delete(childId)')
  assert.ok(at >= 0, 'F4: resident.delete moved/renamed — re-derive which arm actually runs for a continuable child')
  const window_ = subagent.text.slice(at - 1500, at + 600)
  const dispose = window_.search(/await activation\.handle\.dispose\(\)|await \(externalDisposal \?\? activation\.run\.dispose\(\)\)/)
  const settle = window_.search(/emitLifecycle\("subagent\/end"/)
  assert.ok(dispose >= 0 && settle >= 0, 'F4: dispose or the end emission renamed — this row is guarding the arm selection, do not let it rot quietly')
  assert.ok(dispose < settle,
    'F4: the host now emits subagent/end BEFORE disposing a continuable child — the live snapshot becomes the primary arm again, so re-measure which read door 5 must trust')
})
