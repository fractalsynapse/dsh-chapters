/**
 * #803 — one human ratification and one revocation cross a real Git pool.
 * Machine B must see the A-approved rule as core without approving it itself;
 * local machine facts never become shared records.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { runSync, DEFAULT_CLONE_DIR, type ProjectRecord } from '../../src/sync.ts'
import { buildRulesSection, collectMirrorRules, renderRuleFile, type RuleRecord } from '../../src/rules.ts'
import { rulesCommand, type RulesIo } from '../../src/rules-commands.ts'

const PK = 'PKS'
const BODY = 'Never merge a release before its tape replay is green.\n'
const proj = (cwd: string, remote: string, harnessId: string): ProjectRecord => ({
  projectKey: PK, slug: 'shared', remote, harnessId, linkedAt: 'x', cwd,
})
const sync = (cwd: string, pool: string, harnessId: string) => runSync({
  cwd, storeRoot: '.dsh-chapters', cloneDir: DEFAULT_CLONE_DIR, project: proj(cwd, pool, harnessId), force: true,
})

test('shared ratification — approval and revocation propagate through the pool across machines', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-sync-'))
  const pool = path.join(root, 'pool.git')
  const a = path.join(root, 'machine-a')
  const b = path.join(root, 'machine-b')
  const gitHome = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-sync-git-'))
  const globalConfig = path.join(gitHome, 'gitconfig')
  execFileSync('git', ['config', '--file', globalConfig, 'user.name', 'Test Maintainer'], { stdio: 'ignore' })
  execFileSync('git', ['config', '--file', globalConfig, 'user.email', 'maint@example.test'], { stdio: 'ignore' })
  const previousGlobal = process.env.GIT_CONFIG_GLOBAL
  const previousNoSystem = process.env.GIT_CONFIG_NOSYSTEM
  process.env.GIT_CONFIG_GLOBAL = globalConfig
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  try {
    const ruleRel = path.join('.dsh-chapters', 'rules', 'hA', '001-security-tape-replay.md')
    fs.mkdirSync(path.dirname(path.join(a, ruleRel)), { recursive: true })
    fs.writeFileSync(path.join(a, ruleRel), renderRuleFile({
      number: 1, category: 'security', title: 'Tape replay before release', sourceSession: 'sA',
      at: '2026-12-22T00:00:00Z', body: BODY,
    }))
    const r1 = await sync(a, pool, 'hA')
    assert.ok(r1.ok, r1.detail)
    fs.mkdirSync(b)

    const mirrorA = path.join(a, DEFAULT_CLONE_DIR)
    fs.writeFileSync(path.join(mirrorA, 'rules', PK, 'ratification-policy.json'), JSON.stringify({
      v: 1, projectRuleRatification: 'shared', allowLocalOverride: false,
      authority: { mechanism: 'maintainer', branch: 'main', approvers: ['Test Maintainer <maint@example.test>'] },
    }, null, 2))
    execFileSync('git', ['-C', mirrorA, 'config', 'user.name', 'Test Maintainer'], { stdio: 'ignore' })
    execFileSync('git', ['-C', mirrorA, 'config', 'user.email', 'maint@example.test'], { stdio: 'ignore' })
    const rPolicy = await sync(a, pool, 'hA')
    assert.ok(rPolicy.ok, rPolicy.detail)

    const rB0 = await sync(b, pool, 'hB')
    assert.ok(rB0.ok, rB0.detail)
    assert.equal(collectMirrorRules(path.join(b, DEFAULT_CLONE_DIR), PK, 'hB')[0]?.status, 'proposed', 'B has not approved and no record exists yet')

    const records = new Map<string, RuleRecord>()
    const ioA: RulesIo = {
      cwd: () => a,
      storeRoot: '.dsh-chapters',
      harnessId: 'hA',
      store: { rules: () => records.entries(), getRule: (id) => records.get(id), putRule: async (id, v) => { records.set(id, v) } },
      projectFor: () => proj(a, pool, 'hA'),
      mirrorDir: (cwd) => path.join(cwd, DEFAULT_CLONE_DIR),
      syncNow: async () => { const r = await sync(a, pool, 'hA'); assert.ok(r.ok, r.detail) },
      now: () => new Date(),
    }
    const out = await rulesCommand(ioA, 'ratify hA/001 --binding --reason team policy')
    assert.equal(out.kind, 'success', out.text)

    const rB1 = await sync(b, pool, 'hB')
    assert.ok(rB1.ok, rB1.detail)
    const mirrorB = path.join(b, DEFAULT_CLONE_DIR)
    const onB = collectMirrorRules(mirrorB, PK, 'hB')[0]!
    assert.equal(onB.id, 'hA/001')
    assert.equal(onB.status, 'core')
    assert.equal(onB.shared?.mode, 'binding')
    const sectionB = buildRulesSection(mirrorB, { projectKey: PK, harnessId: 'hB', budgetTokens: 1200 })
    assert.ok(sectionB.kind === 'ok', JSON.stringify(sectionB))
    assert.ok(sectionB.text.includes(BODY), 'B sees the pool-approved binding rule without a local approve')
    assert.match(sectionB.text, /binding/)

    // A local advisory exception must not become a shared record or affect B.
    const ioA2: RulesIo = { ...ioA, syncNow: async () => { const r = await sync(a, pool, 'hA'); assert.ok(r.ok, r.detail) } }
    const out2 = await rulesCommand(ioA2, 'revoke --shared hA/001 --reason no longer policy')
    assert.equal(out2.kind, 'success', out2.text)
    const rB2 = await sync(b, pool, 'hB')
    assert.ok(rB2.ok, rB2.detail)
    assert.equal(collectMirrorRules(mirrorB, PK, 'hB')[0]?.status, 'revoked')
    const sectionB2 = buildRulesSection(mirrorB, { projectKey: PK, harnessId: 'hB', budgetTokens: 1200 })
    assert.ok(sectionB2.kind === 'none' || (sectionB2.kind === 'ok' && !sectionB2.text.includes(BODY)), JSON.stringify(sectionB2))
  } finally {
    if (previousGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = previousGlobal
    if (previousNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
    else process.env.GIT_CONFIG_NOSYSTEM = previousNoSystem
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(gitHome, { recursive: true, force: true })
  }
})
