/**
 * #276 — the persisted-off revival leg: the delivery-layer pin #272 never had.
 *
 * Why this leg exists: every Playwright boot starts with EMPTY localStorage, so the bug #272
 * fixed — a disk-restored `off` cache vetoing the bar forever, while the durable row held a
 * ready offer — has no browser-side existence anywhere else in the corpus. The unit rows pin
 * the decision; only this leg can pin the DELIVERY: seed the maintainer's exact state
 * (a stale `off` mirror for a session whose row is ready), reload, and require the bar back.
 *
 * #658 rewrote the MECHANISM of the claim, not the claim: there is no revival pull anymore.
 * The stale cache is overruled by push hydration (projection seat, snapshot fold, list-row
 * fold — the list store answers at boot even with a dead SSE channel, #682/#683). The honest
 * failure shapes this leg now distinguishes: a blank row (hydration lost to the veto) and
 * the degraded error face (no channel at all) are BOTH failures; neither is papered over by
 * a timer pulling the `state` verb, because that mechanism is deleted.
 *
 * The old `__dshPromptReply` seam (the dock's write of the last wire answer) is gone with the
 * pull it witnessed — the offer text itself is the witness now: a dead cached render never
 * yields a visible offer (#304's logic, unchanged).
 */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { newSessionWithTurn, openApp } from './session.ts'
import { DOCK_BAR, waitForOffer } from './prompt-bar-offer.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

/** What the page ACTUALLY holds when the New-session plumbing would have worked — the bar leg's own
 * discipline (#135): a locator string is not a diagnosis. Written by a guarded pre-flight below. */
async function dumpPage(page: import('@playwright/test').Page, why: string): Promise<void> {
  try {
    const d = await page.evaluate(() => ({
      title: document.title,
      bodyChars: document.body.innerText.length,
      buttons: Array.from(document.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '').filter(Boolean).slice(0, 30),
      errors: Array.from(document.querySelectorAll('[role="alert"], .error')).map((el) => (el.textContent ?? '').slice(0, 120)).slice(0, 4),
      hash: location.hash.slice(0, 80),
    }))
    fs.writeFileSync(path.join(ROOT, 'var', 'e2e-revival-dom.json'), JSON.stringify({ why, ...d }, null, 1))
  } catch { /* the dump must never outrank the test it explains */ }
}

test.describe('a persisted off surviving a reload revives (#276)', () => {
  test('push hydration overrides the stale cached off — no pull exists to revive the bar (#658)', async ({ page }) => {
    test.setTimeout(600_000)
    await page.on('pageerror', (e) => { fs.appendFileSync(path.join(ROOT, 'var', 'e2e-revival-console.log'), `pageerror: ${String(e.message).slice(0, 200)}\n`); })
    // Same plumbing the bar legs use: a live session carried to a READY offer.
    let sessionId: string
    try {
      await openApp(page) // the helper clicks; it does not navigate — every bar spec opens first (the blank-page
      // witness that cost this investigation: bodyChars 0 was about:blank, not a dead boot)
      sessionId = await newSessionWithTurn(page, 'Reply with exactly: OK')
    } catch (error) {
      await dumpPage(page, `newSessionWithTurn failed: ${String((error as Error)?.message ?? error).slice(0, 120)}`)
      throw error
    }
    const bar = page.locator(DOCK_BAR)
    await waitForOffer(bar, page)

    // Manufacture the maintainer's state: a stale `off` mirror for THIS session, written after
    // the last hydration — via addInitScript so it is in place BEFORE any app JS on the next
    // navigation, exactly how #272's persisted entry survived every reload.
    await page.addInitScript((id: string) => {
      try {
        window.localStorage.setItem(`dsh.chapters.promptState.${id}`, JSON.stringify({
          ev: { t: 'polled', status: 'off', text: '', turnSeq: null, error: '' },
          autorun: 'disarmed',
          at: Date.now() - 3_600_000,
        }))
      } catch { /* a storage still mounted: the visible-offer assertion below is the witness */ }
    }, sessionId)
    await page.reload({ waitUntil: 'domcontentloaded' })

    // Revival, #658 shape: the bar returns because a PUSH CHANNEL overrode the stale cache.
    // The degraded face is a NAMED failure here, not a pass: this rig host has the push
    // transport (0.2.2-rc.5), so a degraded row after reload means the channels died — and a
    // permanently-off row means the veto won. Both are this leg's bug class.
    const revived = page.locator(DOCK_BAR)
    // #462 band: the CLAIM is correctness (the veto lost), never latency — the load band, not a stopwatch.
    await expect(revived, 'the bar revives despite the stale cached off').toBeVisible({ timeout: 45_000 })
    await expect.poll(() => revived.getAttribute('data-prompt-degraded'),
      { timeout: 10_000, message: 'the degraded error face after reload — the push channels did not hydrate; #658 says NAME this, never hide it under a wait' }).toBe(null)
    // The offer text is the revival witness: a cached `off` render never yields a visible
    // offer, so waitForOffer passing means a pushed row replaced the veto (#304's logic).
    await waitForOffer(revived, page)
  })
})
