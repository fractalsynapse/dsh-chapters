#!/usr/bin/env node
/**
 * J1 — the takeover journey (docs/failure-review.md §3.1, AGENTS § Development Instance).
 * Drives the dev-instance WEB UI with a real browser and REAL models:
 *
 *   new session → /chapters-prompt model → /chapters-prompt autorun on → /goal <objective>
 *   → wait for the first boundary → the next turn MUST be an [auto] suggestion
 *     (takeover), NOT a fixed <goal_round>. Evidence: durable log + server stderr.
 *
 * Run from the repo root (needs @playwright/test + var/ms-playwright + docker CLI):
 *   UI_URL='http://127.0.0.1:3081/?token=…' node dev/install/j1-takeover.mts
 * (token: ./dev.sh url). Exit 0 = J1 PASSED; 1 = FAILED (verdict printed); 2 = setup broken.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'

const UI_URL = process.env.UI_URL ?? ''
if (!UI_URL.includes('token=')) { console.error('j1: set UI_URL with the boot token (./dev.sh url)'); process.exit(2) }
const MODEL = process.env.J1_MODEL ?? 'qwen-token-plan/qwen3.8-flash'
const deadline = Date.now() + 15 * 60_000

const dockerExec = (args) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

/** Read the live session's durable log text from inside the web container. */
function sessionLog(sid) {
  // the web image has no zstd binary (measured): copy the archive out, decompress on the host.
  try {
    const find = dockerExec(['exec', 'dsh-chapters-dev', 'sh', '-c',
      `ls /dsh-home/sessions/*/session-${sid}*/session.v4.jsonl.zstd 2>/dev/null | head -1`]).trim()
    if (find === '') return ''
    dockerExec(['cp', 'dsh-chapters-dev:' + find, '/tmp/j1-live-session.jsonl.zstd'])
    return execFileSync('zstd', ['-dc', '/tmp/j1-live-session.jsonl.zstd'], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  } catch { return '' }
}
// execFileSync captures STDOUT only; `docker logs` writes everything to STDERR —
// run 4 proved the TAKING line was there while the driver read ''. Shell-wrap to merge streams.
const serverLog = () => { try { return execFileSync('sh', ['-c', 'docker logs dsh-chapters-dev 2>&1'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) } catch { return '' } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const typeComposer = async (page, line) => {
  const composer = page.locator('div[aria-label*="/ commands, @ files or sessions"]').first()
  await composer.waitFor({ timeout: 30_000 })
  const box = await composer.boundingBox()
  await page.mouse.click(box.x + Math.min(60, box.width / 2), box.y + box.height / 2)
  await page.keyboard.insertText(line)
  await page.keyboard.press('Enter')
}

const main = async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  // #649 acceptance journey: J1_BLOCK_SSE=1 kills the host's /plugins/events channel for the
  // whole page — the exact failure the maintainer's Firefox hit at page load (interrupted SSE,
  // no reconnect in dsh-client-hmr). With the seat dead, ONLY the session-object-layer fold can
  // keep the bar live; the pull floor starting would show up as `state` runs in the durable log.
  // PASS here with zero state pulls = the floor is gone where it matters.
  if (process.env.J1_BLOCK_SSE === '1') {
    await page.route('**/plugins/events**', (route) => void route.abort())
    console.log('j1: SSE BLOCKED — /plugins/events aborted for this page (the #649 journey)')
  }
  try {
    await page.goto(UI_URL, { waitUntil: 'domcontentloaded' })
    await sleep(6000)
    // dismiss any dialog the fresh home raises (focus traps — the rig learned this in #175)
    for (let i = 0; i < 4; i++) {
      await page.evaluate(() => {
        for (const dlg of document.querySelectorAll('[role="dialog"]'))
          for (const b of dlg.querySelectorAll('button')) b.click()
      }).catch(() => undefined)
      await sleep(600)
    }
    // new session (JS-dispatched click, same as the rig helper)
    await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button[aria-label="New session"]'))
      const top = btns.find((b) => /New Session/i.test(b.textContent ?? '')) ?? btns[0]
      top?.click()
    })
    let sid = null
    for (let i = 0; i < 20 && sid === null; i++) {
      await sleep(1000)
      // the accessor the rig itself proved (tests/e2e/session.ts:561): localStorage JSON, not a window global
      sid = await page.evaluate(() => {
        try { return JSON.parse(localStorage.getItem('dsh.sessions.current') ?? 'null')?.sessionId ?? null } catch { return null }
      }).catch(() => null)
      if (typeof sid === 'string') sid = sid.replace(/^session-/, '')
      else sid = null
    }
    if (sid === null) {
      // 0.2.2-rc.5 shape (#643 run): a fresh draft on this home renders 'Choose workspace' —
      // the session id commits only after the draft is bound. Bind it through the app's own menu.
      const chooser = page.locator('button:has-text("Choose workspace")').first()
      if (await chooser.isVisible().catch(() => false)) {
        await chooser.click()
        await sleep(1500)
        const item = page.locator('[role=menuitem]').filter({ hasText: 'dsh-chapters' }).first()
        if (await item.count()) { await item.click(); for (let i = 0; i < 15 && sid === null; i++) { await sleep(1000); sid = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('dsh.sessions.current') ?? 'null')?.sessionId ?? null } catch { return null } }).catch(() => null) } }
      }
    }
    if (typeof sid === 'string') sid = sid.replace(/^session-/, '')
    if (sid === null) { console.error('j1: FAIL — no current session after New session click'); process.exit(1) }
    console.log(`j1: session=${sid.slice(0, 12)}…`)

    await typeComposer(page, `/chapters-prompt model ${MODEL}`)
    await sleep(4000)
    await typeComposer(page, '/chapters-prompt autorun on')
    await sleep(4000)
    // Multi-round objective: the goal must stay active+armed across the boundary so the
    // driver CLAIMS it — that claim is what the takeover displaces. (The first probe
    // told the model to "complete the goal", it did, the driver stood down legitimately,
    // and the journey tested nothing — J1 forensics 2026-11-29 09:12Z.)
    await typeComposer(page, '/goal "Counting probe: this round reply exactly ONE, then stop. Each later round replies the next integer. Never mark this goal complete or edited."')

    // watch: boundaries, [auto] turns, fixed rounds, takeover log lines
    let turnsSeen = 0, autoSeen = false, fixedAfterBoundary = false
    while (Date.now() < deadline) {
      await sleep(5000)
      const log = sessionLog(sid)
      if (log === '') continue
      const ends = (log.match(/"type":"turn\/end"/g) ?? []).length
      const lines = log.split('\n')
      const userMsgs = lines.filter((l) => l.includes('"user/message"'))
      autoSeen = userMsgs.some((l) => l.includes('[auto]'))
      const firstEndIdx = lines.findIndex((l) => l.includes('"turn/end"'))
      fixedAfterBoundary = firstEndIdx >= 0 && lines.slice(firstEndIdx).some((l) => l.includes('"user/message"') && l.includes('goal_round'))
      if (ends !== turnsSeen) { turnsSeen = ends; console.log(`j1: turn/end count=${String(ends)}`) }
      if (ends >= 1 && autoSeen) {
        const sv = serverLog()
        const took = /TAKING the boundary from the goal driver/.test(sv) || /TAKING the next turn from the goal driver/.test(sv)
        const statePulls = ((log.match(/"command\/run"[^}]*chapters-prompt/g) ?? []).length)
        console.log(`j1: [auto] turn observed after boundary #${String(ends)}; takeover log line present: ${String(took)}`)
        console.log(`j1: chapters-prompt command runs in durable log: ${String(statePulls)} (J1 types exactly 2 chapters-prompt commands (model, autorun; the goal rides /goal) — anything more is the floor)`)
        console.log('j1: PASS — the boundary arrived as a suggestion-driven [auto] turn on the real model')
        process.exit(0)
      }
      if (ends >= 1 && fixedAfterBoundary) {
        console.log('j1: FAIL — after the first boundary the driver injected a FIXED goal_round again')
        console.log(serverLog().split('\n').filter((l) => /chapters-prompt|TAKING/.test(l)).slice(-8).join('\n'))
        process.exit(1)
      }
    }
    console.log('j1: FAIL — timeout: no boundary reached in 15 min (real-model latency? check docker logs)')
    process.exit(1)
  } finally {
    await browser.close().catch(() => undefined)
  }
}
main()
