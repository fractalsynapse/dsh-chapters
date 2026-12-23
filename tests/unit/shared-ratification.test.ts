/**
 * #803 — shared project-rule ratification ledger.
 *
 * All fixtures are disposable Git mirrors under a temp directory. Local mode
 * is the control: shared records never activate unless the pool opts in.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  buildRulesSection, collectMirrorRules, renderRuleFile, type RuleRecord,
} from '../../src/rules.ts'
import type { ProjectRecord } from '../../src/sync.ts'
import { rulesCommand, type RulesIo } from '../../src/rules-commands.ts'
import { buildChaptersTools } from '../../src/tools.ts'
import { sha256 } from '../../src/render.ts'
import {
  appendRatificationRecord, loadLocalSharedFacts, loadRatificationLedger, loadRatificationPolicy, makeRatificationRecord,
  readGitApprover, resolveSharedRules, type RatificationAuthority, type RatificationRecord,
} from '../../src/ratification.ts'

const MAINTAINER = 'Test Maintainer <maint@example.test>'
const PK = 'PK'
const H = 'hA'

const git = (dir: string, args: string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function policy(authority: RatificationAuthority = { mechanism: 'maintainer', branch: 'main', approvers: [MAINTAINER], codeownersPath: '' }, allow = false): Record<string, unknown> {
  return { v: 1, projectRuleRatification: 'shared', allowLocalOverride: allow, authority }
}

function fixture(opts: { authority?: RatificationAuthority; allowLocalOverride?: boolean; policy?: boolean } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-rat-'))
  const mirror = path.join(cwd, '.dsh-knowledge')
  fs.mkdirSync(mirror, { recursive: true })
  git(mirror, ['init', '-b', 'main'])
  git(mirror, ['config', 'user.name', 'Test Maintainer'])
  git(mirror, ['config', 'user.email', 'maint@example.test'])
  git(mirror, ['config', 'commit.gpgsign', 'false'])
  const rulesDir = path.join(mirror, 'rules', PK, H)
  fs.mkdirSync(rulesDir, { recursive: true })
  const policyDir = path.dirname(rulesDir)
  if (opts.authority?.mechanism === 'codeowners') {
    fs.writeFileSync(path.join(mirror, 'CODEOWNERS'), '* @team\n')
  }
  if (opts.policy !== false) {
    fs.writeFileSync(path.join(policyDir, 'ratification-policy.json'), JSON.stringify(policy(opts.authority, opts.allowLocalOverride), null, 2))
  }
  const rule = writeRule(mirror, 1, 'A durable shared rule body.\n')
  const commitAll = (msg = 'fixture'): void => {
    git(mirror, ['add', '-A'])
    try { git(mirror, ['commit', '-m', msg]) } catch { /* nothing to commit */ }
  }
  commitAll('fixture: policy, rule and optional authority file')
  return {
    cwd, mirror, rule, commitAll,
    dispose: () => fs.rmSync(cwd, { recursive: true, force: true }),
  }
}

function writeRule(mirror: string, number: number, body: string, category = 'general', title = `Rule ${number}`) {
  const dir = path.join(mirror, 'rules', PK, H)
  fs.mkdirSync(dir, { recursive: true })
  const id = `${H}/${String(number).padStart(3, '0')}`
  const file = path.join(dir, `${String(number).padStart(3, '0')}-${category}-rule-${number}.md`)
  fs.writeFileSync(file, renderRuleFile({
    number, category, title, sourceSession: 'sess', at: '2026-12-22T00:00:00Z', body,
  }))
  return { id, body, bodySha256: sha256(body), file }
}

function appendRecord(f: ReturnType<typeof fixture>, rule: { id: string; bodySha256: string }, opts: {
  decision?: 'ratify' | 'revoke'
  mode?: 'advisory' | 'binding'
  supersedes?: string[]
  approver?: string
  commit?: boolean
  at?: string
} = {}): RatificationRecord {
  const who = readGitApprover(f.mirror)
  assert.equal(who.ok, true, who.error)
  const p = loadRatificationPolicy(f.mirror, PK).policy
  const authority = p.authority ?? { mechanism: 'maintainer', branch: 'main', approvers: [MAINTAINER], codeownersPath: '' }
  const rec = makeRatificationRecord({
    projectKey: PK,
    ruleId: rule.id,
    ruleSha256: rule.bodySha256,
    decision: opts.decision ?? 'ratify',
    ...(opts.decision === 'revoke' ? {} : { mode: opts.mode ?? 'advisory' }),
    supersedes: opts.supersedes ?? [],
    approver: opts.approver ?? who.approver!.identity,
    authority: {
      mechanism: authority.mechanism,
      branch: authority.branch,
      ...(authority.mechanism === 'codeowners' ? { codeownersPath: authority.codeownersPath } : {}),
    },
    at: opts.at ?? '2026-12-22T00:00:00.000Z',
    reason: 'test',
  })
  appendRatificationRecord(f.mirror, PK, rec)
  if (opts.commit !== false) f.commitAll('record')
  return rec
}

function commandIo(f: ReturnType<typeof fixture>) {
  const project: ProjectRecord = { projectKey: PK, slug: 'p', remote: 'fixture', harnessId: H, linkedAt: 'x', cwd: f.cwd }
  const records = new Map<string, RuleRecord>()
  const io: RulesIo = {
    cwd: () => f.cwd,
    storeRoot: '.dsh-chapters',
    harnessId: H,
    store: { rules: () => records.entries(), getRule: (id) => records.get(id), putRule: async (id, v) => { records.set(id, v) } },
    projectFor: () => project,
    mirrorDir: () => f.mirror,
    syncNow: async () => { f.commitAll('sync') },
    now: () => new Date('2026-12-22T00:00:00.000Z'),
  }
  return { io, project, records }
}

test('shared ratification — local mode keeps the per-machine approval path and ignores a shared ledger', () => {
  const f = fixture({ policy: false })
  try {
    const localRecord = appendRecord(f, f.rule, { commit: true })
    assert.equal(localRecord.decision, 'ratify')
    const local = collectMirrorRules(f.mirror, PK, H)[0]!
    assert.equal(local.status, 'proposed', 'no shared policy ⇒ no shared activation')
    assert.equal(local.shared, undefined)
  } finally { f.dispose() }
})

test('shared ratification — an append-only human record makes a project rule core and a matching revocation removes it', async () => {
  const f = fixture()
  try {
    const first = appendRecord(f, f.rule, { mode: 'advisory' })
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.status, 'core')
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.shared?.mode, 'advisory')
    const second = appendRecord(f, f.rule, { decision: 'revoke', supersedes: [first.recordId] })
    const revoked = collectMirrorRules(f.mirror, PK, H)[0]!
    assert.equal(revoked.status, 'revoked')
    assert.equal(revoked.shared?.state, 'revoked')
    const third = appendRecord(f, f.rule, { mode: 'binding', supersedes: [second.recordId] })
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.shared?.mode, 'binding')
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.status, 'core')
    const ledger = loadRatificationLedger(f.mirror, PK)
    assert.equal(ledger.records.length, 3)
    assert.equal(ledger.malformed.length, 0)
    assert.equal(third.supersedes[0], second.recordId)
  } finally { f.dispose() }
})

test('shared ratification — a local exception is advisory-only, machine-local and surfaced; a binding rule needs an allowed audited override', async () => {
  const f = fixture({ allowLocalOverride: true })
  try {
    appendRecord(f, f.rule, { mode: 'advisory' })
    const { io } = commandIo(f)
    const excepted = await rulesCommand(io, 'except hA/001 --reason temporary local testing')
    assert.equal(excepted.kind, 'success', excepted.text)
    const state = collectMirrorRules(f.mirror, PK, H)[0]!
    assert.equal(state.shared?.state, 'excepted')
    assert.equal(state.status, 'proposed')
    assert.match(state.shared?.localException?.reason ?? '', /temporary local testing/)
    const head = buildRulesSection(f.mirror, { projectKey: PK, harnessId: H, budgetTokens: 1200 })
    assert.ok(head.kind === 'ok')
    assert.match(head.text, /SHARED PROJECT RULE LOCAL EXCEPTIONS/)
    assert.match(head.text, /locally excepted/)
    assert.ok(!head.text.includes('A durable shared rule body'), 'the excepted rule body is not rendered')

    const cleared = await rulesCommand(io, 'unexcept hA/001')
    assert.equal(cleared.kind, 'success', cleared.text)
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.status, 'core')

    const f2 = fixture({ allowLocalOverride: true })
    try {
      appendRecord(f2, f2.rule, { mode: 'binding' })
      const h2 = commandIo(f2)
      const override = await rulesCommand(h2.io, 'override hA/001 --until 2099-01-01T00:00:00.000Z --reason emergency maintenance')
      assert.equal(override.kind, 'success', override.text)
      const over = collectMirrorRules(f2.mirror, PK, H)[0]!
      assert.equal(over.shared?.state, 'overridden')
      assert.equal(over.status, 'proposed')
      const head2 = buildRulesSection(f2.mirror, { projectKey: PK, harnessId: H, budgetTokens: 1200 })
      assert.ok(head2.kind === 'ok')
      assert.match(head2.text, /locally OVERRIDDEN until/)
      assert.ok(!head2.text.includes('A durable shared rule body'))
    } finally { f2.dispose() }
  } finally { f.dispose() }
})

test('shared ratification — binding overrides refuse when the pool did not allow them; local approve/revoke cannot bypass shared mode', async () => {
  const f = fixture({ allowLocalOverride: false })
  try {
    appendRecord(f, f.rule, { mode: 'binding' })
    const { io } = commandIo(f)
    const override = await rulesCommand(io, 'override hA/001 --until 2099-01-01T00:00:00.000Z --reason nope')
    assert.equal(override.kind, 'error')
    assert.match(override.text, /allowLocalOverride/)
    const except = await rulesCommand(io, 'except hA/001 --reason nope')
    assert.equal(except.kind, 'error')
    assert.match(except.text, /binding shared rule/)
    const approve = await rulesCommand(io, 'approve hA/001')
    assert.equal(approve.kind, 'error')
    assert.match(approve.text, /shared ledger|ratify/)
    const revoke = await rulesCommand(io, 'revoke hA/001')
    assert.equal(revoke.kind, 'error')
    assert.match(revoke.text, /binding shared rule/)
  } finally { f.dispose() }
})

test('shared ratification — malformed, conflicting, hash-mismatched and pending records are reported and never guessed', () => {
  const f = fixture()
  try {
    const wrong = { ...f.rule, bodySha256: '0'.repeat(64) }
    appendRecord(f, wrong, { mode: 'advisory' })
    const mismatch = collectMirrorRules(f.mirror, PK, H)[0]!
    assert.equal(mismatch.shared?.state, 'hash-mismatch')
    assert.equal(mismatch.status, 'proposed')

    const f2 = fixture()
    try {
      // Two independent terminal ratifications for one rule: conflict, nothing active.
      appendRecord(f2, f2.rule, { mode: 'advisory' })
      appendRecord(f2, f2.rule, { mode: 'binding' })
      const conflict = collectMirrorRules(f2.mirror, PK, H)[0]!
      assert.equal(conflict.shared?.state, 'conflict')
      assert.equal(conflict.status, 'proposed')
      assert.match(conflict.shared?.diagnostics.join(' ') ?? '', /conflicting terminal records/)
      const head = buildRulesSection(f2.mirror, { projectKey: PK, harnessId: H, budgetTokens: 1200 })
      assert.ok(head.kind === 'ok')
      assert.match(head.text, /SHARED PROJECT RULE DIAGNOSTICS/)
      assert.match(head.text, /conflicting terminal records/)
    } finally { f2.dispose() }

    const f3 = fixture()
    try {
      appendRecord(f3, f3.rule, { mode: 'advisory', supersedes: ['unknown-record-id'] })
      const malformed = collectMirrorRules(f3.mirror, PK, H)[0]!
      assert.equal(malformed.shared?.state, 'malformed')
      assert.equal(malformed.status, 'proposed')
    } finally { f3.dispose() }

    const f4 = fixture()
    try {
      const pendingRule = writeRule(f4.mirror, 2, 'Pending record body.\n')
      appendRecord(f4, pendingRule, { mode: 'advisory', commit: false })
      const pending = collectMirrorRules(f4.mirror, PK, H).find((r) => r.id === 'hA/002')!
      assert.equal(pending.shared?.state, 'pending')
      assert.equal(pending.status, 'proposed')
      f4.commitAll('commit pending record')
      assert.equal(collectMirrorRules(f4.mirror, PK, H).find((r) => r.id === 'hA/002')?.shared?.state, 'active')
    } finally { f4.dispose() }
  } finally { f.dispose() }
})

test('shared ratification — approver authority is required for activation and records without a matching rule are diagnostics', () => {
  const f = fixture()
  try {
    appendRecord(f, f.rule, { mode: 'advisory', approver: 'Someone Else <other@example.test>' })
    const unauthorized = collectMirrorRules(f.mirror, PK, H)[0]!
    assert.equal(unauthorized.shared?.state, 'unverified')
    assert.equal(unauthorized.status, 'proposed')

    appendRecord(f, { id: 'hA/999', bodySha256: '1'.repeat(64) }, { mode: 'advisory' })
    const missing = resolveSharedRules({
      mirrorDir: f.mirror, projectKey: PK, harnessId: H,
      rules: [{ id: 'hA/001', bodySha256: f.rule.bodySha256 }],
      nowMs: Date.parse('2026-12-22T00:00:00.000Z'),
    })
    assert.ok(missing.diagnostics.some((d) => d.includes('hA/999') && d.includes('no project rule file')))
  } finally { f.dispose() }
})

test('shared ratification — ratify is human-only, records the mode/reason, and syncs the ledger', async () => {
  const f = fixture()
  try {
    const { io } = commandIo(f)
    const out = await rulesCommand(io, 'ratify hA/001 --binding --reason team must follow')
    assert.equal(out.kind, 'success', out.text)
    assert.match(out.text, /shared ratification record|effective|pending/)
    const ledger = loadRatificationLedger(f.mirror, PK)
    assert.equal(ledger.records.length, 1)
    const rec = ledger.records[0]!
    assert.equal(rec.mode, 'binding')
    assert.equal(rec.ruleId, 'hA/001')
    assert.equal(rec.ruleSha256, f.rule.bodySha256)
    assert.equal(rec.reason, 'team must follow')
    assert.equal(rec.approver, MAINTAINER)
    assert.equal(rec.supersedes.length, 0)
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.status, 'core')
  } finally { f.dispose() }
})

test('shared ratification — binding rules reserve display/token budget and refuse with numbers instead of capping', async () => {
  const f = fixture()
  try {
    const second = writeRule(f.mirror, 2, 'Second binding rule body.\n', 'deploy', 'Second')
    appendRecord(f, f.rule, { mode: 'binding' })
    appendRecord(f, second, { mode: 'binding' })
    const display = buildRulesSection(f.mirror, { projectKey: PK, harnessId: H, budgetTokens: 1200, projectCap: 1 })
    assert.equal(display.kind, 'binding-refusal')
    if (display.kind === 'binding-refusal') {
      assert.equal(display.count, 2)
      assert.equal(display.cap, 1)
      assert.ok(display.perRule.every((r) => r.id && r.category && r.tokens > 0))
      assert.match(display.reason, /display cap/)
    }
    const tokens = buildRulesSection(f.mirror, { projectKey: PK, harnessId: H, budgetTokens: 1 })
    assert.equal(tokens.kind, 'binding-refusal')
    if (tokens.kind === 'binding-refusal') {
      assert.ok(tokens.total > tokens.budget)
      assert.match(tokens.reason, /token budget/)
    }
    const active = await rulesCommand(commandIo(f).io, 'active')
    assert.equal(active.kind, 'success', active.text)
    assert.match(active.text, /shared project policy:/)
    assert.match(active.text, /binding/)
    // A category query may narrow the set, but must report the binding rules it excluded.
    const filtered = buildRulesSection(f.mirror, { projectKey: PK, harnessId: H, budgetTokens: 1200, category: 'deploy' })
    assert.ok(filtered.kind === 'ok')
    if (filtered.kind === 'ok') {
      assert.equal(filtered.binding?.active, 2)
      assert.equal(filtered.binding?.excludedByFilter, 1)
      assert.ok(filtered.text.includes('Second binding rule body'))
      assert.ok(!filtered.text.includes('A durable shared rule body'))
    }
  } finally { f.dispose() }
})


test('shared ratification — chapters_rules labels binding rules, reports filtered binding exclusions and refuses a binding cap', async () => {
  const f = fixture()
  try {
    const second = writeRule(f.mirror, 2, 'Second binding policy body.\n', 'deploy', 'Second binding')
    const advisory = writeRule(f.mirror, 3, 'Advisory body.\n', 'security', 'Advisory')
    appendRecord(f, f.rule, { mode: 'binding' })
    appendRecord(f, second, { mode: 'binding' })
    appendRecord(f, advisory, { mode: 'advisory' })
    const project: ProjectRecord = { projectKey: PK, slug: 'p', remote: 'fixture', harnessId: H, linkedAt: 'x', cwd: f.cwd }
    const rules = new Map<string, RuleRecord>()
    const storeLike = {
      get: async (_id: string) => ({ parentSession: null, rootSession: 'r', collections: [], chapters: [], reservations: {}, plans: {}, finalized: {}, nextChapterNumber: 1, nextPlanNumber: 1 }),
      put: async () => {},
      projects: () => [[project.projectKey, project]] as Iterable<[string, ProjectRecord]>,
      sessions: () => [].entries(),
      getSetting: () => undefined,
      putSetting: async () => {},
      rules: () => rules.entries(),
      getRule: (id: string) => rules.get(id),
      putRule: async (id: string, value: RuleRecord) => { rules.set(id, value) },
    }
    const makeTools = (projectCap: number) => buildChaptersTools(
      { get: () => undefined, sessionProjections: { stateOf: () => undefined }, logger: { warn: () => {} } } as never,
      storeLike as never,
      {
        artifactStoreRoot: '.dsh-chapters', chapterTokenTarget: 8000, toolResultDeferFloorTokens: 200,
        continuationBudgetRatio: 0.25, fallbackPreset: 'chapters', harnessId: H, coreRulesBudgetTokens: 1200,
        projectRulesDisplayCap: projectCap, sessionRulesDisplayCap: 12,
        scheduler: { schedule: () => {}, run: async () => ({}), pullFor: async () => ({ ok: true, detail: '' }), hasPending: () => false, drain: async () => {} },
      } as never,
    )
    const caller = { id: 'sess', session: { id: 'sess', header: { cwd: f.cwd }, snapshotEvents: () => [] } }
    const ok = await makeTools(12).chaptersRules.execute({ query: 'anything' }, { agent: caller } as never) as { ok: boolean; text?: string; note?: string; error?: string }
    assert.equal(ok.ok, true, ok.error)
    assert.match(ok.text ?? '', /binding/)
    const filtered = await makeTools(12).chaptersRules.execute({ query: 'anything', category: 'security' }, { agent: caller } as never) as { ok: boolean; text?: string; note?: string }
    assert.equal(filtered.ok, true)
    assert.match(filtered.note ?? '', /2 active binding rule\(s\) excluded/)
    const empty = await makeTools(12).chaptersRules.execute({ query: 'anything', category: 'no-such-category' }, { agent: caller } as never) as { ok: boolean; note?: string }
    assert.equal(empty.ok, true)
    assert.match(empty.note ?? '', /2 active binding rule\(s\) excluded/)
    const refused = await makeTools(1).chaptersRules.execute({ query: 'anything' }, { agent: caller } as never) as { ok: boolean; error?: string }
    assert.equal(refused.ok, false)
    assert.match(refused.error ?? '', /binding project rules exceed the project display cap/)
  } finally { f.dispose() }
})

test('shared ratification — an expired binding override is recorded but inert', async () => {
  const f = fixture({ allowLocalOverride: true })
  try {
    appendRecord(f, f.rule, { mode: 'binding' })
    const { io } = commandIo(f)
    const out = await rulesCommand(io, 'override hA/001 --until 2026-12-22T00:00:01.000Z --reason short fix')
    assert.equal(out.kind, 'success', out.text)
    const input = { mirrorDir: f.mirror, projectKey: PK, harnessId: H, rules: [{ id: 'hA/001', bodySha256: f.rule.bodySha256 }] }
    assert.equal(resolveSharedRules({ ...input, nowMs: Date.parse('2026-12-22T00:00:00.500Z') }).rules.get('hA/001')?.state, 'overridden')
    assert.equal(resolveSharedRules({ ...input, nowMs: Date.parse('2026-12-22T00:00:02.000Z') }).rules.get('hA/001')?.state, 'active')
  } finally { f.dispose() }
})


test('shared ratification — codeowners authority requires the committed CODEOWNERS file', () => {
  const authority: RatificationAuthority = { mechanism: 'codeowners', branch: 'main', approvers: [], codeownersPath: 'CODEOWNERS' }
  const f = fixture({ authority })
  try {
    appendRecord(f, f.rule, { mode: 'advisory' })
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.shared?.state, 'active')
    fs.rmSync(path.join(f.mirror, 'CODEOWNERS'))
    f.commitAll('remove codeowners')
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.shared?.state, 'unverified')
  } finally { f.dispose() }
})

test('shared ratification — a human command refuses an approver outside the pool authority list', async () => {
  const f = fixture({ authority: { mechanism: 'maintainer', branch: 'main', approvers: ['Other Person <other@example.test>'], codeownersPath: '' } })
  try {
    const { io } = commandIo(f)
    const out = await rulesCommand(io, 'ratify hA/001 --advisory --reason nope')
    assert.equal(out.kind, 'error')
    assert.match(out.text, /not in the pool's maintainer authority list/)
    assert.equal(loadRatificationLedger(f.mirror, PK).records.length, 0)
  } finally { f.dispose() }
})


test('shared ratification — policy parsing rejects invalid opt-in shapes and accepts local/codeowners defaults', () => {
  const f = fixture()
  const policyFile = path.join(f.mirror, 'rules', PK, 'ratification-policy.json')
  const read = (value: unknown, raw = false): ReturnType<typeof loadRatificationPolicy> => {
    fs.writeFileSync(policyFile, raw ? String(value) : JSON.stringify(value))
    return loadRatificationPolicy(f.mirror, PK)
  }
  try {
    assert.equal(loadRatificationPolicy(f.mirror, '').policy.projectRuleRatification, 'local')
    assert.ok(read('{not json', true).error !== undefined)
    assert.ok(read([]).error !== undefined)
    const local = read({ projectRuleRatification: 'local', allowLocalOverride: true }).policy
    assert.equal(local.projectRuleRatification, 'local')
    assert.equal(local.allowLocalOverride, true)
    assert.ok(read({}).error !== undefined)
    const missingAuthority = read({ projectRuleRatification: 'shared' })
    assert.equal(missingAuthority.policy.projectRuleRatification, 'shared')
    assert.ok(missingAuthority.error !== undefined)
    assert.ok(read({ projectRuleRatification: 'shared', authority: {} }).error !== undefined)
    assert.ok(read({ projectRuleRatification: 'shared', authority: { mechanism: 'owner', branch: 'main' } }).error !== undefined)
    assert.ok(read({ projectRuleRatification: 'shared', authority: { mechanism: 'maintainer' } }).error !== undefined)
    assert.ok(read({ projectRuleRatification: 'shared', authority: { mechanism: 'maintainer', branch: 'main', approvers: [] } }).error !== undefined)
    assert.ok(read({ projectRuleRatification: 'shared', authority: { mechanism: 'maintainer', branch: 'main', approvers: [''] } }).error !== undefined)
    const maintainer = read({ projectRuleRatification: 'shared', authority: { mechanism: 'maintainer', branch: 'main', approvers: [' A '] } }).policy
    assert.deepEqual(maintainer.authority, { mechanism: 'maintainer', branch: 'main', approvers: ['A'], codeownersPath: '' })
    assert.equal(read({ projectRuleRatification: 'shared', authority: { mechanism: 'codeowners', branch: 'main' } }).policy.authority?.codeownersPath, 'CODEOWNERS')
    assert.equal(read({ projectRuleRatification: 'shared', authority: { mechanism: 'codeowners', branch: 'main', codeownersPath: '  ' } }).policy.authority?.codeownersPath, 'CODEOWNERS')
    assert.equal(read({ projectRuleRatification: 'shared', authority: { mechanism: 'codeowners', branch: 'main', codeownersPath: 'docs/OWNERS' } }).policy.authority?.codeownersPath, 'docs/OWNERS')
  } finally { f.dispose() }
})

test('shared ratification — ledger parsing rejects malformed records and reports duplicates', () => {
  const f = fixture()
  try {
    const who = readGitApprover(f.mirror)
    assert.equal(who.ok, true)
    const base = makeRatificationRecord({
      projectKey: PK, ruleId: 'hA/001', ruleSha256: f.rule.bodySha256, decision: 'ratify', mode: 'advisory',
      supersedes: [], approver: who.approver!.identity, authority: { mechanism: 'maintainer', branch: 'main' },
      at: '2026-12-22T00:00:00.000Z', reason: 'test',
    })
    const ledgerFile = path.join(f.mirror, 'rules', PK, 'ratifications.jsonl')
    const readLines = (...lines: unknown[]): ReturnType<typeof loadRatificationLedger> => {
      fs.writeFileSync(ledgerFile, lines.map((line) => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + '\n')
      return loadRatificationLedger(f.mirror, PK)
    }
    assert.equal(readLines(base).records.length, 1)
    assert.equal(readLines(base, base).duplicates.length, 1)
    assert.equal(readLines('not json').malformed.length, 1)
    assert.equal(readLines([]).malformed.length, 1)
    const invalid: Array<Record<string, unknown>> = [
      { ...base, v: 2 },
      { ...base, projectKey: 'OTHER' },
      { ...base, ruleId: '' },
      { ...base, ruleSha256: 'nope' },
      { ...base, decision: 'approve' },
      { ...base, mode: undefined },
      { ...base, decision: 'revoke', mode: 'owner' },
      { ...base, supersedes: 'x' },
      { ...base, supersedes: [''] },
      { ...base, approver: '   ' },
      { ...base, authority: undefined },
      { ...base, authority: { mechanism: 'owner', branch: 'main' } },
      { ...base, authority: { mechanism: 'maintainer', branch: '' } },
      { ...base, authority: { mechanism: 'maintainer', branch: 'main', codeownersPath: 5 } },
      { ...base, at: 5 },
      { ...base, reason: 5 },
      { ...base, recordId: 'nope' },
      { ...base, reason: 'changed without a new identity' },
    ]
    for (const rec of invalid) assert.equal(readLines(rec).malformed.length, 1, JSON.stringify(rec))
  } finally { f.dispose() }
})

test('shared ratification — local fact loading handles exceptions, overrides and malformed curation lines', () => {
  const f = fixture()
  try {
    const dir = path.join(f.mirror, 'edits', H)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'curation.jsonl'), [
      'not json',
      JSON.stringify({ type: 'rule-exception', rule: 'hA/001', recordId: 'r1', ruleSha256: 'h1', reason: 'manual', at: 't' }),
      JSON.stringify({ type: 'rule-override', rule: 'hA/002', recordId: 'r2', ruleSha256: 'h2', reason: 'short', at: 't', until: 't2' }),
      JSON.stringify({ type: 'rule-override', rule: 'hA/003', recordId: 'r3', ruleSha256: 'h3', reason: 5, at: 5, until: 5 }),
      JSON.stringify({ type: 'rule-exception', rule: 'hA/004', recordId: 5, ruleSha256: 'h4' }),
      JSON.stringify({ type: 'rule-exception-clear', rule: 'hA/001', at: 't3' }),
      JSON.stringify({ type: 'rule-override-clear', rule: 'hA/002', at: 't4' }),
      JSON.stringify({ type: 'other', rule: 'hA/005' }),
    ].join('\n') + '\n')
    const facts = loadLocalSharedFacts(f.mirror, H)
    assert.equal(facts.exceptions.get('hA/001')?.active, false)
    assert.equal(facts.overrides.get('hA/002')?.active, false)
    assert.equal(facts.overrides.get('hA/003')?.until, '')
    assert.equal(facts.exceptions.has('hA/004'), false)
  } finally { f.dispose() }
})


test('shared ratification — a committed ledger behind the upstream branch is pending, not active', () => {
  const f = fixture()
  try {
    appendRecord(f, f.rule, { mode: 'advisory' })
    const parent = git(f.mirror, ['rev-parse', 'HEAD~1'])
    git(f.mirror, ['update-ref', 'refs/remotes/origin/main', parent])
    const pending = collectMirrorRules(f.mirror, PK, H)[0]!
    assert.equal(pending.shared?.state, 'pending')
    assert.match(pending.shared?.reason ?? '', /upstream authority branch/)
    git(f.mirror, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.shared?.state, 'active')
  } finally { f.dispose() }
})

test('shared ratification — command validation covers flags, absent targets and clear operations', async () => {
  const f = fixture({ allowLocalOverride: true })
  try {
    const { io } = commandIo(f)
    assert.match((await rulesCommand(io, 'ratify hA/001')).text, /exactly one of --advisory or --binding/)
    assert.match((await rulesCommand(io, 'ratify hA/001 --advisory --binding')).text, /exactly one of --advisory or --binding/)
    assert.equal((await rulesCommand(io, 'revoke --shared hA/001')).kind, 'error', 'nothing to revoke')
    assert.match((await rulesCommand(io, 'except hA/001 --reason x')).text, /no active shared ratification|not an active advisory|shared mode/)
    // A binding override records and then clears, and the clearing reply is explicit.
    appendRecord(f, f.rule, { mode: 'binding' })
    const override = await rulesCommand(io, 'override hA/001 --until 2099-01-01T00:00:00.000Z --reason emergency')
    assert.equal(override.kind, 'success', override.text)
    const cleared = await rulesCommand(io, 'unoverride hA/001')
    assert.equal(cleared.kind, 'success', cleared.text)
    assert.match(cleared.text, /cleared the machine-local exception\/override/)
    assert.equal(collectMirrorRules(f.mirror, PK, H)[0]?.shared?.state, 'active')
  } finally { f.dispose() }
})
