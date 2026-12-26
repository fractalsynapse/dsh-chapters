/**
 * Two projects, two boots (see boot.ts): the main suite (identity, forks,
 * knowledge loop, oversized-turn, fan-out) and the arrival-artifact suite,
 * which pins a low arrival floor on the engine row. Each project owns its
 * server; var/e2e-boot.json carries the current URL to openApp().
 * PLAYWRIGHT_BROWSERS_PATH must point at var/ms-playwright (workspace-cached
 * browsers); run via `npx playwright test -c tests/e2e/playwright.config.ts`.
 */
import { defineConfig } from '@playwright/test'
import { rigEnv } from './rig-pins.ts'

export default defineConfig({
  testDir: '.',
  timeout: 300_000,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'var/e2e-results.json' }]],
  use: { headless: true, viewport: { width: 1360, height: 900 } },
  globalSetup: './globalSetup.ts',
  // Cast once, at the array: the host's own `Project` type in the @playwright/test version this plane compiles
  // against has no `env` field, so every one of the thirteen entries used to raise its own TS2769 — eleven
  // counted errors that were never a real defect, only a type-skew artifact. One documented assertion at the
  // boundary replaces eleven errors (the e2e typecheck ratchet fell from 68 to 57 as a result, which is the
  // direction scripts/e2e-typecheck-ratchet.sh asks for). Per-entry casts or `any` would be the same lie
  // written thirteen times.
  projects: [
    // #56: the regime is AUTHORITY, not a runner flag. Pins lived in three places — this
    // config's comment claimed distill "mirrors npm run test:e2e exactly", and nothing
    // enforced it. Measured: `test:e2e` boots suite/rules/fork with NO threshold, while
    // distill recorded them at 0.75/0.9/0.75 — so replay ran a different realm than the
    // tape was distilled under, the surface diverged (stubs appearing where none were
    // recorded), and the proxy MISSed. Playwright merges project `env` into every worker,
    // so record, replay, coverage and a manual run now boot the SAME world.
    { name: 'suite', env: rigEnv('suite'), testIgnore: ['**/artifact-arrival.spec.ts', '**/oversized-turn.spec.ts', '**/composed-discussion.spec.ts', '**/preset-visibility-live.spec.ts', '**/enrich.spec.ts', '**/rules.spec.ts', '**/subagent-fanout.spec.ts', '**/explore.spec.ts', '**/fork-button.spec.ts', '**/cache-trajectory.spec.ts', '**/plans.spec.ts', '**/prompt-bar.spec.ts', '**/prompt-history.spec.ts', '**/prompt-off.spec.ts', '**/prompt-off-revival.spec.ts', '**/reload-after-restart.spec.ts',
      // #138: `prompt-goal-live.spec.ts` rides its OWN project (live provider, wall-clock bound). Left here it ran
      // inside the suite boot — `suite` is everything-not-ignored — and changed that session's human-message set,
      // which is what the title request at msg1 of the suite tape encodes. Measured: suite `4 passed` on staging's tree,
      // `MISS tape=suite entries=8 messages=2` with this file present and unignored.
      // #175: same reason as prompt-goal-live — the suite boot is everything-not-ignored, and this
      // live journey would change its human-message set (the suite tape encodes that set at msg1).
      '**/prompt-goal-live.spec.ts', '**/prompt-goal-restart-live.spec.ts', '**/model-activities-live.spec.ts'] },
    // fork-button rides its OWN boot (2026-09-25, the fanout lesson applied
    // again): knowledge's fork child becomes the workspace's restore target,
    // so a shared boot records/replays whoever ran first's shape — the fork
    // spec's draft landed INSIDE knowledge's child on replay (tape diff proof:
    // its request's msg0 was the child's TOC notice). One boot, one journey.
    { name: 'fork', env: rigEnv('fork'), testMatch: ['**/fork-button.spec.ts'] },
    // explore.spec is the selector-archaeology DEV fixture (its header says so):
    // one plain turn + an aria dump, zero acceptance assertions beyond what
    // fork-button proves on the same machinery. Its live turn grew unbounded
    // on the suite boot's arrival floor (the read stubs, qwen then explores the
    // artifact API past any cap) — so it runs ON DEMAND only, never in the CI
    // chain (2026-09-25): npx playwright test --project=explore-dev
    { name: 'explore-dev', testMatch: ['**/explore.spec.ts'], use: { baseURL: undefined } },
    // plans: the session-plan carriage journey (docs/plans-carriage.md), IN THE
    // CHAIN since 2026-10-10. Its tape was distilled from the scripted upstream
    // (tests/e2e/stub-model.ts) because the box's :8080 model server dropped the
    // stream mid-journey — read tests/fixtures/model-tape/plans/PROVENANCE.md for
    // what that does and does not prove, and how to re-record from the live model.
    // Own boot, own port, own tape, like every other project (one journey, one boot).
    // Its threshold is pinned to 0.99 (not the 0.9 stress regime) on purpose: this
    // journey must never be interrupted by pressure compaction. The hosted runner
    // measured its header a little differently and fired a plot-elicitation call the
    // tape had never seen — a MISS that was real, and entirely avoidable (0.1.10).
    { name: 'plans', env: rigEnv('plans'), testMatch: ['**/plans.spec.ts'] },
    // cache-trajectory measures PHYSICAL prefix caching — live mode only, never
    // in the replay chain (tapes record usage bytes; they cannot show a warm cache).
    { name: 'cache', testMatch: ['**/cache-trajectory.spec.ts'], timeout: 900_000 },
    // heavy: oversized compaction scenarios boot at threshold 0.5 (trigger
    // 16K of 32K) so the crossing arrives in the FIRST chunks — capture on
    // the live model stays in minutes, and replay of the tape is identical.
    { name: 'heavy', env: rigEnv('heavy'), testMatch: ['**/oversized-turn.spec.ts'] },
    // #420 compose: the C3 vehicle — discussion across real turn boundaries that crosses pressure
    // mid-read-turn, so relief finds STORED signatures and must COMPOSE (>=2 chapters aligned at a
    // topic seam, asserted from durable bytes; see composed-discussion.spec.ts). Chain member since
    // 2026-11-19: its tape replays model-free green — 1 passed, 48.3s, zero misses (#411 gate).
    { name: 'compose', env: rigEnv('compose'), testMatch: ['**/composed-discussion.spec.ts'] },
    // #372 preset-visibility: the door-button gate measured on BOTH sides in the browser.
    { name: 'preset-visibility-live', env: rigEnv('preset-visibility-live'), testMatch: ['**/preset-visibility-live.spec.ts'] },
    { name: 'arrival', env: rigEnv('arrival'), testMatch: ['**/artifact-arrival.spec.ts'] },
    // fanout: the two-subagent research journey gets its OWN boot and tape
    // (2026-09-23, lesson of the suite-context chains): its child sessions
    // make the deepest request arrays on this hardware, and sharing the suite
    // boot made its tape record the shape of whoever ran first. Same 0.75
    // stress pin as the suite; E2E_TAPE=fanout in the scripts chain.
    { name: 'fanout', env: rigEnv('fanout'), testMatch: ['**/subagent-fanout.spec.ts'] },
    // enrich: the P2 enrichment ladder end-to-end; boots with
    // enrichmentEnabled TRUE (its tape carries the ladder's model call).
    { name: 'enrich', env: rigEnv('enrich'), testMatch: ['**/enrich.spec.ts'] },
    // rules: the P3 lifecycle in the browser over a local-path pool.
    { name: 'rules', env: rigEnv('rules'), testMatch: ['**/rules.spec.ts'] },
    // The docked Suggested Next Step bar (#113). Its own boot, because the bar only exists when a defining
    // model is configured — sharing a boot would make other legs acquire a component nobody distilled for.
    // The docked Suggested Next Step bar (#113). Its own boot, because the bar only exists when a defining
    // model is configured — sharing a boot would make other legs acquire a component nobody distilled for.
    { name: 'prompt', env: rigEnv('prompt'), testMatch: ['**/prompt-bar.spec.ts'] },
    // Same journey, switch off: the bar must be absent. See tests/e2e/prompt-off.spec.ts.
    { name: 'prompt-off', env: rigEnv('prompt-off'), testMatch: ['**/prompt-off.spec.ts'] },
    // #276: the persisted-off revival leg, its own boot (see rig-pins for the measured reason) — the spec
    // manufactures #272's state (stale disk `off` over a ready row), reloads, and requires the revival pull.
    { name: 'prompt-revival', env: rigEnv('prompt-revival'), testMatch: ['**/prompt-off-revival.spec.ts'] },
    // #848: the multi-turn recent-history journey, recorded against the REAL provider (the prompt leg
    // is stub-pinned; this one is not). Own boot so its history shape cannot contaminate the prompt tape.
    { name: 'prompt-history', env: rigEnv('prompt-history'), testMatch: ['**/prompt-history.spec.ts'] },
    { name: 'reload', env: rigEnv('reload'), testMatch: ['**/reload-after-restart.spec.ts'] },
    // #138: LIVE-only goal journeys (see the pin comment). Deliberately absent from `scripts/chain-replay.sh`'s leg
    // list, so the model-free acceptance job does NOT cover these two claims — a live run does. Recorded, not hidden.
    { name: 'prompt-goal-live', env: rigEnv('prompt-goal-live'), testMatch: ['**/prompt-goal-live.spec.ts'] },
    // #852 J5: LIVE-only process-restart leg for the durable prompt-Off boundary. Own boot (it kills
    // its primary boot and starts a fresh host over the same home); absent from chain-replay.sh by design.
    { name: 'prompt-goal-restart-live', env: rigEnv('prompt-goal-restart-live'), testMatch: ['**/prompt-goal-restart-live.spec.ts'] },
    // #175: LIVE-only verification of the three model activities (enrichment, mining with its
    // warrant, /chapters-models → setter round trip). Absent from chain-replay.sh by design.
    { name: 'model-activities-live', env: rigEnv('model-activities-live'), testMatch: ['**/model-activities-live.spec.ts'], timeout: 1_200_000 },
  ] as unknown as Parameters<typeof defineConfig>[0]['projects'],
})
