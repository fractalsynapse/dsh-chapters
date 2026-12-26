/**
 * Shared offer predicates for the Suggested Next Step bar legs (#135, #138).
 *
 * Two specs read this bar now — the tape-backed leg (`prompt-bar.spec.ts`) and the live goal legs
 * (`prompt-goal-live.spec.ts`) — so "what counts as a real suggestion" lives here once (AGENTS: one predicate per
 * semantic decision; #59 is what happens when a second copy drifts). `offerText` reads the offer
 * element itself. `waitForOffer` tests the row's *state*: an enabled Run plus prompt text that is not
 * one of the idle/analyzing/failure placeholders. Before #850 it keyed on the static
 * `Recommended Next Step` label; that label is gone (the prompt is the state), so the offer's own
 * text and the runnable action carry the predicate.
 */
import { expect, type Locator, type Page } from '@playwright/test'

export const DOCK_BAR = 'div.dsh-chapters_promptDock[data-prompt-bar="true"]'

/** The offer's own text — the suggestion a user could act on, not the row's chrome. */
export async function offerText(bar: Locator): Promise<string> {
  return (await bar.locator('.dsh-chapters_promptText').first().innerText()).trim()
}

/** Wait until the row carries a real recommendation — `idle`/`analyzing` are honest states, not offers. */
export async function waitForOffer(bar: Locator, page: Page): Promise<void> {
  await expect.poll(async () => {
    if (!(await bar.isVisible().catch(() => false))) return 'waiting'
    const line = (await offerText(bar)).replace(/\s+/g, ' ').trim()
    if (line === '' || /No suggestion yet|Analyzing the session|Cannot recommend/.test(line)) return 'waiting'
    const run = bar.locator('button[aria-label="Run the suggested next step"]')
    const enabled = (await run.count().catch(() => 0)) > 0 && await run.first().isEnabled().catch(() => false)
    return enabled ? 'offer' : 'waiting'
  }, { timeout: 200_000, intervals: [3_000] } // the claim: an offer, not a placeholder line
  ).toBe('offer')
  void page
}
