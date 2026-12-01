#!/usr/bin/env node
// #661 arrival discriminator: run the leg's own prompt against the DEV container (rc.5 host,
// live model) and report which durable rows appear. Product drift vs spec drift, measured.
import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'

const UI_URL = process.env.UI_URL ?? ''
const deadline = Date.now() + 8 * 60_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dockerExec = (args) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

const main = async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  await page.goto(UI_URL, { waitUntil: 'domcontentloaded' })
  await sleep(6000)
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button[aria-label="New session"]'))
    const top = btns.find((b) => /New Session/i.test(b.textContent ?? '')) ?? btns[0]
    top?.click()
  })
  let sid = null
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
  if (sid === null) { console.log('NO SESSION'); process.exit(2) }
  console.log('sid:', sid)
  const composer = page.locator('div[aria-label*="/ commands, @ files or sessions"]').first()
  await composer.waitFor({ timeout: 30_000 })
  const box = await composer.boundingBox()
  const prompt = 'var/e2e-book.md is a large reference document. Step 1: fetch it ONCE with the read tool at offset 1, limit 2000 — which is the maximum range this host accepts, so the call SUCCEEDS and its whole body arrives at once (one call; whatever comes back is handled by the system). Step 2: answer with AT MOST TWO chapters_artifact calls and nothing else — first action toc for the chapter count, then action search with query "buried here" for the token. No further tool calls of any kind, and do not read the file again. Final answer: one short line "<count> chapters; <token>".'
  await page.mouse.click(box.x + 40, box.y + box.height / 2)
  await page.keyboard.insertText(prompt)
  await page.keyboard.press('Enter')
  // wait for the answer line or timeout
  let done = false
  while (Date.now() < deadline && !done) {
    await sleep(8000)
    const txt = await page.locator('body').innerText().catch(() => '')
    done = /chapters;\s*\S/.test(txt) || txt.includes('chapters;')
  }
  console.log('journey done:', done)
  // read the durable log through the mount
  const short = sid.replace(/^session-/, '')
  const f = dockerExec(['exec', 'dsh-chapters-dev', 'sh', '-c', `ls /dsh-home/sessions/*/*${short}*/session.v4.jsonl.zstd 2>/dev/null | head -1`]).trim()
  console.log('log file:', f)
  if (!f) { console.log('LOG NOT FOUND — sid/dirs:', dockerExec(['exec', 'dsh-chapters-dev', 'sh', '-c', 'ls /dsh-home/sessions/--workspace-- | tail -3']).trim()) ; process.exit(2) }
  dockerExec(['cp', `dsh-chapters-dev:${f}`, '/tmp/arrival-repro.jsonl.zstd'])
  const log = execFileSync('zstd', ['-dc', '/tmp/arrival-repro.jsonl.zstd'], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  const lines = log.split('\n').filter(Boolean)
  const types = {}
  let seqs = 0
  for (const l of lines) { try { const e = JSON.parse(l); types[e.type] = (types[e.type] ?? 0) + 1; if (typeof e.seq === 'number') seqs++ } catch {} }
  console.log('lines:', lines.length, 'numeric-seq:', seqs)
  console.log('prune rows:', (types['compaction/prune'] ?? 0), '| tool/result:', types['tool/result'] ?? 0)
  console.log('stub marker in tool/result:', /dsh:artifact/.test(log) ? 'YES' : 'NO', '| arrival by-marker:', log.includes('dsh-chapters-arrival') ? 'YES' : 'NO')
  await browser.close()
  process.exit(0)
}
void main()
