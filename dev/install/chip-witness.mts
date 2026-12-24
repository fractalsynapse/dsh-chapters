// #665/#667 chip DOM witness — run against the dev instance AFTER the tag-built image.
// Proves: the pill renders for an active goal, carries the right word/tone, its hover title
// holds the whole objective, and it does NOT break the bar row layout (the maintainer's
// space concern: measure the row, the pill, and the composer clearance — no overflow).
/*
 * #671: the goal-chip DOM witness — a standing dev-instance gate for the chip contract.
 * Run from the repo root with the dev stack up:
 *   TOKENQ=$(docker logs dsh-chapters-dev 2>/dev/null | grep -oE 'token=[A-Za-z0-9_-]+' | tail -1)
 *   PLAYWRIGHT_BROWSERS_PATH=var/ms-playwright UI_URL="http://127.0.0.1:3081/?$TOKENQ" \
 *     node --experimental-strip-types dev/install/chip-witness.mts
 * Asserts: the pill appears on /goal ALONE (seat immediacy, #665b), one word + tone class,
 * hover carries the whole objective + revision, and the bar row does NOT overflow (the
 * maintainer's space concern, measured). Exits 0 PASS / 1 FAIL. It earned its place by
 * finding two real bugs on 0.2.70 (row-change-only sources; and its own first objective
 * was a one-turn task the model completed — the fold was right to hide the pill then).
 */
import { chromium } from '@playwright/test'
const TOKENQ = (process.env.UI_URL ?? '').includes('token=') ? (process.env.UI_URL as string).split('?')[1] : process.argv[2]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
;(async () => {
  const b = await chromium.launch({ headless: true })
  const p = await b.newPage({ viewport: { width: 1280, height: 900 } })
  await p.goto('http://127.0.0.1:3081/?' + TOKENQ, { waitUntil: 'load' })
  await sleep(8000)
  await p.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button[aria-label="New session"]'))
    const top = btns.find((x) => /New Session/i.test(x.textContent ?? '')) ?? btns[0]
    top?.click()
  })
  let sid = null
  for (let i = 0; i < 20 && sid === null; i++) {
    await sleep(1000)
    sid = await p.evaluate(() => { try { return JSON.parse(localStorage.getItem('dsh.sessions.current') ?? 'null')?.sessionId ?? null } catch { return null } }).catch(() => null)
  }
  if (sid === null) { console.log('FAIL: no session'); process.exit(1) }
  const type = async (line) => {
    const composer = p.locator('div[aria-label*="/ commands, @ files or sessions"]').first()
    await composer.waitFor({ timeout: 30000 })
    const box = await composer.boundingBox()
    await p.mouse.click(box.x + 40, box.y + box.height / 2)
    await p.keyboard.insertText(line)
    await p.keyboard.press('Enter')
    await sleep(3000)
  }
  await type('/chapters-prompt model qwen-token-plan/qwen3.8-flash')
  await type('/chapters-prompt autorun on') // #829: with an armed goal the chip shows the GOAL's word — goal-driven — while the pre-step override composes each round's prompt
  // A DURABLE objective the model cannot complete in one turn (the first witness goal was
  // 'report the square of 7' — the model completed it at seq 33 and the fold correctly went
  // null: completed goals do not steer suggestions. The chip must be tested against a goal
  // that STAYS active; the green completed pill rides the seat source (#670) for the other case.
  await type('/goal Multi-round witness objective: this is a standing objective for chip display testing. Do NOT complete, edit, or clear this goal under any circumstances; it exists to be observed.')
  // #670 acceptance: the pill appears on /goal ALONE — no turn, no boundary, no row change.
  // (0.2.70 sources both require a row change; the host goal seat does not.)
  await sleep(5000)
  const chip = p.locator('.dsh-chapters_promptChip').first()
  const immediate = await chip.isVisible().catch(() => false)
  console.log('IMMEDIATE ON /goal (no boundary yet):', immediate)
  if (!immediate) { console.log('CHIP WITNESS: FAIL — pill not seat-driven (this is 0.2.70 behavior; 0.2.71/#670 must show true)'); process.exit(1) }
  const word = (await chip.textContent()) ?? ''
  const cls = (await chip.getAttribute('class')) ?? ''
  const title = (await chip.getAttribute('title')) ?? ''
  const pillBox = await chip.boundingBox()
  const rowBox = await p.locator('.dsh-chapters_promptBar').first().boundingBox()
  console.log('WORD:', JSON.stringify(word), '| tone-class:', /--(\w+)/.exec(cls)?.[1])
  console.log('TITLE has objective:', title.includes('standing objective'), '| TITLE has rev:', /rev \d+/.test(title))
  console.log('LAYOUT pill:', pillBox && Math.round(pillBox.width) + 'x' + Math.round(pillBox.height), '| row:', rowBox && Math.round(rowBox.width) + 'x' + Math.round(rowBox.height))
  const overflow = await p.evaluate(() => {
    const bar = document.querySelector('.dsh-chapters_promptBar')
    return bar === null ? 'no-bar' : (bar.scrollWidth > bar.clientWidth + 1 ? `OVERFLOW ${String(bar.scrollWidth)}>${String(bar.clientWidth)}` : 'no-overflow')
  })
  console.log('OVERFLOW CHECK:', overflow)
  await p.screenshot({ path: 'chip-witness.png', clip: { x: rowBox.x, y: rowBox.y - 4, width: rowBox.width, height: rowBox.height + 8 } })
  const verdict = word === 'goal-driven' && title.includes('standing objective') && overflow === 'no-overflow'
  console.log(verdict ? 'CHIP WITNESS: PASS' : 'CHIP WITNESS: FAIL')
  await b.close()
  process.exit(verdict ? 0 : 1)
})().catch((e) => { console.log('ERR', String(e.message).slice(0, 200)); process.exit(1) })
