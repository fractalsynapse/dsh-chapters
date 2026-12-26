import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { applyHarnessRoute, describeRoute, endpointFromProviderModule, harnessProviderPatch, resolveKey, routeFromProfile } from './harness-provider.ts'
import { startModelProxy, type ProxyHandle } from './model-proxy.ts'
import { applyRigPresetPin, dropInstructionRow, ensurePresetRegistryPin, realmPinsOf } from './rig-preset-pin.ts'
import { RIG_MODEL_ID } from './rig-pins.ts'
import { reapOrphanBoots } from './boot-reap.ts'
import { bootFailureMessage } from './boot-failure.ts'
import { servedModelVerdict, stubEndpointVerdict, modelsListIds, upstreamProbeUrl } from '../support/model-parity.ts'

/**
 * The provenance reader lives in `scripts/corpus-anchor.mjs` so CI and the rig ask the SAME
 * question the same way (two parsers drift). Loaded lazily and typed loosely: it is plain JS
 * outside the tsconfig project, and a provenance check must never be the reason a boot
 * fails to compile.
 */
async function importedCorpusAnchor(): Promise<{ anchored?: boolean, reason?: string, tracking?: string } | null> {
  try {
    const mod = await import('../../scripts/corpus-anchor.mjs') as unknown as { corpusAnchor?: () => { anchored: boolean, reason: string, tracking: string | null } }
    return typeof mod.corpusAnchor === 'function' ? mod.corpusAnchor() : null
  } catch { return null }
}

/**
 * Shared e2e boot harness. One server per playwright PROJECT (the main suite
 * and the arrival-artifact suite pin different engine rows — the arrival floor
 * must not change the compaction-crossing scenarios' regime), against one
 * throwaway home rebuilt every boot. The home is copied from .dshdev-local
 * minus all mutable state (sessions, the chapters domain, stored tokens) —
 * the ONLY file kept from storages/ is workspace.json, because workspace
 * ATTACHMENT is setup state: a pristine home shows 'No sessions yet' and
 * never mints a draft session (measured). The plugin is link-installed, so
 * every boot runs the CURRENT build in lib/.
 */
export const ROOT = path.resolve(import.meta.dirname, '..', '..')

/** The `@deepseek-ai/dsh` version the e2e closure pins (dev/dsh-host-lock/package.json). */
export function pinnedHostVersion(): string {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'dev', 'dsh-host-lock', 'package.json'), 'utf8')) as
      { dependencies?: Record<string, string> }
    return lock.dependencies?.['@deepseek-ai/dsh'] ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Does the pinned host compose presets from declaration rows (>= 0.2.0)?
 *  A version TEST, not a capability probe, because this runs before any host is booted —
 *  the product code probes the service's shape instead (src/index.ts § Preset delivery).
 *  Minor-version arithmetic is deliberately absent: 0.2.x is the floor, and a prerelease
 *  of it (0.2.0-rc.1) is in range. */
export function hostSupportsPresetRows(): boolean {
  const match = /^(\d+)\.(\d+)/.exec(pinnedHostVersion())
  if (match === null) return false
  return Number(match[1]) > 0 || (Number(match[1]) === 0 && Number(match[2]) >= 2)
}

/** Does the pinned host carry `global.defaultWorkspaceId` in its workspace registry
 *  (measured shape at 0.2.2-rc.5)? The rc.5 web host RE-RESOLVES `<Documents>/deepseek-harness/
 *  default-workspace` when the seeded registry names no default — which silently moved every
 *  session's workspace off the checkout, breaking every workspace-relative journey byte.
 *  Same TEST-not-probe rationale as hostSupportsPresetRows: this runs before any boot. */
export function hostCarriesDefaultWorkspaceId(): boolean {
  // Measured floor: the registry key `global.defaultWorkspaceId` exists at 0.2.2-rc.5 (read from
  // the installed rc.5 boot record: storages/workspace.json). At 0.2.0-rc.2 the seed WITHOUT it
  // bound fine, so the re-seed stays a >= 0.2.2 behavior, version-tested not probed (the boot
  // has no host to ask yet).
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(pinnedHostVersion())
  if (match === null) return false
  const major = Number(match[1]); const minor = Number(match[2]); const patch = Number(match[3])
  return major > 0 || (major === 0 && (minor > 2 || (minor === 2 && patch >= 2)))
}

/** port-keyed home: two boots running at once (even accidentally) can never
 * wipe or corrupt each other's state — a same-home collision was measured
 * destroying an in-flight capture (2026-09-19). */
// E2E_HOME_ROOT: the ancestor-chain experiment (#89). Node resolves `@deepseek-ai/*` bundles by
// walking UP from the profile directory, so a home under this repo reaches the repo's node_modules
// and then the developer's HOME/node_modules — which on this machine is a LINKED DEV BUILD. That is
// why the same pinned host composes a 7,276-character header here and a 2,783-character one on a
// runner that has no such ancestor: the version string matched, the content did not.
export const e2eHomeRoot = (): string =>
  process.env.E2E_HOME_ROOT ?? path.join(os.tmpdir(), 'dsh-e2e')

export const e2eHome = (port: number): string => path.join(e2eHomeRoot(), `e2e-home-${port}`)

/**
 * The rig's OWN plugin config row, written into the profile patch per boot (#61 item 8).
 *
 * Measured cost of not having it: **29 of 47 rows in the developer's live registry are e2e-shaped, and
 * 42 test trees sit in this repo's production `.dsh-chapters/`** — invisible to the live app yet read by
 * `buildLocalCorpus`, and read as DAMAGE by #60's auditor (441 `test-litter` findings). An audit whose
 * residue is mostly someone else's test data teaches the operator to distrust the real findings.
 *
 * Pure and exported so a deterministic row can pin it: whether the host honours this row can only be
 * observed by booting a browser, but WHERE the rig writes it — and that an existing row is replaced
 * rather than duplicated, which would leave the last row winning by accident — is testable here and now.
 */
export const rigStoreRoot = (port: number): string => path.join(e2eHome(port), 'chapters')

/** #85: the pool mirror is per-boot as well — a notice built from rules in the developer's
 *  own repo is not a claim about the world the tape recorded. */
export const rigMirrorRoot = (port: number): string => path.join(e2eHome(port), 'knowledge')

/**
 * Which `dsh` does a boot get? The pinned hermetic install when it is present, PATH only as a
 * fallback — and the fallback is reported, never assumed (#89). Exported and dependency-injected so
 * a row can prove the ORDER with no host installed at all: a rig that silently boots a linked dev
 * build distills a corpus that cannot replay anywhere else.
 */
export function resolveHostBinary(
  rootDir: string,
  exists: (p: string) => boolean = (p) => fs.existsSync(p),
  env: NodeJS.ProcessEnv = process.env,
): { binary: string, pinned: boolean } {
  // E2E_HOST_DIR points at a pinned install OUTSIDE the repository. It wins when present because Node resolves
  // that binary's bare specifiers by walking ITS ancestors, and from inside the repo the walk climbs to
  // `/home/<dev>/node_modules` — a developer's linked harness build that a CI runner does not have. Different
  // mounted bundles mean a different composed system header (7,276 chars in the working copy against 2,783 in a
  // clean clone, measured 2026-10-27), and the header is message 0: the key every tape matches on. Same fault
  // #89 closed for binary identity; this is the resolution half it never covered.
  const external = env.E2E_HOST_DIR
  const externalBin = external === undefined || external === '' ? null : path.join(external, 'node_modules', '.bin', 'dsh')
  if (externalBin !== null && exists(externalBin)) return { binary: externalBin, pinned: true }
  const pinned = path.join(rootDir, 'dev', 'dsh-host-lock', 'node_modules', '.bin', 'dsh')
  if (exists(pinned)) return { binary: pinned, pinned: true }
  return { binary: 'dsh', pinned: false }
}

export function applyRigPluginPatch(existing: string, opts: { storeRoot: string; promptModel?: string | undefined }): string {
  // The `name:` field is NOT decoration: an id-only row leaves replacement-vs-append
  // to the host's merge order, and the coin flip decides whether artifactStoreRoot is
  // the per-boot absolute home or the bundle's relative default — with the enrich spec
  // polling the home, tails losing the flip read as 'archive vanished' (the #617 flake,
  // 2026-11-29 forensics: fork command/done said success while the home stayed empty).
  const row = `- id: '@fractalsynapse/dsh-chapters'
  name: '@fractalsynapse/dsh-chapters'
  config:
    # per-boot absolute store root (#61): the acceptance chain must never write
    # into the project's real .dsh-chapters/ tree. The host merges a patch row by id.
    artifactStoreRoot: ${opts.storeRoot}
${opts.promptModel !== undefined ? `    # #71: the ghost journey boots WITH a defining model —
    # setting one IS the enable (site §28). Absent otherwise: the feature must not exist.
    promptModel: ${opts.promptModel}
` : ''}`
  // Drop OUR previous row, indentation and all, so reruns replace rather than duplicate — a second
  // row for the same id would leave "which one wins" up to the host's merge order. Line-scanned
  // rather than regex-matched across newlines: the readable version of this rule is the one that
  // does not span four lines of a character class.
  const out: string[] = []
  let skipping = false
  for (const line of existing.split('\n')) {
    if (/^- id: '@fractalsynapse\/dsh-chapters'/.test(line)) { skipping = true; continue }
    if (skipping && !/^\s/.test(line) && line !== '') skipping = false
    if (!skipping) out.push(line)
  }
  return row + out.join('\n')
}


export interface Pins {
  thresholdRatio: string
  /**
   * Turn the engine's MODEL-INVOLVING machinery off for this boot. A journey whose
   * tape depends on whether pressure compaction happens to fire is a journey that
   * passes on one machine and misses on another (measured: the 0.1.9/0.1.10 plans
   * runs on hosted CI issued a plot-elicitation request no local tape had ever seen).
   * `noAuxModel: true` disables automatic compaction AND plot elicitation, so the
   * request sequence the tape carries is the whole story regardless of how large a
   * runner's header happens to be.
   */
  noAuxModel?: boolean
  enrichment?: boolean
  toolResultArtifactTokens?: string
  /** #71: boot WITH the prompt ghost enabled — the rig writes the defining
   *  model into the plugin's config row. Absent ⇒ the row is absent ⇒ the
   *  feature does not exist on that boot (which is itself the OFF-state test). */
  promptModel?: string
}

export interface BootHandle {
  url: string
  port: number
  stop: () => Promise<void>
}

/**
 * The environment a rig boot may see: everything the leg needs, and NONE of the ambient harness identity.
 *
 * `DSH_PROFILE_DIR` is the one that cost a day. It is exported into every session of the harness a developer
 * is working inside, and it names that developer's LIVE profile — the plugins they happen to have mounted.
 * Overriding `DSH_HOME` alone left the boot composing the developer's plugin set, so the system header (message
 * 0 of every request, and thus the key every tape matches on) was 7,276 characters locally against 2,783 on a
 * runner with no such variable. Local chains went green while CI failed, and four regime hypotheses were
 * examined before this one was. #89 fixed exactly this class for the host BINARY; the profile was the twin it
 * never closed.
 */
export function rigChildEnv(base: NodeJS.ProcessEnv, opts: { home: string; port: number; extra?: NodeJS.ProcessEnv }): NodeJS.ProcessEnv {
  const AMBIENT_SESSION_KEYS = ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID', 'DSH_WEB_URL', 'DSH_SHELL']
  const env: NodeJS.ProcessEnv = { ...base }
  for (const key of AMBIENT_SESSION_KEYS) delete env[key]
  env.DSH_HOME = opts.home
  // Port-keyed like everything else about a boot: one shared file made a red chain ambiguous — the tail
  // belonged to whichever project wrote last.
  env.DSH_CHAPTERS_ENGINE_ERRORS = path.join(ROOT, 'var', `e2e-engine-errors-${String(opts.port)}.log`)
  if (base.E2E_COVERAGE === '1') env.NODE_V8_COVERAGE = path.join(ROOT, 'var', 'e2e-cov', String(opts.port))
  return { ...env, ...(opts.extra ?? {}) }
}

/**
 * Which entries of the untracked developer home may enter a rig boot (#89 LAYER FOUR, pinned here so the rules
 * are testable instead of commented).
 *
 * The throwaway home is authoritative for nothing except the TRACKED seeds written by `seedRigHomeFromUntrackedDevCopy`
 * below, so almost everything from `.dshdev-local` is refused: `settings.yaml` and `profiles/web/cordis.patch.yml`
 * are replaced by their tracked seeds, the whole `profiles/` tree (18 MB of whatever node_modules the last dev run
 * installed — and WHICH plugins a profile mounts decides WHICH instruction paragraphs the host composes, measured
 * as 2,783 header chars on a runner against 7,276 here), and the `sessions/` plus `storages/<domain>` state of the
 * developer's own work.
 */
export function shouldCopyIntoRigHome(rel: string): boolean {
  if (rel === 'settings.yaml') return false
  if (rel === path.join('profiles', 'web', 'cordis.patch.yml')) return false
  if (rel.startsWith('profiles')) return false
  if (rel === '') return true
  if (rel === 'storages') return true
  if (rel === path.join('storages', 'workspace.json')) return true
  if (rel.startsWith('sessions')) return false
  if (rel.startsWith('storages' + path.sep)) return false
  if (rel.startsWith('dsh-c')) return false // the plugin's own storage domain, never the developer's
  return true
}

/**
 * Copy what is allowed from the untracked dev home, and treat its ABSENCE as normal.
 *
 * A fresh clone (CI's runner, or any developer's first checkout) has no `.dshdev-local` — it is gitignored — and
 * the boot used to throw there, which meant the rig could only ever be run by a machine that had previously run
 * the dev profile. That is the same fault this file keeps correcting: a test bed that works only where it was
 * first built. The tracked seeds are written regardless, so an absent dev home yields a complete, if emptier, boot.
 */
export function seedRigHomeFromUntrackedDevCopy(root: string, home: string): { copied: boolean, reason: string } {
  const src = path.join(root, '.dshdev-local')
  if (!fs.existsSync(src)) return { copied: false, reason: 'no untracked dev home in this checkout; tracked seeds are authoritative' }
  fs.cpSync(src, home, { recursive: true, filter: (p) => shouldCopyIntoRigHome(path.relative(src, p)) })
  return { copied: true, reason: 'filtered copy of the untracked dev home' }
}

/**
 * Make the preset's tool rows resolvable from the PINNED install inside a booted home, on every machine.
 *
 * Proven by measurement, not theory: a session assembled in a CI-shaped tree registers 7 tools and composes a
 * 2,880-char header; on a development host it registers 34 and composes 7,396. The only difference is
 * resolution — our preset prunes child rows it cannot resolve, and locally those rows resolved out of
 * `~/node_modules`, which no runner has. Message 0 is the tape key, so that asymmetry makes any corpus
 * recorded on a developer machine unreplayable in CI: the root cause of this branch's longest chase.
 *
 * The fix is rig-side and it is determinism rather than convenience: linking the pin's packages into the
 * booted home's plugin tree makes the NEAREST resolution root the pinned bundle on both machines, so the
 * recording environment is a property of the version we pin, not of whose laptop runs it. Nothing about the
 * shipped package's dependency surface changes, and rows the pin genuinely lacks are returned as `missing`
 * rather than dropped in silence — a silent prune is precisely what produced the short header.
 */
export function linkPinnedToolPackages(
  homeDir: string,
  rootDir: string,
): { names: string[], missing: string[], linked: string[], skipped: string[] } {
  const names: string[] = []
  const missing: string[] = []
  const linked: string[] = []
  const skipped: string[] = []
  try {
    const patchText = fs.readFileSync(path.join(homeDir, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    for (const m of patchText.matchAll(/^\s*name:\s*'(@deepseek-ai\/[^']+)'\s*$/gm)) {
      const full = m[1] ?? ''
      const short = full.replace('@deepseek-ai/', '')
      if (short === '' || names.includes(short)) continue
      names.push(short)
      const src = path.join(rootDir, 'dev', 'dsh-host-lock', 'node_modules', '@deepseek-ai', short)
      if (!fs.existsSync(path.join(src, 'package.json'))) { missing.push(short); continue }
      const destDir = path.join(rootDir, 'node_modules', '@deepseek-ai')
      const dest = path.join(destDir, short)
      // NEVER overwrite what is already installed: the repo's own dependency tree is authoritative, and a rig
      // that replaces a hoisted package with a symlink to the pin could break the build it is testing.
      if (fs.existsSync(dest)) { skipped.push(short); continue }
      try {
        fs.mkdirSync(destDir, { recursive: true })
        fs.symlinkSync(src, dest, 'dir')
        linked.push(short)
      } catch { missing.push(short) }
    }
  } catch { /* an unreadable profile is the boot's own problem to report */ }
  return { names, missing, linked, skipped }
}

export async function bootE2eServer(port: number, pins: Pins): Promise<BootHandle> {
  // proxy port derived from the boot port (+1000): per-project and per-rerun
  // collision-free (a hard-coded proxy port turned one killed run's orphan
  // into EADDRINUSE for every later boot — measured 2026-09-22)
  process.env.E2E_PROXY_PORT = String(port + 1000)
  // Probe bundle must never shadow the product (idempotent; run on the SOURCE
  // home before the copy so the copy is clean too). npm-based, not `dsh plugin
  // remove`: that forwards to pnpm, which this repo never uses — and which
  // failed noisily (ERR_PNPM_CANNOT_REMOVE_MISSING_DEPS) on every boot when
  // the probe was absent, which is every boot.
  {
    const pkgPath = path.join(ROOT, '.dshdev-local', 'profiles', 'web', 'package.json')
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>
        dsh?: { profile?: { bundles?: string[] } }
      }
      if (pkg.dependencies?.['dsh-chapters-probe'] !== undefined || (pkg.dsh?.profile?.bundles ?? []).includes('dsh-chapters-probe')) {
        delete pkg.dependencies?.['dsh-chapters-probe']
        if (pkg.dsh?.profile?.bundles) pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== 'dsh-chapters-probe')
        fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2))
        spawnSync('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: path.dirname(pkgPath), env: process.env, timeout: 90_000 })
        console.warn('e2e: removed probe bundle from the dev profile')
      }
    } catch { /* no profile yet — nothing to remove */ }
  }

  const E2E_HOME = e2eHome(port)
  fs.rmSync(E2E_HOME, { recursive: true, force: true })
  // Build (once per repo) the profile base the way CI does, then copy THAT into the home. A `file:`
  // dependency means the plugin is symlinked, so a rebuilt `dist/` is picked up without reinstalling.
  {
    const base = path.join(ROOT, 'var', 'e2e-profile-base')
    const marker = path.join(base, 'profiles', 'web', 'node_modules', '@fractalsynapse')
    if (!fs.existsSync(marker)) {
      const r = spawnSync('bash', [path.join(ROOT, 'scripts', 'bootstrap-dev-profile.sh'), '--home', path.relative(ROOT, base)],
        { cwd: ROOT, encoding: 'utf8' })
      if (r.status !== 0) {
        throw new Error(`e2e boot: could not build the profile base with scripts/bootstrap-dev-profile.sh (exit ${String(r.status)}): `
          + `${(r.stderr ?? '').slice(0, 300)} — a boot whose profile is copied from a developer's machine is the #89 failure, so there is no fallback`)
      }
    }
    fs.cpSync(path.join(base, 'profiles'), path.join(E2E_HOME, 'profiles'), { recursive: true })
  }
  // #89, the LAST machine-bound input — and the one that masqueraded as a host difference:
  // `.dshdev-local/` is gitignored, so its `settings.yaml` (provider routes, model windows,
  // reasoning effort — whatever this developer's box happens to have) was copied into every boot.
  // A corpus distilled with those settings cannot replay on a runner whose profile came from the
  // bootstrap script, and the CI tape diff said exactly that: 2 incoming messages where 6 were
  // recorded. The seed is TRACKED now (`tests/e2e/fixtures/dev-settings.yaml`); the untracked copy
  // is excluded so a local edit can never leak into a tape again.
  const SETTING_SEED = path.join(ROOT, 'tests', 'e2e', 'fixtures', 'dev-settings.yaml')
  // …and the SAME applies one file deeper. The local profile's `cordis.patch.yml` carries rows the
  // tracked dev seed does NOT (`agent-default-model`, `agent-presets`, `llm-gate`,
  // `fetch-timeouts`) — enough to change what the host composes and therefore what a request looks
  // like: 6 messages here, 2 on CI, after settings.yaml was already made tracked. Both seeds now come
  // from git; the untracked profile copy is excluded. (#89)
  const PROFILE_SEED = path.join(ROOT, 'tests', 'e2e', 'fixtures', 'dev-profile-cordis.patch.yml')
  seedRigHomeFromUntrackedDevCopy(ROOT, E2E_HOME)
  {
    const seeded = fs.existsSync(SETTING_SEED)
    if (!seeded) throw new Error(`e2e boot: the tracked profile seed is missing (${path.relative(ROOT, SETTING_SEED)}). `
      + 'A boot may not fall back to an untracked .dshdev-local/settings.yaml — that is what made every '
      + 'tape on this branch replayable only on the machine that recorded it (#89).')
    fs.copyFileSync(SETTING_SEED, path.join(E2E_HOME, 'settings.yaml'))
    const profSeed = fs.existsSync(PROFILE_SEED)
    if (!profSeed) throw new Error(`e2e boot: the tracked profile patch seed is missing (${path.relative(ROOT, PROFILE_SEED)}); `
      + 'the untracked .dshdev-local copy is excluded, so a boot would silently differ from CI (#89)')
    fs.copyFileSync(PROFILE_SEED, path.join(E2E_HOME, 'profiles', 'web', 'cordis.patch.yml'))
  }

  // DETERMINISTIC PRISTINE WORKSPACE (measured 2026-09-24, the last local-vs-CI
  // divergence): the dev home's storages/workspace.json accumulates real
  // sessionIds across runs, and the web app restores the workspace's newest
  // session on load — locally specs silently asked their questions inside
  // leftover fork children (that's why the suite tape once carried TOC-prefixed
  // first turns), while CI's clean seed (sessionIds: []) always lands on a
  // pristine draft. Same home, one line, machines converge.
  // #661 re-anchor (host 0.2.2-rc.5): clearing sessionIds is no longer enough — rc.5 RE-RESOLVES
  // the registry when no `global.defaultWorkspaceId` is named (measured: round-3 boots carried
  // path=/home/adrian/Documents/deepseek-harness/default-workspace, and every workspace-relative
  // journey byte — compose's docs/architecture.md / docs/development.md reads, the arrival book —
  // resolved against a directory holding none of them: tool results came back not-found stubs,
  // the same class as the session-dir slug move). The registry is the boot's own domain store,
  // so the boot SEEDS it whole: this checkout, one row, NAMED default, pristine, and deterministic
  // id + epoch timestamps (tape identity must not ride a clock or an RNG). Below the version floor
  // the old clear-sessionIds behavior stands — rc.2 respected the seed as written.
  {
    const wsFile = path.join(E2E_HOME, 'storages', 'workspace.json')
    if (hostCarriesDefaultWorkspaceId() || !fs.existsSync(wsFile)) {
      const id = '00000000-0000-4000-8000-000000000000' // fixed: identity, not entropy
      const epoch = '1970-01-01T00:00:00.000Z'
      fs.mkdirSync(path.dirname(wsFile), { recursive: true })
      fs.writeFileSync(wsFile, JSON.stringify({
        unit: { name: 'workspace', version: 2 },
        global: { initialized: true, workspaceIds: [id], archivedSessionIds: [], pinnedSessionIds: [], defaultWorkspaceId: id },
        tables: { workspaces: { [id]: { path: ROOT, title: 'dsh-chapters', sessionIds: [], createdAt: epoch, updatedAt: epoch } } },
      }, null, 2))
    } else {
      const ws = JSON.parse(fs.readFileSync(wsFile, 'utf8')) as { tables?: { workspaces?: Record<string, { sessionIds?: unknown[] }> } }
      for (const w of Object.values(ws.tables?.workspaces ?? {})) w.sessionIds = []
      fs.writeFileSync(wsFile, JSON.stringify(ws, null, 2))
    }
  }

  // The chapters preset is a registered DECLARATION ROW now (src/preset.ts); the
  // `$DSH_HOME/.agent-presets/` directory this chain used to copy into is read by no host
  // from 0.1.7-alpha.1, and the pinned host predates `agentPresets.register()` entirely.
  // So the refusal is a real check on the pinned version rather than a thrown constant:
  // it lifts itself the moment `dev/dsh-host-lock` moves to >= 0.2.0, which is exactly
  // the re-anchor the backlog asks for (and the tapes must be re-distilled with it —
  // the persona suffix is prompt bytes). A silently skipped pin would be worse than red:
  // every segment would pass a run that never exercised the preset.
  if (!hostSupportsPresetRows()) {
    throw new Error(
      `e2e: the pinned host (@deepseek-ai/dsh ${pinnedHostVersion()}) cannot register preset declaration rows; `
      + 'this plugin supports >= 0.2.0. Move dev/dsh-host-lock to a 0.2.x host and re-distill the tapes '
      + '(docs/backlog.md). The deterministic suite (npm test / coverage:ci) is unaffected and is what gates a release.')
  }
  // Per-boot row pins (thresholdRatio / enrichmentEnabled / auto / elicitedPlot /
  // toolResultArtifactTokens, and the `[e2e] boot pins:` line that made them observable)
  // patched the YAML this mechanism used to install. They come back re-expressed as CONFIG
  // on the registered row with the host re-anchor — until then this chain must not run.

  // STRESS REGIME pin (user directive 2026-09-19): 32K window / 15K response.
  // E2E_MODEL=record|replay inserts the tape proxy (same directive's second
  // half: the GPU model distills tapes; acceptance replays them in seconds).
  // THE STRESS REGIME, in one place (#78). The profile gets this window, the response budget
  // below gets its 15K completion, and the tape proxy ENFORCES it: a hosted upstream would
  // otherwise swallow a 33K prompt and never produce the `context-overflow` trigger the whole
  // pressure journey exists to exercise — the leg would then be measuring a boot where nothing
  // is wrong, which is precisely the "green tests, dead product" failure this repo keeps being
  // told about. Override with E2E_WINDOW_TOKENS=0 to run against the endpoint's real window.
  const PINNED_CONTEXT_WINDOW = Number(process.env.E2E_WINDOW_TOKENS ?? '32000')
  // HARNESS-NATIVE ROUTE (#56 lineage, maintainer decision 2026-10-25). This plugin is developed INSIDE DSH,
  // against a provider the running host already holds — so `E2E_PROVIDER=harness` takes that route from the
  // ambient profile instead of the tracked `local`/localhost:8080 block, which exists only because a GitHub
  // runner has no credentials. Distilling and running live legs through a DIFFERENT model than the product
  // runs against is how the #90 `reasoning_content` divergence class was born: the shape mismatch gets masked
  // in the blind list instead of removed.
  //
  // Credential order, exactly as the maintainer specified: (1) the PARENT ENVIRONMENT's
  // QWEN_TOKEN_PLAN_API_KEY — how this harness itself gets it; (2) an untracked `.dshdev-local/e2e.env`.
  // If neither is present the boot REFUSES, loudly, with the remedy — it does not fall back to `local`, and
  // no leg silently skips. #54 already proved that a route asked of the wrong endpoint skips six projects and
  // reads like a pass.
  const harnessRoute = (() => {
    if (process.env.E2E_PROVIDER !== 'harness') return null
    const ambient = process.env.E2E_AMBIENT_PROFILE
      ?? path.join(process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'), 'profiles', 'web', 'cordis.patch.yml')
    let text = ''
    try { text = fs.readFileSync(ambient, 'utf8') } catch {
      throw new Error(`e2e: E2E_PROVIDER=harness but the ambient profile is unreadable at ${ambient}`
        + ' — point E2E_AMBIENT_PROFILE at the profile this host actually runs.')
    }
    const route = routeFromProfile(text)
    if (route === null) {
      throw new Error(`e2e: could not read a provider route from ${ambient} (needs an agent-default-model row`
        + ' naming a provider whose block declares apiKeyEnv). Nothing was guessed.')
    }
    const fileText = (() => {
      const f = path.join(ROOT, '.dshdev-local', 'e2e.env')
      try { return fs.readFileSync(f, 'utf8') } catch { return null }
    })()
    const resolved = resolveKey(process.env, fileText, route.apiKeyEnv)
    if (resolved.key === null) throw new Error(`e2e: harness-native route ${route.id}/${route.model} needs ${route.apiKeyEnv}. ${resolved.remedy}`)
    // RECORD and HEAL need a plain OpenAI-compatible URL to forward through, because the proxy — not the
    // host — is what writes the tape. `live` does not: it lets the harness resolve the route itself, which
    // is why only these two modes require the endpoint and why live must never invent one.
    if (process.env.E2E_MODEL !== 'live' && process.env.E2E_UPSTREAM === undefined) {
      const modPath = path.join(ROOT, 'dev', 'dsh-host-lock', 'node_modules', '@earendil-works', 'pi-ai',
        'dist', 'providers', `${route.id}.js`)
      let modText = ''
      try { modText = fs.readFileSync(modPath, 'utf8') } catch {
        throw new Error(`e2e: harness-native ${process.env.E2E_MODEL ?? 'replay'} needs a proxy endpoint, but the provider module is unreadable at ${modPath}`)
      }
      const endpoint = endpointFromProviderModule(modText)
      if (endpoint === null) throw new Error(`e2e: no baseUrl: in ${modPath} — cannot point the tape proxy at ${route.id}`)
      process.env.E2E_UPSTREAM = endpoint
      process.env.E2E_UPSTREAM_KEY = resolved.key
      process.env.E2E_UPSTREAM_MODEL = route.model
      console.log(`[e2e] proxy upstream = ${endpoint} (model ${route.model}, key ${String(resolved.key.length)} chars from ${String(resolved.source)})`)
    }
    console.log(describeRoute(route, resolved, process.env.E2E_MODEL ?? 'live'))
    return { route, key: resolved.key }
  })()
  const modelMode = process.env.E2E_MODEL ?? 'live'
  // REPLAY asserts against recorded prompt prefixes, which carry the host's prompt
  // composition. If the corpus was distilled against a different host than we pin, the
  // chain cannot pass for reasons belonging to an earlier change — so refuse BY NAME,
  // with the tracking issue, exactly as hostSupportsPresetRows() does for a host that
  // cannot register preset rows. RECORD is exempt: re-distilling is the way out, and
  // blocking it would strand the gate (#56).
  if (modelMode === 'replay') {
    const anchor = await importedCorpusAnchor()
    if (anchor !== null && anchor.anchored !== true) {
      throw new Error(`e2e: the tape corpus is NOT anchored to this host — ${String(anchor.reason)}. `
        + `Re-distill the tape projects (scripts/distill-tapes.sh) and update tests/fixtures/model-tape/CORPUS_HOST; `
        + `tracked by ${String(anchor.tracking ?? 'docs/backlog.md')}. Recording is allowed (E2E_MODEL=record); replay is not.`)
    }
  }
  const upstreamBase = process.env.E2E_UPSTREAM ?? 'http://localhost:8080'
  // A remote upstream without a key is a guaranteed 401 on every request, eight
  // projects long. Fail here, in one line, with the fix in the message.
  if (modelMode === 'record' && !/^https?:\/\/(localhost|127\.|\[::1\])/.test(upstreamBase)
    && (process.env.E2E_UPSTREAM_KEY === undefined || process.env.E2E_UPSTREAM_KEY === '')) {
    throw new Error(`e2e: E2E_UPSTREAM=${upstreamBase} is remote but E2E_UPSTREAM_KEY is unset — the tape proxy would forward the profile's dummy credential and every distill request would 401. Set E2E_UPSTREAM_KEY (and E2E_UPSTREAM_MODEL if the endpoint serves a different id).`)
  }
  // #406: tape-WRITING modes prove the endpoint actually serves the pinned rig model BEFORE anything
  // is recorded. Measured on this box: the local vLLM lists only `qwen3-4b-instruct` yet ANSWERS a
  // chat request named `qwen3.8-flash-next` with it — the alias is silent, sessions run, specs pass or
  // fail for the wrong reasons, and fifteen tape entries got written describing a model this rig does
  // not pin. The witness is the RESPONSE's own `model` field; /v1/models alone does not catch the
  // alias class. Replay never probes (CI runners have no 8080, and replay writes nothing). Live never
  // resolves an upstream here BY DESIGN, so there is nothing honest to probe — the guard is scoped to
  // the modes that can write. `E2E_UPSTREAM_MODEL` remains the deliberate remap: proven like anything
  // else, honored only when listed AND answered-as-itself.
  const writesTape = modelMode === 'record' || (modelMode === 'replay' && process.env.E2E_TAPE_FALLBACK === '1')
  if (writesTape) {
    // #406: the pinned id comes from the rig's ONE source (RIG_MODEL_ID), not from a resolved route —
    // harnessRoute legitimately answers null on the tracked profile until the provider row is patched
    // later, and an unknown-pinned-id refusal would gate a mode that always ran. E2E_UPSTREAM_MODEL
    // stays the deliberate remap: it must ALSO be listed and answer as itself.
    // #409: the proof is LEG-KIND aware. STUB legs (plans/prompt/prompt-revival, #56 policy) distill
    // against the scripted stub and are marked by the very script that pins it (E2E_STUB_LEG beside
    // E2E_UPSTREAM in distill-tapes.sh — one coupled source). A stub-leg proof is stub-CLASS: every
    // listed id `stub-`-prefixed, chat witnessed against the endpoint's OWN first listed id (the stub
    // echoes request names; its `model` field is documented NOT-provenance). A live-leg proof is
    // unchanged: pinned id listed AND answered as itself. Both mismatch directions refuse —
    // marker-without-stub-class, and stub-class on an unmarked leg (the live witness fails, the stub
    // list has no pinned id) — so the measured alias box stays refused everywhere.
    const stubLeg = process.env.E2E_STUB_LEG === '1'
    const remap = process.env.E2E_UPSTREAM_MODEL
    const requested = remap !== undefined && remap !== '' ? remap : RIG_MODEL_ID
    const proofHeaders: Record<string, string> = { 'content-type': 'application/json' }
    const proofKey = process.env.E2E_UPSTREAM_KEY
    if (proofKey !== undefined && proofKey !== '') proofHeaders.authorization = `Bearer ${proofKey}`
    const proofAbort = AbortSignal.timeout(20_000)
    let listText = ''
    let chatText = ''
    const chatProbe = (model: string): Promise<string> => fetch(upstreamProbeUrl(upstreamBase, '/v1/chat/completions'), {
      method: 'POST',
      headers: proofHeaders,
      signal: proofAbort,
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'identity probe — reply with one word' }], max_tokens: 4 }),
    }).then((r) => r.text())
    try {
      listText = await (await fetch(upstreamProbeUrl(upstreamBase, '/v1/models'), { signal: proofAbort, headers: proofHeaders })).text()
      const probeId = stubLeg ? (modelsListIds(listText)[0] ?? 'stub-probe-unlisted') : requested
      chatText = await chatProbe(probeId)
    } catch (error) {
      throw new Error(`e2e: ${modelMode === 'record' ? 'record' : 'heal'} writes tape, and the model identity at `
        + `${upstreamBase} could not be PROVEN (${String((error as Error)?.message ?? error)}). `
        + 'Start the endpoint the rig pins (or the scripted stub for STUB legs), or point E2E_UPSTREAM at one '
        + 'that answers. Replay writes nothing and stays allowed.')
    }
    const verdict = stubLeg
      ? stubEndpointVerdict({ listText, chatText })
      : servedModelVerdict({ listText, chatText, requested })
    if (verdict !== null) {
      const listed = modelsListIds(listText)
      const stubClassHint = !stubLeg && listed.length > 0 && listed.every((id: string) => id.startsWith('stub-'))
        ? ' — NOTE: this endpoint IS stub-class; the scripted-stub legs (plans/prompt/prompt-revival) set E2E_STUB_LEG=1 via distill-tapes.sh, a live leg must not use the stub'
        : ''
      throw new Error(`e2e: refusing to ${modelMode === 'record' ? 'record' : 'heal'} (${stubLeg ? 'stub' : 'live'} leg) — ${verdict}${stubClassHint}`)
    }
    console.log(`[e2e] model identity proven at ${upstreamBase}: ${stubLeg ? 'STUB-class endpoint (all listed ids stub-*, self-answered)' : `${requested} (listed, and answered as itself)`} (#406/#409)`)
  }
  let proxy: ProxyHandle | null = null
  if (modelMode === 'record' || modelMode === 'replay') {
    proxy = await startModelProxy({
      mode: modelMode,
      // per-project tapes: a failed capture's entries must never resurrect as
      // another pin's replay continuation (prefix collisions across pins are
      // otherwise invisible and land the session in someone else's transcript)
      homeDir: E2E_HOME,
      tapeDir: path.join(ROOT, 'tests', 'fixtures', 'model-tape', process.env.E2E_TAPE ?? 'default'),
      journalPath: path.join(ROOT, 'var', 'e2e-tape-misses.log'),
      // #78: enforced in record AND replay. The window is part of the regime the tape was
      // distilled under — if replay served the same prompt where record refused it (or the
      // reverse), the request sequence diverges and a red chain reads like prompt drift.
      windowTokens: PINNED_CONTEXT_WINDOW,
      // E2E_TAPE_FALLBACK=1: tape hits stay, misses go live and are
      // recorded — a self-healing pass instead of a full re-record
      ...(process.env.E2E_TAPE_FALLBACK === '1' ? { liveFallback: true } : {}),
      upstream: upstreamBase,
      // #54: a REMOTE distill target. The profile pins the local fixture's model id
      // and its key env; a hosted endpoint knows neither. The proxy translates both
      // on the way out, and the tape still records the fixture's name — so a
      // re-distill needs no per-machine profile edit (the drift the hermetic host
      // lock exists to prevent).
      ...(process.env.E2E_UPSTREAM_KEY !== undefined && process.env.E2E_UPSTREAM_KEY !== ''
        ? { upstreamKey: process.env.E2E_UPSTREAM_KEY }
        : {}),
      ...(process.env.E2E_UPSTREAM_MODEL !== undefined && process.env.E2E_UPSTREAM_MODEL !== ''
        ? { upstreamModel: process.env.E2E_UPSTREAM_MODEL }
        : {}),
    })
  }
  // #54: the profile's provider block, guaranteed present and pointed at the rig.
  // 0.2.x reads provider config ONLY from cordis.patch.yml, and the home this boot
  // copies may predate that file's llm-pi-ai entry (or be a CI-built profile), so
  // append it when absent and rewrite the baseURL when a tape proxy is in front.
  {
    const patchPath = path.join(E2E_HOME, 'profiles', 'web', 'cordis.patch.yml')
    // Refuse, never skip. `if (fs.existsSync(patchPath))` made a MISSING profile patch a silent no-op: the
    // rig booted with no plugin row, no provider block, and no `promptModel`, and every leg still ran — so a
    // missing profile looked exactly like a feature that does not exist. Measured tonight: clearing one home's
    // patch file made the Suggested Next Step bar "fail to render" while the actual fault was the rig having
    // nothing to configure. A boot cannot proceed against a profile it did not write.
    if (!fs.existsSync(patchPath)) {
      throw new Error(`e2e boot: the profile patch is missing at ${patchPath} — the rig would boot with no plugin `
        + 'row, no provider block and no promptModel, which looks identical to a feature that does not exist. '
        + 'Delete the whole home (rm -rf ' + path.dirname(path.dirname(path.dirname(patchPath))) + ') so it is rebuilt from '
        + `the tracked seed (${PROFILE_SEED}).`)
    }
    {
      let p = fs.readFileSync(patchPath, 'utf8')
      // The host profile is NOT rewritten by default. Measured on CI 2026-10-27: the acceptance job missed
      // `tape=suite messages=3` with `commonPrefix=0`, i.e. the SYSTEM HEADER itself differed, because the
      // tapes had been re-distilled with `E2E_PROVIDER=harness` while CI composes `provider=local,
      // model=qwen3.8-flash-next`. Rewriting the provider row changes the header — which is the one thing a
      // tape cannot survive. The harness route therefore belongs to the PROXY only (E2E_UPSTREAM below), so the
      // host stays on the fixture route, the proxy translates it, and CI, the distill run, and the replay run
      // all compose the same bytes. `E2E_HARNESS_PROFILE=1` restores the rewrite for the live-model `live`
      // mode, where there is no tape to stay byte-identical with.
      if (harnessRoute !== null && (process.env.E2E_HARNESS_PROFILE === '1' || process.env.E2E_MODEL === 'live')) {
        // #414: the harness branch does NOTHING here, deliberately. The full route alignment
        // (provider block replace-or-append + default-row collapse + verification) runs at the
        // LAST point before the write, below — measured 2026-11-17: cleaning the text here was
        // overwritten by ensurePresetRegistryPin/applyRigPresetPin merging the dev profile's
        // `provider: local` default row back in, and the booted host still composed the orphaned
        // route. An alignment that does not see the final bytes asserts nothing. This branch
        // exists only so the tracked-append below cannot fire alongside a harness route.
      } else if (!/^[-\s]*id: llm-pi-ai\s*$/m.test(p)) {
        p = `- id: llm-pi-ai\n  config:\n    providers:\n      local:\n        displayName: Local\n        api: openai-completions\n        baseURL: http://localhost:8080/v1\n        models:\n          - id: ${RIG_MODEL_ID}\n            name: ${RIG_MODEL_ID} (dev, 32K stress)\n            contextWindow: 32000\n            maxTokens: 15000\n        apiKeyEnv: LOCAL_API_KEY\n        streamIdleTimeoutMs: 3600000\n        timeoutMs: 3600000\n        reasoning: medium\n        retryPolicy:\n          mode: normal\n          maxRetries: ${String(Math.max(0, Number(process.env.E2E_MAX_RETRIES ?? '0')))}\n` + p
        // The block is ALWAYS emitted: measured today that dropping it to express a per-leg regime broke boot
        // readiness outright (`LEG=fork MODE=replay E2E_HOST_RETRIES=1` died at 120s with the host's log holding
        // one plugin line and no URL, against ~21s for the same leg otherwise). The YAML parses either way, so
        // the host needs the field present. A regime is therefore a NUMBER inside a block that is always there,
        // not a toggle that deletes a required field.
      }
      // 0 means the live mode's real window (see PINNED_CONTEXT_WINDOW): never write 0, which
      // the host's provider validation rejects and which silently unloads the whole route.
      p = (PINNED_CONTEXT_WINDOW > 0 ? p.replace(/contextWindow: \d+/g, `contextWindow: ${PINNED_CONTEXT_WINDOW}`) : p)
        .replace(/maxTokens: \d+/g, 'maxTokens: 15000')
      if (proxy !== null) p = p.replace(/baseURL: \S+\/v1/, `baseURL: ${proxy.url}`)
      // #61 item 8: THIS boot's chapters go to this port's home, never to the repo's store root.
      p = applyRigPluginPatch(p, { storeRoot: rigStoreRoot(port), ...(pins.promptModel !== undefined ? { promptModel: pins.promptModel } : {}) })
      // #56/#77, measured: `Pins.thresholdRatio` / `toolResultArtifactTokens` / `enrichment` /
      // `noAuxModel` were collected and applied by NOTHING, so every leg ran realm defaults while
      // the script header claimed 0.5 / floor 1,000,000 / no-aux. Those keys live on the preset's
      // `chapters-engine` row — so the profile must re-declare THAT row, carrying the shipped
      // plugin tree (a partial `config` row would replace it and delete the preset's plugins).
      // #56/#77: guarantee the REGISTRY pin in this boot's own patch. The source home
      // `.dshdev-local` was bootstrapped on Oct 16 and still carried the retired
      // `- id: agent-presets` row, so the corrected id in `dev/profile-cordis.patch.yml` never
      // reached a single leg — same trap as the copied plugin tree (#54), same fix: assert the
      // profile fact per boot instead of trusting a copy step nobody re-runs.
      const devProfile = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'dev', 'profile-cordis.patch.yml'), 'utf8')
      p = ensurePresetRegistryPin(p, devProfile)
      const shippedPatch = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'cordis.patch.yml'), 'utf8')
      p = applyRigPresetPin(p, shippedPatch, realmPinsOf(pins, rigStoreRoot(port), rigMirrorRoot(port)))
      // #132: the workspace-instruction injection is development context whose presence/position varies
      // by machine; with the legs now bounded, removing the row is the principled determinism fix.
      p = dropInstructionRow(p)
      // #414: the alignment is the LAST transform before the write, because the invariant it guards is
      // about the bytes the host reads. Boot refuses on any other answer, naming the mismatch —
      // milliseconds and a sentence, not 15 minutes and a marker wait.
      if (harnessRoute !== null && (process.env.E2E_HARNESS_PROFILE === '1' || process.env.E2E_MODEL === 'live')) {
        const aligned = applyHarnessRoute(p, harnessRoute.route, PINNED_CONTEXT_WINDOW)
        if (aligned.error !== null) {
          throw new Error(`e2e: live/harness boot refused — ${aligned.error} (route ${harnessRoute.route.id}/${harnessRoute.route.model}; #414)`)
        }
        p = aligned.text
      }
      fs.writeFileSync(patchPath, p)
    }
  }
  // WHICH BUILD IS THIS BOOT RUNNING? Assert it, do not assume it (the #54 lesson, earned
  // over hours): the home is copied from `.dshdev-local`, and that directory's plugin entry
  // had silently become a COPIED tree from Oct 16 — so every browser probe, every
  // "0.2.x refuses our seed" conclusion, and two re-distill attempts were measuring a build
  // that predated the feature under test. The docs said "the plugin is link-installed, so
  // every boot runs the CURRENT build in lib/" and nothing checked it. A copy is not a link.
  {
    const mounted = path.join(E2E_HOME, 'profiles', 'web', 'node_modules', '@fractalsynapse', 'dsh-chapters')
    let resolved: string | null = null
    try { resolved = fs.realpathSync(mounted) } catch { resolved = null }
    if (resolved === null) {
      throw new Error(`e2e boot: no @fractalsynapse/dsh-chapters in the dev home profile (${mounted}). `
        + 'Install the CURRENT build: DSH_HOME=$PWD/.dshdev-local dsh plugin --profile web add "link:" + process.cwd()')
    }
    if (path.resolve(resolved) !== ROOT) {
      throw new Error(`e2e boot: the dev home mounts a COPIED plugin tree (${resolved}), not this working copy (${ROOT}). `
        + 'A copy silently ages: assertions would be measuring an old build. Re-link: '
        + 'rm -rf .dshdev-local/profiles/web/node_modules/@fractalsynapse/dsh-chapters && '
        + 'DSH_HOME=$PWD/.dshdev-local dsh plugin --profile web add "link:" + process.cwd()')
    }
  }
  const liveSettings = path.join(E2E_HOME, 'settings.yaml')
  if (fs.existsSync(liveSettings)) {
    const s = fs.readFileSync(liveSettings, 'utf8')
    let y = (PINNED_CONTEXT_WINDOW > 0 ? s.replace(/contextWindow: \d+/g, `contextWindow: ${PINNED_CONTEXT_WINDOW}`) : s)
      .replace(/maxTokens: \d+/g, 'maxTokens: 15000')
    // #414/#852: the settings row `agent-default-model` overrides the profile's row, and the
    // tracked settings seed points it at the fixture `local` route. A live harness boot has no
    // proxy to translate that route, so without this alignment the host answers NO_ADAPTER for
    // provider "local" even though the profile was aligned correctly (measured on the live
    // prompt-goal-live run). Only the live/harness profile mode changes it; tape modes keep the
    // fixture route so composed bytes stay identical to the corpus.
    if (harnessRoute !== null && (process.env.E2E_HARNESS_PROFILE === '1' || modelMode === 'live')) {
      y = y.replace(/(^agent-default-model:\n(?:[ \t]+[^\n]*\n)*)/m, (block) => block
        .replace(/^(\s+provider:).*$/m, `$1 ${harnessRoute.route.id}`)
        .replace(/^(\s+model:).*$/m, `$1 ${harnessRoute.route.model}`)
        // The tracked settings seed pins reasoningEffort=medium for the fixture model; the
        // ambient route's models may not support that effort (measured: deepseek-v4.1-flash-1214
        // answers UNSUPPORTED_REASONING_EFFORT). The ambient profile's default-model row has no
        // such pin, so dropping it here restores the route model's own default.
        .replace(/^[ \t]+reasoningEffort:.*\n?/m, ''))
    }
    if (proxy !== null) y = y.replace(/baseURL: \S+\/v1/, `baseURL: ${proxy.url}`)
    fs.writeFileSync(liveSettings, y)
  }

  // Port-conflict guard (measured 2026-09-22): an orphaned boot holding the
  // port turned this wait into a 60s blind deadline with an opaque tail-log.
  // Fail fast, name the port, say what to do.
  const busy = await new Promise<boolean>((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    s.once('connect', () => { s.destroy(); resolve(true) })
    s.once('error', () => { s.destroy(); resolve(false) })
  })
  // The port is OURS to reclaim when the holder is this repo's own orphaned boot for this port: a crashed or
  // Ctrl-C'd run leaves one behind forever, and telling a human to `pkill -f "dsh web --port <n>""` is advice
  // whose pattern also matches the shell that runs it (measured: my own pkill killed my own check) and can
  // match the live harness (`node …/dsh web --no-open` is this session's parent). So reap by parsed ps rows
  // with the repo-root and port constraints, and say which pids were signalled.
  const reaped = busy ? await reapOrphanBoots(port, ROOT, (line) => console.log(line)) : []
  const stillBusy = busy && reaped.length > 0
    ? await new Promise<boolean>((resolve) => {
        const s = net.connect(port, '127.0.0.1')
        s.once('connect', () => { s.destroy(); resolve(true) })
        s.once('error', () => { s.destroy(); resolve(false) })
      })
    : busy
  if (stillBusy || (busy && reaped.length === 0)) {
    throw new Error(`e2e boot: port ${port} is already in use — an earlier run's server survived teardown; kill it (pkill -f "dsh web --port ${port}") or pick another E2E_PORT`)
  }

  // E2E_COVERAGE=1 makes the boot write V8 coverage (var/e2e-cov/<port>) on
  // its clean exit — the answer to the coverage audit's §4A: tools.ts /
  // engine.ts / index.ts run inside every boot but were coverage-INVISIBLE to
  // the deterministic report. Aggregate with scripts/e2e-coverage.mjs.
  const covDir = path.join(ROOT, 'var', 'e2e-cov', String(port))
  if (process.env.E2E_COVERAGE === '1') { fs.rmSync(covDir, { recursive: true, force: true }); fs.mkdirSync(covDir, { recursive: true }) }
  // #89, the biggest rig lie this branch found: `spawn('dsh')` used whatever was on PATH. On this
  // laptop that is a LINKED DEV BUILD of the harness (`repository: git+https://…`, no `gitHead`) —
  // version string 0.2.0-rc.2, but not the published tarball CI installs from `dev/dsh-host-lock`.
  // So the corpus was distilled against a host that exists nowhere else, and every CI replay
  // mismatch got blamed on tapes, the matcher, or the product. The rig boots THE PIN and says which
  // binary it used. A version string is not identity.
  const host = resolveHostBinary(ROOT)
  console.log(`[e2e] host binary: ${host.binary} (pinned=${host.pinned})`)

  // BEFORE the spawn, not after: the preset's tool rows are resolved by the host while it boots, so linking
  // them after the URL line arrives fixes nothing on a machine that cannot see a developer's home tree (measured
  // in a CI-shaped clone: rows=27 linked=24 yet still `tools=7`, because the links landed too late). This is
  // what makes a CI runner and a development host compose the same message 0 (#56).
  const toolLinks = linkPinnedToolPackages(E2E_HOME, ROOT)
  fs.writeFileSync(path.join(ROOT, 'var', `e2e-tool-links-${String(port)}.log`),
    `rows=${String(toolLinks.names.length)} linked=${String(toolLinks.linked.length)}`
    + ` skippedAlreadyPresent=${toolLinks.skipped.length > 0 ? toolLinks.skipped.join(',') : 'none'}`
    + ` missingFromPin=${toolLinks.missing.length > 0 ? toolLinks.missing.join(',') : 'none'}\n`)

  const child: ChildProcessWithoutNullStreams = spawn(host.binary, ['web', '--port', String(port), '--no-open'], {
    cwd: ROOT,
    env: rigChildEnv(process.env, {
      home: E2E_HOME, port,
      // Credentials ride the same sanitized object, so nothing can re-introduce the ambient-profile leak by
      // adding a key to a raw spread again.
      extra: {
        ...(harnessRoute !== null ? { [harnessRoute.route.apiKeyEnv]: harnessRoute.key } : {}),
        ...(proxy !== null && process.env.LOCAL_API_KEY === undefined
          && !fs.existsSync(path.join(E2E_HOME, '.credentials.yaml'))
          ? { LOCAL_API_KEY: 'e2e-tape-proxy-dummy' }
          : {}),
      },
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  // persist the server's stdout/stderr for failure artifacts — a 7-minute
  // spec timeout with NO proxy traffic is invisible without the host's own
  // log (CI 2026-09-24), and var/e2e-boot.json alone cannot tell the story
  const serverLog = path.join(ROOT, 'var', `e2e-server-${port}.log`)
  fs.writeFileSync(serverLog, '')
  child.stdout.on('data', (d) => { log += d; fs.appendFileSync(serverLog, d) })
  child.stderr.on('data', (d) => { log += d; fs.appendFileSync(serverLog, d) })
  // E2E_BOOT_TIMEOUT_MS raises the readiness window for DIAGNOSIS (a boot that is slow and a boot that is
  // stuck are different faults, and 60s could not tell them apart). The default is unchanged, so CI keeps the
  // same ceiling it has always had.
  // Readiness ceiling: 120s by default, overridable with E2E_BOOT_TIMEOUT_MS. Why the change is a rig fix and
  // not a weakened assertion: this window measures nothing about the product — it waits for the host to print
  // its URL. In harness mode the host's startup includes a live upstream round trip, and a 60s ceiling produced
  // `e2e boot failed within 60s (port 41737)` twice while the SAME leg passed in 26.3s once the window allowed
  // the boot to finish. A ceiling that intermittently kills healthy boots is a false-red generator; no product
  // claim moves at 120s, and CI's own shape (replay, no provider) never needed more than seconds.
  const bootWaitedFrom = Date.now()
  const deadline = Date.now() + Math.max(120_000, Number(process.env.E2E_BOOT_TIMEOUT_MS ?? '120000'))
  while (!/http:\/\/127\.0\.0\.1:[0-9]+\/\?token=\S+/.test(log) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500))
  }
  const m = /http:\/\/127\.0\.0\.1:[0-9]+\/\?token=\S+/.exec(log)
  if (m === null) {
    child.kill('SIGKILL')
    // #165: same tail, no token. The child prints its boot URL with a session token, and the old verbatim slice
    // copied it into the Playwright error, the per-leg log and CI annotations. bootFailureMessage() keeps the
    // diagnostic line that made tonight diagnosable while redacting credential lines and marking the removal.
    throw new Error(bootFailureMessage({
      port,
      waitedMs: Date.now() - bootWaitedFrom,
      ceilingMs: Number(process.env.E2E_BOOT_TIMEOUT_MS ?? '120000'),
      logPath: serverLog,
      tail: log,
    }))
  }
  const bootRecord = JSON.stringify({
    url: m[0], port,
    // Provenance a reader needs when a tape will not replay: which host binary booted, and whether it
    // was the pin. One file PER PORT — a shared file records whichever boot wrote last, the same
    // mistake as a shared miss journal.
    hostBinary: host.binary, hostPinned: host.pinned,
  })
  // BOTH files, on purpose. `var/e2e-boot.json` is the handoff protocol — `openApp()` and
  // discovery.spec read it to learn the URL (I renamed it in this commit's history and every leg
  // then connected to whichever URL the last boot left behind: `ERR_CONNECTION_REFUSED` on a port
  // belonging to another project, which is #59's "two sources for one fact" in rig clothing). The
  // per-port copy is the provenance record, where "which boot wrote last" cannot lie.
  fs.writeFileSync(path.join(ROOT, 'var', 'e2e-boot.json'), bootRecord)
  fs.writeFileSync(path.join(ROOT, 'var', `e2e-boot-${String(port)}.json`), bootRecord)
  // Read the booted profile's plugin ids. Two callers on purpose: at URL-ready (the input the first session
  // assembled from) and at stop() (after the journey). Measured locally: the same file reads count=43 at boot
  // and count=44 after the run, so the host rewrites the patch mid-flight and a single reading is not evidence
  // about machine differences — every one-machine comparison I made from one reading is suspect because of it.
  const mountReport = (phase: string): void => {
    try {
      const webNm = path.join(E2E_HOME, 'profiles', 'web', 'node_modules')
      const list = (d: string): string[] => { try { return fs.readdirSync(d) } catch { return [] } }
      const patchFile = path.join(E2E_HOME, 'profiles', 'web', 'cordis.patch.yml')
      let idsLine = 'unreadable'
      try {
        const text = fs.readFileSync(patchFile, 'utf8')
        const ids = [...text.matchAll(/^\s*-?\s*id:\s*(\S+)\s*$/gm)].map((x) => x[1])
        idsLine = `count=${String(ids.length)}:${ids.join(',')}`
      } catch { /* the home may be gone; absence is the answer */ }
      // Where do the host's tool packages resolve FROM, in the environment that mounts presets? Our preset
      // prunes child rows it cannot resolve, and the repository's own node_modules contains exactly ONE
      // `dsh-tool*` package — so a developer home tree can satisfy what a checkout-only runner cannot, which
      // is the remaining candidate for "34 tools here, 7 there" while every installed byte matches. Paths
      // shortened to <home>/<root>/~ and nothing but the path is ever written: no contents, no secrets.
      const probeFrom = (from: string, pkg: string): string => {
        try {
          const resolved = createRequire(path.join(from, 'noop.js')).resolve(pkg) as string
          return resolved.replace(E2E_HOME, '<home>').replace(ROOT, '<root>').replace(os.homedir(), '~')
        } catch { return 'no' }
      }
      const toolProbe = ['@deepseek-ai/dsh-tool-fs', '@deepseek-ai/dsh-tool-bash', '@deepseek-ai/dsh-tools']
        .map((pkg) => `${pkg.replace('@deepseek-ai/', '')}={${probeFrom(path.join(E2E_HOME, 'profiles', 'web'), `${pkg}/package.json`)},${probeFrom(ROOT, `${pkg}/package.json`)}}`)
        .join(' ')
      fs.writeFileSync(path.join(ROOT, 'var', `e2e-home-plugins-${String(port)}-${phase}.log`),
        `phase=${phase}\nnode_modules=${String(list(webNm).length)}:${list(webNm).slice(0, 12).join(',')}\npatchPluginIds=${idsLine}\ntoolProbe=${toolProbe}\n`)
    } catch { /* a report must never break a boot */ }
  }
  mountReport('boot')

  return {
    url: m[0],
    port,
    stop: async () => {
      mountReport('late')
      if (proxy !== null) await proxy.close().catch(() => undefined)
      if (child.exitCode === null) child.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          // SIGTERM proved unreliable once the server had live clients — the
          // orphans that held 41731/41741 were born this way. Escalate.
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
          resolve()
        }, 5000)
        child.once('exit', () => { clearTimeout(t); resolve() })
      })
    },
  }
}
