/**
 * #803 — opt-in shared project-rule ratification.
 *
 * A shared approval is an append-only ledger record in the project pool,
 * bound to one rule id + content hash. The design contract lives in
 * docs/knowledge-repo.md (Amendment 2026-12-22). This module owns the ledger,
 * policy, local exception/override facts, authority checks and deterministic
 * effective-state resolution. Local mode is untouched: when the pool policy is
 * absent or `local`, none of this participates in activation.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { sha256 } from './render.ts'

export type RatificationMode = 'advisory' | 'binding'
export type RatificationDecision = 'ratify' | 'revoke'
export type SharedState =
  | 'none'
  | 'active'
  | 'revoked'
  | 'excepted'
  | 'overridden'
  | 'conflict'
  | 'hash-mismatch'
  | 'missing'
  | 'unverified'
  | 'pending'
  | 'malformed'
export type GateState = 'local' | 'ok' | 'pending' | 'unverified'

export interface RatificationAuthority {
  mechanism: 'maintainer' | 'codeowners'
  branch: string
  approvers: string[]
  codeownersPath: string
}

export interface RatificationPolicy {
  v: number
  projectRuleRatification: 'local' | 'shared'
  allowLocalOverride: boolean
  authority?: RatificationAuthority | undefined
  error?: string | undefined
}

export interface RecordAuthority {
  mechanism: 'maintainer' | 'codeowners'
  branch: string
  codeownersPath?: string | undefined
}

export interface RatificationRecord {
  v: number
  recordId: string
  projectKey: string
  ruleId: string
  ruleSha256: string
  decision: RatificationDecision
  mode?: RatificationMode | undefined
  supersedes: string[]
  approver: string
  authority: RecordAuthority
  at: string
  reason: string
}

export interface LedgerRead {
  records: RatificationRecord[]
  malformed: string[]
  duplicates: string[]
}
export interface PolicyRead {
  policy: RatificationPolicy
  error?: string | undefined
}
export interface AuthorityGate {
  state: GateState
  ok: boolean
  reason?: string | undefined
  branch?: string | undefined
  ledgerCommit?: string | undefined
}
export interface SharedLocalException {
  active: boolean
  recordId?: string | undefined
  ruleSha256?: string | undefined
  reason: string
  at: string
}
export interface SharedLocalOverride {
  active: boolean
  recordId?: string | undefined
  ruleSha256?: string | undefined
  reason: string
  at: string
  until: string
}
export interface SharedRuleInput {
  id: string
  bodySha256: string
}
export interface SharedRuleState {
  state: SharedState
  mode?: RatificationMode | undefined
  recordId?: string | undefined
  reason?: string | undefined
  localException?: SharedLocalException | undefined
  localOverride?: SharedLocalOverride | undefined
  diagnostics: string[]
}
export interface SharedResolution {
  mode: 'local' | 'shared'
  policy: RatificationPolicy
  policyError?: string | undefined
  gate: AuthorityGate
  rules: Map<string, SharedRuleState>
  diagnostics: string[]
}

export const RATIFICATION_POLICY_FILE = 'ratification-policy.json'
export const RATIFICATION_LEDGER_FILE = 'ratifications.jsonl'

export function ratificationPaths(mirrorDir: string, projectKey: string): {
  root: string
  policy: string
  ledger: string
  policyRel: string
  ledgerRel: string
} {
  const root = path.join(mirrorDir, 'rules', projectKey)
  return {
    root,
    policy: path.join(root, RATIFICATION_POLICY_FILE),
    ledger: path.join(root, RATIFICATION_LEDGER_FILE),
    policyRel: path.posix.join('rules', projectKey, RATIFICATION_POLICY_FILE),
    ledgerRel: path.posix.join('rules', projectKey, RATIFICATION_LEDGER_FILE),
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** canonical JSON: sorted object keys, no undefined fields; used only for record identity */
export function canonicalJson(value: unknown): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon)
    if (isObject(v)) {
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(v).sort()) {
        if (v[key] !== undefined) out[key] = canon(v[key])
      }
      return out
    }
    return v
  }
  return JSON.stringify(canon(value))
}

export function recordIdOf(fields: Omit<RatificationRecord, 'recordId'>): string {
  return sha256(canonicalJson(fields))
}

function parseRecord(projectKey: string, raw: unknown): { record?: RatificationRecord; error?: string } {
  if (!isObject(raw)) return { error: 'record is not a JSON object' }
  const rec = raw
  if (rec.v !== 1) return { error: 'record schema version is not 1' }
  if (rec.projectKey !== projectKey) return { error: `record projectKey does not match this pool` }
  if (typeof rec.ruleId !== 'string' || rec.ruleId === '') return { error: 'record ruleId is missing' }
  if (typeof rec.ruleSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(rec.ruleSha256)) return { error: 'record ruleSha256 is not a 64-hex hash' }
  if (rec.decision !== 'ratify' && rec.decision !== 'revoke') return { error: 'record decision is not ratify/revoke' }
  if (rec.decision === 'ratify' && rec.mode !== 'advisory' && rec.mode !== 'binding') return { error: 'ratify record needs mode advisory|binding' }
  if (rec.mode !== undefined && rec.mode !== 'advisory' && rec.mode !== 'binding') return { error: 'record mode is invalid' }
  if (!Array.isArray(rec.supersedes) || !rec.supersedes.every((x) => typeof x === 'string' && x !== '')) return { error: 'record supersedes must be an array of record ids' }
  if (typeof rec.approver !== 'string' || rec.approver.trim() === '') return { error: 'record approver is missing' }
  if (!isObject(rec.authority)) return { error: 'record authority is missing' }
  const authority = rec.authority
  if (authority.mechanism !== 'maintainer' && authority.mechanism !== 'codeowners') return { error: 'record authority mechanism is invalid' }
  if (typeof authority.branch !== 'string' || authority.branch === '') return { error: 'record authority branch is missing' }
  if (authority.codeownersPath !== undefined && typeof authority.codeownersPath !== 'string') return { error: 'record authority codeownersPath is invalid' }
  if (typeof rec.at !== 'string') return { error: 'record at is missing' }
  if (typeof rec.reason !== 'string') return { error: 'record reason is missing' }
  if (typeof rec.recordId !== 'string' || !/^[0-9a-f]{64}$/.test(rec.recordId)) return { error: 'record recordId is missing or malformed' }
  const fields: Omit<RatificationRecord, 'recordId'> = {
    v: 1,
    projectKey,
    ruleId: rec.ruleId,
    ruleSha256: rec.ruleSha256,
    decision: rec.decision,
    ...(rec.mode !== undefined ? { mode: rec.mode } : {}),
    supersedes: rec.supersedes,
    approver: rec.approver.trim(),
    authority: {
      mechanism: authority.mechanism,
      branch: authority.branch,
      ...(typeof authority.codeownersPath === 'string' ? { codeownersPath: authority.codeownersPath } : {}),
    },
    at: rec.at,
    reason: rec.reason,
  }
  if (recordIdOf(fields) !== rec.recordId) return { error: `recordId does not match the canonical record (${rec.recordId})` }
  return { record: { ...fields, recordId: rec.recordId } }
}

export function loadRatificationPolicy(mirrorDir: string, projectKey: string): PolicyRead {
  const local: RatificationPolicy = { v: 1, projectRuleRatification: 'local', allowLocalOverride: false }
  if (projectKey === '') return { policy: local }
  const { policy: file } = ratificationPaths(mirrorDir, projectKey)
  if (!fs.existsSync(file)) return { policy: local }
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return { policy: local, error: 'ratification-policy.json is not valid JSON; shared mode is not enabled' }
  }
  if (!isObject(raw)) return { policy: local, error: 'ratification-policy.json must be an object; shared mode is not enabled' }
  if (raw.projectRuleRatification === 'local') {
    const allow = raw.allowLocalOverride === true
    return { policy: { v: 1, projectRuleRatification: 'local', allowLocalOverride: allow } }
  }
  if (raw.projectRuleRatification !== 'shared') {
    return { policy: local, error: 'ratification-policy.json has no projectRuleRatification: shared; shared mode is not enabled' }
  }
  const allowLocalOverride = raw.allowLocalOverride === true
  const a = raw.authority
  if (!isObject(a)) {
    return { policy: { v: 1, projectRuleRatification: 'shared', allowLocalOverride }, error: 'shared mode requires an authority object' }
  }
  if (a.mechanism !== 'maintainer' && a.mechanism !== 'codeowners') {
    return { policy: { v: 1, projectRuleRatification: 'shared', allowLocalOverride }, error: 'shared mode authority.mechanism must be maintainer or codeowners' }
  }
  if (typeof a.branch !== 'string' || a.branch === '') {
    return { policy: { v: 1, projectRuleRatification: 'shared', allowLocalOverride }, error: 'shared mode authority.branch is required' }
  }
  if (a.mechanism === 'maintainer') {
    if (!Array.isArray(a.approvers) || a.approvers.length === 0 || !a.approvers.every((x) => typeof x === 'string' && x.trim() !== '')) {
      return { policy: { v: 1, projectRuleRatification: 'shared', allowLocalOverride }, error: 'maintainer authority requires a non-empty approvers list' }
    }
    return {
      policy: {
        v: 1, projectRuleRatification: 'shared', allowLocalOverride,
        authority: { mechanism: 'maintainer', branch: a.branch, approvers: a.approvers.map((x) => (x as string).trim()), codeownersPath: '' },
      },
    }
  }
  const codeownersPath = typeof a.codeownersPath === 'string' && a.codeownersPath.trim() !== '' ? a.codeownersPath.trim() : 'CODEOWNERS'
  return {
    policy: {
      v: 1, projectRuleRatification: 'shared', allowLocalOverride,
      authority: { mechanism: 'codeowners', branch: a.branch, approvers: [], codeownersPath },
    },
  }
}

export function loadRatificationLedger(mirrorDir: string, projectKey: string): LedgerRead {
  const { ledger } = ratificationPaths(mirrorDir, projectKey)
  if (!fs.existsSync(ledger)) return { records: [], malformed: [], duplicates: [] }
  const records: RatificationRecord[] = []
  const malformed: string[] = []
  const duplicates: string[] = []
  const seen = new Set<string>()
  const lines = fs.readFileSync(ledger, 'utf8').split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim()
    if (line === '') continue
    let raw: unknown
    try { raw = JSON.parse(line) } catch { malformed.push(`line ${i + 1}: not valid JSON`); continue }
    const parsed = parseRecord(projectKey, raw)
    if (parsed.record === undefined) { malformed.push(`line ${i + 1}: ${parsed.error ?? 'malformed record'}`); continue }
    if (seen.has(parsed.record.recordId)) { duplicates.push(`line ${i + 1}: duplicate recordId ${parsed.record.recordId}`); continue }
    seen.add(parsed.record.recordId)
    records.push(parsed.record)
  }
  return { records, malformed, duplicates }
}

/** Build one immutable record; the caller has already checked policy/authority. */
export function makeRatificationRecord(input: {
  projectKey: string
  ruleId: string
  ruleSha256: string
  decision: RatificationDecision
  mode?: RatificationMode | undefined
  supersedes: string[]
  approver: string
  authority: RecordAuthority
  at: string
  reason: string
}): RatificationRecord {
  const fields: Omit<RatificationRecord, 'recordId'> = {
    v: 1,
    projectKey: input.projectKey,
    ruleId: input.ruleId,
    ruleSha256: input.ruleSha256,
    decision: input.decision,
    ...(input.mode !== undefined ? { mode: input.mode } : {}),
    supersedes: [...new Set(input.supersedes)].sort(),
    approver: input.approver.trim(),
    authority: {
      mechanism: input.authority.mechanism,
      branch: input.authority.branch,
      ...(input.authority.codeownersPath !== undefined ? { codeownersPath: input.authority.codeownersPath } : {}),
    },
    at: input.at,
    reason: input.reason,
  }
  return { ...fields, recordId: recordIdOf(fields) }
}

export function appendRatificationRecord(mirrorDir: string, projectKey: string, record: RatificationRecord): void {
  const { root, ledger } = ratificationPaths(mirrorDir, projectKey)
  fs.mkdirSync(root, { recursive: true })
  fs.appendFileSync(ledger, canonicalJson(record) + '\n')
}

function stableAppendCuration(mirrorDir: string, harnessId: string, fact: Record<string, unknown>): void {
  const dir = path.join(mirrorDir, 'edits', harnessId)
  fs.mkdirSync(dir, { recursive: true })
  fs.appendFileSync(path.join(dir, 'curation.jsonl'), JSON.stringify(fact) + '\n')
}

export function appendLocalException(mirrorDir: string, harnessId: string, fact: {
  rule: string; recordId: string; ruleSha256: string; reason: string; at: string
}): void {
  stableAppendCuration(mirrorDir, harnessId, { type: 'rule-exception', ...fact })
}
export function clearLocalException(mirrorDir: string, harnessId: string, rule: string, at: string): void {
  stableAppendCuration(mirrorDir, harnessId, { type: 'rule-exception-clear', rule, at })
}
export function appendLocalOverride(mirrorDir: string, harnessId: string, fact: {
  rule: string; recordId: string; ruleSha256: string; reason: string; at: string; until: string
}): void {
  stableAppendCuration(mirrorDir, harnessId, { type: 'rule-override', ...fact })
}
export function clearLocalOverride(mirrorDir: string, harnessId: string, rule: string, at: string): void {
  stableAppendCuration(mirrorDir, harnessId, { type: 'rule-override-clear', rule, at })
}

export interface LocalSharedFacts {
  exceptions: Map<string, SharedLocalException>
  overrides: Map<string, SharedLocalOverride>
}

export function loadLocalSharedFacts(mirrorDir: string, harnessId: string): LocalSharedFacts {
  const exceptions = new Map<string, SharedLocalException>()
  const overrides = new Map<string, SharedLocalOverride>()
  const file = path.join(mirrorDir, 'edits', harnessId, 'curation.jsonl')
  if (!fs.existsSync(file)) return { exceptions, overrides }
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim() === '') continue
    let f: Record<string, unknown>
    try { f = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (typeof f.rule !== 'string') continue
    if (f.type === 'rule-exception' && typeof f.recordId === 'string' && typeof f.ruleSha256 === 'string') {
      exceptions.set(f.rule, {
        active: true, recordId: f.recordId, ruleSha256: f.ruleSha256,
        reason: typeof f.reason === 'string' ? f.reason : '', at: typeof f.at === 'string' ? f.at : '',
      })
    } else if (f.type === 'rule-exception-clear') {
      exceptions.set(f.rule, { active: false, reason: '', at: typeof f.at === 'string' ? f.at : '' })
    } else if (f.type === 'rule-override' && typeof f.recordId === 'string' && typeof f.ruleSha256 === 'string') {
      overrides.set(f.rule, {
        active: true, recordId: f.recordId, ruleSha256: f.ruleSha256,
        reason: typeof f.reason === 'string' ? f.reason : '', at: typeof f.at === 'string' ? f.at : '',
        until: typeof f.until === 'string' ? f.until : '',
      })
    } else if (f.type === 'rule-override-clear') {
      overrides.set(f.rule, { active: false, reason: '', at: typeof f.at === 'string' ? f.at : '', until: '' })
    }
  }
  return { exceptions, overrides }
}

function git(mirrorDir: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', mirrorDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

export interface ApproverIdentity {
  identity: string
  name: string
  email: string
}

export function readGitApprover(mirrorDir: string): { ok: boolean; approver?: ApproverIdentity; error?: string } {
  if (git(mirrorDir, ['rev-parse', '--is-inside-work-tree']) !== 'true') return { ok: false, error: 'shared ratification needs a Git project pool' }
  const name = git(mirrorDir, ['config', 'user.name']) ?? ''
  const email = git(mirrorDir, ['config', 'user.email']) ?? ''
  const identity = name !== '' && email !== '' ? `${name} <${email}>` : name !== '' ? name : email !== '' ? `<${email}>` : ''
  if (identity === '') return { ok: false, error: 'git user.name/user.email is required to identify the human approver' }
  return { ok: true, approver: { identity, name, email } }
}

function authorityPathInsideMirror(mirrorDir: string, rel: string): string | null {
  if (path.isAbsolute(rel)) return null
  const abs = path.resolve(mirrorDir, rel)
  const root = path.resolve(mirrorDir) + path.sep
  return abs.startsWith(root) ? abs : null
}

export function authorizeApproval(spec: {
  mirrorDir: string
  projectKey: string
  policy: RatificationPolicy
  identity: ApproverIdentity
}): { ok: boolean; error?: string } {
  const p = spec.policy
  if (p.projectRuleRatification !== 'shared') return { ok: false, error: 'shared ratification mode is not enabled for this pool (projectRuleRatification: local)' }
  if (p.authority === undefined) return { ok: false, error: p.error ?? 'shared mode has no configured authority gate' }
  const a = p.authority
  const repo = git(spec.mirrorDir, ['rev-parse', '--is-inside-work-tree'])
  if (repo !== 'true') return { ok: false, error: 'shared ratification needs a Git project pool with the configured authority gate' }
  const branch = git(spec.mirrorDir, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch !== a.branch) return { ok: false, error: `the pool mirror is on branch ${branch ?? '(unknown)'}, not the configured authority branch ${a.branch}` }
  const policyRel = ratificationPaths(spec.mirrorDir, spec.projectKey).policyRel
  const policyStatus = git(spec.mirrorDir, ['status', '--porcelain', '--', policyRel])
  if (policyStatus === null || policyStatus !== '') return { ok: false, error: 'the pool policy file has uncommitted changes — commit it on the authority branch before ratifying' }
  if (a.mechanism === 'maintainer') {
    const allowed = a.approvers.some((x) => x.trim().toLowerCase() === spec.identity.identity.trim().toLowerCase())
    if (!allowed) return { ok: false, error: `approver ${spec.identity.identity} is not in the pool's maintainer authority list` }
  } else {
    const co = authorityPathInsideMirror(spec.mirrorDir, a.codeownersPath)
    if (co === null || !fs.existsSync(co)) return { ok: false, error: `codeowners authority file ${a.codeownersPath} is absent from the pool mirror` }
    const coStatus = git(spec.mirrorDir, ['status', '--porcelain', '--', a.codeownersPath])
    if (coStatus === null || coStatus !== '') return { ok: false, error: `codeowners authority file ${a.codeownersPath} has uncommitted changes` }
  }
  return { ok: true }
}

function checkLedgerAuthority(mirrorDir: string, projectKey: string, policy: RatificationPolicy): AuthorityGate {
  if (policy.projectRuleRatification !== 'shared') return { state: 'local', ok: true }
  if (policy.authority === undefined) return { state: 'unverified', ok: false, reason: policy.error ?? 'shared mode has no configured authority gate' }
  const a = policy.authority
  if (git(mirrorDir, ['rev-parse', '--is-inside-work-tree']) !== 'true') return { state: 'unverified', ok: false, reason: 'shared ratification needs a Git project pool' }
  const branch = git(mirrorDir, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch !== a.branch) return { state: 'pending', ok: false, reason: `pool mirror is on branch ${branch ?? '(unknown)'}, not authority branch ${a.branch}` }
  const paths = ratificationPaths(mirrorDir, projectKey)
  const status = git(mirrorDir, ['status', '--porcelain', '--', paths.policyRel, paths.ledgerRel])
  if (status === null) return { state: 'unverified', ok: false, reason: 'could not inspect the pool worktree' }
  if (status !== '') return { state: 'pending', ok: false, reason: 'ratification policy/ledger has uncommitted changes — pending commit/merge' }
  const commit = git(mirrorDir, ['log', '-1', '--format=%H', '--', paths.ledgerRel])
  if (commit === null || commit === '') return { state: 'pending', ok: false, reason: 'ratification ledger is not committed in the pool yet' }
  const upstream = git(mirrorDir, ['rev-parse', '--verify', `refs/remotes/origin/${a.branch}`])
  if (upstream !== null && upstream !== '') {
    const anc = (() => {
      try {
        execFileSync('git', ['-C', mirrorDir, 'merge-base', '--is-ancestor', commit, `refs/remotes/origin/${a.branch}`], { stdio: 'ignore' })
        return true
      } catch { return false }
    })()
    if (!anc) return { state: 'pending', ok: false, reason: 'ratification ledger commit is not on the upstream authority branch yet', branch, ledgerCommit: commit }
  }
  if (a.mechanism === 'codeowners') {
    const co = authorityPathInsideMirror(mirrorDir, a.codeownersPath)
    if (co === null || !fs.existsSync(co)) return { state: 'unverified', ok: false, reason: `codeowners authority file ${a.codeownersPath} is absent from the pool mirror`, branch, ledgerCommit: commit }
  }
  return { state: 'ok', ok: true, branch, ledgerCommit: commit }
}

export function checkPoolAuthority(mirrorDir: string, projectKey: string, policy: RatificationPolicy): AuthorityGate {
  return checkLedgerAuthority(mirrorDir, projectKey, policy)
}

function recordApproverAllowed(record: RatificationRecord, policy: RatificationPolicy): boolean {
  const a = policy.authority
  if (a === undefined) return false
  if (record.authority.mechanism !== a.mechanism || record.authority.branch !== a.branch) return false
  if (record.approver.trim() === '') return false
  if (a.mechanism === 'maintainer') return a.approvers.some((x) => x.trim().toLowerCase() === record.approver.trim().toLowerCase())
  return true
}

/**
 * Resolve every project rule's effective shared state. In local mode the map
 * is empty and the caller keeps the existing per-machine behavior.
 */
export function resolveSharedRules(spec: {
  mirrorDir: string
  projectKey: string
  harnessId: string
  rules: readonly SharedRuleInput[]
  nowMs?: number | undefined
}): SharedResolution {
  const { mirrorDir, projectKey, harnessId } = spec
  const policyRead = loadRatificationPolicy(mirrorDir, projectKey)
  const policy = policyRead.policy
  const diagnostics: string[] = []
  if (policyRead.error !== undefined) diagnostics.push(policyRead.error)
  if (policy.projectRuleRatification !== 'shared') {
    return { mode: 'local', policy, ...(policyRead.error !== undefined ? { policyError: policyRead.error } : {}), gate: { state: 'local', ok: true }, rules: new Map(), diagnostics }
  }
  const gate = checkLedgerAuthority(mirrorDir, projectKey, policy)
  if (!gate.ok) diagnostics.push(gate.reason ?? `shared ratification authority is ${gate.state}`)
  const ledger = loadRatificationLedger(mirrorDir, projectKey)
  diagnostics.push(...ledger.malformed.map((x) => `ledger malformed: ${x}`))
  diagnostics.push(...ledger.duplicates.map((x) => `ledger duplicate: ${x}`))
  const local = loadLocalSharedFacts(mirrorDir, harnessId)
  const nowMs = spec.nowMs ?? Date.now()
  const byRuleId = new Map<string, SharedRuleInput[]>()
  for (const r of spec.rules) {
    const list = byRuleId.get(r.id) ?? []
    list.push(r)
    byRuleId.set(r.id, list)
  }
  const recordsByRule = new Map<string, RatificationRecord[]>()
  for (const rec of ledger.records) {
    const list = recordsByRule.get(rec.ruleId) ?? []
    list.push(rec)
    recordsByRule.set(rec.ruleId, list)
  }
  const rules = new Map<string, SharedRuleState>()
  const ruleIds = new Set<string>([...byRuleId.keys(), ...recordsByRule.keys()])
  for (const ruleId of ruleIds) {
    const inputs = byRuleId.get(ruleId) ?? []
    const recs = recordsByRule.get(ruleId) ?? []
    const state: SharedRuleState = { state: 'none', diagnostics: [] }
    const set = (s: SharedState, opts: Partial<SharedRuleState> = {}): SharedRuleState => {
      const out: SharedRuleState = { ...state, ...opts, state: s, diagnostics: [...state.diagnostics, ...(opts.diagnostics ?? [])] }
      rules.set(ruleId, out)
      return out
    }
    if (recs.length === 0) {
      if (inputs.length > 1) set('conflict', { diagnostics: [`${ruleId}: ${inputs.length} project rule files share this id`] })
      else set('none')
      continue
    }
    if (inputs.length === 0) {
      diagnostics.push(`${ruleId}: a shared ratification exists but no project rule file is present`)
      set('missing', { diagnostics: [`${ruleId}: no project rule file is present`] })
      continue
    }
    if (inputs.length > 1) {
      set('conflict', { diagnostics: [`${ruleId}: ${inputs.length} project rule files share this id`] })
      continue
    }
    const input = inputs[0]!
    const ids = new Set(recs.map((r) => r.recordId))
    let malformed = false
    for (const rec of recs) {
      for (const sup of rec.supersedes) {
        if (sup === rec.recordId || !ids.has(sup)) {
          malformed = true
          state.diagnostics.push(`${rec.recordId}: supersedes unknown/self record ${sup}`)
        }
      }
    }
    if (malformed) { set('malformed'); continue }
    const superseded = new Set<string>()
    for (const rec of recs) for (const sup of rec.supersedes) superseded.add(sup)
    const terminals = recs.filter((r) => !superseded.has(r.recordId))
    if (terminals.length === 0) {
      set('malformed', { diagnostics: [`${ruleId}: supersedes chain has no terminal record (cycle)`] })
      continue
    }
    if (terminals.length > 1) {
      set('conflict', { diagnostics: [`${ruleId}: conflicting terminal records ${terminals.map((r) => r.recordId).sort().join(', ')}`] })
      continue
    }
    const terminal = terminals[0]!
    if (terminal.decision === 'revoke') {
      set('revoked', { recordId: terminal.recordId })
      continue
    }
    if (terminal.mode === undefined) { set('malformed', { diagnostics: [`${ruleId}: ratify record has no mode`] }); continue }
    if (terminal.ruleSha256 !== input.bodySha256) {
      set('hash-mismatch', { mode: terminal.mode, recordId: terminal.recordId, reason: `ratification ${terminal.recordId} is bound to a different rule content hash` })
      continue
    }
    if (gate.state === 'pending') { set('pending', { mode: terminal.mode, recordId: terminal.recordId, reason: gate.reason }); continue }
    if (gate.state === 'unverified') { set('unverified', { mode: terminal.mode, recordId: terminal.recordId, reason: gate.reason }); continue }
    if (!recordApproverAllowed(terminal, policy)) {
      set('unverified', { mode: terminal.mode, recordId: terminal.recordId, reason: `approver ${terminal.approver} is not authorized by the pool authority gate` })
      continue
    }
    const base = { mode: terminal.mode, recordId: terminal.recordId }
    if (terminal.mode === 'advisory') {
      const ex = local.exceptions.get(ruleId)
      if (ex !== undefined && ex.active && ex.recordId === terminal.recordId && ex.ruleSha256 === terminal.ruleSha256) {
        set('excepted', { ...base, localException: ex, reason: ex.reason })
      } else {
        set('active', base)
      }
    } else {
      const ov = local.overrides.get(ruleId)
      const validOverride = ov !== undefined && ov.active && ov.recordId === terminal.recordId && ov.ruleSha256 === terminal.ruleSha256 && policy.allowLocalOverride && (Date.parse(ov.until) > nowMs)
      if (validOverride) {
        set('overridden', { ...base, localOverride: ov, reason: ov.reason })
      } else {
        set('active', base)
      }
    }
  }
  return {
    mode: 'shared', policy,
    ...(policyRead.error !== undefined ? { policyError: policyRead.error } : {}),
    gate, rules, diagnostics,
  }
}
