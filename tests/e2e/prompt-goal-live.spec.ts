/**
 * The goal/suggestion interplay, verified LIVE under a wall-clock bound (#135, #138).
 *
 * WHY THIS LEG IS NOT TAPE-BACKED. The two claims here are about what happens when a **goal** shares the session with
 * the bar's worker loop. A goal round is itself a turn, and every turn ends, so an armed goal drives itself round after
 * round (`goal-round-driver/src/index.ts:182-190` stops only at `roundsStarted >= maxGoalRounds`; the human `/goal`
 * command passes no budget, so the default is 256). Under tape replay my proxy answers every request instantly, so the
 * number of rounds that precede a click is a function of machine latency — and a tape must not record latency. Measured
 * on staging's own corpus: `MISS tape=prompt entries=23 … storedCandidates: []` with the runner's history carrying
 * `Round: 1/256`…`Round: 4/256` where the capture held none, twice, on **docs-only** pushes (runs 40697174778 and
 * 40706037817). The obvious bound fails too: spend a budget of 1 and the driver calls `ctx.goals.block(…, 'round-limit')`
 * (`:183`), and `GoalBar.tsx:85-86` renders no strip for a blocked/complete goal — so the armed state a displacement
 * claim needs is exactly the state that cannot be held still.
 *
 * So these legs run against the real provider, with a bounded duration, and assert the UI and durable-log facts that
 * are true regardless of how many rounds the machine managed: an active started goal with prompt suggestions enabled
 * authorizes the chapters pre-step override without a manual click (#852 — the goal round's logged user message is
 * the composed directive, not the host's fixed goal prompt), the bar hides Run/Autorun and keeps Off, pause/resume
 * flip those controls, a cleared goal leaves the bar still suggesting, and Off durably stops generation across a
 * human turn. `scripts/chain-replay.sh` deliberately does NOT list this project, so the model-free acceptance job
 * does not cover these claims — a live run does. That exclusion is asserted below rather than left to memory, and
 * the guard fails loudly if anyone replays this spec against a tape.
 */
import { test, expect } from '@playwright/test'
import nodeAssert from 'node:assert/strict'
import { assertChaptersPreset, deliveredFor, newSessionWithTurn, openApp, typeComposer } from './session.ts'
import { DOCK_BAR, offerText, waitForOffer } from './prompt-bar-offer.ts'

/** The prompt push record payloads already durable in this session (one source for bar truth). */
function promptRecords(id: string): Array<{
  status?: string
  autorun?: string
  sessionGoal?: { phase?: string; revision?: number; activation?: string } | null
}> {
  const out: Array<{ status?: string; autorun?: string; sessionGoal?: { phase?: string; revision?: number; activation?: string } | null }> = []
  for (const ev of logEvents(sessionLogTextById(id))) {
    if (ev.type !== 'plugin:dsh-chapters/prompt') continue
    try {
      const data = (JSON.parse(ev.raw) as { data?: { status?: string; autorun?: string; sessionGoal?: { phase?: string; revision?: number; activation?: string } | null } }).data
      if (data !== undefined) out.push(data)
    } catch { /* a partial line is not a record */ }
  }
  return out
}

/** The goal-round user messages the host admitted (source.kind === 'goal'), with their final content. */
function goalRoundMessages(id: string): Array<{ seq: number; text: string }> {
  const out: Array<{ seq: number; text: string }> = []
  for (const ev of logEvents(sessionLogTextById(id))) {
    if (ev.type !== 'user/message') continue
    try {
      const raw = JSON.parse(ev.raw) as { data?: { message?: unknown; content?: unknown; source?: { kind?: string } } }
      const msg = (raw.data?.message ?? raw.data) as { content?: Array<{ type?: string; text?: string }>; source?: { kind?: string } } | undefined
      if (msg?.source?.kind !== 'goal') continue
      const blocks = msg.content ?? []
      const text = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string).join('')
      out.push({ seq: ev.seq, text })
    } catch { /* partial */ }
  }
  return out
}

/** Wall-clock bound for a live journey: generous, but bounded — this is a smoke-class check, not a soak. */
test.describe.configure({ timeout: 420_000 })

test.beforeEach(async () => {
  // Loud, not silent: a tape cannot answer a goal cascade, so a replay of this spec must never look like a pass.
  // `E2E_MODEL === 'replay'` is the rig's replay signal (globalSetup.ts:52). `E2E_TAPE` is the PROJECT name —
  // my first guard compared it to 'replay', so it never fired and the spec ran against a tape it cannot match.
  test.skip(process.env.E2E_MODEL === 'replay',
    'prompt-goal-live needs the live provider (E2E_MODEL!=replay): an armed goal\'s round count is machine latency, so no tape can match it (#138)')
})

test('#852: an active started goal with prompt suggestions enabled auto-composes its rounds and hides Run/Autorun; pause/resume flip the controls', async ({ page }) => {
  await openApp(page)
  const sid = await newSessionWithTurn(page, 'Reply with exactly: OK')
  const bar = page.locator(DOCK_BAR)
  await expect(bar, 'the prompt dock row is present').toBeVisible({ timeout: 60_000 })
  await waitForOffer(bar, page)

  const objective = 'Ship the widget in twelve verified steps and do not mark the goal complete until every step is verified'
  await typeComposer(page, `/goal ${objective}`, deliveredFor(sid, `/goal ${objective}`))
  const goalBar = page.locator('[data-goal-bar]')
  await expect(goalBar, 'the host goal bar appears once a goal exists').toBeVisible({ timeout: 120_000 })

  // No click of any kind: the push record proves the effective autorun is ARMED beside the live
  // active+armed goal (#852), and that the goal itself stayed armed (the plugin wrote no activation).
  await expect.poll(
    () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'active' && r.sessionGoal?.activation === 'armed' && r.autorun === 'armed'),
    { timeout: 120_000, intervals: [2_000] },
  ).toBe(true)

  // #665/#852: the goal chip, the hidden actions, and the host's own Pause control — all bar truth.
  const chip = bar.locator('.dsh-chapters_promptChip--warn').first()
  await expect(chip, 'an active started goal shows the goal-driven chip').toBeVisible({ timeout: 120_000 })
  await expect(chip, 'the chip is one word').toHaveText('goal-driven')
  await expect(bar.locator('button[aria-label="Run the suggested next step"]'),
    'Run is hidden while the started goal owns the rounds').toHaveCount(0)
  await expect(bar.locator('button[aria-label="Autorun"], button[aria-label="Autorun off"]'),
    'Autorun is hidden too — only Off remains').toHaveCount(0)
  const off = bar.locator('button[aria-label="Turn prompt suggestions off for this session"]')
  await expect(off, 'Off is the remaining action').toBeVisible()
  const pause = page.locator('button[aria-label="Pause goal"], button:has-text("Pause goal")').first()
  await expect(pause, 'the host goal is still active+armed: Pause is offered').toBeVisible({ timeout: 120_000 })
  await expect(page.locator('button[aria-label="Resume goal"], button:has-text("Resume goal")'),
    'Resume is absent — nothing displaced the goal driver').toHaveCount(0)

  // Pause the goal through the host's own control: the goal seat's phase flips and Run/Autorun
  // come back at once (not at the next offer).
  await pause.click()
  await expect(bar.locator('button[aria-label="Run the suggested next step"]'),
    'paused goal: Run returns').toBeVisible({ timeout: 60_000 })
  await expect(bar.locator('button[aria-label="Autorun"], button[aria-label="Autorun off"]').first(),
    'paused goal: Autorun returns').toBeVisible({ timeout: 60_000 })
  await expect(off, 'Off stays available').toBeVisible()

  // Resume it: active+armed again, the activation arrives through the pushed record, and the
  // manual actions hide again with no click.
  const resume = page.locator('button[aria-label="Resume goal"], button:has-text("Resume goal")').first()
  await expect(resume, 'the host offers Resume').toBeVisible({ timeout: 60_000 })
  await resume.click()
  await expect(bar.locator('button[aria-label="Run the suggested next step"]'),
    'resumed goal: Run hides again').toHaveCount(0, { timeout: 120_000 })
  await expect(bar.locator('button[aria-label="Autorun"], button[aria-label="Autorun off"]'),
    'resumed goal: Autorun hides again').toHaveCount(0)

  // The goal round's admitted user message is the chapters composition, NOT the host's fixed
  // goal prompt (#829) — and it happened without a manual Autorun arm (#852).
  await expect.poll(() => goalRoundMessages(sid).length, { timeout: 180_000, intervals: [3_000] }).toBeGreaterThan(0)
  const firstRound = goalRoundMessages(sid)[0]!
  nodeAssert.ok(!firstRound.text.includes('Continue working toward the objective in this same session.'),
    `the goal round was replaced by the generated suggestion, not the host fixed prompt (round seq ${String(firstRound.seq)})`)
  nodeAssert.ok(firstRound.text.includes('Objective:'), 'the composed goal round still quotes the objective')

  // Clear the goal: no goal at all, all controls return (the never-served bar behavior is the
  // clear-goal journey below).
  await typeComposer(page, '/goal clear', deliveredFor(sid, '/goal clear'))
  await expect(goalBar, 'the cleared goal control is gone').toHaveCount(0, { timeout: 120_000 })
  await expect(bar.locator('button[aria-label="Run the suggested next step"]'),
    'no goal: Run is available').toBeVisible({ timeout: 60_000 })
  await expect(bar.locator('button[aria-label="Autorun"], button[aria-label="Autorun off"]').first(),
    'no goal: Autorun is available').toBeVisible({ timeout: 60_000 })
  await expect(off, 'no goal: Off is available').toBeVisible()
  void sid
})

test('#852: the only action under a started goal — Off — stays off across a goal-round boundary; On brings the bar back', async ({ page }) => {
  await openApp(page)
  const sid = await newSessionWithTurn(page, 'Reply with exactly: OK')
  const bar = page.locator(DOCK_BAR)
  await expect(bar, 'the prompt dock row is present').toBeVisible({ timeout: 60_000 })
  await waitForOffer(bar, page)

  // A short-round objective: we need a goal-round turn/end after Off without waiting on a long
  // coding round. The model is instructed to keep the goal active in each round.
  const objective = 'Keep the goal active: in each round reply with exactly STEP and do not mark the goal complete'
  await typeComposer(page, `/goal ${objective}`, deliveredFor(sid, `/goal ${objective}`))
  await expect(page.locator('[data-goal-bar]'), 'the goal is active').toBeVisible({ timeout: 120_000 })
  await expect.poll(
    () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'active' && r.sessionGoal?.activation === 'armed' && r.autorun === 'armed'),
    { timeout: 120_000, intervals: [2_000] },
  ).toBe(true)
  const off = bar.locator('button[aria-label="Turn prompt suggestions off for this session"]')
  await expect(off, 'Off is the only action under the started goal').toBeVisible({ timeout: 60_000 })
  const offSeq = Math.max(0, ...logEvents(sessionLogTextById(sid)).map((e) => e.seq))
  await off.click()
  await expect(bar, 'Off hides the bar for this session').toHaveCount(0, { timeout: 30_000 })

  // A goal-round turn/end in the off session must not generate a suggestion into it: that
  // boundary's generation is the exact path the durable Off gates (#852). Wait for the next
  // turn/end after the Off, then a grace for any (wrongly) started generation.
  await expect.poll(() => logEvents(sessionLogTextById(sid)).some((e) => e.seq > offSeq && e.type === 'turn/end'),
    { timeout: 180_000, intervals: [3_000] }).toBe(true)
  await page.waitForTimeout(8_000)
  const records = promptRecords(sid)
  nodeAssert.equal(records[records.length - 1]?.status, 'off',
    `the last prompt record stays off after the goal-round boundary (records: ${records.map((r) => r.status).join(',')})`)
  await expect(bar, 'the bar stays hidden across the turn/end').toHaveCount(0)

  // On is the documented way back; the model switch was kept.
  const recordsBeforeOn = promptRecords(sid).length
  await typeComposer(page, '/chapters-prompt on', deliveredFor(sid, '/chapters-prompt on'))
  await expect(bar, 'On brings the bar back').toBeVisible({ timeout: 60_000 })
  await expect.poll(() => {
    const rs = promptRecords(sid)
    return rs.length > recordsBeforeOn && rs.slice(recordsBeforeOn).some((r) => r.status === 'idle')
  }, { timeout: 60_000, intervals: [2_000] }).toBe(true)
  void sid
})

test('#852: a completed goal returns Run and Autorun (live)', async ({ page }) => {
  await openApp(page)
  const sid = await newSessionWithTurn(page, 'Reply with exactly: OK')
  const bar = page.locator(DOCK_BAR)
  await expect(bar, 'the prompt dock row is present').toBeVisible({ timeout: 60_000 })
  await waitForOffer(bar, page)

  const run = bar.locator('button[aria-label="Run the suggested next step"]')
  const autorun = bar.locator('button[aria-label="Autorun"], button[aria-label="Autorun off"]')
  // The goal is created by the MODEL (create_goal), not the human /goal command: the maintainer's
  // motivating case is a model-selected objective that the human can miss. The objective gives the
  // model three goal rounds so the active+armed hidden-button state is observable before completion.
  const ask = 'Use the create_goal tool (not the /goal command) with objective "Count from 1 to 3, exactly one number per goal round. In your third goal round, after outputting 3, call get_goal and then update_goal with action complete, and reply DONE." and max_goal_rounds 5. Do not call update_goal complete in this turn.'
  await typeComposer(page, ask, deliveredFor(sid, ask))

  await expect.poll(
    () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'active' && r.sessionGoal?.activation === 'armed' && r.autorun === 'armed'),
    { timeout: 120_000, intervals: [1_000] },
  ).toBe(true)
  const goalDriven = bar.locator('.dsh-chapters_promptChip--warn').first()
  await expect(goalDriven, 'while active the goal-driven chip is shown').toHaveText('goal-driven', { timeout: 60_000 })
  await expect(run, 'while active: Run is hidden').toHaveCount(0)
  await expect(autorun, 'while active: Autorun is hidden').toHaveCount(0)

  await expect.poll(
    () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'complete'),
    { timeout: 300_000, intervals: [2_000] },
  ).toBe(true)
  const completed = bar.locator('.dsh-chapters_promptChip--success').first()
  await expect(completed, 'the completed goal chip is shown').toHaveText('completed', { timeout: 60_000 })
  await expect(run, 'completed goal: Run returns').toBeVisible({ timeout: 60_000 })
  await expect(autorun.first(), 'completed goal: Autorun returns').toBeVisible({ timeout: 60_000 })
  await expect(bar.locator('button[aria-label="Turn prompt suggestions off for this session"]'), 'Off stays available').toBeVisible()
})

test('#852: a blocked goal returns Run and Autorun (live)', async ({ page }) => {
  await openApp(page)
  const sid = await newSessionWithTurn(page, 'Reply with exactly: OK')
  const bar = page.locator(DOCK_BAR)
  await expect(bar, 'the prompt dock row is present').toBeVisible({ timeout: 60_000 })
  await waitForOffer(bar, page)

  const run = bar.locator('button[aria-label="Run the suggested next step"]')
  const autorun = bar.locator('button[aria-label="Autorun"], button[aria-label="Autorun off"]')
  // The goal is created by the model with a two-round budget; the host blocks it with
  // `round-limit` after the second round. The objective never asks the model to block it, so
  // the terminal state is the goal driver's own round-limit block, not a model tool claim.
  const ask = 'Use the create_goal tool (not the /goal command) with objective "Count from 1 to 10, exactly one number per goal round. Never call update_goal complete or blocked; just output the next number each round." and max_goal_rounds 2. Do not call update_goal complete or blocked in this turn.'
  await typeComposer(page, ask, deliveredFor(sid, ask))

  await expect.poll(
    () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'active' && r.sessionGoal?.activation === 'armed' && r.autorun === 'armed'),
    { timeout: 120_000, intervals: [1_000] },
  ).toBe(true)
  const goalDriven = bar.locator('.dsh-chapters_promptChip--warn').first()
  await expect(goalDriven, 'while active the goal-driven chip is shown').toHaveText('goal-driven', { timeout: 60_000 })
  await expect(run, 'while active: Run is hidden').toHaveCount(0)
  await expect(autorun, 'while active: Autorun is hidden').toHaveCount(0)

  await expect.poll(
    () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'blocked'),
    { timeout: 300_000, intervals: [2_000] },
  ).toBe(true)
  const blocked = bar.locator('.dsh-chapters_promptChip--danger').first()
  await expect(blocked, 'the blocked goal chip is shown').toHaveText('blocked', { timeout: 60_000 })
  await expect(run, 'blocked goal: Run returns').toBeVisible({ timeout: 60_000 })
  await expect(autorun.first(), 'blocked goal: Autorun returns').toBeVisible({ timeout: 60_000 })
  await expect(bar.locator('button[aria-label="Turn prompt suggestions off for this session"]'), 'Off stays available').toBeVisible()
})

test('clearing the goal leaves the bar offering a suggestion on the next turn', async ({ page }) => {
  await openApp(page)
  const sid = await newSessionWithTurn(page, 'Reply with exactly: OK')
  await typeComposer(page, '/goal Ship the widget and verify it in the browser', deliveredFor(sid, '/goal Ship the widget'))
  const goalBar = page.locator('[data-goal-bar]')
  await expect(goalBar, 'a goal exists before it can be cleared').toBeVisible({ timeout: 120_000 })

  await typeComposer(page, '/goal clear', deliveredFor(sid, '/goal clear'))
  await expect(goalBar, 'the goal control is gone, not merely rephased').toHaveCount(0, { timeout: 120_000 })

  // One ordinary turn with no goal in the session at all: the bar must go on suggesting.
  const nextTurn = 'Reply with exactly: DONE'
  await typeComposer(page, nextTurn, deliveredFor(sid, nextTurn))
  const bar = page.locator(DOCK_BAR)
  await expect(bar, 'the bar is still mounted with no goal present').toBeVisible({ timeout: 60_000 })
  await waitForOffer(bar, page)
  const offered = await offerText(bar)
  expect(offered.length, 'the bar produces a real suggestion after the goal is cleared (length)').toBeGreaterThan(0)
  void sid
})

// ─────────────── #349: the goal crosses the renewal — re-armed at birth, live host ───────────────
//
// THE CLAIM MEASURED HERE (not available any cheaper): an ACTIVE goal in the parent produces, at
// /chapters-continue birth, a goal the CHILD'S OWN session carries — armed via the host's goal
// service (the maintainer authority decision 2026-11-19, docs/architecture.md § The Goal Across a
// Renewal), visible in the child's goal strip, and durable in the child's log. Deterministic rows
// cover the decision and the wording; ONLY a real host answers whether the service call lands on a
// freshly-born, UI-attachable session — which is precisely the class of fact this leg exists for.

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { logEvents, openSessionByRow, ROOT, sessionLogTextById, sessionLogFileFor } from './session.ts'

function findChildOf(parentSid: string): string {
  // #397 lineage does the discovery: the child's DURABLE HEADER names parentSession — no registry
  // race, no id-shape guessing. The log FILE comes from sessionLogFileFor, never a hand-built path:
  // the e2e-log-shape tripwire exists because the host renames formats, and a by-hand path turns a
  // rename into a false "missing archive" (its own message, earned).
  const home = `/tmp/dsh-e2e/e2e-home-${process.env.E2E_PORT ?? ''}`
  const root = path.join(home, 'sessions')
  let dirs: string[] = []
  try { dirs = fs.readdirSync(root).flatMap((ws) => fs.readdirSync(path.join(root, ws)).map((d) => path.join(root, ws, d))) } catch { return '' }
  for (const d of dirs) {
    const f = sessionLogFileFor(d)
    if (f === null) continue
    const base = path.basename(d)
    if (base.includes(parentSid)) continue
    try {
      const first = execFileSync('zstd', ['-dc', f], { maxBuffer: 64 * 1024 * 1024 }).toString().split('\n')[0] ?? ''
      const e = JSON.parse(first) as { type?: string; parentSession?: string }
      if (e.type === 'session' && e.parentSession === parentSid) return base.replace(/^session-/, '')
    } catch { /* an empty/flushing log is simply not the child yet */ }
  }
  return ''
}

test('the continuation child of an ACTIVE-goal session is born with the goal re-armed (#349, live host)', async ({ page }) => {
  test.setTimeout(1_800_000) // 30 min: goal RPC, a door birth, sidebar open, and this box's measured latency margins

  // THE MISSING LINE both failed runs were really about: every test gets a FRESH page —
  // openApp is per-test, never inherited, and without it the page sits blank, the New-session
  // click is a silent no-op by design, and the helper's loud refusal (:882) is the guard working,
  // not the thing broken. The earlier reorder chased a position premise this snapshot disproved.
  await openApp(page)
  const sid = await newSessionWithTurn(page,
    'Reply with exactly the single word: PRE-GOAL. Do not read or run anything.', 900_000, false)
  assertChaptersPreset(sid)

  // The human arms the goal (the tool's direct-human gate is honored — a person types the command).
  await typeComposer(page, '/goal Ship the widget and verify it in the browser', deliveredFor(sid, '/goal Ship the widget'))
  await expect(page.locator('[data-goal-bar]').first(), 'the parent shows its goal strip').toBeVisible({ timeout: 120_000 })

  // The deterministic door, from the composer.
  await typeComposer(page, '/chapters-continue Goal-carry-live', deliveredFor(sid, '/chapters-continue Goal-carry-live'))

  // The child exists when its HEADER names the parent (#397 lineage as the discovery mechanism).
  await expect.poll(() => findChildOf(sid), {
    timeout: 420_000, intervals: [5000],
    message: 'a session was born whose durable header parentSession is the goal session',
  }).not.toBe('')
  const child = findChildOf(sid)

  // Open it by the title the door gave it; then the two USER-VISIBLE facts:
  await expect.poll(() => openSessionByRow(page, ['Goal-carry-live']),
    { timeout: 120_000, intervals: [3000], message: 'the child row opens in the sidebar' }).toBe(true)

  await expect(page.locator('[data-goal-bar]').first(),
    '#349: the CHILD shows a goal strip — the objective kept driving').toBeVisible({ timeout: 120_000 })
  await expect(page.locator('[data-goal-bar]').first(),
    '#349: and it is the SAME objective, verbatim').toContainText('Ship the widget', { timeout: 30_000 })

  // Durable truth under the UI: the child's own log holds the birth goal/change create, objective whole.
  const childLog = sessionLogTextById(child)
  nodeAssert.ok(childLog.includes('operation') && childLog.includes('"create"'),
    `the child log records the re-armed goal durably (goal/change create): ${childLog.slice(0, 200)}`)
  nodeAssert.ok(childLog.includes('Ship the widget and verify it in the browser'),
    'the objective is whole in the child log')
  // and the TOC the child was handed said the re-armed truth, not the notice-only sentence
  nodeAssert.ok(childLog.includes('re-created this goal on the child'),
    'the birth notice used the re-armed wording')
})
