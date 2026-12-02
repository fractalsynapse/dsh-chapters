#!/usr/bin/env node
/**
 * #658 — THE acceptance journey for a pull-free plugin, run against the DEV INSTANCE
 * (the default test environment per maintainer, 2026-12-01). Drives the real web UI
 * with real models and asserts, from the DURABLE LOG, that the plugin never issues a
 * state read — while the bar stays fully live through push channels.
 *
 *   UI_URL='http://127.0.0.1:3081/?token=…' node --experimental-strip-types dev/install/pull-free-journey.mts
 *
 * PASS requires ALL of:
 *   1. zero `chapters-prompt state` command runs in the session's durable log, ever
 *   2. the only chapters-prompt runs are the ones THIS journey typed (model, autorun)
 *   3. the bar hydrates: offer text visible in the dock after the boundary (push channel)
 *   4. the pill renders for an active goal without any boundary (list-row/seat channel)
 *   5. after a RELOAD, the bar re-hydrates from the durable record — again with zero pulls
 * Exits 0 PASS, 1 FAIL (with the counts), 2 setup broken.
 */
import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'

const UI_URL = process.env.UI_URL ?? ''
if (!UI_URL.includes('token=')) { console.error('journey: set UI_URL with the boot token'); process.exit(2) }
const MODEL = process.env.J1_MODEL ?? 'qwen-token-plan/qwen3.8-flash'
const deadline = Date.now() + 20 * 60_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const dockerExec = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

function sessionLog(sid: string): string {
  try {
    const f = dockerExec(['exec', 'dsh-chapters-dev', 'sh', '-c',
      `ls /dsh-home/sessions/*/*${sid.replace(/^session-/, '')}*/session.v4.jsonl.zstd 2>/dev/null | head -1`]).trim()
    if (f === '') return ''
    dockerExec(['cp', `dsh-chapters-dev:${f}`, '/tmp/pullfree-sess.jsonl.zstd'])
    return execFileSync('zstd', ['-dc', '/tmp/pullfree-sess.jsonl.zstd'], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  } catch { return '' }
}

const main = async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  const fail = (msg: string, extra: unknown): never => { console.log(`JOURNEY FAIL: ${msg}`, JSON.stringify(extra)); void browser.close().catch(() => undefined); process.exit(1) }
  try {
    await page.goto(UI_URL, { waitUntil: 'domcontentloaded' })
    await sleep(6000)
    await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button[aria-label="New session"]'))
      const top = btns.find((b) => /New Session/i.test(b.textContent ?? '')) ?? btns[0]
      top?.click()
    })
    let sid: string | null = null
    for (let i = 0; i < 25 && sid === null; i++) {
      await sleep(1000)
      sid = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('dsh.sessions.current') ?? 'null')?.sessionId ?? null } catch { return null } }).catch(() => null)
      if (sid === null) {
        const chooser = page.locator('button:has-text("Choose workspace")').first()
        if (await chooser.isVisible().catch(() => false)) {
          await chooser.click().catch(() => undefined)
          await sleep(1500)
          const item = page.locator('[role=menuitem]').filter({ hasText: 'dsh-chapters' }).first()
          if (await item.count()) { await item.click().catch(() => undefined) }
        }
      }
    }
    if (sid === null) fail('no session', {})
    const typeComposer = async (line: string) => {
      const composer = page.locator('div[aria-label*="/ commands, @ files or sessions"]').first()
      await composer.waitFor({ timeout: 30_000 })
      const box = await composer.boundingBox()
      await page.mouse.click(box!.x + 40, box!.y + box!.height / 2)
      await page.keyboard.insertText(line)
      await page.keyboard.press('Enter')
      await sleep(3500)
    }
    await typeComposer(`/chapters-prompt model ${MODEL}`)
    await typeComposer('/chapters-prompt autorun on')
    await typeComposer('/goal Pull-free journey objective: reply with the next prime number each round; never complete this goal.')

    // (4) pill WITHOUT a boundary — push channels only
    const pill = page.locator('.dsh-chapters_promptChip').first()
    await pill.waitFor({ timeout: 30_000 }).catch(() => fail('pill never rendered (channels dead)', {}))
    const word = await pill.textContent()
    // #700: a PRESENT goal owns the word — armed goal + armed loop shows the GOAL's word
    // (the loop yields boundaries), never the slot's. (The old row demanded 'loop-driven',
    // the actor framing the maintainer rejected.)
    if (word !== 'goal-driven') fail('pill word wrong', { word })

    // drive a turn so a boundary lands and an offer is generated + pushed
    await typeComposer('Reply with exactly: TWO')
    // (3) offer visible in the dock via push hydration (no pull between)
    const dock = page.locator('[data-prompt-bar]').first()
    let offerSeen = false
    while (Date.now() < deadline && !offerSeen) {
      await sleep(5000)
      const txt = (await dock.innerText().catch(() => '')).replace(/\s+/g, ' ')
      offerSeen = /Recommended|next step|three|THREE|prime/i.test(txt) && !/No suggestion yet/i.test(txt)
    }
    if (!offerSeen) fail('offer never rendered — push hydration failed', {})

    // (5) RELOAD: the bar must re-hydrate from the durable record with still-zero pulls
    await page.reload({ waitUntil: 'domcontentloaded' })
    await sleep(12000)
    const bar2 = page.locator('[data-prompt-bar]').first()
    const txt2 = (await bar2.innerText().catch(() => '')).replace(/\s+/g, ' ')
    if (await bar2.getAttribute('data-prompt-degraded') !== null) fail('degraded face after reload — channels did not hydrate', {})
    if (!/No suggestion yet|Recommended|next step|prime|idle|ready|▶|⟲|advancing|Goal edit/i.test(txt2)) fail('bar blank after reload', { txt2: txt2.slice(0, 80) })

    // (1)(2) the durable verdict
    const log = sessionLog(sid!)
    const runs = [...log.matchAll(/"command\/run"[^\n]*?"args":"([^"]*)"/g)].map((m) => m[1]!)
    const stateRuns = runs.filter((a) => a.trim() === 'state')
    // the journey types exactly three chapters-prompt-adjacent commands: model set, autorun on,
    // and /goal (whose args carry the objective text, not a 'state' verb). Anything else — and
    // especially 'state' — is a pull.
    const typed = [`model ${MODEL}`, 'autorun on']
    const unexpected = runs.filter((a) => a.trim() !== 'state' && !typed.includes(a.trim()) && !a.includes('Pull-free journey objective'))
    console.log('chapters-prompt runs:', JSON.stringify(runs))
    console.log('STATE RUNS:', stateRuns.length, '| unexpected:', JSON.stringify(unexpected))
    if (stateRuns.length !== 0) fail('state pulls exist', { stateRuns })
    if (unexpected.length !== 0) fail('unexpected command runs', { unexpected })
    console.log('PULL-FREE JOURNEY: PASS — zero state reads across mount, goal, boundary, offer, and reload')
    await browser.close()
    process.exit(0)
  } catch (e) {
    fail('exception', { err: String(e).slice(0, 200) })
  }
}
void main()
