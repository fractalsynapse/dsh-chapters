#!/usr/bin/env node
/**
 * #697/#700 THE release-gate journey: the maintainer's exact action path, real UI, real
 * models, real button clicks. This exists because 0.2.76's "fix" passed every mocked test
 * while the plugin's own takeover kept advancing goals the human had stopped. NOTHING
 * releases on this seam without this transcript on the issue.
 *
 *   UI_URL='http://127.0.0.1:3081/?token=…' CONTAINER=dsh-chapters-dev \
 *     node --experimental-strip-types dev/install/goal-stop-journey.mts
 *
 * The contract (corrected by the maintainer 2026-12-01): the loop advances ONLY while the goal
 * is armed, or when no goal exists. An inactive goal needs NO human intervention to halt the
 * loop — the state itself halts it; a click that becomes load-bearing is the bug, not the test.
 * The Pause click here only ENTERS the state; the verdict is that the next boundary is silent
 * without any further human action, and that the plugin NEVER disarmed the driver on its own
 * (stage 2 asserts the takeover lines are absent — the inactive state can never be the
 * plugin's fabrication).
 *
 * Verdicts (all from the durable log + the container's stderr, never from mocks):
 *   1. autorun armed, NO goal        → a boundary produces a '[auto]' turn (the #113 feature).
 *   2. '/goal' typed (driver armed)  → the NEXT boundary belongs to the GOAL DRIVER: a
 *      '<goal_round>' lands, and the plugin never disarms activation itself (#697 rule 1:
 *      observable as: no server line claiming a takeover, and the bar keeps reading active).
 *   3. CLICK the goal bar's Pause    → the human stopped the goal.
 *   4. boundary after the stop       → NO '[auto]', NO '<goal_round>', and the #697 halt line
 *      in the server log; the chip reads 'goal stopped'. The loop cannot resurrect.
 *   5. human Resume + loop re-arm    → the driver owns boundaries again: '<goal_round>' lands,
 *      the loop YIELDS with a line (no '[auto]', no takeover), chip back to 'goal-driven'.
 *   5. state pulls anywhere          → zero (unchanged promise, checked throughout).
 * Exit 0 PASS / 1 FAIL / 2 setup broken.
 */
import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'

const UI_URL = process.env.UI_URL ?? ''
const CONTAINER = process.env.CONTAINER ?? 'dsh-chapters-dev'
if (!UI_URL.includes('token=')) { console.error('journey: set UI_URL with the boot token'); process.exit(2) }
const MODEL = process.env.J1_MODEL ?? 'qwen-token-plan/qwen3.8-flash'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const dockerExec = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

let sid = ''
function sessionLog(): string {
  try {
    const f = dockerExec(['exec', CONTAINER, 'sh', '-c',
      `ls /dsh-home/sessions/*/*${sid.replace(/^session-/, '')}*/session.v4.jsonl.zstd 2>/dev/null | head -1`]).trim()
    if (f === '') return ''
    dockerExec(['cp', `dsh-chapters-dev:${f}`, '/tmp/goalstop-sess.jsonl.zstd'])
    return execFileSync('zstd', ['-dc', '/tmp/goalstop-sess.jsonl.zstd'], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  } catch { return '' }
}
function serverLog(): string { try { return dockerExec(['logs', '--tail', '400', CONTAINER]) } catch { return '' } }
function rounds(log: string, afterSeq: number): string[] {
  const out: string[] = []
  for (const l of log.split('\n')) {
    try {
      const e = JSON.parse(l)
      if (e.seq <= afterSeq || e.type !== 'user/message') continue
      const c = e.data?.content
      const t = String(Array.isArray(c) ? (c[0]?.text ?? '') : c ?? '')
      if (/^\s*(\[auto\]|<goal_round>)/.test(t)) out.push(`${e.seq}:${t.slice(0, 14)}`)
    } catch { /* skip */ }
  }
  return out
}
function statePulls(log: string): number {
  let n = 0
  for (const l of log.split('\n')) {
    try { const e = JSON.parse(l)
      if (e.type === 'command/run' && e.data?.name === 'chapters-prompt' && String(e.data?.args ?? '').trim() === 'state') n++
    } catch { /* skip */ }
  }
  return n
}
const fail = (msg: string, extra?: unknown): never => { console.log(`GOAL-STOP JOURNEY FAIL: ${msg}`, JSON.stringify(extra ?? {})); process.exit(1) }

const main = async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  try {
    await page.goto(UI_URL, { waitUntil: 'domcontentloaded' })
    await sleep(6000)
    await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button[aria-label="New session"]'))
      const top = btns.find((b) => /New Session/i.test(b.textContent ?? '')) ?? btns[0]
      top?.click()
    })
    for (let i = 0; i < 25 && sid === ''; i++) {
      await sleep(1000)
      sid = (await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('dsh.sessions.current') ?? 'null')?.sessionId ?? '' } catch { return '' } }).catch(() => '')) as string
      if (sid === '') {
        const chooser = page.locator('button:has-text("Choose workspace")').first()
        if (await chooser.isVisible().catch(() => false)) {
          await chooser.click().catch(() => undefined); await sleep(1500)
          const item = page.locator('[role=menuitem]').filter({ hasText: 'dsh-chapters' }).first()
          if (await item.count()) { await item.click().catch(() => undefined) }
        }
      }
    }
    if (sid === '') fail('no session created')
    console.log('session:', sid.slice(0, 20))
    const type = async (line: string) => {
      const composer = page.locator('div[aria-label*="/ commands, @ files or sessions"]').first()
      await composer.waitFor({ timeout: 30_000 })
      const box = await composer.boundingBox()
      await page.mouse.click(box!.x + 40, box!.y + box!.height / 2)
      await page.keyboard.insertText(line)
      await page.keyboard.press('Enter')
      await sleep(3000)
    }
    const waitBoundary = async (minSeq: number): Promise<number> => {
      const deadline = Date.now() + 240_000
      while (Date.now() < deadline) {
        await sleep(6000)
        const log = sessionLog()
        let end = 0
        for (const l of log.split('\n')) { try { const e = JSON.parse(l); if (e.type === 'turn/end' && e.seq > minSeq) end = e.seq } catch { /* skip */ } }
        if (end > 0) return end
      }
      return 0
    }

    // ── stage 1: autorun armed, NO goal → the boundary must produce [auto]
    await type(`/chapters-prompt model ${MODEL}`)
    await type('/chapters-prompt autorun on')
    await type('Reply with exactly: ONE')
    const baseSeq = Math.max(...[0, ...sessionLog().split('\n').map(l => { try { return Number(JSON.parse(l).seq) } catch { return 0 } })])
    const b1 = await waitBoundary(baseSeq)
    if (b1 === 0) fail('no boundary after stage-1 turn')
    await sleep(15000) // the offer lands ~5s after the boundary; the fire follows it
    let r = rounds(sessionLog(), b1)
    if (!r.some(x => x.includes('[auto]'))) fail('stage 1: no-goal boundary did not fire [auto]', { r })
    console.log('STAGE 1 PASS: no-goal boundary fired [auto] →', r[0])

    // ── stage 2: goal + driver armed → boundary belongs to the driver; the plugin never disarms
    await type('/goal Journey goal: each round answer with the next letter of the alphabet; never complete this goal.')
    await sleep(6000)
    const s2 = Math.max(0, ...sessionLog().split('\n').map(l => { try { return Number(JSON.parse(l).seq) } catch { return 0 } }))
    const b2 = await waitBoundary(s2)
    if (b2 === 0) fail('no boundary after goal set')
    await sleep(15000)
    r = rounds(sessionLog(), b2)
    if (!r.some(x => x.includes('goal_round'))) fail('stage 2: goal-armed boundary produced no driver round', { r })
    const sl = serverLog()
    if (/TAKING the (next turn|boundary)/.test(sl)) fail('stage 2: the PLUGIN took over a boundary — bar truth violated (#697)', {})
    if (!sl.includes('YIELDING the boundary')) fail('stage 2: the boundary was not YIELDED with a line — silent yielding is the #620 mute again (#700)', {})
    const chip2 = String((await page.locator('.dsh-chapters_promptChip').first().textContent().catch(() => '')) ?? '').trim()
    if (chip2 !== 'goal-driven') fail('stage 2: with an active ARMED goal the chip must read goal-driven', { chip: chip2 })
    console.log('STAGE 2 PASS: goal-armed boundary is the driver\'s, yielded with a line, chip goal-driven →', r.join(','))

    // ── stage 3: the HUMAN stops the goal — the real button the complaint was about
    const pause = page.locator('button[aria-label="Pause"]').first()
    await pause.waitFor({ timeout: 20_000 }).catch(() => fail('stage 3: GoalBar Pause control not found', {}))
    await pause.click()
    await sleep(4000)
    console.log('STAGE 3: clicked the real stop control (aria-label "Pause")')

    // ── stage 4: next boundary must be SILENT + the halt spoken + no resurrection
    await type('Reply with exactly: TWO')
    const s4 = Math.max(0, ...sessionLog().split('\n').map(l => { try { return Number(JSON.parse(l).seq) } catch { return 0 } }))
    const b4 = await waitBoundary(s4)
    if (b4 === 0) fail('no boundary after the stop')
    await sleep(20000)
    r = rounds(sessionLog(), b4)
    if (r.length > 0) fail('stage 4: rounds fired AFTER the human stopped the goal (#697 violation)', { r })
    if (!/the goal is stopped \(/.test(serverLog())) fail('stage 4: the halt line never reached the server log', {})
    // Maintainer verbatim (2026-12-01): "It said loop-driven when I stopped it. It should have
    // said loop off." The final wording is stronger: with a goal PRESENT and stopped, the chip
    // reads 'goal stopped' — the goal state outranks the slot state, and the two old loop words
    // are impossible in this state. Any other text is a lie.
    const chip = await page.locator('.dsh-chapters_promptChip').first().textContent().catch(() => '')
    const chipWord = String(chip ?? '').trim()
    if (chipWord === 'loop-driven' || chipWord === 'loop off' || chipWord === 'advancing')
      fail('stage 4: chip shows a LOOP word after the human stopped the GOAL — exactly the reported lie', { chip: chipWord })
    if (chipWord !== 'goal stopped') fail('stage 4: chip must read "goal stopped" (nothing else)', { chip: chipWord })
    console.log('STAGE 4 PASS: silent boundary after the stop; halt logged; chip:', JSON.stringify(String(chip).trim()))

    // ── stage 5 (#700 item d): the human PLAYS the goal again and re-arms the loop → yield, never race
    const resume = page.locator('button[aria-label="Resume"]').first()
    await resume.waitFor({ timeout: 20_000 }).catch(() => fail('stage 5: GoalBar Resume control not found after the stop', {}))
    await resume.click()
    await sleep(3000)
    await type('/chapters-prompt autorun on')
    await type('Reply with exactly: THREE')
    const s5 = Math.max(0, ...sessionLog().split('\n').map(l => { try { return Number(JSON.parse(l).seq) } catch { return 0 } }))
    const b5 = await waitBoundary(s5)
    if (b5 === 0) fail('no boundary after the re-play')
    await sleep(15000)
    r = rounds(sessionLog(), b5)
    if (!r.some(x => x.includes('goal_round'))) fail('stage 5: a re-played goal must drive its own rounds', { r })
    if (r.some(x => x.includes('[auto]'))) fail('stage 5: the re-armed loop fired beside an ARMED goal — it must YIELD, not race (#700)', { r })
    const chip5 = String((await page.locator('.dsh-chapters_promptChip').first().textContent().catch(() => '')) ?? '').trim()
    if (chip5 !== 'goal-driven') fail('stage 5: chip must return to goal-driven on the human resume', { chip: chip5 })
    console.log('STAGE 5 PASS: resume re-arms the driver; loop yields; chip goal-driven →', r.join(','))

    // ── throughout: zero state pulls (the #658 promise, unbroken)
    const pulls = statePulls(sessionLog())
    if (pulls !== 0) fail(`state pulls detected: ${String(pulls)}`, {})
    console.log('PULLS: 0 — GOAL-STOP JOURNEY: PASS')
    await browser.close()
    process.exit(0)
  } catch (e) {
    fail('exception', { err: String(e).slice(0, 200) })
  }
}
void main()
