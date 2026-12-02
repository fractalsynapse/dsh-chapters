import { chromium } from '@playwright/test'
const UI_URL = process.env.UI_URL ?? ''
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const main = async () => {
  const b = await chromium.launch({ headless: true })
  const p = await b.newPage()
  await p.addInitScript(() => { (globalThis as { DSH700_DEBUG?: string }).DSH700_DEBUG = '1' })
  p.on('console', (m) => { if (String(m.text()).includes('chipdbg')) console.log('PAGE:', m.text().slice(0, 1400)) })
  await p.goto(UI_URL, { waitUntil: 'domcontentloaded' })
  await sleep(6000)
  await p.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button[aria-label="New session"]'))
    const top = btns.find((x) => /New Session/i.test(x.textContent ?? '')) ?? btns[0]
    top?.click()
  })
  let sid = ''
  for (let i = 0; i < 25 && sid === ''; i++) {
    await sleep(1000)
    sid = (await p.evaluate(() => { try { return JSON.parse(localStorage.getItem('dsh.sessions.current') ?? 'null')?.sessionId ?? '' } catch { return '' } }).catch(() => '')) as string
  }
  console.log('sid', sid.slice(0, 20))
  const type = async (line: string) => {
    const composer = p.locator('div[aria-label*="/ commands, @ files or sessions"]').first()
    await composer.waitFor({ timeout: 30000 })
    const box = await composer.boundingBox()
    await p.mouse.click(box!.x + 40, box!.y + box.height / 2)
    await p.keyboard.insertText(line)
    await p.keyboard.press('Enter')
    await sleep(3000)
  }
  await type('/chapters-prompt model qwen-token-plan/qwen3.8-flash')
  await type('One-word replies only, no tools no files. Reply with exactly: ONE')
  await type('/chapters-prompt autorun on')
  await sleep(30000)
  await type('/goal Journey goal: each round run sleep 25 in bash once, then answer the next letter of the alphabet; never complete this goal. Never touch any other file or command.')
  for (let i = 0; i < 30; i++) {
    await sleep(6000)
    const chip = String((await p.locator('.dsh-chapters_promptChip').first().textContent().catch(() => '')) ?? '').trim()
    if (i % 5 === 0 || chip === 'goal-driven') console.log(`t+${String(Math.round((i + 1) * 6))}s chip:`, JSON.stringify(chip))
    if (chip === 'goal-driven') break
  }
  await b.close()
  process.exit(0)
}
void main().catch((e) => { console.log('ERR', String(e).slice(0, 160)); process.exit(1) })
