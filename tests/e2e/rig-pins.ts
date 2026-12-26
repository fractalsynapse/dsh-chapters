/**
 * THE rig's regime, in one table.
 *
 * Why a module and not `tests/e2e/playwright.config.ts` per-project `env`: Playwright applies project `env`
 * to WORKERS, and the object handed to `globalSetup` exposes neither the filtered selection with
 * its env (measured: `config.projects` is the unfiltered 11, `env` absent on the entries,
 * `filteredProjects[0].env` undefined) — so a boot that read the config's pins silently used
 * defaults while the specs saw pins. Record and replay then booted DIFFERENT realms: tonight that
 * surfaced as replay MISSes whose requests carried arrival stubs the tapes never recorded.
 *
 * Both consumers read this table: the config builds each project's `env` from it, and
 * `globalSetup` looks up the selected project (from `fullConfig.argv`) and applies it to
 * `process.env` before booting. An explicit command-line value still wins, so a leg can be
 * re-tuned without editing the table.
 */
/**
 * The model id the rig pins, in ONE source (#406): the profile's provider row, the bar route's
 * fixture spec, and the tape-WRITING identity proof all read this constant. An endpoint that
 * silently aliases it (vLLM answers an unknown name with whatever is loaded) must fail the proof —
 * the measured incident: qwen3.8-flash-next requested, qwen3-4b-instruct answered, think traces
 * contaminated fifteen tape entries before two prompt-bar assertions caught it.
 */
export const RIG_MODEL_ID = 'qwen3.8-flash-next'

export interface RigPin {
  port: number
  threshold: string
  floor?: string
  enrich?: boolean
  noAuxModel?: boolean
  /** #130 experiment: suppress ONLY the plot-elicitation aux call, leaving pressure relief live. */
  noElicitedPlot?: boolean
  /** The provider's `maxRetries` for this leg. Absent means the rig's deterministic 0. Set only where a leg's
   * own assertions depend on the host re-issuing a refused request — and as a NUMBER, never by deleting the
   * `retryPolicy` block, which the host requires present (measured: deleting it broke boot readiness, #56). */
  maxRetries?: number
  /** The Suggested Next Step bar exists ONLY where a defining model is configured. This
   * leg's boot turns that switch on; every other leg leaves it off, so `OFF` is the default realm and
   * no unrelated leg can acquire a bar and start asserting on pixels nobody asked for (#113). */
  prompt?: boolean
}

export const RIG_PINS: Record<string, RigPin> = {
  // Threshold 0.5, not 0.75 (#129): this leg's journey DEPENDS on a checkpoint existing — its capture's first
  // main request already carries one — and at 0.75 the crossing was decided by a few hundred bytes of
  // machine-specific header (workspace path length, `clientTimeZone: UTC` vs a named zone, the GUI port in the
  // injected URL). That is a coin flip: the same corpus compacted on one host and not the other, and the FIRST main
  // request then had different shapes ([system,user] vs [system,checkpoint,assistant,tool]), which is what every
  // `divergeAt=msg2` miss on this leg reduces to. A margin wide enough to fire on both machines is the
  // determinism; pinning `noAuxModel` instead would delete the behavior the leg exists to measure.
  // #130 matrix cell: relief must stay live (the leg's fork door comes from a real continuation) while the
  // plot aux turn is suppressed, because that turn is what CI issues and this host does not. 0.5 + suppression
  // hangs the boot; 0.75 is the ratio the committed corpus was captured at.
  // #178, measured 2026-10-30: at 0.75 the compaction crossing sits on a few-hundred-byte cliff of
  // machine identity (workspace path length, TZ spelling) — my re-record caught a checkpoint the CI
  // runner's byte budget never produced, and the leg MISSed at msg5 with a stored checkpoint message
  // where the runner had its plain first turn. 0.45 puts relief FIRMLY inside the journey on either
  // machine (the heavy/fanout reasoning). The #130-era note "0.5 + suppression hangs the boot" is
  // about suppression COMBINED with a low ratio; `noElicitedPlot` is dropped because tonight's record
  // proved this host issues the plot turns anyway (three plot-note calls captured) — the suppression
  // was stale, and with it gone the plot aux calls are ordinary taped requests (their embedded
  // injection residue is folded symmetrically since #178).
  suite: { port: 41731, threshold: '0.45' },
  // heavy's post-compaction turn needs the host to re-issue a refused request: with retries suppressed it
  // dies at step 4 (`STILL-HERE` never answers), with them it passes in ~53s. Declared as a pin, not a global.
  // #132: same margin reasoning as `fanout`. At 0.9 the relief crossing lands where a few hundred bytes of
  // machine-specific header choose the turn, and this leg's whole subject is what happens AFTER relief — so an
  // early, unambiguous crossing (0.45 of the pinned window) is both more deterministic and a stronger test of the
  // post-relief behavior. Deferral stays enabled (unlike `noAuxModel`), so nothing under test is deleted.
  heavy: { port: 41733, threshold: '0.45', floor: '1000000', maxRetries: 3 },
  arrival: { port: 41732, threshold: '0.9', floor: '500' },
  enrich: { port: 41734, threshold: '0.9', enrich: true , noAuxModel: true },
  // #132 experiment: relief on BOTH sides of the margin. At 0.75 of the pinned 32K window the crossing sits at
  // ~24K tokens, where a few hundred bytes of machine-specific header decide the turn it happens on — which is
  // what shifts a child's first message between a plain prompt and a checkpoint notice. 0.45 (14.4K) should put the
  // relief firmly inside the journey on either machine. Deferral is NOT turned off here, so unlike `noAuxModel`
  // this cannot delete the behavior the leg tests.
  fanout: { port: 41736, threshold: '0.45' },
  rules: { port: 41735, threshold: '0.9' , noAuxModel: true },
  fork: { port: 41737, threshold: '0.75' , noAuxModel: true },
  plans: { port: 41738, threshold: '0.99', noAuxModel: true },
  // The bar's own leg: its own port (one journey, one boot) and a 32K-friendly threshold like
  // its neighbours. Nothing about it is special beyond `prompt: true`.
  prompt: { port: 41739, threshold: '0.9', prompt: true , noAuxModel: true },
  // The OFF half of the same switch, on its own port. Without it the negative assertion could only ever skip
  // (it lived in the project that turns the feature ON), which is a test that cannot fail — the exact shape of
  // vacuous green this repo keeps being bitten by (#113, and #54 before it).
  'prompt-off': { port: 41740, threshold: '0.9', noAuxModel: true },
  // #276: the persisted-off revival leg, its own boot (one journey, one boot — AGENTS rig rule).
  // The trail here is recorded because it was walked wrong first: two failing records were blamed on
  // session pressure on the shared prompt boot, and BOTH causes were elsewhere — a machine-wide
  // ENOSPC on inotify instances (real: 128 max; CHOKIDAR_USEPOLLING=1 clears it for local records) and,
  // for this spec alone, a missing openApp() call: the helper clicks New session, it does not navigate,
  // and a blank page looks identical to a dead boot from the outside. The controlled swap experiment
  // (same spec on the healthy boot, bar tests 1-4 green) settled it in one run.
  'prompt-revival': { port: 41743, threshold: '0.9', prompt: true, noAuxModel: true },
  // #848: the provider-backed multi-turn history journey — own boot/port/tape, the bar ON like
  // `prompt`, aux off. Its recorded suggestion is a REAL provider response (record through
  // scripts/distill-tapes.sh prompt-history, which is NOT stub-pinned), so the corpus encodes the
  // unarchived turn being in the director's recent-history block. Chain member (replay, no LLM).
  'prompt-history': { port: 41747, threshold: '0.9', prompt: true, noAuxModel: true },
  // #319: the red-first restart-cold-load gate. Deliberately NOT prompt:true — E2E_PROMPT is the
  // defining-model row the prompt legs alone carry (the pin's own convention); reload's future tape
  // must be an ordinary journey like fork/plans. noAuxModel keeps it cheap, as the other light legs.
  'reload': { port: 41744, threshold: '0.9', noAuxModel: true },
  // #138: goal-bearing journeys run LIVE only, never against the tape. A goal round is itself a turn and every turn
  // ends, so an armed goal's request count tracks machine latency; bounding it (budget 1) instead ENDS the goal
  // (`round-limit` → blocked → the strip renders nothing), so there is no observable armed moment. The claims are
  // real and stay tested — on the real provider, under a wall-clock bound — they are simply not tape-verifiable.
  'prompt-goal-live': { port: 41741, threshold: '0.9', prompt: true, noAuxModel: true },
  // #852 J5: the prompt-Off boundary across a process restart. Own boot and port, live-only — the
  // test kills its primary boot and boots a fresh host over the same home, so it cannot share the
  // goal leg's boot. Deliberately absent from chain-replay.sh and the model-free acceptance chain.
  'prompt-goal-restart-live': { port: 41748, threshold: '0.9', prompt: true, noAuxModel: true },
  // #175: the three model activities (enrichment, mining, models→setter) verified against the REAL
  // provider — a tape replays canned completions, and the mining claim needs a real one. Enrichment
  // ON (mining rides the annotation call), own port like every journey. NOT in chain-replay.sh's list;
  // the model-free acceptance job does not cover it, and the spec refuses to run under E2E_MODEL=replay.
  'model-activities-live': { port: 41742, threshold: '0.9', enrich: true, noAuxModel: true },
  // #420 (C3's vehicle): the COMPOSED-CHECKPOINT journey — two small topic turns (signatures store at
  // turn/end), then heavy's forced-read crossing (trigger 0.6 of the pinned 32K: header ~13.3K + the
  // short turns stay under 19.2K, the first landed ~10K page cannot). floor OFF and maxRetries 3 ride
  // heavy's measured reasons verbatim: arrival stubbing would shrink the very chunks that force the
  // crossing, and post-relief reissue needs retries. The intent is promotion to a chain leg once the
  // recorded tape replays model-free with the durable assertions (#411 gate) — docs/development.md.
  // #420 geometry, twice-corrected by LIVE records (2026-11-19): 0.6 (19.2K) let relief fire
  // MID-topic-2 — the host relieves the moment it can, and the eager first pass shadowed topic-1's
  // head before topic-2's signature was ever stored, so no span held TWO whole signatures (measured:
  // passes=2, regions=[12,5], still one chapter each — correctly!). Composition needs a COLD store at
  // crossing time: 0.7 (22.4K trigger) + 20-line topic reads (~1.2K each) cannot cross before t3's
  // first 600-line changelog page lands (~10K on top of ~15.7K). The journey's first recorded shape
  // also shows the fix working — #421 clipped-participation is what the next pass needs, this pin is
  // what makes a pass DESERVE it.
  // #372: the door-button preset gate, measured in the browser on BOTH sides (chapters renders the
  // rows, standard renders none, headers carry the fact). Live-class like prompt-goal-live: the
  // hero seat's roster RPC and one reply per session are machine behavior, no tape can match —
  // it skips LOUDLY under replay and its recording dir is a gitignored byproduct.
  'preset-visibility-live': { port: 41746, threshold: '0.9', noAuxModel: true },
  'compose': { port: 41745, threshold: '0.7', floor: '1000000', maxRetries: 3 },
}

/** The env Playwright hands the project's workers — derived, never hand-copied. */
export function rigEnv(project: string): Record<string, string> {
  const p = RIG_PINS[project]
  if (p === undefined) return {}
  const env: Record<string, string> = { E2E_TAPE: project, E2E_PORT: String(p.port), E2E_THRESHOLD: p.threshold }
  if (p.floor !== undefined) env.E2E_FLOOR = p.floor
  if (p.prompt === true) env.E2E_PROMPT = '1'
  if (p.enrich === true) env.E2E_ENRICH = '1'
  if (p.noAuxModel === true) env.E2E_NO_AUX_MODEL = '1'
  if (p.noElicitedPlot === true) env.E2E_NO_PLOT = '1'
  if (p.maxRetries !== undefined) env.E2E_MAX_RETRIES = String(p.maxRetries)
  return env
}

/** Which project did this invocation ask for? `--project=x` or `--project x`, last wins. */
export function projectFromArgv(argv: readonly string[] | undefined): string | null {
  let name: string | null = null
  for (let i = 0; i < (argv?.length ?? 0); i += 1) {
    const a = argv![i]
    const eq = a.startsWith('--project=') ? a.slice('--project='.length) : null
    if (eq !== null && eq !== '') name = eq
    else if (a === '--project' && i + 1 < argv!.length) name = argv![i + 1]
  }
  return name
}

/**
 * Apply the table to `process.env` for a boot. Explicit env wins — that is how one leg gets
 * re-tuned from the command line — and an unknown project name leaves the environment alone so a
 * dev invocation (`--project=explore-dev`) keeps its existing behavior instead of being silently
 * re-pinned.
 */
export function applyRigEnv(project: string | null): RigPin | null {
  if (project === null) return null
  const p = RIG_PINS[project]
  if (p === undefined) return null
  // ONE derivation, not two lists. This function used to hand-enumerate E2E_TAPE/E2E_PORT/E2E_THRESHOLD/
  // E2E_FLOOR/E2E_ENRICH/E2E_NO_AUX_MODEL while `rigEnv` derived the same set for Playwright's project env —
  // so when the bar's leg added `prompt: true` I updated one and missed the other, the boot never set
  // `promptModel`, the dock row never rendered, and a rig wiring bug wore the exact costume of an unverified
  // product feature. Deriving from `rigEnv` makes a new pin key impossible to half-wire.
  const derived = rigEnv(project)
  for (const [key, value] of Object.entries(derived)) {
    if (process.env[key] === undefined) process.env[key] = value
  }
  return p
}
