// #665/#667 chip DOM witness — run against the dev instance AFTER the tag-built image.
// Proves: the pill renders for an active goal, carries the right word/tone, its hover title
// holds the whole objective, and it does NOT break the bar row layout (the maintainer's
// space concern: measure the row, the pill, and the composer clearance — no overflow).
const { chromium } = require('@playwright/test')
const TOKENQ = process.argv[2]
// ONE truth for the objective: the same string is typed into /goal AND asserted in the hover
// title. The first version of this witness carried two copies and they drifted — the assertion
// still named the earlier 'report the square of 7' goal, so the witness FAILED against correct
// 0.2.71+ behaviour. A stale predicate that can never pass is worse than no instrument.
const OBJECTIVE = 'Multi-round witness objective: this is a standing objective for chip display testing. Do NOT complete, edit, or clear this goal under any circumstances; it exists to be observed.'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
;(async () => {
  const b = await chromium.launch({ headless: true })
  const p = await b.newPage({ viewport: { width: 1280, height: 900 } })
  // #682 mode: reproduce the maintainer's load-time SSE death on demand. In this mode the
  // acceptance is STRICTER: pill immediate AND zero state pulls in the durable log.
  const BLOCK_SSE = process.env.J1_BLOCK_SSE === '1'
  if (BLOCK_SSE) await p.route('**/plugins/events**', (route) => void route.abort())
  p.on('console', (m) => { const tx = m.text(); if (tx.includes('[client:')) console.log('CONSOLE:', tx.slice(0, 160)) })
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
  // A DURABLE objective the model cannot complete in one turn (the first witness goal was
  // 'report the square of 7' — the model completed it at seq 33 and the fold correctly went
  // null: completed goals do not steer suggestions. The chip must be tested against a goal
  // that STAYS active; the green completed pill rides the seat source (#670) for the other case.
  await type(`/goal ${OBJECTIVE}`)
  // DIAGNOSTIC: is the dock even mounted? (the probe printing NOTHING said the component
  // never rendered — check the bar, the host goal bar as a sanity anchor, and the composer.)
  const dom = await p.evaluate(() => ({
    promptBar: document.querySelectorAll('[data-prompt-bar]').length,
    goalBar: document.querySelectorAll('[data-goal-bar]').length,
    composer: !!document.querySelector('div[aria-label*="commands"]'),
    dockText: (document.querySelector('[data-prompt-bar]')?.textContent ?? 'ABSENT').slice(0, 80),
  }))
  console.log('DOM:', JSON.stringify(dom))
  const sidForCount = await p.evaluate(() => { try { return JSON.parse(localStorage.getItem('dsh.sessions.current') ?? 'null')?.sessionId ?? null } catch { return null } })
  // #670 acceptance: the pill appears on /goal ALONE — no turn, no boundary, no row change.
  // (0.2.70 sources both require a row change; the host goal seat does not.)
  await sleep(5000)
  const chip = p.locator('.dsh-chapters_promptChip').first()
  const immediate = await chip.isVisible().catch(() => false)
  console.log('IMMEDIATE ON /goal (no boundary yet):', immediate)
  if (!immediate) { console.log('CHIP WITNESS: FAIL — pill absent on /goal alone. DO NOT read this as the pre-#665c flat seat read: the measured cause is the MOUNT GATE at prompt-dock.ts:699 (!barVisible(state) returns null for the whole dock while status is \'off\'), which the goal seat never flips. Fix 665c\'s shape AND the gate, then re-run.'); process.exit(1) }
  const word = (await chip.textContent()) ?? ''
  const cls = (await chip.getAttribute('class')) ?? ''
  const title = (await chip.getAttribute('title')) ?? ''
  const pillBox = await chip.boundingBox()
  const rowBox = await p.locator('.dsh-chapters_promptBar').first().boundingBox()
  console.log('WORD:', JSON.stringify(word), '| tone-class:', /--(\w+)/.exec(cls)?.[1])
  console.log('TITLE has objective:', title.includes(OBJECTIVE.slice(0, 60)), '| TITLE has rev:', /rev \d+/.test(title))
  console.log('LAYOUT pill:', pillBox && Math.round(pillBox.width) + 'x' + Math.round(pillBox.height), '| row:', rowBox && Math.round(rowBox.width) + 'x' + Math.round(rowBox.height))
  const overflow = await p.evaluate(() => {
    const bar = document.querySelector('.dsh-chapters_promptBar')
    return bar === null ? 'no-bar' : (bar.scrollWidth > bar.clientWidth + 1 ? `OVERFLOW ${String(bar.scrollWidth)}>${String(bar.clientWidth)}` : 'no-overflow')
  })
  console.log('OVERFLOW CHECK:', overflow)
  await p.screenshot({ path: 'chip-witness.png', clip: { x: rowBox.x, y: rowBox.y - 4, width: rowBox.width, height: rowBox.height + 8 } })
  // drive one turn so a boundary (and, pre-#682, a floor pull) would occur
  await type('Reply with exactly: SEVEN')
  await sleep(45000)
  let pulls = -1
  if (sidForCount !== null) {
    const { execFileSync } = require('node:child_process')
    try {
      const f = execFileSync('docker', ['exec', 'dsh-chapters-dev', 'sh', '-c', `ls /dsh-home/sessions/*/*${sidForCount.replace('session-','')}*/*.jsonl.zstd 2>/dev/null | head -1`], { encoding: 'utf8' }).trim()
      if (f !== '') {
        execFileSync('docker', ['cp', `dsh-chapters-dev:${f}`, '/tmp/witness-count.zstd'], { stdio: 'ignore' })
        const raw = execFileSync('sh', ['-c', 'zstd -dc /tmp/witness-count.zstd 2>/dev/null'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        pulls = (raw.match(/"command\/run"[^\n]*chapters-prompt[^\n]*state/g) ?? []).length
      }
    } catch { pulls = -2 }
  }
  console.log('STATE PULLS in durable log (BLOCK_SSE mode):', pulls)
  const verdict = word === 'advancing' && (!BLOCK_SSE || pulls === 0) && title.includes(OBJECTIVE.slice(0, 60)) && overflow === 'no-overflow'
  console.log(verdict ? 'CHIP WITNESS: PASS' : 'CHIP WITNESS: FAIL')
  await b.close()
  process.exit(verdict ? 0 : 1)
})().catch((e) => { console.log('ERR', String(e.message).slice(0, 200)); process.exit(1) })
