/**
 * P3 S2 — the /chapters-rule command family (record §7.2, §7.9), as a pure-ish
 * module so the lifecycle is testable without a commands service.
 *
 *   /chapters-rule add <category> <text…>          # the PROJECT tier only
 *   /chapters-rule promote <session-rule-id>       # human-approved promotion to PROJECT tier
 *   /chapters-rule list [--all | --proposed | --category <c> | --scope <t>]
 *   /chapters-rule active                          # what a rebuilt head will show
 *   /chapters-rule approve <id> | revoke <id>
 *   /chapters-rule pin <id> | unpin <id>
 *   /chapters-rule conflicts [--model <route>]
 *   /chapters-rule migrate-ids [apply | rollback <migration-id>]
 *
 * Identity: '<harnessId>/<NNN>'. Files are write-once; status is a per-machine
 * curation fact (§15 amendment) appended to the mirror's own edits/<harness>/
 * curation.jsonl and pushed immediately (offline-safe: the local commit still
 * happens; push coalesces later). Commands never enter the model context.
 *
 * #50: the session tier joins the SAME surface (§7.1) — same ids, same files,
 * same list — with two differences that are load-bearing. It has no `approve`
 * (activation derives from the ancestor path, §7.5), and `revoke` is the one
 * fact it does write. Pinning rides a fact too: rewriting a write-once file to
 * pin it would be the first sanctioned file-edit in this store, and the append-
 * only rule has no exceptions.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  renderRuleFile, rulePath, collectMirrorRules, appendRuleStatusFact, appendRulePinFact, loadRulePins,
  collectStoreRules, loadRuleStatusFacts, sessionRuleActive, buildRulesSection, revokedRuleIds, parseRuleFile,
  canonicalRuleId, findRuleIdCollisions, formatRuleCollisions, normalizeRuleId,
  type RuleRecord, type RuleStatus,
} from './rules.ts'
import {
  appendLocalException, appendLocalOverride, appendRatificationRecord, authorizeApproval, clearLocalException,
  clearLocalOverride, loadRatificationLedger, loadRatificationPolicy, makeRatificationRecord, readGitApprover,
  type RatificationMode, type SharedRuleState,
} from './ratification.ts'
import { nextRuleNumber } from './session-rules.ts'
import { applyRuleIdMigration, formatMigrationPlan, planRuleIdMigration, rollbackRuleIdMigration } from './rule-migration.ts'
import type { ProjectRecord } from './sync.ts'
import { resolveStoreRoot } from './store.ts'
import { diagnostic } from './diag.ts'

export interface RulesIo {
  cwd(): string
  storeRoot: string
  harnessId: string
  store: {
    rules(): IterableIterator<[string, RuleRecord]>
    getRule(id: string): RuleRecord | undefined
    putRule(id: string, value: RuleRecord): Promise<void>
  }
  projectFor(cwd: string): ProjectRecord | undefined
  mirrorDir(cwd: string): string
  /** arm an immediate sync so facts and files travel (never throws) */
  syncNow(cwd: string): Promise<void>
  /** provenance of the ADD path: 'manual' for commands, the session id for the tool */
  sourceSession?: string
  now: () => Date
  /**
   * #50 §7.5: the current session's ancestor path (root-first), so `active`,
   * `list --scope session` and `conflicts` can tell which session rules bind.
   * Absent ⇒ the session tier is reported as unresolved, never guessed.
   */
  ancestors?: () => Promise<ReadonlySet<string>>
  /** #52: true when the ancestry walk hit its cap (delegation or continuation). */
  ancestryTruncated?: () => Promise<boolean>
  /** #50 §7.7: ONE bounded model call, report-only. Absent ⇒ the verb refuses. */
  ask?: (prompt: string) => Promise<string>
  /** §7.3/§7.4 numbers the answer is measured with — the SAME config the doors
   * render from, so `active` cannot report a view the head will not show. */
  budgetTokens?: number
  projectCap?: number
  sessionCap?: number
  /** §7.5: reported by `active`, and drives whether mined rules govern on arrival */
  autoActivate?: boolean | undefined
  /** the shared settings table (`rules.model` lives beside `enrichment.model`) */
  settings?: { get(key: string): string | undefined; put(key: string, value: string): Promise<void> } | undefined
  /** #578: human-only RULE reprocess across every existing chapter (host wiring provides it). */
  reprocess?: (limit?: number) => Promise<{ started: boolean; alreadyRunning: boolean; leaseHeldBy?: string; total: number }>
  reprocessState?: () => string | undefined
}

export interface RulesReply { kind: 'success' | 'error'; text: string }

const HELP = 'usage: /chapters-rule add <category> <text> | promote <session-rule-id> | list [--all|--proposed|--category <c>|--scope project|session] | view <id> | active | approve <id> | revoke <id> | pin <id> | unpin <id> | ratify <id> --advisory|--binding [--reason <text>] | revoke --shared <id> [--reason <text>] | except <id> --reason <text> | unexcept <id> | override <id> --until <ISO> --reason <text> | unoverride <id> | model [<provider/model|clear>] | conflicts | reprocess [n] | migrate-ids [apply|rollback <migration-id>]'

/** one row per rule, both tiers, with the effective status of THIS machine */
interface RuleRow {
  id: string
  scope: 'project' | 'session'
  category: string
  title: string
  status: RuleStatus
  /** session tier: derived activation (§7.5) */
  active?: boolean
  pinned: boolean
  body: string
  bodySha256?: string | undefined
  shared?: SharedRuleState | undefined
  sourceSession: string
  /** stored/mirror path for collision reporting and single-id refusal */
  sourcePath?: string | undefined
  /** §7.5: held for review by policy — inert until this machine approves it */
  reviewOnly?: boolean | undefined
  /** §7.5 warrant shown to the human: stated (a human sentence) vs inferred */
  basis?: string | undefined
}

export async function rulesCommand(io: RulesIo, args: string): Promise<RulesReply> {
  const parts = args.trim().split(/\s+/).filter((p) => p.length > 0)
  const verb = parts[0] ?? 'help'
  const cwd = io.cwd()
  if (verb === 'reprocess') {
    // #578: the human REPAIR verb — re-mine every existing chapter's standing orders under the
    // CURRENT resolved mining route. Never touches annotations; reachable only as a slash command
    // a person types. A repeat call reports the running state instead of starting a second pump.
    if (io.reprocess === undefined) return { kind: 'error', text: 'reprocess is not wired on this plane — it runs where the enrichment queue lives' }
    const arg = parts[1]
    let n: number | undefined
    if (arg !== undefined) {
      if (!/^[1-9][0-9]*$/.test(arg)) return { kind: 'error', text: 'reprocess takes a positive whole-number limit or nothing (got: ' + arg + ') — usage: /chapters-rule reprocess [n]' }
      n = Number(arg)
    }
    const r = await io.reprocess(n)
    const stateNow = io.reprocessState?.() ?? ''
    if (r.alreadyRunning) return { kind: 'success', text: 'rule reprocess ALREADY RUNNING — ' + (stateNow !== '' ? stateNow : 'progress in flight (total ' + String(r.total) + ')') }
    if (r.leaseHeldBy !== undefined) return { kind: 'error', text: 'rule reprocess deferred: ' + r.leaseHeldBy + ' holds the drain lease — one pump at a time; try again when it ends' }
    const limited = n !== undefined ? 'limit ' + String(n) + ' — ' : ''
    return { kind: 'success', text: 'reprocessing RULES across ' + String(r.total) + ' chapter(s) in the background — ' + limited + 'mining only, annotations untouched; progress: a second /chapters-rule reprocess' }
  }

  if (verb === 'migrate-ids') {
    // P0 #784: human-only operator repair for collided local SESSION rule files.
    // Dry-run is the default and writes nothing; apply and rollback are explicit.
    const storeDir = resolveStoreRoot(cwd, io.storeRoot)
    const sub = parts[1] ?? ''
    const deps = {
      storeDir,
      mirrorDir: io.mirrorDir(cwd),
      records: [...io.store.rules()],
      now: () => io.now().toISOString(),
    }
    try {
      if (sub === 'rollback') {
        const migrationId = parts[2] ?? ''
        if (migrationId === '') return { kind: 'error', text: 'migrate-ids rollback needs a migration id — /chapters-rule migrate-ids shows the journal directory on apply' }
        const res = rollbackRuleIdMigration({ storeDir, migrationId, now: deps.now })
        if (!res.ok) return { kind: 'error', text: `migrate-ids rollback failed: ${res.error}` }
        return { kind: 'success', text: `migrate-ids rollback ${migrationId}: ${res.idempotent === true ? 'already rolled back (no-op)' : `${String(res.restored ?? 0)} item(s) restored`} — original bytes preserved, journal retained` }
      }
      if (sub === 'apply') {
        const res = applyRuleIdMigration({
          ...deps,
          allowAmbiguousFacts: parts.includes('--allow-ambiguous-facts'),
        })
        if (!res.ok) return { kind: 'error', text: `migrate-ids apply refused: ${res.error}` }
        if (res.idempotent === true) return { kind: 'success', text: 'migrate-ids apply: no duplicate rule ids remain — no-op' }
        return { kind: 'success', text: `migrate-ids apply complete: ${String(res.applied ?? 0)} rule file(s) renumbered${res.migrationId !== undefined ? `, migration ${res.migrationId}` : ''}${res.journalPath !== undefined ? `, journal ${res.journalPath}` : ''} — originals quarantined; run rollback ${res.migrationId ?? '<id>'} to reverse` }
      }
      if (sub === '' || sub === 'dry-run') {
        const plan = planRuleIdMigration(deps)
        return { kind: 'success', text: formatMigrationPlan(plan) }
      }
      return { kind: 'error', text: `migrate-ids: unknown verb "${sub}" — usage: /chapters-rule migrate-ids [apply|rollback <migration-id>]` }
    } catch (error) {
      return { kind: 'error', text: `migrate-ids failed: ${String((error as Error)?.message ?? error).slice(0, 200)}` }
    }
  }

  const project = io.projectFor(cwd)
  if (project === undefined) {
    return { kind: 'error', text: 'no knowledge repository is linked for this workspace — link one with /chapters-link first (rules are shared state)' }
  }
  const mirror = io.mirrorDir(cwd)
  const storeDir = resolveStoreRoot(cwd, io.storeRoot)
  const pins = loadRulePins(mirror, io.harnessId)

  // every rule known to THIS machine: mirror files (all authors) ∪ own domain
  // records (pre-sync) ∪ the LOCAL session tier (§7.5 — those never reach the
  // pool, so the mirror walk cannot see them). Keyed by RESOURCE (scope + id +
  // basename) so a mirror copy and its local registry record merge, while two
  // distinct files sharing one id stay separate and become a loud collision.
  const known = async (): Promise<{ rows: RuleRow[]; collisions: ReturnType<typeof findRuleIdCollisions> }> => {
    const byResource = new Map<string, RuleRow>()
    const ancestorSet = io.ancestors !== undefined ? await io.ancestors() : new Set<string>()
    const statusFacts = loadRuleStatusFacts(mirror, io.harnessId)
    // §7.5: `revoke` is the one fact the session tier writes, and it lives in
    // curation.jsonl — the FILE stays `proposed` forever (write-once). Reading
    // file status instead of facts would keep a revoked rule rendering.
    const revokedHere = revokedRuleIds(mirror, io.harnessId)
    const baseName = (p: string): string => path.posix.basename(p.replace(/\\/g, '/'))
    for (const r of collectMirrorRules(mirror, project.projectKey, io.harnessId)) {
      const scope = r.scope === 'session' ? 'session' : 'project'
      byResource.set(`${scope}:${r.id}:${baseName(r.relPath)}`, {
        id: r.id, scope: r.scope === 'session' ? 'session' : 'project', category: r.category, title: r.title,
        status: r.status, pinned: r.pinned || pins.has(r.id), body: r.body,
        bodySha256: r.bodySha256,
        ...(r.shared !== undefined ? { shared: r.shared } : {}),
        sourceSession: '',
        sourcePath: r.relPath,
      })
    }
    for (const [, rec] of io.store.rules()) {
      if (rec.projectKey !== project.projectKey) continue
      const parsed = normalizeRuleId(rec.id, io.harnessId)
      const id = parsed?.id ?? rec.id
      const scope = (rec.scope ?? 'project') === 'session' ? 'session' : 'project'
      const key = `${scope}:${id}:${baseName(rec.path)}`
      const prev = byResource.get(key)
      byResource.set(key, {
        id, scope, category: rec.category, title: rec.title,
        status: prev?.status ?? 'proposed', pinned: prev?.pinned === true || pins.has(id), body: prev?.body ?? '',
        ...(prev?.bodySha256 !== undefined ? { bodySha256: prev.bodySha256 } : {}),
        ...(prev?.shared !== undefined ? { shared: prev.shared } : {}),
        sourceSession: io.sourceSession ?? 'manual',
        sourcePath: prev?.sourcePath ?? rec.path,
      })
    }
    // the session tier comes off disk, activated by the ancestor predicate
    for (const r of collectStoreRules(storeDir, io.harnessId, statusFacts)) {
      if (r.scope !== 'session') continue
      byResource.set(`session:${r.id}:${baseName(r.relPath)}`, {
        id: r.id, scope: 'session', category: r.category, title: r.title, status: r.status,
        active: sessionRuleActive(r, { ancestorSessions: ancestorSet, revoked: revokedHere, facts: statusFacts }),
        pinned: r.pinned || pins.has(r.id), body: r.body, sourceSession: r.session,
        reviewOnly: r.reviewOnly, basis: r.basis, sourcePath: r.relPath,
      })
    }
    const rows = [...byResource.values()].sort((a, b) =>
      (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      || ((a.sourcePath ?? '') < (b.sourcePath ?? '') ? -1 : (a.sourcePath ?? '') > (b.sourcePath ?? '') ? 1 : 0))
    const collisions = findRuleIdCollisions(rows.map((r) => ({ id: r.id, relPath: r.sourcePath ?? '(unknown path)' })))
    if (collisions.length > 0) diagnostic('rule-id-collision', collisions.map((c) => `${c.id}: ${c.paths.join(' | ')}`).join('; '))
    return { rows, collisions }
  }

  const normalizeIdArg = (raw: string): string | null => normalizeRuleId(raw, io.harnessId)?.id ?? null
  const idCollisionRefusal = (id: string, rows: RuleRow[]): RulesReply => ({
    kind: 'error',
    text: `rule id collision for ${id}: ${rows.map((r) => r.sourcePath ?? '(unknown path)').join(' | ')} — refusing to choose one; run /chapters-rule migrate-ids (dry-run first) or repair the duplicate files`,
  })

  if (verb === 'add') {
    const category = parts[1]
    const body = parts.slice(2).join(' ')
    if (category === undefined || body.length < 10) {
      return { kind: 'error', text: `add needs a category and at least a sentence of rule text. ${HELP}` }
    }
    const rulesDir = path.join(storeDir, 'rules', io.harnessId)
    let number = nextRuleNumber({ records: io.store.rules(), harnessId: io.harnessId, rulesDir })
    const title = body.split(/[.!?\n]/)[0]!.trim().slice(0, 60)
    let rel = rulePath(io.storeRoot, io.harnessId, number, category, title)
    let abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel)
    // The domain may be fresh while disk is not (e2e rebuilds the home every
    // boot; per-machine rule files are write-once): walk past any number the
    // disk already holds rather than refuse. Refusing was the r39-era e2e
    // deadlock — add could never land again in a dirty workspace. The walk is
    // keyed on the NUMBER PREFIX, not the exact path: a disk ghost of a dead
    // rule (its title killed, its domain record gone) still owns its number —
    // reusing that number for a different title would mint two files sharing
    // one id (approve-by-id would be ambiguous).
    const numberTaken = (n: number): boolean => {
      const prefix = `${canonicalRuleId(io.harnessId, n).split('/')[1]}-`
      try { return fs.readdirSync(rulesDir).some((f) => f.startsWith(prefix)) } catch { return false }
    }
    for (let hops = 0; (numberTaken(number) || fs.existsSync(abs)) && hops < 200; hops += 1) {
      number += 1
      rel = rulePath(io.storeRoot, io.harnessId, number, category, title)
      abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel)
    }
    if (numberTaken(number) || fs.existsSync(abs)) return { kind: 'error', text: `refusing to overwrite ${rel} (rule files are write-once; 200 number slots exhausted?)` }
    const id = canonicalRuleId(io.harnessId, number)
    const rec: RuleRecord = {
      id, projectKey: project.projectKey, number, path: rel,
      category: category.toLowerCase(), title, sourceSession: io.sourceSession ?? 'manual', at: io.now().toISOString(),
    }
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, renderRuleFile({ number, category: rec.category, title, sourceSession: io.sourceSession ?? 'manual', at: rec.at, body: body + '\n' }))
      await io.store.putRule(id, rec)
    } catch (error) {
      return { kind: 'error', text: `rule add failed: ${String((error as Error)?.message ?? error).slice(0, 160)}` }
    }
    await io.syncNow(cwd)
    return { kind: 'success', text: `rule ${id} proposed (PROJECT tier, category ${rec.category}) — approve it into this machine's core set with: /chapters-rule approve ${id}. Session rules are not authored here: they are captured from your own messages (ADD RULE:), and /chapters-rule list --scope session shows them.` }
  }

  if (verb === 'promote') {
    const rawId = parts[1] ?? ''
    if (rawId === '') return { kind: 'error', text: `promote needs a session rule id (see /chapters-rule list --scope session). ${HELP}` }
    const id = normalizeIdArg(rawId)
    if (id === null) return { kind: 'error', text: `promote: not a rule id "${rawId}" — expected <harness>/<number> or a positive number` }
    const knownView = await known()
    const matches = knownView.rows.filter((r) => r.id === id)
    if (matches.length > 1) return idCollisionRefusal(id, matches)
    const row = matches[0]
    if (row === undefined) return { kind: 'error', text: `no rule ${id} in project ${project.slug} — unknown id` }
    if (row.scope !== 'session') {
      return { kind: 'error', text: `promote: ${id} is a ${row.scope.toUpperCase()} rule — only a session rule can be promoted` }
    }
    const sourceRel = row.sourcePath ?? ''
    const sourceAbs = sourceRel === '' ? '' : (path.isAbsolute(sourceRel) ? sourceRel : path.join(storeDir, sourceRel))
    let parsed: ReturnType<typeof parseRuleFile> = null
    try {
      parsed = sourceAbs === '' ? null : parseRuleFile(fs.readFileSync(sourceAbs, 'utf8'))
    } catch { parsed = null }
    if (parsed === null) {
      return { kind: 'error', text: `promote: cannot read the source session rule file for ${id}` }
    }
    const normalizeBody = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()
    const bodyNorm = normalizeBody(parsed.body)
    const existingProject = new Map<string, string>()
    for (const r of collectStoreRules(storeDir, io.harnessId)) {
      if (r.scope === 'project' && normalizeBody(r.body) === bodyNorm) existingProject.set(r.id, r.relPath)
    }
    for (const r of collectMirrorRules(mirror, project.projectKey, io.harnessId)) {
      if (r.scope === 'project' && normalizeBody(r.body) === bodyNorm) existingProject.set(r.id, r.relPath)
    }
    if (existingProject.size > 0) {
      if (existingProject.size === 1) {
        const existingId = [...existingProject.keys()][0]!
        return { kind: 'success', text: `project rule ${existingId} already carries this body — promotion is a no-op (no new file); approve it into this machine's core set with: /chapters-rule approve ${existingId}` }
      }
      return { kind: 'error', text: `promote refused: this body already resolves to multiple project rules (${[...existingProject.keys()].sort().join(' | ')}) — repair the collision first` }
    }
    const rulesDir = path.join(storeDir, 'rules', io.harnessId)
    let number = nextRuleNumber({ records: io.store.rules(), harnessId: io.harnessId, rulesDir })
    // Mirror project rules may not have a local registry/disk record yet; still
    // never allocate an id that already exists in the shared project corpus.
    for (const r of collectMirrorRules(mirror, project.projectKey, io.harnessId)) {
      const parsedId = normalizeRuleId(r.id, io.harnessId)
      if (parsedId !== null && parsedId.harness === io.harnessId) number = Math.max(number, parsedId.number + 1)
    }
    const category = row.category.toLowerCase()
    const title = row.title
    let rel = rulePath(io.storeRoot, io.harnessId, number, category, title)
    let abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel)
    const numberTaken = (n: number): boolean => {
      const prefix = `${canonicalRuleId(io.harnessId, n).split('/')[1]}-`
      try { return fs.readdirSync(rulesDir).some((f) => f.startsWith(prefix)) } catch { return false }
    }
    for (let hops = 0; (numberTaken(number) || fs.existsSync(abs)) && hops < 200; hops += 1) {
      number += 1
      rel = rulePath(io.storeRoot, io.harnessId, number, category, title)
      abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel)
    }
    if (numberTaken(number) || fs.existsSync(abs)) return { kind: 'error', text: `promote refused: could not allocate a free project rule number (200 slots exhausted)` }
    const newId = canonicalRuleId(io.harnessId, number)
    const sourceSession = parsed.sourceSession !== '' ? parsed.sourceSession : row.sourceSession
    const at = parsed.authoredAt !== '' ? parsed.authoredAt : io.now().toISOString()
    const rec: RuleRecord = {
      id: newId, projectKey: project.projectKey, number, path: rel,
      category, title, sourceSession, at: io.now().toISOString(),
    }
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, renderRuleFile({
        number, category, title, sourceSession, at, body: parsed.body,
        derivedFrom: parsed.derivedFrom,
        ...(parsed.basis !== 'human' ? { basis: parsed.basis } : {}),
        ...(parsed.chapter > 0 ? { chapter: parsed.chapter } : {}),
      }), { flag: 'wx' })
      await io.store.putRule(newId, rec)
    } catch (error) {
      return { kind: 'error', text: `rule promotion failed: ${String((error as Error)?.message ?? error).slice(0, 160)}` }
    }
    await io.syncNow(cwd)
    return { kind: 'success', text: `promoted session rule ${id} to PROJECT rule ${newId} (proposed, category ${category}) — the session rule is untouched; approve the project rule into this machine's core set with: /chapters-rule approve ${newId} (each machine approves independently)` }
  }

  if (verb === 'list') {
    const all = parts.includes('--all')
    const proposedOnly = parts.includes('--proposed')
    const catIdx = parts.indexOf('--category')
    const cat = catIdx > -1 ? (parts[catIdx + 1] ?? '').toLowerCase() : ''
    const scopeIdx = parts.indexOf('--scope')
    const scope = scopeIdx > -1 ? (parts[scopeIdx + 1] ?? 'all') : 'all'
    if (scope !== 'all' && scope !== 'project' && scope !== 'session') {
      return { kind: 'error', text: `--scope wants project, session or all (got ${scope})` }
    }
    const knownView = await known()
    const collidedIds = new Set(knownView.collisions.map((c) => c.id))
    let rows = knownView.rows
    if (scope !== 'all') rows = rows.filter((r) => r.scope === scope)
    if (cat !== '') rows = rows.filter((r) => r.category === cat)
    if (!all && !proposedOnly) rows = rows.filter((r) => r.status !== 'revoked')
    if (proposedOnly) rows = rows.filter((r) => r.status === 'proposed')
    const collisionBlock = knownView.collisions.length === 0
      ? ''
      : `\n\nRULE ID COLLISION — ${knownView.collisions.length} id(s) resolve to multiple files (no rule was overwritten):\n`
        + knownView.collisions.map((c) => `- ${c.id}: ${c.paths.join(' | ')}`).join('\n')
    if (rows.length === 0 && collisionBlock === '') return { kind: 'success', text: scope === 'all' ? 'no rules match' : `no ${scope}-tier rules match` }
    const sharedSuffix = (r: RuleRow): string => {
      const s = r.shared
      if (s === undefined) return ''
      if (s.state === 'active' && s.mode !== undefined) return ` [shared ${s.mode}]`
      if (s.state === 'excepted') return ' [locally excepted]'
      if (s.state === 'overridden') return ' [locally overridden]'
      if (s.state !== 'none') return ` [shared ${s.state}]`
      return ''
    }
    const text = rows.map((r) => `${r.id.padEnd(12)} ${r.scope.padEnd(8)} ${(r.scope === 'session' ? (r.status === 'revoked' ? 'revoked' : (r.active === true ? 'active' : (r.reviewOnly === true ? 'review   ' : 'inactive'))) : r.status).padEnd(10)} ${(r.pinned ? 'pin ' : '    ')}${r.category.padEnd(14)} ${r.title}${sharedSuffix(r)}${collidedIds.has(r.id) ? ` — ${r.sourcePath ?? '(unknown path)'}` : ''}`).join('\n')
    return { kind: knownView.collisions.length > 0 ? 'error' : 'success', text: `id           scope    status     pin   category       title\n${text}${collisionBlock}` }
  }

  // #174: `view` is the reading surface `approve` was missing. `list` shows titles, and a title is the
  // first sentence cut at 60 chars — enough to find a rule, never enough to judge one. Everything here
  // renders in full: the body is the POINT (never truncated — the hard rule is "refuse with numbers",
  // and a reading verb that clips is neither), plus identity, this machine's effective status, and the
  // session-tier warrant (basis/reviewOnly/active) the approve decision is supposed to weigh.
  if (verb === 'view') {
    const rawId = parts[1] ?? ''
    if (rawId === '') return { kind: 'error', text: `view needs a rule id (see /chapters-rule list). ${HELP}` }
    const id = normalizeIdArg(rawId)
    if (id === null) return { kind: 'error', text: `view: not a rule id "${rawId}" — expected <harness>/<number> or a positive number` }
    const knownView = await known()
    const matches = knownView.rows.filter((r) => r.id === id)
    if (matches.length > 1) return idCollisionRefusal(id, matches)
    const row = matches[0]
    if (row === undefined) return { kind: 'error', text: `no rule ${id} in project ${project.slug} — unknown id (list shows what exists)` }
    const rec = io.store.getRule(id)
    // Locate the file for the fields the flattened row does not carry (authoredAt, derivedFrom,
    // chapter): domain-record path first, then the mirror's relPath, then the store's number prefix.
    // A rule known ONLY from the registry (pre-sync, no file here) must then SAY its body is absent —
    // rendering an empty string as if it were the rule is the lie this verb exists to prevent.
    const num = id.split('/')[1] ?? ''
    let fileText: string | null = null
    let shownPath = rec?.path ?? ''
    const tryRead = (abs: string): void => {
      if (fileText !== null) return
      try { fileText = fs.readFileSync(abs, 'utf8'); if (shownPath === '') shownPath = abs } catch { /* next candidate */ }
    }
    if (shownPath !== '') tryRead(path.isAbsolute(shownPath) ? shownPath : path.join(cwd, shownPath))
    if (fileText === null) {
      const mir = collectMirrorRules(mirror, project.projectKey, io.harnessId).find((r) => r.id === id)
      if (mir !== undefined) { tryRead(path.join(mirror, mir.relPath)); if (shownPath === '') shownPath = mir.relPath }
    }
    if (fileText === null) {
      try {
        const hit = fs.readdirSync(path.join(storeDir, 'rules', io.harnessId)).find((f) => f.startsWith(`${num}-`))
        if (hit !== undefined) tryRead(path.join(storeDir, 'rules', io.harnessId, hit))
      } catch { /* no store rules dir on this machine */ }
    }
    const parsed = fileText !== null ? parseRuleFile(fileText) : null
    const authoredAt = rec?.at ?? (/^authoredAt: "?(.+?)"?\s*$/m.exec(fileText ?? '')?.[1] ?? '')
    const source = row.sourceSession !== '' ? row.sourceSession : (rec?.sourceSession ?? parsed?.sourceSession ?? '')
    const basis = row.basis ?? (parsed !== null && parsed.basis !== 'human' ? parsed.basis : undefined)
    const derivedFrom = rec?.derivedFrom ?? (parsed !== null && parsed.derivedFrom !== 'human' ? parsed.derivedFrom : undefined)
    const chapter = rec?.chapter ?? (parsed !== null && parsed.chapter > 0 ? parsed.chapter : undefined)
    let body = row.body.trim() !== '' ? row.body.trim() : (parsed?.body.trim() ?? '')
    const lines: string[] = [`rule ${row.id} — ${row.scope} tier`]
    lines.push(`category:   ${row.category}`)
    lines.push(`title:      ${row.title}`)
    if (row.scope === 'session') {
      lines.push(`status:     ${row.status === 'revoked' ? 'revoked (on this machine)' : row.reviewOnly === true ? `proposed — held for REVIEW (inert here until: /chapters-rule approve ${row.id})` : row.status}`)
      lines.push(`active:     ${row.active === true ? 'yes (binds this session tree, its continuations, and its subagents)' : 'no'}`)
    } else {
      lines.push(`status:     ${row.status} (on THIS machine — other machines curate independently)`)
    }
    if (row.shared !== undefined) {
      const s = row.shared
      const sharedMode = s.mode !== undefined ? ` (${s.mode})` : ''
      lines.push(`shared:     ${s.state}${sharedMode}${s.recordId !== undefined ? ` — record ${s.recordId}` : ''}${s.reason !== undefined && s.reason !== '' ? ` — ${s.reason}` : ''}`)
      if (s.localException?.active === true) lines.push(`exception:  locally excepted — ${s.localException.reason}${s.localException.at !== '' ? ` (${s.localException.at})` : ''}`)
      if (s.localOverride?.active === true) lines.push(`override:   locally OVERRIDDEN until ${s.localOverride.until} — ${s.localOverride.reason}`)
    }
    if (basis !== undefined) lines.push(`basis:      ${basis}${basis === 'inferred' ? ' — the model wrote this; you never said it' : ''}`)
    lines.push(`pinned:     ${row.pinned ? 'yes (renders into every rebuilt head regardless of caps)' : 'no'}`)
    if (derivedFrom !== undefined || chapter !== undefined) {
      lines.push(`derived:    ${derivedFrom ?? 'model'}${chapter !== undefined ? `, mined from chapter ${String(chapter)}` : ''}`)
    }
    lines.push(`authored:   ${authoredAt === '' ? '(timestamp not on this machine)' : authoredAt}${source === '' ? '' : ` from ${source}`}`)
    if (shownPath !== '') lines.push(`path:       ${shownPath}`)
    lines.push('')
    lines.push(body === '' ? 'body: NOT ON THIS MACHINE — the rule is known from the registry, but its file has not synced here. Run /chapters-status (sync) or view it on the machine that authored it; nothing was hidden, there is nothing local to show.' : body)
    lines.push('')
    lines.push(row.scope === 'project' && row.shared !== undefined
      ? `actions:    /chapters-rule ratify ${row.id} --advisory|--binding | revoke --shared ${row.id} | pin ${row.id} — shared records are human-only and pool-wide; local exception/override verbs are on /chapters-rule active`
      : `actions:    /chapters-rule approve ${row.id} | revoke ${row.id} | pin ${row.id} — approve/revoke are THIS machine's curation facts; the file bytes are write-once`)
    return { kind: 'success', text: lines.join('\n') }
  }

  if (verb === 'active') {
    const rows = (await known()).rows
    const ancestorsNote = io.ancestors === undefined ? ' (no session context — the session tier is reported unresolved, never guessed)' : ''
    if (io.harnessId === undefined) return { kind: 'error', text: 'rules surface not configured (harnessId absent)' }
    // #52: one walk, two answers — the set the block renders with and whether it
    // had to give up. Both come from the SAME ancestry the doors use.
    const activeAncestors = io.ancestors !== undefined ? await io.ancestors() : new Set<string>()
    const lineageTruncated = io.ancestryTruncated !== undefined && await io.ancestryTruncated()
    const built = buildRulesSection(mirror, {
      projectKey: project.projectKey, harnessId: io.harnessId,
      budgetTokens: io.budgetTokens ?? 1200,
      storeDir,
      ...(io.ancestors !== undefined ? { ancestorSessions: activeAncestors } : { ancestorSessions: new Set<string>() }),
      ...(lineageTruncated ? { lineageTruncated: true } : {}),
      ...(io.projectCap !== undefined ? { projectCap: io.projectCap } : {}),
      ...(io.sessionCap !== undefined ? { sessionCap: io.sessionCap } : {}),
    })
    const head = `project tier: ${rows.filter((r) => r.scope === 'project' && r.status === 'core').length} approved-core on THIS machine, ${rows.filter((r) => r.scope === 'project' && r.status === 'proposed').length} proposed\n`
      + `session tier: ${rows.filter((r) => r.scope === 'session' && r.active === true).length} active for this session tree`
      + ` (${rows.filter((r) => r.scope === 'session' && (r.basis ?? '') === 'inferred').length} of them inferred by the model, never said by you)`
      + (() => {
        const shared = rows.filter((r) => r.scope === 'project' && r.shared !== undefined && r.shared.state !== 'none')
        if (shared.length === 0) return ''
        const count = (state: string): number => shared.filter((r) => r.shared?.state === state).length
        return `\nshared project policy: ${String(count('active'))} active (${String(shared.filter((r) => r.shared?.state === 'active' && r.shared.mode === 'binding').length)} binding, ${String(shared.filter((r) => r.shared?.state === 'active' && r.shared.mode === 'advisory').length)} advisory), ${String(count('excepted'))} locally excepted, ${String(count('overridden'))} locally overridden, ${String(shared.filter((r) => ['pending', 'unverified', 'conflict', 'malformed', 'hash-mismatch', 'missing'].includes(r.shared?.state ?? '')).length)} unresolved; local approve facts are legacy and do not activate in shared mode`
      })()
      + `\nmining posture: ${io.autoActivate === false ? 'REVIEW — mined rules stay inert until you approve them' : 'AUTO — mined rules govern on arrival (revoke is the undo)'}${ancestorsNote}\n`
      + `activation: a session rule reaches its own tree, its continuation children, and its delegated subagents (#52); a parent never inherits from a child\n`
      + `${lineageTruncated ? 'LINEAGE TRUNCATED: the ancestry walk hit its cap, so some ancestors were not consulted\n' : ''}\n`
    if (built.kind === 'refusal') return { kind: 'success', text: `${head}RENDERED: nothing — ${built.reason}` }
    if (built.kind === 'binding-refusal') return { kind: 'error', text: `${head}RENDERED: nothing — ${built.reason}` }
    if (built.kind === 'collision') return { kind: 'error', text: `${head}RENDERED: nothing — ${built.reason}` }
    if (built.kind === 'none') return { kind: 'success', text: `${head}RENDERED: zero rule bytes (an empty tier injects NOTHING — the tape-safe shape)` }
    return {
      kind: 'success',
      text: `${head}RENDERED: ${built.shown.project} project + ${built.shown.session} session rule(s), `
        + `withheld ${built.withheld.project} + ${built.withheld.session}; tokens ${built.tokens}\n\n${built.text}`,
    }
  }

  const optionText = (args: string[], flag: string): string => {
    const i = args.indexOf(flag)
    if (i < 0) return ''
    const out: string[] = []
    for (let j = i + 1; j < args.length; j += 1) {
      const token = args[j]!
      if (token.startsWith('--')) break
      out.push(token)
    }
    return out.join(' ').trim()
  }
  const firstNonFlag = (args: string[]): string => {
    for (const token of args) {
      if (token === '--reason') break
      if (!token.startsWith('--')) return token
    }
    return ''
  }

  if (verb === 'ratify' || (verb === 'revoke' && parts.includes('--shared'))) {
    const args = parts.slice(1)
    const rawId = firstNonFlag(args)
    const id = normalizeIdArg(rawId)
    if (rawId === '' || id === null) return { kind: 'error', text: `${verb} needs a rule id (see /chapters-rule list)` }
    if (verb === 'ratify') {
      const advisory = args.includes('--advisory')
      const binding = args.includes('--binding')
      if (advisory === binding) return { kind: 'error', text: 'ratify needs exactly one of --advisory or --binding' }
    }
    const policy = loadRatificationPolicy(mirror, project.projectKey).policy
    if (policy.projectRuleRatification !== 'shared') {
      return { kind: 'error', text: 'shared ratification mode is not enabled for this pool (projectRuleRatification: local) — no shared record was written' }
    }
    const who = readGitApprover(mirror)
    if (!who.ok || who.approver === undefined) return { kind: 'error', text: `shared ratification refused: ${who.error ?? 'no human git identity'}` }
    const authorityCheck = authorizeApproval({ mirrorDir: mirror, projectKey: project.projectKey, policy, identity: who.approver })
    if (!authorityCheck.ok) return { kind: 'error', text: `shared ratification refused: ${authorityCheck.error ?? 'authority gate failed'}` }
    const knownView = await known()
    const matches = knownView.rows.filter((r) => r.id === id)
    if (matches.length > 1) return idCollisionRefusal(id, matches)
    const row = matches[0]
    if (row === undefined) return { kind: 'error', text: `no rule ${id} in project ${project.slug}` }
    if (row.scope !== 'project') return { kind: 'error', text: `${id} is a SESSION rule; session rules are never ratifiable` }
    if (row.bodySha256 === undefined) return { kind: 'error', text: `cannot bind a shared ratification for ${id}: its project rule file/content hash is not readable here` }
    const ledger = loadRatificationLedger(mirror, project.projectKey)
    if (ledger.malformed.length > 0) return { kind: 'error', text: `shared ratification ledger is malformed: ${ledger.malformed[0]}` }
    const recs = ledger.records.filter((r) => r.ruleId === id)
    const superseded = new Set(recs.flatMap((r) => r.supersedes))
    const terminals = recs.filter((r) => !superseded.has(r.recordId))
    if (verb === 'revoke') {
      if (terminals.length === 0) return { kind: 'error', text: `shared revoke refused: ${id} has no terminal ratification to revoke` }
      if (terminals.every((r) => r.decision === 'revoke')) return { kind: 'error', text: `shared revoke refused: ${id} is already revoked` }
    }
    if (policy.authority === undefined) return { kind: 'error', text: 'shared ratification refused: no configured authority gate' }
    const a = policy.authority
    const record = makeRatificationRecord({
      projectKey: project.projectKey,
      ruleId: id,
      ruleSha256: row.bodySha256,
      decision: verb === 'revoke' ? 'revoke' : 'ratify',
      ...(verb === 'ratify' ? { mode: (args.includes('--binding') ? 'binding' : 'advisory') as RatificationMode } : {}),
      supersedes: terminals.map((r) => r.recordId),
      approver: who.approver.identity,
      authority: {
        mechanism: a.mechanism,
        branch: a.branch,
        ...(a.mechanism === 'codeowners' ? { codeownersPath: a.codeownersPath } : {}),
      },
      at: io.now().toISOString(),
      reason: optionText(args, '--reason'),
    })
    try {
      appendRatificationRecord(mirror, project.projectKey, record)
    } catch (error) {
      return { kind: 'error', text: `shared ratification append failed: ${String((error as Error)?.message ?? error).slice(0, 200)}` }
    }
    await io.syncNow(cwd)
    const after = collectMirrorRules(mirror, project.projectKey, io.harnessId).find((r) => r.id === id)?.shared
    const state = after?.state ?? 'pending'
    const effective = verb === 'revoke' ? state === 'revoked' : state === 'active'
    return {
      kind: 'success',
      text: `${verb === 'revoke' ? 'shared revocation' : 'shared ratification'} record ${record.recordId} appended for ${id}${verb === 'revoke' ? '' : ` (${record.mode ?? '?'})`}; state=${state}${effective ? ' — effective in this pool' : ` — pending/not effective${after?.reason !== undefined ? `: ${after.reason}` : ''}; commit or merge the ledger on the authorized branch, then sync`}`,
    }
  }

  if (verb === 'except' || verb === 'unexcept' || verb === 'override' || verb === 'unoverride') {
    const args = parts.slice(1)
    const rawId = firstNonFlag(args)
    const id = normalizeIdArg(rawId)
    if (rawId === '' || id === null) return { kind: 'error', text: `${verb} needs a rule id (see /chapters-rule list)` }
    const policy = loadRatificationPolicy(mirror, project.projectKey).policy
    if (policy.projectRuleRatification !== 'shared') {
      return { kind: 'error', text: 'shared ratification mode is not enabled for this pool (projectRuleRatification: local) — no local shared-rule fact was written' }
    }
    const knownView = await known()
    const matches = knownView.rows.filter((r) => r.id === id)
    if (matches.length > 1) return idCollisionRefusal(id, matches)
    const row = matches[0]
    if (row === undefined) return { kind: 'error', text: `no rule ${id} in project ${project.slug}` }
    if (row.scope !== 'project') return { kind: 'error', text: `${id} is a SESSION rule; local shared-rule exceptions/overrides apply only to project rules` }
    const at = io.now().toISOString()
    try {
      if (verb === 'unexcept') {
        clearLocalException(mirror, io.harnessId, id, at)
      } else if (verb === 'unoverride') {
        clearLocalOverride(mirror, io.harnessId, id, at)
      } else {
        const s = row.shared
        if (s === undefined || s.recordId === undefined || row.bodySha256 === undefined) {
          return { kind: 'error', text: `${verb} refused: ${id} has no active shared ratification record to bind` }
        }
        if (verb === 'except') {
          if (s.mode !== 'advisory') return { kind: 'error', text: `except refused: ${id} is a binding shared rule — use override if the pool allows it, or a shared revoke` }
          if (s.state !== 'active' && s.state !== 'excepted') return { kind: 'error', text: `except refused: ${id} is not an active advisory shared rule (state=${s.state})` }
          const reason = optionText(args, '--reason')
          if (reason === '') return { kind: 'error', text: 'except needs --reason <text> (the machine-local exception is audited)' }
          appendLocalException(mirror, io.harnessId, { rule: id, recordId: s.recordId, ruleSha256: row.bodySha256, reason, at })
        } else {
          if (s.mode !== 'binding') return { kind: 'error', text: `override refused: ${id} is not a binding shared rule` }
          if (!policy.allowLocalOverride) return { kind: 'error', text: 'override refused: project pool policy does not set allowLocalOverride: true for binding rules' }
          if (s.state !== 'active' && s.state !== 'overridden') return { kind: 'error', text: `override refused: ${id} is not an active binding shared rule (state=${s.state})` }
          const reason = optionText(args, '--reason')
          if (reason === '') return { kind: 'error', text: 'override needs --reason <text> (the local override is audited)' }
          const untilRaw = optionText(args, '--until')
          const untilMs = Date.parse(untilRaw)
          if (untilRaw === '' || !Number.isFinite(untilMs) || untilMs <= io.now().getTime()) return { kind: 'error', text: 'override needs --until <future ISO-8601 time>' }
          appendLocalOverride(mirror, io.harnessId, { rule: id, recordId: s.recordId, ruleSha256: row.bodySha256, reason, at, until: new Date(untilMs).toISOString() })
        }
      }
    } catch (error) {
      return { kind: 'error', text: `${verb} failed: ${String((error as Error)?.message ?? error).slice(0, 160)}` }
    }
    await io.syncNow(cwd)
    const cleared = verb === 'unexcept' || verb === 'unoverride'
    return { kind: 'success', text: cleared
      ? `${verb} cleared the machine-local exception/override for ${id} — shared ledger unchanged`
      : `${verb} recorded for ${id} on this machine — shared ledger unchanged; the head/status reports the machine-local exception/override` }
  }

  if (verb === 'approve' || verb === 'revoke') {
    const rawId = parts[1] ?? ''
    if (rawId === '') return { kind: 'error', text: `${verb} needs a rule id (see /chapters-rule list)` }
    const id = normalizeIdArg(rawId)
    if (id === null) return { kind: 'error', text: `${verb}: not a rule id "${rawId}" — expected <harness>/<number> or a positive number` }
    const knownView = await known()
    const matches = knownView.rows.filter((r) => r.id === id)
    if (matches.length > 1) return idCollisionRefusal(id, matches)
    const row = matches[0]
    if (row === undefined) return { kind: 'error', text: `no rule ${id} in project ${project.slug} — unknown id (list shows what exists)` }
    if (row.scope === 'project' && loadRatificationPolicy(mirror, project.projectKey).policy.projectRuleRatification === 'shared') {
      return verb === 'approve'
        ? { kind: 'error', text: `${id} is governed by the pool's shared ledger — local approve is legacy in shared mode; a human must run /chapters-rule ratify ${id} --advisory|--binding` }
        : { kind: 'error', text: row.shared?.mode === 'binding'
          ? `${id} is a binding shared rule — local revoke cannot remove it; use /chapters-rule override ${id} --until <ISO> --reason <text> (only if the pool allows local overrides) or /chapters-rule revoke --shared ${id}`
          : `${id} is a shared advisory rule — use /chapters-rule except ${id} --reason <text> for a machine-local exception or /chapters-rule revoke --shared ${id} for the pool` }
    }
    // §7.5: a SUGGESTED model rule is exactly what approve is FOR; a marker rule
    // is already active, so approving it would be theatre.
    if (verb === 'approve' && row.scope === 'session' && row.reviewOnly !== true) {
      // §7.1: the session tier does not approve. Promoting it to the shared tier
      // is the human act, and it is a NEW rule file with its own id (§1.3).
      return { kind: 'error', text: `${id} is a SESSION rule already active for this session tree — there is nothing to approve. To make it bind your team: /chapters-rule promote ${id} (creates a proposed project rule; approve it per machine)` }
    }
    try {
      // 'approve' is the verb; 'core' is the status — conflating them writes a
      // fact no resolver recognizes (caught by unit test)
      appendRuleStatusFact(mirror, io.harnessId, { rule: id, status: verb === 'approve' ? 'core' : 'revoked', at: io.now().toISOString() })
    } catch (error) {
      return { kind: 'error', text: `${verb} failed: ${String((error as Error)?.message ?? error).slice(0, 160)}` }
    }
    await io.syncNow(cwd)
    return { kind: 'success', text: verb === 'approve'
      ? row.scope === 'session'
        ? `mined rule ${id} approved — it now governs this session tree (and stays LOCAL: session rules are never staged to the pool)`
        : `rule ${id} is CORE on THIS machine (other machines approve independently) — it will render into continuations from this workspace`
      : row.scope === 'session'
        ? `session rule ${id} revoked on this machine — out of every head in this tree, file bytes untouched (write-once)`
        : `rule ${id} revoked on this machine (out of the notice, still in the repo)` }
  }

  if (verb === 'pin' || verb === 'unpin') {
    const rawId = parts[1] ?? ''
    if (rawId === '') return { kind: 'error', text: `${verb} needs a rule id (see /chapters-rule list)` }
    const id = normalizeIdArg(rawId)
    if (id === null) return { kind: 'error', text: `${verb}: not a rule id "${rawId}" — expected <harness>/<number> or a positive number` }
    const knownView = await known()
    const matches = knownView.rows.filter((r) => r.id === id)
    if (matches.length > 1) return idCollisionRefusal(id, matches)
    if (matches.length === 0) return { kind: 'error', text: `no rule ${id} in project ${project.slug} — unknown id` }
    try {
      // §7.4: a pin is a per-machine FACT, never a rewrite of a write-once file.
      appendRulePinFact(mirror, io.harnessId, { rule: id, pinned: verb === 'pin', at: io.now().toISOString() })
    } catch (error) {
      return { kind: 'error', text: `${verb} failed: ${String((error as Error)?.message ?? error).slice(0, 160)}` }
    }
    await io.syncNow(cwd)
    return { kind: 'success', text: verb === 'pin'
      ? `rule ${id} pinned on this machine — it is rendered into every rebuilt head regardless of caps or topicality (ground rules are OLD; ranking would evict them)`
      : `rule ${id} unpinned on this machine — it now competes for a capped slot by relevance` }
  }

  const depsRoute = (): string => {
    const cur = io.settings?.get('enrichment.route') ?? ''
    return cur === '' ? 'the conversation route' : `the ${cur} route`
  }

  if (verb === 'model') {
    // §7.5: rule mining may deserve a better model than annotation does. Persisted
    // in the shared settings table so both planes see it, exactly like the
    // enrichment override; `clear` falls back to the conversation route. P1 #785
    // mining is its own dedicated call either way.
    if (io.settings === undefined) return { kind: 'error', text: 'the settings table is unavailable on this plane' }
    const arg = parts[1] ?? ''
    if (arg === '') {
      const cur = io.settings.get('rules.model') ?? ''
      return { kind: 'success', text: cur === ''
        ? `rules.model: (unset) — dedicated mining uses the conversation route (${depsRoute()})`
        : `rules.model: ${cur} — dedicated mining uses this route` }
    }
    try {
      await io.settings.put('rules.model', arg === 'clear' ? '' : arg)
    } catch (error) {
      return { kind: 'error', text: `model failed: ${String((error as Error)?.message ?? error).slice(0, 160)}` }
    }
    return { kind: 'success', text: arg === 'clear'
      ? 'rules.model cleared — dedicated mining uses the conversation route again'
      : `rules.model set to ${arg} — dedicated mining uses this route` }
  }

  if (verb === 'conflicts') {
    if (io.ask === undefined) return { kind: 'error', text: 'conflicts needs the conversation model route (not available on this plane)' }
    const knownView = await known()
    const rows = knownView.rows.filter((r) => (r.scope === 'project' && r.status === 'core') || r.active === true)
    const activeIds = new Set(rows.map((r) => r.id))
    const activeCollisions = knownView.collisions.filter((c) => activeIds.has(c.id))
    if (activeCollisions.length > 0) {
      return { kind: 'error', text: `rule id collision in the active set: ${formatRuleCollisions(activeCollisions)} — refusing to compare ambiguous rules` }
    }
    if (rows.length < 2) return { kind: 'success', text: `only ${rows.length} active rule(s) — nothing to compare yet` }
    const listing = rows.map((r) => `[${r.id}] (${r.scope}/${r.category}) ${r.body.replace(/\s+/g, ' ')}`).join('\n')
    const prompt = 'These are the rules currently governing one agent session. Report ONLY genuine contradictions — pairs where following one means breaking the other — as lines "CONFLICT: <idA> vs <idB> — <one sentence>". Say "NO CONFLICTS" if there are none. Do not rewrite or merge any rule; do not add advice.\n\n' + listing
    try {
      const answer = await io.ask(prompt)
      const found = /CONFLICT:/i.test(answer)
      return { kind: 'success', text: `${found ? 'conflicts reported (nothing was changed — rule files are write-once; resolve with approve/revoke):' : 'no contradictions reported (nothing was changed):'}\n${answer.trim().slice(0, 2000)}` }
    } catch (error) {
      return { kind: 'error', text: `conflicts call failed: ${String((error as Error)?.message ?? error).slice(0, 160)}` }
    }
  }

  return { kind: 'success', text: HELP }
}
