/**
 * P0 #784 — operator migration for collided local SESSION rule ids.
 *
 * The contract lives in docs/knowledge-repo.md (Amendment 2026-12-21). In
 * short: duplicate `<harness>/<number>` files cannot be resolved by choosing a
 * winner silently. This module offers a read-only plan (the default), a
 * journaled apply that keeps every original in quarantine and writes a new
 * successor under a fresh number, and a verified rollback. It never touches the
 * shared mirror or project-scoped files and never runs automatically.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { sha256 } from './render.ts'
import {
  canonicalRuleNumber, loadRulePins, loadRuleStatusFacts, normalizeRuleId, parseRuleFile,
  renderRuleFile, ruleSlug, type RuleRecord, type ParsedRule,
} from './rules.ts'

export interface MigrationCollision {
  id: string
  paths: string[]
}

export interface MigrationAmbiguousFact {
  id: string
  facts: string[]
}

export interface MigrationItemPlan {
  fromId: string
  fromPath: string
  toId: string
  toPath: string
  quarantinePath: string
  originalSha256: string
  successorSha256: string
  bodySha256: string
  /** internal execution details (never journaled) */
  fromAbs: string
  toAbs: string
  quarantineAbs: string
  successorText: string
}

export interface MigrationPlan {
  migrationId: string
  storeDir: string
  collisionGroups: Array<{ id: string; survivor: string; paths: string[] }>
  items: MigrationItemPlan[]
  outOfScope: MigrationCollision[]
  ambiguousFacts: MigrationAmbiguousFact[]
  warnings: string[]
}

export interface MigrationPlanOptions {
  storeDir: string
  mirrorDir?: string | undefined
  records?: Iterable<[string, RuleRecord]> | undefined
  now?: (() => string) | undefined
  migrationId?: string | undefined
}

export interface MigrationApplyResult {
  ok: boolean
  error?: string
  migrationId?: string
  applied?: number
  journalPath?: string
  idempotent?: boolean
}

export interface MigrationRollbackResult {
  ok: boolean
  error?: string
  migrationId?: string
  restored?: number
  idempotent?: boolean
}

interface ScannedRule {
  absPath: string
  relPath: string
  harness: string
  rule: ParsedRule
  text: string
}

interface JournalEvent {
  v: number
  event: string
  at?: string
  [key: string]: unknown
}

const posixRel = (p: string): string => p.split(path.sep).join('/')
const absFromRel = (storeDir: string, rel: string): string => path.join(storeDir, ...rel.split('/'))

const newId = (now: string): string => {
  const stamp = now.replace(/[^0-9A-Za-z]/g, '').slice(0, 20) || 'migration'
  return `${stamp}-${randomBytes(4).toString('hex')}`
}

function scanLocalRules(storeDir: string): ScannedRule[] {
  const root = path.join(storeDir, 'rules')
  if (!fs.existsSync(root)) return []
  const out: ScannedRule[] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!e.name.endsWith('.md')) continue
      let text: string
      let rule: ParsedRule | null
      try {
        text = fs.readFileSync(p, 'utf8')
        rule = parseRuleFile(text)
      } catch {
        continue
      }
      if (rule === null || rule.number < 1) continue
      out.push({
        absPath: p,
        relPath: posixRel(path.relative(storeDir, p)),
        harness: path.basename(path.dirname(p)),
        rule,
        text,
      })
    }
  }
  walk(root)
  return out
}

function collisionGroups(rules: readonly ScannedRule[]): Array<{ id: string; paths: string[]; rules: ScannedRule[] }> {
  const byId = new Map<string, ScannedRule[]>()
  for (const r of rules) {
    const id = `${r.harness}/${canonicalRuleNumber(r.rule.number)}`
    const list = byId.get(id) ?? []
    list.push(r)
    byId.set(id, list)
  }
  return [...byId.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([id, list]) => ({
      id,
      paths: list.map((r) => r.relPath).sort(),
      rules: [...list].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0)),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function maxNumbers(records: Iterable<[string, RuleRecord]>, rules: readonly ScannedRule[]): Map<string, number> {
  const max = new Map<string, number>()
  const bump = (harness: string, n: number): void => {
    if (n > (max.get(harness) ?? 0)) max.set(harness, n)
  }
  for (const r of rules) bump(r.harness, r.rule.number)
  for (const [id] of records) {
    const parsed = normalizeRuleId(id)
    if (parsed !== null) bump(parsed.harness, parsed.number)
  }
  return max
}

function ambiguousFactsFor(mirrorDir: string | undefined, groups: readonly { id: string; paths: string[] }[]): MigrationAmbiguousFact[] {
  if (mirrorDir === undefined) return []
  const out: MigrationAmbiguousFact[] = []
  for (const g of groups) {
    const slash = g.id.indexOf('/')
    const harness = slash > 0 ? g.id.slice(0, slash) : ''
    if (harness === '') continue
    const facts: string[] = []
    if (loadRuleStatusFacts(mirrorDir, harness).has(g.id)) facts.push('rule-status')
    if (loadRulePins(mirrorDir, harness).has(g.id)) facts.push('rule-pin')
    if (facts.length > 0) out.push({ id: g.id, facts })
  }
  return out
}

function successorText(rule: ParsedRule, number: number, at: string): string {
  return renderRuleFile({
    number,
    category: rule.category,
    title: rule.title,
    sourceSession: rule.sourceSession,
    at: rule.authoredAt || at,
    body: rule.body,
    scope: rule.scope,
    session: rule.session,
    derivedFrom: rule.derivedFrom,
    pinned: rule.pinned,
    reviewOnly: rule.reviewOnly,
    basis: rule.basis,
    chapter: rule.chapter,
    status: rule.fileStatus,
  })
}

export function planRuleIdMigration(opts: MigrationPlanOptions): MigrationPlan {
  const now = opts.now ?? (() => new Date().toISOString())
  const nowText = now()
  const migrationId = opts.migrationId ?? newId(nowText)
  const storeDir = path.resolve(opts.storeDir)
  const scanned = scanLocalRules(storeDir)
  const allGroups = collisionGroups(scanned)
  const collisionGroupsOut: Array<{ id: string; survivor: string; paths: string[] }> = []
  const outOfScope: MigrationCollision[] = []
  const warnings: string[] = []
  const sessionGroups: Array<{ id: string; rules: ScannedRule[] }> = []

  for (const g of allGroups) {
    collisionGroupsOut.push({ id: g.id, survivor: g.paths[0]!, paths: g.paths })
    const scopes = new Set(g.rules.map((r) => r.rule.scope))
    if (scopes.size > 1 || scopes.has('project')) {
      outOfScope.push({ id: g.id, paths: g.paths })
      warnings.push(`out-of-scope collision ${g.id} (project-scoped): ${g.paths.join(' | ')} — left untouched; project collisions travel through the shared pool`)
      continue
    }
    sessionGroups.push({ id: g.id, rules: g.rules })
  }

  const max = maxNumbers(opts.records ?? [], scanned)
  const items: MigrationItemPlan[] = []
  const plannedTargets = new Set<string>()
  for (const g of sessionGroups) {
    for (const original of g.rules.slice(1)) {
      const harness = original.harness
      let n = (max.get(harness) ?? 0) + 1
      let toRel = ''
      let toAbs = ''
      do {
        toRel = `rules/${harness}/${canonicalRuleNumber(n)}-${ruleSlug(original.rule.category, original.rule.title)}.md`
        toAbs = absFromRel(storeDir, toRel)
        if (fs.existsSync(toAbs) || plannedTargets.has(toRel)) n += 1
      } while (fs.existsSync(toAbs) || plannedTargets.has(toRel))
      max.set(harness, n)
      plannedTargets.add(toRel)
      const text = successorText(original.rule, n, nowText)
      const quarantineRel = `rule-migrations/${migrationId}/quarantine/${original.relPath}`
      items.push({
        fromId: g.id,
        fromPath: original.relPath,
        toId: `${harness}/${canonicalRuleNumber(n)}`,
        toPath: toRel,
        quarantinePath: quarantineRel,
        originalSha256: sha256(original.text),
        successorSha256: sha256(text),
        bodySha256: sha256(original.rule.body),
        fromAbs: original.absPath,
        toAbs,
        quarantineAbs: absFromRel(storeDir, quarantineRel),
        successorText: text,
      })
    }
  }

  const ambiguousFacts = ambiguousFactsFor(opts.mirrorDir, allGroups)
  if (ambiguousFacts.length > 0) {
    warnings.push(`ambiguous curation facts for collided id(s): ${ambiguousFacts.map((f) => `${f.id} (${f.facts.join(', ')})`).join('; ')} — facts stay on the survivor; successors receive none`)
  }
  return { migrationId, storeDir, collisionGroups: collisionGroupsOut, items, outOfScope, ambiguousFacts, warnings }
}

export function formatMigrationPlan(plan: MigrationPlan): string {
  const lines: string[] = ['rule id migration dry-run — read-only, no files written']
  if (plan.collisionGroups.length === 0) {
    lines.push('no duplicate rule ids in local session rules — nothing to migrate')
    return lines.join('\n')
  }
  lines.push(`${plan.collisionGroups.length} collided id(s); ${plan.items.length} session file(s) would be renumbered by migration ${plan.migrationId}`)
  for (const g of plan.collisionGroups) lines.push(`- ${g.id} — survivor ${g.survivor}; files: ${g.paths.join(' | ')}`)
  for (const item of plan.items) lines.push(`  ${item.fromPath} -> ${item.toPath} (${item.toId})`)
  for (const warning of plan.warnings) lines.push(`WARNING: ${warning}`)
  lines.push(`journal would live at ${path.join(plan.storeDir, 'rule-migrations', plan.migrationId, 'journal.jsonl')}`)
  return lines.join('\n')
}

function appendJournal(journalPath: string, event: JournalEvent): void {
  const fd = fs.openSync(journalPath, 'a')
  try {
    fs.writeSync(fd, JSON.stringify(event) + '\n')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function readJournal(journalPath: string): JournalEvent[] {
  const out: JournalEvent[] = []
  for (const line of fs.readFileSync(journalPath, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try { out.push(JSON.parse(line) as JournalEvent) } catch { return [] }
  }
  return out
}

function journalComplete(events: readonly JournalEvent[]): boolean {
  if (events.some((e) => e.event === 'migration-end' && e.status === 'complete')) return true
  const rollbackEnd = [...events].reverse().find((e) => e.event === 'rollback-end')
  return rollbackEnd?.status === 'complete'
}

function incompleteJournals(storeDir: string): string[] {
  const root = path.join(storeDir, 'rule-migrations')
  if (!fs.existsSync(root)) return []
  const out: string[] = []
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const journal = path.join(root, e.name, 'journal.jsonl')
    if (!fs.existsSync(journal)) continue
    const events = readJournal(journal)
    if (events.length > 0 && !journalComplete(events)) out.push(e.name)
  }
  return out.sort()
}

function lockApply(storeDir: string, migrationId: string, now: string): string | null {
  const root = path.join(storeDir, 'rule-migrations')
  fs.mkdirSync(root, { recursive: true })
  const lock = path.join(root, '.lock')
  try {
    fs.writeFileSync(lock, JSON.stringify({ migrationId, pid: process.pid, at: now }) + '\n', { flag: 'wx' })
    return lock
  } catch {
    return null
  }
}

export function applyRuleIdMigration(opts: MigrationPlanOptions & { allowAmbiguousFacts?: boolean | undefined }): MigrationApplyResult {
  const now = opts.now ?? (() => new Date().toISOString())
  const migrationId = opts.migrationId ?? newId(now())
  const plan = planRuleIdMigration({ ...opts, migrationId })
  if (plan.outOfScope.length > 0) {
    return { ok: false, error: `out-of-scope project collision(s): ${plan.outOfScope.map((c) => `${c.id} -> ${c.paths.join(' | ')}`).join('; ')}` }
  }
  const incomplete = incompleteJournals(plan.storeDir)
  if (incomplete.length > 0) {
    return { ok: false, error: `incomplete migration journal(s) exist: ${incomplete.join(', ')} — rollback or resolve them before applying another migration` }
  }
  if (plan.items.length === 0) {
    if (fs.existsSync(path.join(plan.storeDir, 'rule-migrations', '.lock'))) {
      return { ok: false, error: 'another rule-id migration is already applying (lock exists)' }
    }
    return { ok: true, idempotent: true, applied: 0, migrationId }
  }
  if (plan.ambiguousFacts.length > 0 && opts.allowAmbiguousFacts !== true) {
    return { ok: false, error: `ambiguous curation facts on collided id(s): ${plan.ambiguousFacts.map((f) => `${f.id} (${f.facts.join(', ')})`).join('; ')} — resolve them or pass --allow-ambiguous-facts (facts stay on the survivor)` }
  }
  const lock = lockApply(plan.storeDir, migrationId, now())
  if (lock === null) return { ok: false, error: 'another rule-id migration is already applying (lock exists)' }
  const migrationDir = path.join(plan.storeDir, 'rule-migrations', migrationId)
  const journalPath = path.join(migrationDir, 'journal.jsonl')
  let applied = 0
  try {
    fs.mkdirSync(migrationDir, { recursive: true })
    appendJournal(journalPath, {
      v: 1, event: 'migration-start', at: now(), migrationId, storeRoot: plan.storeDir,
      counts: { collisions: plan.collisionGroups.length, items: plan.items.length },
    })
    for (const fact of plan.ambiguousFacts) {
      appendJournal(journalPath, { v: 1, event: 'warning', at: now(), kind: 'ambiguous-curation-fact', ruleId: fact.id, facts: fact.facts })
    }
    for (const item of plan.items) {
      const originalText = fs.readFileSync(item.fromAbs, 'utf8')
      if (sha256(originalText) !== item.originalSha256) {
        throw new Error(`original changed before migration: ${item.fromPath}`)
      }
      appendJournal(journalPath, {
        v: 1, event: 'item-intent', at: now(), fromId: item.fromId, fromPath: item.fromPath,
        toId: item.toId, toPath: item.toPath, quarantinePath: item.quarantinePath,
        originalSha256: item.originalSha256, successorSha256: item.successorSha256, bodySha256: item.bodySha256,
      })
      fs.mkdirSync(path.dirname(item.quarantineAbs), { recursive: true })
      fs.copyFileSync(item.fromAbs, item.quarantineAbs)
      if (sha256(fs.readFileSync(item.quarantineAbs, 'utf8')) !== item.originalSha256) {
        throw new Error(`quarantine hash mismatch for ${item.fromPath}`)
      }
      appendJournal(journalPath, { v: 1, event: 'item-quarantined', at: now(), quarantinePath: item.quarantinePath, sha256: item.originalSha256 })
      fs.mkdirSync(path.dirname(item.toAbs), { recursive: true })
      fs.writeFileSync(item.toAbs, item.successorText, { flag: 'wx' })
      if (sha256(fs.readFileSync(item.toAbs, 'utf8')) !== item.successorSha256) {
        throw new Error(`successor hash mismatch for ${item.toPath}`)
      }
      appendJournal(journalPath, { v: 1, event: 'item-written', at: now(), toPath: item.toPath, sha256: item.successorSha256 })
      if (sha256(fs.readFileSync(item.fromAbs, 'utf8')) !== item.originalSha256) {
        throw new Error(`original changed before unlink: ${item.fromPath}`)
      }
      fs.unlinkSync(item.fromAbs)
      appendJournal(journalPath, { v: 1, event: 'item-done', at: now(), fromPath: item.fromPath })
      applied += 1
    }
    appendJournal(journalPath, { v: 1, event: 'migration-end', at: now(), status: 'complete', applied })
    return { ok: true, applied, migrationId, journalPath }
  } catch (error) {
    try {
      appendJournal(journalPath, { v: 1, event: 'migration-end', at: now(), status: 'failed', applied, error: String((error as Error)?.message ?? error).slice(0, 300) })
    } catch { /* the original failure is still returned */ }
    return { ok: false, error: String((error as Error)?.message ?? error).slice(0, 300), migrationId, journalPath }
  } finally {
    try { fs.unlinkSync(lock) } catch { /* already gone */ }
  }
}

export function rollbackRuleIdMigration(opts: { storeDir: string; migrationId: string; now?: (() => string) | undefined }): MigrationRollbackResult {
  const now = opts.now ?? (() => new Date().toISOString())
  if (!/^[A-Za-z0-9._-]+$/.test(opts.migrationId)) return { ok: false, error: `invalid migration id "${opts.migrationId}"` }
  const storeDir = path.resolve(opts.storeDir)
  const migrationDir = path.join(storeDir, 'rule-migrations', opts.migrationId)
  const journalPath = path.join(migrationDir, 'journal.jsonl')
  if (!fs.existsSync(journalPath)) return { ok: false, error: `no journal for migration ${opts.migrationId}` }
  const events = readJournal(journalPath)
  if (events.length === 0) return { ok: false, error: `journal for ${opts.migrationId} is empty or unreadable` }
  const lastEnd = [...events].reverse().find((e) => e.event === 'rollback-end')
  if (lastEnd?.status === 'complete') return { ok: true, idempotent: true, restored: 0, migrationId: opts.migrationId }
  const lock = lockApply(storeDir, opts.migrationId, now())
  if (lock === null) return { ok: false, error: 'another rule-id migration is already applying or rolling back (lock exists)' }
  try {
    appendJournal(journalPath, { v: 1, event: 'rollback-start', at: now(), migrationId: opts.migrationId })
    const intents = events.filter((e) => e.event === 'item-intent').reverse()
    let restored = 0
    for (const intent of intents) {
      const fromPath = String(intent.fromPath ?? '')
      const toPath = String(intent.toPath ?? '')
      const quarantinePath = String(intent.quarantinePath ?? '')
      const originalSha = String(intent.originalSha256 ?? '')
      const successorSha = String(intent.successorSha256 ?? '')
      if (fromPath === '' || toPath === '' || quarantinePath === '' || originalSha === '' || successorSha === '') {
        appendJournal(journalPath, { v: 1, event: 'rollback-refused', at: now(), reason: 'malformed item-intent' })
        appendJournal(journalPath, { v: 1, event: 'rollback-end', at: now(), status: 'refused' })
        return { ok: false, error: 'journal contains a malformed item-intent', migrationId: opts.migrationId, restored }
      }
      const fromAbs = absFromRel(storeDir, fromPath)
      const toAbs = absFromRel(storeDir, toPath)
      const quarantineAbs = absFromRel(storeDir, quarantinePath)
      const rolledBackAbs = absFromRel(storeDir, path.posix.join('rule-migrations', opts.migrationId, 'rolled-back', toPath))
      const written = events.some((e) => e.event === 'item-written' && e.toPath === toPath)
      const refuse = (reason: string): MigrationRollbackResult => {
        appendJournal(journalPath, { v: 1, event: 'rollback-refused', at: now(), fromPath, reason })
        appendJournal(journalPath, { v: 1, event: 'rollback-end', at: now(), status: 'refused' })
        return { ok: false, error: `${reason} (${fromPath})`, migrationId: opts.migrationId, restored }
      }
      const hashOf = (p: string): string | null => {
        try { return sha256(fs.readFileSync(p, 'utf8')) } catch { return null }
      }
      const originalNow = hashOf(fromAbs)
      if (originalNow !== null && originalNow !== originalSha) return refuse('original path holds different bytes; refusing to overwrite')
      const successorNow = written ? hashOf(toAbs) : null
      if (successorNow !== null && successorNow !== successorSha) return refuse('successor changed after migration; refusing to remove or overwrite')
      if (originalNow === null) {
        const quarantineNow = hashOf(quarantineAbs)
        if (quarantineNow !== originalSha) return refuse('original is missing and quarantine is absent or corrupt')
      }
      const rolledBackNow = written ? hashOf(rolledBackAbs) : null
      if (rolledBackNow !== null && rolledBackNow !== successorSha) return refuse('rolled-back destination holds different bytes')
      if (successorNow !== null) {
        fs.mkdirSync(path.dirname(rolledBackAbs), { recursive: true })
        if (rolledBackNow === null) fs.renameSync(toAbs, rolledBackAbs)
        else fs.unlinkSync(toAbs)
      }
      if (originalNow === null) {
        fs.mkdirSync(path.dirname(fromAbs), { recursive: true })
        fs.writeFileSync(fromAbs, fs.readFileSync(quarantineAbs), { flag: 'wx' })
        if (hashOf(fromAbs) !== originalSha) return refuse('restored original hash mismatch')
      }
      appendJournal(journalPath, { v: 1, event: 'rollback-item-done', at: now(), fromPath, toPath })
      restored += 1
    }
    appendJournal(journalPath, { v: 1, event: 'rollback-end', at: now(), status: 'complete', restored })
    return { ok: true, restored, migrationId: opts.migrationId }
  } catch (error) {
    try { appendJournal(journalPath, { v: 1, event: 'rollback-end', at: now(), status: 'refused', error: String((error as Error)?.message ?? error).slice(0, 300) }) } catch { /* preserve original error */ }
    return { ok: false, error: String((error as Error)?.message ?? error).slice(0, 300), migrationId: opts.migrationId }
  } finally {
    try { fs.unlinkSync(lock) } catch { /* already gone */ }
  }
}
