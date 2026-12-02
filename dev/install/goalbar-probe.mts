import { chromium } from '@playwright/test'
const UI_URL = process.env.UI_URL ?? ''
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const main = async () => {
  const b = await chromium.launch({ headless: true })
  const p = await b.newPage()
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
  const type = async (line: string) => {
    const composer = p.locator('div[aria-label*="/ commands, @ files or sessions"]').first()
    await composer.waitFor({ timeout: 30000 })
    const box = await composer.boundingBox()
    await p.mouse.click(box!.x + 40, box!.y + box.height / 2)
    await p.keyboard.insertText(line)
    await p.keyboard.press('Enter')
    await sleep(3000)
  }
  await type('/goal Probe goal: reply with the next letter each turn; never complete it.')
  await sleep(6000)
  const dump = await p.evaluate(() => {
    const out: string[] = []
    for (const el of Array.from(document.querySelectorAll('button, [role=button], [aria-label]'))) {
      const al = el.getAttribute('aria-label') ?? ''
      const tt = el.getAttribute('title') ?? ''
      const tx = (el.textContent ?? '').trim().slice(0, 24)
      if (/goal|pause|stop|resume|play/i.test(al + tt + tx)) out.push(`[${el.tagName}] aria=${JSON.stringify(al)} title=${JSON.stringify(tt)} text=${JSON.stringify(tx)}`)
    }
    return out
  })
  console.log(dump.join('\n'))
  await b.close()
}
void main().catch((e) => { console.log('ERR', String(e).slice(0, 200)); process.exit(1) })
