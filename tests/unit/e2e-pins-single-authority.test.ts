/**
 * The rig's regime has ONE table (#56).
 *
 * Measured failure it closes: `npm run test:e2e` (and therefore replay) booted `suite`, `rules` and
 * `fork` with NO threshold while distill had recorded them at 0.75 / 0.9 / 0.75 — three copies of
 * the pins (distill's tables, the chain script's inline env, boot defaults) and a config comment
 * claiming they "mirror exactly". A replay that boots a different realm than the tape was
 * distilled under does not fail as a wrong answer; it fails as MISSes that look like prompt drift
 * (observed: replay requests carrying `[dsh:artifact …]` stubs the recorded tapes contain none of).
 *
 * The second, subtler half: Playwright project `env` reaches WORKERS, and the object handed to
 * `globalSetup` has an unfiltered `projects` list whose entries carry no `env`. So "just put it in
 * the config" was not enough — the boot still used defaults. Both consumers now read
 * `tests/e2e/rig-pins.ts`, and the rows below fail if either drifts back.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { RIG_PINS, rigEnv, projectFromArgv, applyRigEnv } from '../../tests/e2e/rig-pins.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

const EXPECTED: Record<string, Record<string, string>> = {
  suite: { E2E_PORT: '41731', E2E_THRESHOLD: '0.45' },  // #178: 0.75 sat on the machine-identity cliff (CI msg-5 miss, local door flake); 0.45 puts relief firmly inside the journey. noElicitedPlot dropped — this host issues plot turns anyway (measured: 3 captured through the suppression), and #130's hang was suppression COMBINED with a low ratio.
  // heavy: trigger 0.5 → 0.9 (#56, 2026-10-27) so its compaction boundary lands at the same message index under
  // record and replay; `maxRetries: 3` because its post-compaction turn needs the host to re-issue a refused
  // request. Both are declared here as an INDEPENDENT restatement of the table — that is this block's purpose:
  // a one-sided edit to `rig-pins.ts` fails, so a regime change has to be argued for twice.
  heavy: { E2E_PORT: '41733', E2E_THRESHOLD: '0.45', E2E_FLOOR: '1000000', E2E_MAX_RETRIES: '3' },
  arrival: { E2E_PORT: '41732', E2E_THRESHOLD: '0.9', E2E_FLOOR: '500' },
  enrich: { E2E_PORT: '41734', E2E_THRESHOLD: '0.9', E2E_ENRICH: '1' },
  fanout: { E2E_PORT: '41736', E2E_THRESHOLD: '0.45' },
  rules: { E2E_PORT: '41735', E2E_THRESHOLD: '0.9' },
  fork: { E2E_PORT: '41737', E2E_THRESHOLD: '0.75' },
  plans: { E2E_PORT: '41738', E2E_THRESHOLD: '0.99', E2E_NO_AUX_MODEL: '1' },
  // #276: the persisted-off revival leg, own boot. Declared independently of rig-pins.ts on purpose —
  // that duplication IS the gate: an edit to one table without this restatement fails.
  'prompt-revival': { E2E_PORT: '41743', E2E_THRESHOLD: '0.9', E2E_PROMPT: '1', E2E_NO_AUX_MODEL: '1' },
  // #848: the provider-backed multi-turn history leg, own boot/tape; the bar is ON like `prompt`.
  'prompt-history': { E2E_TAPE: 'prompt-history', E2E_PORT: '41747', E2E_THRESHOLD: '0.9', E2E_PROMPT: '1', E2E_NO_AUX_MODEL: '1' },
  // #319: the restart-cold-load gate. Same regime shape as prompt-revival (cheap, inert prompt plane).
  'reload': { E2E_TAPE: 'reload', E2E_PORT: '41744', E2E_THRESHOLD: '0.9', E2E_NO_AUX_MODEL: '1' },
  // #113: the docked Suggested Next Step bar needs its own leg, and the ghost's port map is the
  // convention it returns to (distill-tapes.sh: prompt=41739). The switch is `prompt: true`, which
  // derives E2E_PROMPT — the defining-model row — and NO other leg gets one.
  prompt: { E2E_TAPE: 'prompt', E2E_PORT: '41739', E2E_THRESHOLD: '0.9', E2E_PROMPT: '1' },
  // The OFF half: same table entry, no `E2E_PROMPT` key at all. The row below asserts the maps agree, so a
  // stray switch here would fail the derivation comparison rather than silently turning a leg on.
  'prompt-off': { E2E_TAPE: 'prompt-off', E2E_PORT: '41740', E2E_THRESHOLD: '0.9' },
  // #138: the live goal journeys ride their OWN project and regime — bar on, aux machinery pinned off, its own port and tape dir.
  // Deliberately absent from `scripts/chain-replay.sh`: an armed goal's round count is machine latency, so this project is
  // verified against the live provider under a wall clock, never against a tape (`prompt-goal-live.spec.ts`).
  'prompt-goal-live': { E2E_TAPE: 'prompt-goal-live', E2E_PORT: '41741', E2E_THRESHOLD: '0.9', E2E_PROMPT: '1', E2E_NO_AUX_MODEL: '1' },
  // #852 J5: the process-restart prompt-Off leg. Own boot and port; live-only like prompt-goal-live,
  // absent from chain-replay.sh by design.
  'prompt-goal-restart-live': { E2E_TAPE: 'prompt-goal-restart-live', E2E_PORT: '41748', E2E_THRESHOLD: '0.9', E2E_PROMPT: '1', E2E_NO_AUX_MODEL: '1' },
  // #175: the three model activities verified against the REAL provider — enrichment ON (mining rides the
  // annotation call), own port and tape label, absent from chain-replay.sh by design, and the spec refuses
  // to run under E2E_MODEL=replay. Its tape directory is gitignored: a live leg's recordings are a
  // byproduct of riding the record proxy, never corpus.
  'model-activities-live': { E2E_TAPE: 'model-activities-live', E2E_PORT: '41742', E2E_THRESHOLD: '0.9', E2E_ENRICH: '1', E2E_NO_AUX_MODEL: '1' },
  // #420: the compose leg's regime, derived from the table exactly like heavy's — forced crossing at
  // 0.6 of the pinned 32K AFTER two stored turn boundaries; floor off, retries on (heavy's reasons).
  'compose': { E2E_PORT: '41745', E2E_THRESHOLD: '0.7', E2E_FLOOR: '1000000', E2E_MAX_RETRIES: '3' },
  'preset-visibility-live': { E2E_PORT: '41746', E2E_THRESHOLD: '0.9', E2E_NO_AUX_MODEL: '1' },
}

test('the table carries each project regime, and rigEnv derives it without copying', () => {
  assert.deepEqual(Object.keys(RIG_PINS).sort(), Object.keys(EXPECTED).sort(),
    'the eight tape projects and nothing else (dev projects are not pinned here) — `prompt` left with the composer ghost (#113, maintainer decision) and this table is what makes that removal complete: a leg in the table with no spec would be a silent lie')
  for (const [proj, pins] of Object.entries(EXPECTED)) {
    const env = rigEnv(proj)
    assert.equal(env.E2E_TAPE, proj, `${proj}: the tape dir is part of the regime, not a runner flag`)
    for (const [k, v] of Object.entries(pins)) assert.equal(env[k], v, `${proj}: ${k}`)
  }
  assert.deepEqual(rigEnv('explore-dev'), {}, 'an unknown project derives NOTHING rather than inventing defaults')
})

test('every project gets a unique rig port', () => {
  const owner = new Map<string, string>()
  for (const proj of Object.keys(RIG_PINS)) {
    const port = rigEnv(proj).E2E_PORT
    assert.ok(port !== undefined && port !== '', `${proj}: no E2E_PORT derived`)
    const prior = owner.get(port)
    assert.equal(prior, undefined, `${proj} and ${prior ?? ''} both pin rig port ${port}`)
    owner.set(port, proj)
  }
})

test('the boot selects the project from argv and applies the table (the half the config cannot do)', () => {
  assert.equal(projectFromArgv(['x', '--project=heavy']), 'heavy')
  assert.equal(projectFromArgv(['x', '--project', 'arrival']), 'arrival')
  assert.equal(projectFromArgv(['x']), null, 'no selection is not a guess')
  const saved = { ...process.env }
  try {
    for (const k of ['E2E_TAPE', 'E2E_PORT', 'E2E_THRESHOLD', 'E2E_FLOOR']) delete process.env[k]
    process.env.E2E_THRESHOLD = '0.1'
    const pin = applyRigEnv('heavy')
    // heavy's trigger moved 0.5 → 0.9 (#56): at 0.5 the compaction boundary sat one assistant/tool round apart
    // between record and replay on byte-identical surfaces, so the capture could not be matched. Read from the
    // EXPECTED block instead of a fresh literal — this file already restates the table once, deliberately, and a
    // third copy of the number was a fourth place for it to drift.
    assert.equal(pin?.threshold, EXPECTED.heavy?.E2E_THRESHOLD, 'the table knows heavy')
    assert.equal(process.env.E2E_THRESHOLD, '0.1',
      'an explicit command-line pin must win — re-tuning one leg cannot require editing the table')
    assert.equal(process.env.E2E_PORT, '41733', 'and everything unset still comes from the table')
    assert.equal(applyRigEnv('nonsense'), null, 'an unknown project leaves the environment alone')
  } finally {
    for (const k of ['E2E_TAPE', 'E2E_PORT', 'E2E_THRESHOLD', 'E2E_FLOOR']) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]
    }
  }
})

test('the config and the setup both read the table — neither holds a literal copy', () => {
  const cfg = fs.readFileSync(path.join(ROOT, 'tests', 'e2e', 'playwright.config.ts'), 'utf8')
  assert.match(cfg, /import \{ rigEnv \} from '.\/rig-pins\.ts'/, 'the config must derive its per-project env')
  for (const proj of Object.keys(EXPECTED)) {
    assert.match(cfg, new RegExp(`env: rigEnv\\('${proj}'\\)`), `${proj}: env must come from the table`)
  }
  assert.doesNotMatch(cfg, /env: \{ 'E2E_TAPE'/, 'a literal env block is a second copy waiting to drift')
  const gs = fs.readFileSync(path.join(ROOT, 'tests', 'e2e', 'globalSetup.ts'), 'utf8')
  // the claim is that BOTH halves happen, not the spelling — insisting on one line is how a
  // shape row becomes a typo generator
  assert.match(gs, /projectFromArgv\(/, 'the boot must resolve the selected project from argv')
  assert.match(gs, /applyRigEnv\(/, 'and must apply the table before booting')
  // the "explicit wins" guard lives in the table module now — it is ONE rule, not per-callsite,
  // so the row reads it where it is implemented (and the behavioral row above exercises it)
  const pins = fs.readFileSync(path.join(ROOT, 'tests', 'e2e', 'rig-pins.ts'), 'utf8')
  assert.match(pins, /if \(process\.env\[key\] === undefined\)/, 'explicit env still wins, in the one place that sets it')
})

test('the runners carry no second copy of the pins', () => {
  const d = fs.readFileSync(path.join(ROOT, 'scripts', 'distill-tapes.sh'), 'utf8')
  assert.doesNotMatch(d, /E2E_THRESHOLD=|E2E_PORT="\$\{PORTS/, 'distill must not pass a threshold or port')
  assert.match(d, /env E2E_MODEL=record \$\{leg_extra:-\}/,
    'the stub upstream must still reach plans/prompt — dropping it here would silently record them against the hosted endpoint')
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
  for (const script of ['test:e2e', 'test:e2e:replay', 'coverage:e2e']) {
    assert.doesNotMatch(pkg.scripts[script] ?? '', /E2E_THRESHOLD=|E2E_FLOOR=|E2E_PORT=|E2E_ENRICH=|E2E_NO_AUX_MODEL=/,
      `${script}: inline pins are the drift this closes`)
  }
})

/**
 * The ratchet (#83): the browser plane can't be gated on a cleanup that has never happened on its
 * own, so it is gated on not getting WORSE. This exists because a `ReferenceError: rotated is not
 * defined` in `tests/e2e/session.ts` — a real bug that cost a nine-leg re-record — was invisible to
 * every gate: `tsconfig.json` excludes the directory, Playwright transpiles without checking.
 */
test('the e2e typecheck ratchet exists, is wired, and only ratchets down', () => {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'e2e', 'typecheck-baseline.json'), 'utf8')) as { errors: number }
  assert.equal(typeof base.errors, 'number', 'the baseline is a number, not a TODO')
  assert.ok(base.errors >= 0)
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'e2e-typecheck-ratchet.sh'), 'utf8')
  assert.match(script, /if \[ "\$OUT" -le "\$BASE" \]; then/, 'growth fails; equal passes')
  assert.match(script, /a ratchet only counts if someone tightens it/, 'and shrink is prompted, not silently accepted')
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
  assert.match(ci, /e2e-typecheck-ratchet\.sh/, 'the ratchet runs in CI, next to the other typechecks')
})

/**
 * A gate may be weakened by decision, never by accident (#92). The row asserts the SHAPE of the
 * decision: exactly one job is advisory, it names the issue that authorized it, and the plane that
 * actually proves the code (typecheck/build/unit/integration, the drift gates) stays blocking. Without
 * this, `continue-on-error: true` would be a silent permanent condition — the same drift that let a
 * skipped journey look like a pass in the first place.
 */
test('the acceptance gate is BLOCKING — no ci.yml job may be advisory (#92 restored by its own condition, #178)', () => {
  // #92 made acceptance advisory on 2026-10-24 ("ship first, prove second") UNTIL its evidence landed, and the
  // previous row pinned that interim shape. The evidence landed (nine legs green on CI run after run, the corpus
  // prompt-anchored, corpus:check blocking), and #178 then measured what the interim was costing: a poisoned suite
  // corpus FAILED acceptance, the run-level conclusion still read `success`, and a merge to staging proceeded on
  // that reading. This row now pins the restored state. Re-advisoring a job is not forbidden — it just requires
  // editing THIS row with a new issue citation, and that friction is the design (#92's own lesson: a weakened
  // gate is written down where it can be found, never buried in a YAML diff).
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
  const advisory = ci.split('\n').filter((l) => /continue-on-error:\s*true/.test(l))
  assert.equal(advisory.length, 0, `no job may be advisory without amending this row and citing the issue that authorizes it; found ${String(advisory.length)}: ${JSON.stringify(advisory)}`)
  // #528 corrected the label to the truth (chain-replay orders THIRTEEN legs since #848 added prompt-history; 'ten'/'nine' were stale
  // counts of its own). The name is matched looser now — the gate's POINT is that the job EXISTS and
  // stays blocking, not its wording; the leg count is pinned by 'the e2e chain covers every leg'.
  assert.match(ci, /name: acceptance — tape-replay legs/, 'the acceptance job must EXIST to be blocking — deleting it is not restoring the gate')
  assert.match(ci, /issues\/92/, 'the restoration comment cites the decision it completes')
})

const advisiveTrim = (lines) => lines.map((l) => l.trim().slice(0, 40))

test('applyRigEnv derives the SAME map as rigEnv — one table, one reader', () => {
  // The bug this row exists for: `rigEnv` (Playwright's project env) and `applyRigEnv` (the ambient
  // process, used by globalSetup) were two hand-written enumerations of the same pin table. Adding the
  // bar's `prompt: true` updated one and missed the other, so the boot never set `promptModel`, the dock
  // row never rendered, and an unverified PRODUCT feature was actually an unverified RIG wire. A pin key
  // must reach both paths or neither — which is what comparing the two maps here enforces.
  const saved = { ...process.env }
  try {
    for (const proj of Object.keys(RIG_PINS)) {
      for (const k of Object.keys(rigEnv(proj))) delete process.env[k]
      applyRigEnv(proj)
      const derived = rigEnv(proj)
      for (const [k, v] of Object.entries(derived)) {
        assert.equal(process.env[k], v, `${proj}: applyRigEnv must set ${k} exactly as rigEnv derives it`)
      }
    }
  } finally {
    for (const k of Object.keys(RIG_PINS).flatMap((proj) => Object.keys(rigEnv(proj)))) delete process.env[k]
    Object.assign(process.env, saved)
  }
})

/**
 * Every tape-backed leg must be in the chain, or CI silently stops covering it.
 *
 * This is how #113 nearly shipped unverified: the bar's legs passed by hand, and `npm run test:e2e` still
 * named eight projects — neither `prompt` nor `prompt-off` was in it, so "CI green" would have meant nothing
 * about the feature CI was supposed to protect. The tape directories are the ground truth of what exists.
 */
test('the e2e chain covers every leg that has a tape', () => {
  const chain = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts['test:e2e'] as string
  const taped = fs.readdirSync(path.join(ROOT, 'tests', 'fixtures', 'model-tape'))
    .filter((d) => fs.statSync(path.join(ROOT, 'tests', 'fixtures', 'model-tape', d)).isDirectory())
    .filter((d) => fs.readdirSync(path.join(ROOT, 'tests', 'fixtures', 'model-tape', d)).some((f) => f.endsWith('.json')))
  // `default` is the explore-dev leg, which deliberately has no pin (no regime of its own to assert).
  // The two LIVE legs are excluded because their tape directories are byproducts of riding the record
  // proxy against the real provider (#175, gitignored) — a live leg is never a chain leg, and a local
  // run of one must not trip this gate on the developer's machine.
  // #420/#421: `compose` NAMED itself out of this class on 2026-11-19 — the fixed-composer record
  // replayed model-free green (1 passed, 48.3s, zero MISSes), so the tape is tracked corpus and the
  // leg is a chain member. The byproduct rule (#175) still covers the two live-only legs.
  const excluded = ['default', 'prompt-goal-live', 'prompt-goal-restart-live', 'model-activities-live', 'preset-visibility-live']
  // Whole tokens, not substrings: `--project=prompt-off` CONTAINS `--project=prompt`, so `includes` would
  // report the bar's own leg as covered by its negative twin. Caught by mutation-testing the gate below.
  const named = new Set(chain.split(/\s+/).filter((t) => t.startsWith('--project=')).map((t) => t.slice('--project='.length)))
  const missing = taped.filter((d) => !excluded.includes(d) && !named.has(d))
  assert.deepEqual(missing, [], `legs with tapes but absent from the chain: ${missing.join(', ') || 'none'}`)
})
