/**
 * #852 — J5 process-level restart coverage for the durable prompt-Off boundary.
 *
 * The integration row (`tests/integration/prompt-off-restart.test.ts`) proves the boot helper and
 * the runner gates over serialized rows. This leg proves the same claim through the real host
 * process: boot A with prompt suggestions available, switch the session Off, start a goal and
 * observe that its active+armed auto-arm path does not override Off, then restart the host process
 * over the same home. The persisted goal is paused before the kill only to make the restart clean
 * (the host aborts a live goal round on pause); after the cold boot the goal is resumed and the
 * active+armed auto-arm path is observed under the hydrated Off state.
 *
 * Live-only by design: the goal's round count is machine latency, so no tape can match it. The
 * project has its own pin and boot; it is deliberately absent from `scripts/chain-replay.sh` and
 * the model-free CI acceptance chain.
 */
import { test, expect, type Page } from '@playwright/test'
import nodeAssert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  currentSessionId,
  deliveredFor,
  dismissTestingNotice,
  E2E_HOME,
  logEvents,
  newSessionWithTurn,
  openApp,
  openSessionByRow,
  ROOT,
  sessionLogTextById,
  typeComposer,
} from './session.ts'
import { DOCK_BAR, waitForOffer } from './prompt-bar-offer.ts'
import { rigChildEnv } from './boot.ts'
import { reapOrphanBoots } from './boot-reap.ts'
import { resolveKey, routeFromProfile } from './harness-provider.ts'

type PromptRecord = {
  status?: string
  autorun?: string
  sessionGoal?: { phase?: string; revision?: number; activation?: string } | null
}

/** Prompt push records already durable in this session (the bar truth, per the #665 fold). */
function promptRecords(id: string): PromptRecord[] {
  const out: PromptRecord[] = []
  for (const ev of logEvents(sessionLogTextById(id))) {
    if (ev.type !== 'plugin:dsh-chapters/prompt') continue
    try {
      const data = (JSON.parse(ev.raw) as { data?: PromptRecord }).data
      if (data !== undefined) out.push(data)
    } catch { /* a partial line is not a record */ }
  }
  return out
}

/** The host-admitted goal-round user messages (source.kind === 'goal'), with their final content. */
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

const maxSeq = (id: string): number => Math.max(0, ...logEvents(sessionLogTextById(id)).map((e) => e.seq))

/** Count turn/start without a matching turn/end; the goal pause cancels a live round, so wait for 0. */
function openTurns(id: string): number {
  let open = 0
  for (const ev of logEvents(sessionLogTextById(id))) {
    if (ev.type === 'turn/start') open += 1
    else if (ev.type === 'turn/end') open = Math.max(0, open - 1)
  }
  return open
}

function lastSessionTitle(id: string): string {
  const text = sessionLogTextById(id)
  const match = [...text.matchAll(/"type":"session\/title".{0,80}?"title":"((?:[^"\\]|\\.)*)"/g)].pop()
  return match?.[1]?.replace(/\\(.)/g, '$1') ?? ''
}

/**
 * The restarted host is a new process, so it needs the same harness credential the primary boot
 * received. Resolve it from the same ambient-profile + `.dshdev-local/e2e.env` inputs boot.ts uses;
 * never print the value or the login URL.
 */
function liveProviderEnv(): NodeJS.ProcessEnv {
  if (process.env.E2E_PROVIDER !== 'harness') return {}
  const ambient = process.env.E2E_AMBIENT_PROFILE
    ?? path.join(process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'), 'profiles', 'web', 'cordis.patch.yml')
  const text = fs.readFileSync(ambient, 'utf8')
  const route = routeFromProfile(text)
  if (route === null) throw new Error(`restart boot: no provider route in ${ambient}`)
  const keyFile = path.join(ROOT, '.dshdev-local', 'e2e.env')
  const fileText = fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8') : null
  const resolved = resolveKey(process.env, fileText, route.apiKeyEnv)
  if (resolved.key === null) throw new Error(`restart boot: ${route.apiKeyEnv} unavailable. ${resolved.remedy}`)
  return { [route.apiKeyEnv]: resolved.key }
}

/** Redact login tokens and bearer values before any diagnostic output. */
function redact(text: string): string {
  return text
    .replace(/([?&]token=)[^\s&"']+/gi, '$1<redacted>')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1<redacted>')
    .replace(/\u001b\[[0-9;]*m/g, '')
}

/** Kill the primary boot and start a fresh host process against the same durable home. */
async function spawnFreshHost(): Promise<{ url: string; stop: () => void }> {
  const boot = JSON.parse(fs.readFileSync(path.join(ROOT, 'var', 'e2e-boot.json'), 'utf8')) as { port: number; hostBinary: string }
  await reapOrphanBoots(boot.port, ROOT, (m) => { console.log(`[prompt-goal-restart-live] ${m}`) })
  const portB = boot.port + 25
  const proc = spawn(boot.hostBinary, ['web', '--port', String(portB), '--no-open'], {
    env: rigChildEnv(process.env, { home: E2E_HOME, port: portB, extra: liveProviderEnv() }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  let stopped = false
  const stop = (): void => { if (!stopped) { stopped = true; proc.kill('SIGTERM') } }

  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`restart boot never answered; output tail:\n${redact(output.slice(-800))}`))
      }, 150_000)
      const consume = (chunk: Buffer | string): void => {
        output += String(chunk)
        // Parse the raw output: the login URL must keep its token to authenticate. Never print it;
        // redact() is used only in failure diagnostics.
        const raw = output.replace(/\u001b\[[0-9;]*m/g, '')
        const match = new RegExp(`http://127\\.0\\.0\\.1:${String(portB)}/[^\\s"'<>]+`).exec(raw)
        if (match !== null) {
          clearTimeout(timer)
          resolve(match[0])
        }
      }
      proc.stdout!.on('data', consume)
      proc.stderr!.on('data', consume)
      proc.on('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`restart boot exited early (${String(code)}); output tail:\n${redact(output.slice(-800))}`))
      })
    })

    // A banner can print before the port is bound; prove boot B actually listens before goto.
    const serves = (): Promise<boolean> => new Promise((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port: portB })
      socket.once('connect', () => { socket.destroy(); resolve(true) })
      socket.once('error', () => resolve(false))
    })
    let listening = false
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (await serves()) { listening = true; break }
      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
    if (!listening) throw new Error(`restart boot never listened on port ${String(portB)}; output tail:\n${redact(output.slice(-800))}`)
    return { url, stop }
  } catch (error) {
    stop()
    throw error
  }
}

test.describe.configure({ timeout: 1_500_000 })

test('#852 J5: a cold host restart with the session Off does not let a resumed active goal auto-arm prompt autorun', async ({ page, browser }) => {
  test.skip(process.env.E2E_MODEL === 'replay',
    'prompt-goal-restart-live needs the live provider (E2E_MODEL!=replay): an armed goal round count is machine latency, so no tape can match it')
  test.setTimeout(1_500_000)

  // ---- boot A, with prompt suggestions available. Switch the session Off before creating the goal.
  await openApp(page)
  const sid = await newSessionWithTurn(page, 'Reply with exactly: OK')
  const bar = page.locator(DOCK_BAR)
  await expect(bar, 'the prompt dock row is present').toBeVisible({ timeout: 60_000 })
  await waitForOffer(bar, page)
  const off = bar.locator('button[aria-label="Turn prompt suggestions off for this session"]')
  await expect(off, 'Off is available before a goal exists').toBeVisible({ timeout: 60_000 })
  await off.click()
  await expect(bar, 'Off hides the prompt bar for this session').toHaveCount(0, { timeout: 30_000 })

  // Start a real goal while the session is Off. Its active+armed auto-arm path must not override Off.
  const objective = 'Keep the goal active: in every round reply with exactly STEP and do not mark the goal complete or blocked; do not use tools'
  await typeComposer(page, `/goal ${objective}`, deliveredFor(sid, `/goal ${objective}`))
  const goalBar = page.locator('[data-goal-bar]')
  await expect(goalBar, 'the host goal bar appears once a goal exists').toBeVisible({ timeout: 120_000 })
  await expect.poll(
    () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'active' && r.sessionGoal?.activation === 'armed' && r.autorun === 'disarmed' && r.status === 'off'),
    { timeout: 120_000, intervals: [2_000], message: 'the active+armed goal must leave the Off session disarmed' },
  ).toBe(true)
  await expect(bar, 'the bar stays hidden beside the active+armed goal').toHaveCount(0, { timeout: 30_000 })

  // Pause for a deterministic restart boundary: the host aborts a live goal round on pause, so the
  // old process has no in-flight turn at the kill. The goal survives durably and is resumed after boot B.
  const pause = page.locator('button[aria-label="Pause goal"], button:has-text("Pause goal")').first()
  await expect(pause, 'the goal is active+armed before the restart').toBeVisible({ timeout: 60_000 })
  await pause.click()
  await expect.poll(
    () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'paused' && r.autorun === 'disarmed' && r.status === 'off'),
    { timeout: 120_000, intervals: [2_000], message: 'the paused goal must still leave the session off' },
  ).toBe(true)
  await expect(page.locator('button[aria-label="Resume goal"], button:has-text("Resume goal")').first(),
    'the host offers Resume after the pause').toBeVisible({ timeout: 60_000 })
  await expect.poll(() => openTurns(sid), { timeout: 120_000, intervals: [1_000], message: 'the paused goal round never settled' }).toBe(0)
  const title = lastSessionTitle(sid)

  // ---- RESTART for real: reap boot A by port and boot B over the same home and durable rows.
  let boot: { url: string; stop: () => void } | null = null
  let pageB: Page | null = null
  try {
    boot = await spawnFreshHost()
    pageB = await browser.newPage()
    pageB.setDefaultTimeout(60_000)
    try {
      await pageB.goto(boot.url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    } catch (error) {
      throw new Error(`restart page navigation failed: ${redact(String(error))}`)
    }
    await pageB.waitForTimeout(1_500)
    await dismissTestingNotice(pageB)
    await pageB.keyboard.press('Escape')
    await pageB.waitForTimeout(1_000)
    await dismissTestingNotice(pageB)

    await expect(pageB.locator('[role="treeitem"]').first(), 'the cold host lists the persisted session').toBeVisible({ timeout: 120_000 })
    const opened = await openSessionByRow(pageB, [title, sid, 'Reply with exactly'])
    nodeAssert.ok(opened, `the restarted host did not open the persisted session row (title ${JSON.stringify(title)})`)
    await expect.poll(() => currentSessionId(pageB!), { timeout: 60_000, intervals: [1_000] }).toBe(sid)

    const barB = pageB.locator(DOCK_BAR)
    await expect(pageB.locator('[data-goal-bar]'), 'the persisted goal strip renders after the restart').toBeVisible({ timeout: 120_000 })
    await expect(barB, 'the hydrated Off session shows no prompt bar after the restart').toHaveCount(0, { timeout: 30_000 })
    const resume = pageB.locator('button[aria-label="Resume goal"], button:has-text("Resume goal")').first()
    await expect(resume, 'the restarted goal offers Resume').toBeVisible({ timeout: 120_000 })

    // Resume the goal in boot B: active+armed again, but the hydrated Off must keep effective autorun disarmed.
    const beforeResumeSeq = maxSeq(sid)
    const beforeResumeRecords = promptRecords(sid).length
    await resume.click()
    await expect.poll(
      () => promptRecords(sid).some((r) => r.sessionGoal?.phase === 'active' && r.sessionGoal?.activation === 'armed' && r.autorun === 'disarmed' && r.status === 'off'),
      { timeout: 120_000, intervals: [2_000], message: 'a restarted Off session must not auto-arm beside the resumed active+armed goal' },
    ).toBe(true)
    await expect(pageB.locator('button[aria-label="Pause goal"], button:has-text("Pause goal")').first(),
      'the resumed host goal is active+armed').toBeVisible({ timeout: 120_000 })
    await expect(barB, 'the resumed active+armed goal keeps the prompt bar hidden while Off').toHaveCount(0, { timeout: 30_000 })

    // The goal's own next round is admitted with the host fixed prompt, not a chapters composition.
    await expect.poll(
      () => goalRoundMessages(sid).some((m) => m.seq > beforeResumeSeq),
      { timeout: 180_000, intervals: [3_000], message: 'the resumed goal never admitted a round after the restart' },
    ).toBe(true)
    const afterResumeRounds = goalRoundMessages(sid).filter((m) => m.seq > beforeResumeSeq)
    nodeAssert.ok(afterResumeRounds.some((m) => m.text.includes('Continue working toward the objective in this same session.')),
      'the post-restart goal round must use the host fixed goal prompt, not a chapters composition on an Off session')

    // No generation record may appear on the hydrated Off session, and the bar stays hidden.
    await pageB.waitForTimeout(5_000)
    const afterRecords = promptRecords(sid).slice(beforeResumeRecords)
    nodeAssert.ok(afterRecords.some((r) => r.sessionGoal?.phase === 'active' && r.sessionGoal?.activation === 'armed' && r.autorun === 'disarmed' && r.status === 'off'),
      'no active+armed/disarmed-off prompt record was written after the restart+resume')
    nodeAssert.ok(afterRecords.every((r) => r.status === undefined || r.status === 'off'),
      `a restarted Off session generated a prompt record after resume: ${afterRecords.map((r) => String(r.status)).join(',')}`)
    await expect(barB, 'the prompt bar stays hidden after the post-restart goal round').toHaveCount(0)
  } finally {
    if (pageB !== null) await pageB.close().catch(() => undefined)
    if (boot !== null) boot.stop()
  }
})
