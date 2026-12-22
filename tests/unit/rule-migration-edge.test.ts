/**
 * Edge coverage for the #784 rule-id migration module: malformed journals,
 * locked/incomplete migrations, target collisions, and rollback refusals that
 * must preserve evidence instead of guessing. These rows exist so the migration
 * keeps its branch-coverage budget as well as its byte-preservation contract.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderRuleFile, appendRuleStatusFact, appendRulePinFact, type RuleRecord } from '../../src/rules.ts'
import { sha256 } from '../../src/render.ts'
import { rulesCommand, type RulesIo } from '../../src/rules-commands.ts'
import type { ProjectRecord } from '../../src/sync.ts'
import {
  applyRuleIdMigration, formatMigrationPlan, planRuleIdMigration, rollbackRuleIdMigration,
} from '../../src/rule-migration.ts'

function fixture() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-mig-edge-'))
  const storeDir = path.join(cwd, '.dsh-chapters')
  const rulesDir = path.join(storeDir, 'rules', 'hA')
  fs.mkdirSync(rulesDir, { recursive: true })
  const sessionText = (title: string, body: string): string => renderRuleFile({
    number: 1000, category: 'general', title, sourceSession: 'sess-a', at: '2026-10-20T00:00:00Z',
    body: `${body}\n`, scope: 'session', session: 'sess-a', derivedFrom: 'model',
  })
  fs.writeFileSync(path.join(rulesDir, '1000-general-a.md'), sessionText('A', 'survivor body'))
  fs.writeFileSync(path.join(rulesDir, '1000-general-b.md'), sessionText('B', 'collided body'))
  return { cwd, storeDir, rulesDir, dispose: () => fs.rmSync(cwd, { recursive: true, force: true }) }
}

test('rule id migration edge — missing stores, invalid files, bad records, and target collisions', () => {
  const missing = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-mig-edge-empty-'))
  try {
    const plan = planRuleIdMigration({ storeDir: path.join(missing, 'absent'), migrationId: 'mig-empty' })
    assert.equal(plan.items.length, 0)
    assert.match(formatMigrationPlan(plan), /no duplicate rule ids/)
  } finally { fs.rmSync(missing, { recursive: true, force: true }) }

  const f = fixture()
  try {
    fs.writeFileSync(path.join(f.rulesDir, 'ignore.txt'), 'not a rule')
    fs.writeFileSync(path.join(f.rulesDir, '000-zero.md'), [
      '---', 'number: 0', 'kind: rule', 'category: general', 'title: Zero',
      'status: proposed', 'sourceSession: s', 'authoredAt: t', 'body:', 'zero', '---', 'zero', '',
    ].join('\n'))
    fs.symlinkSync(path.join(f.cwd, 'missing-target.md'), path.join(f.rulesDir, 'broken.md'))
    // A third colliding file exercises both sides of the path comparator.
    fs.writeFileSync(path.join(f.rulesDir, '1000-general-c.md'), renderRuleFile({
      number: 1000, category: 'deploy', title: 'C', sourceSession: 'sess-c', at: '2026-10-21',
      body: 'third collided body\n', scope: 'session', session: 'sess-c', derivedFrom: 'model',
    }))
    // 1001 already exists in the rule path space; allocation must walk past it.
    fs.writeFileSync(path.join(f.rulesDir, '1001-general-existing.md'), renderRuleFile({
      number: 1001, category: 'general', title: 'Existing', sourceSession: 'sess-d', at: '2026-10-21',
      body: 'an allocated number already on disk\n', scope: 'session', session: 'sess-d', derivedFrom: 'model',
    }))
    const records = new Map<string, RuleRecord>([
      ['not-an-id', { id: 'not-an-id', projectKey: 'p', number: 0, path: 'x', category: 'general', title: 'x', sourceSession: 's', at: 't' }],
      ['hA/1000', { id: 'hA/1000', projectKey: 'p', number: 1000, path: 'x', category: 'general', title: 'x', sourceSession: 's', at: 't' }],
    ])
    const plan = planRuleIdMigration({ storeDir: f.storeDir, records, now: () => '' })
    assert.ok(plan.items.length >= 2, JSON.stringify(plan.items))
    assert.ok(plan.items.some((i) => i.toPath === 'rules/hA/1002-general-b.md'), JSON.stringify(plan.items.map((i) => i.toPath)))
    assert.ok(plan.migrationId.startsWith('migration-'), plan.migrationId)
  } finally { f.dispose() }
})

test('rule id migration edge — pin facts are reported as ambiguity warnings in dry-run formatting', () => {
  const f = fixture()
  try {
    const mirror = path.join(f.cwd, '.dsh-knowledge')
    appendRuleStatusFact(mirror, 'hA', { rule: 'hA/1000', status: 'core', at: '2026-12-21T00:00:00Z' })
    appendRulePinFact(mirror, 'hA', { rule: 'hA/1000', pinned: true, at: '2026-12-21T00:00:00Z' })
    const plan = planRuleIdMigration({ storeDir: f.storeDir, mirrorDir: mirror, migrationId: 'mig-warn' })
    assert.equal(plan.ambiguousFacts.length, 1)
    assert.deepEqual(plan.ambiguousFacts[0]!.facts, ['rule-status', 'rule-pin'])
    assert.match(formatMigrationPlan(plan), /WARNING: ambiguous curation facts/)
  } finally { f.dispose() }
})

test('rule id migration edge — incomplete, empty, corrupt, and complete journals are distinguished', () => {
  const f = fixture()
  try {
    const root = path.join(f.storeDir, 'rule-migrations')
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, 'notes.txt'), 'not a migration directory')
    fs.mkdirSync(path.join(root, 'no-journal'), { recursive: true })
    fs.mkdirSync(path.join(root, 'empty-journal'), { recursive: true })
    fs.writeFileSync(path.join(root, 'empty-journal', 'journal.jsonl'), '')
    fs.mkdirSync(path.join(root, 'corrupt-journal'), { recursive: true })
    fs.writeFileSync(path.join(root, 'corrupt-journal', 'journal.jsonl'), 'not json\n')
    fs.mkdirSync(path.join(root, 'rollback-complete'), { recursive: true })
    fs.writeFileSync(path.join(root, 'rollback-complete', 'journal.jsonl'),
      `${JSON.stringify({ v: 1, event: 'rollback-end', status: 'complete' })}\n`)
    fs.mkdirSync(path.join(root, 'incomplete'), { recursive: true })
    fs.writeFileSync(path.join(root, 'incomplete', 'journal.jsonl'),
      `${JSON.stringify({ v: 1, event: 'migration-start' })}\n`)
    const refused = applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-guard' })
    assert.equal(refused.ok, false)
    assert.match(refused.error ?? '', /incomplete migration journal/)
    assert.match(refused.error ?? '', /incomplete/)
    assert.ok(!fs.existsSync(path.join(root, '.lock')))

    fs.rmSync(path.join(root, 'incomplete'), { recursive: true, force: true })
    fs.writeFileSync(path.join(root, '.lock'), 'held')
    const locked = applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-locked' })
    assert.equal(locked.ok, false)
    assert.match(locked.error ?? '', /already applying/)
  } finally { f.dispose() }
})

test('rule id migration edge — idempotent apply still respects an existing lock', () => {
  const f = fixture()
  try {
    const root = path.join(f.storeDir, 'rule-migrations')
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, '.lock'), 'held')
    // No collision: remove the second 1000 file, leaving one clean rule.
    fs.unlinkSync(path.join(f.rulesDir, '1000-general-b.md'))
    const res = applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-idle' })
    assert.equal(res.ok, false)
    assert.match(res.error ?? '', /already applying/)
  } finally { f.dispose() }
})

test('rule id migration edge — apply reports a failed journal and releases the lock', () => {
  const f = fixture()
  try {
    const root = path.join(f.storeDir, 'rule-migrations')
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, 'blocked'), 'a file where the migration directory must be')
    const res = applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'blocked' })
    assert.equal(res.ok, false)
    assert.ok((res.error ?? '').length > 0)
    assert.ok(!fs.existsSync(path.join(root, '.lock')), 'the lock is released on failure')
    assert.equal(fs.readFileSync(path.join(f.rulesDir, '1000-general-b.md'), 'utf8').includes('collided body'), true)
  } finally { f.dispose() }
})

test('rule id migration edge — rollback guards invalid ids, missing journals, empty journals, locks, and malformed intents', () => {
  const f = fixture()
  try {
    const root = path.join(f.storeDir, 'rule-migrations')
    fs.mkdirSync(root, { recursive: true })
    assert.match(rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: '../bad' }).error ?? '', /invalid migration id/)
    assert.match(rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: 'missing' }).error ?? '', /no journal/)

    fs.mkdirSync(path.join(root, 'empty'), { recursive: true })
    fs.writeFileSync(path.join(root, 'empty', 'journal.jsonl'), '')
    assert.match(rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: 'empty' }).error ?? '', /empty or unreadable/)

    fs.mkdirSync(path.join(root, 'done'), { recursive: true })
    fs.writeFileSync(path.join(root, 'done', 'journal.jsonl'),
      `${JSON.stringify({ v: 1, event: 'rollback-end', status: 'complete' })}\n`)
    const done = rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: 'done' })
    assert.equal(done.ok, true)
    assert.equal(done.idempotent, true)

    fs.mkdirSync(path.join(root, 'locked'), { recursive: true })
    fs.writeFileSync(path.join(root, 'locked', 'journal.jsonl'),
      `${JSON.stringify({ v: 1, event: 'item-intent', fromPath: 'x' })}\n`)
    fs.writeFileSync(path.join(root, '.lock'), 'held')
    assert.match(rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: 'locked' }).error ?? '', /already applying/)

    fs.rmSync(path.join(root, '.lock'))
    const malformed = rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: 'locked' })
    assert.equal(malformed.ok, false)
    assert.match(malformed.error ?? '', /malformed item-intent/)
    assert.match(fs.readFileSync(path.join(root, 'locked', 'journal.jsonl'), 'utf8'), /"rollback-refused"/)
  } finally { f.dispose() }
})

test('rule id migration edge — rollback refuses changed originals, missing quarantine, and conflicting rolled-back bytes', () => {
  // Changed original after apply.
  const a = fixture()
  try {
    const applied = applyRuleIdMigration({ storeDir: a.storeDir, migrationId: 'mig-original' })
    assert.equal(applied.ok, true, applied.error)
    fs.writeFileSync(path.join(a.rulesDir, '1000-general-b.md'), 'different original bytes\n')
    const back = rollbackRuleIdMigration({ storeDir: a.storeDir, migrationId: 'mig-original' })
    assert.equal(back.ok, false)
    assert.match(back.error ?? '', /original path holds different bytes/)
  } finally { a.dispose() }

  // Missing original and missing quarantine.
  const b = fixture()
  try {
    const applied = applyRuleIdMigration({ storeDir: b.storeDir, migrationId: 'mig-quarantine' })
    assert.equal(applied.ok, true, applied.error)
    fs.rmSync(path.join(b.storeDir, 'rule-migrations', 'mig-quarantine', 'quarantine', 'rules', 'hA', '1000-general-b.md'))
    const back = rollbackRuleIdMigration({ storeDir: b.storeDir, migrationId: 'mig-quarantine' })
    assert.equal(back.ok, false)
    assert.match(back.error ?? '', /original is missing and quarantine/)
  } finally { b.dispose() }

  // A pre-existing rolled-back file with different bytes is evidence, not a target.
  const c = fixture()
  try {
    const applied = applyRuleIdMigration({ storeDir: c.storeDir, migrationId: 'mig-rolled' })
    assert.equal(applied.ok, true, applied.error)
    const rolled = path.join(c.storeDir, 'rule-migrations', 'mig-rolled', 'rolled-back', 'rules', 'hA', '1001-general-b.md')
    fs.mkdirSync(path.dirname(rolled), { recursive: true })
    fs.writeFileSync(rolled, 'unrelated rolled-back bytes\n')
    const back = rollbackRuleIdMigration({ storeDir: c.storeDir, migrationId: 'mig-rolled' })
    assert.equal(back.ok, false)
    assert.match(back.error ?? '', /rolled-back destination holds different bytes/)
  } finally { c.dispose() }
})

test('rule id migration edge — rollback handles an already existing identical rolled-back destination and a missing item-written event', () => {
  const a = fixture()
  try {
    const applied = applyRuleIdMigration({ storeDir: a.storeDir, migrationId: 'mig-replace-rolled' })
    assert.equal(applied.ok, true, applied.error)
    const successorPath = path.join(a.rulesDir, '1001-general-b.md')
    const rolled = path.join(a.storeDir, 'rule-migrations', 'mig-replace-rolled', 'rolled-back', 'rules', 'hA', '1001-general-b.md')
    fs.mkdirSync(path.dirname(rolled), { recursive: true })
    fs.writeFileSync(rolled, fs.readFileSync(successorPath))
    const back = rollbackRuleIdMigration({ storeDir: a.storeDir, migrationId: 'mig-replace-rolled' })
    assert.equal(back.ok, true, back.error)
    assert.ok(!fs.existsSync(successorPath), 'the duplicate successor was removed after a verified rolled-back copy already existed')
    assert.ok(fs.existsSync(path.join(a.rulesDir, '1000-general-b.md')))
  } finally { a.dispose() }

  const b = fixture()
  try {
    const applied = applyRuleIdMigration({ storeDir: b.storeDir, migrationId: 'mig-no-written' })
    assert.equal(applied.ok, true, applied.error)
    const journal = path.join(b.storeDir, 'rule-migrations', 'mig-no-written', 'journal.jsonl')
    const kept = fs.readFileSync(journal, 'utf8').trim().split('\n').filter((l) => !l.includes('"event":"item-written"'))
    fs.writeFileSync(journal, `${kept.join('\n')}\n`)
    const back = rollbackRuleIdMigration({ storeDir: b.storeDir, migrationId: 'mig-no-written' })
    assert.equal(back.ok, true, back.error)
    assert.ok(fs.existsSync(path.join(b.rulesDir, '1000-general-b.md')))
  } finally { b.dispose() }
})


test('rule migrate-ids command edge — usage errors, refused apply, allowed facts, and thrown planning are loud', async () => {
  const f = fixture()
  const project: ProjectRecord = { projectKey: 'PKM', slug: 'm', remote: 'x', harnessId: 'hA', linkedAt: 'l', cwd: f.cwd }
  const records = new Map<string, RuleRecord>()
  const io: RulesIo = {
    cwd: () => f.cwd,
    storeRoot: '.dsh-chapters',
    harnessId: 'hA',
    store: { rules: () => records.entries(), getRule: (id) => records.get(id), putRule: async (id, v) => { records.set(id, v) } },
    projectFor: () => project,
    mirrorDir: () => path.join(f.cwd, '.dsh-knowledge'),
    syncNow: async () => {},
    now: () => new Date('2026-12-21T00:00:00Z'),
  }
  try {
    assert.match((await rulesCommand(io, 'migrate-ids rollback')).text, /needs a migration id/)
    assert.match((await rulesCommand(io, 'migrate-ids frobnicate')).text, /unknown verb/)
    assert.match((await rulesCommand(io, 'migrate-ids rollback nope')).text, /rollback failed/)
    appendRuleStatusFact(path.join(f.cwd, '.dsh-knowledge'), 'hA', { rule: 'hA/1000', status: 'core', at: 't' })
    assert.match((await rulesCommand(io, 'migrate-ids apply')).text, /apply refused/)
    const allowed = await rulesCommand(io, 'migrate-ids apply --allow-ambiguous-facts')
    assert.equal(allowed.kind, 'success', allowed.text)
    const broken: RulesIo = { ...io, now: () => { throw new Error('boom') } }
    assert.match((await rulesCommand(broken, 'migrate-ids')).text, /migrate-ids failed: boom/)
  } finally { f.dispose() }
})


test('rule id migration edge — a successor with no authoredAt falls back to the migration timestamp', () => {
  const f = fixture()
  try {
    for (const name of ['1000-general-a.md', '1000-general-b.md']) {
      const file = path.join(f.rulesDir, name)
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^authoredAt:.*\n/m, ''))
    }
    const plan = planRuleIdMigration({ storeDir: f.storeDir, now: () => '2026-12-22T00:00:00.000Z', migrationId: 'mig-no-author' })
    assert.equal(plan.items.length, 1)
    assert.match(plan.items[0]!.successorText, /authoredAt: "2026-12-22T00:00:00.000Z"/)
  } finally { f.dispose() }
})

test('rule id migration edge — rollback wraps an unexpected filesystem failure in a refused journal', () => {
  const f = fixture()
  try {
    const migrationId = 'boom'
    const root = path.join(f.storeDir, 'rule-migrations')
    const quarantineRel = 'rule-migrations/boom/quarantine/rules/hA/dir.md'
    const quarantineAbs = path.join(f.storeDir, ...quarantineRel.split('/'))
    fs.mkdirSync(path.dirname(quarantineAbs), { recursive: true })
    fs.writeFileSync(quarantineAbs, 'quarantined bytes')
    const fromRel = 'rules/hA/dir.md'
    fs.mkdirSync(path.join(f.storeDir, ...fromRel.split('/')), { recursive: true })
    const journal = path.join(root, migrationId, 'journal.jsonl')
    fs.mkdirSync(path.dirname(journal), { recursive: true })
    fs.writeFileSync(journal, `${JSON.stringify({
      v: 1, event: 'item-intent', fromPath: fromRel, toPath: 'rules/hA/new.md',
      quarantinePath: quarantineRel, originalSha256: sha256('quarantined bytes'),
      successorSha256: sha256('successor'),
    })}\n`)
    const res = rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId })
    assert.equal(res.ok, false)
    assert.match(res.error ?? '', /EEXIST|EISDIR|directory|illegal operation|already exists/i)
    assert.match(fs.readFileSync(journal, 'utf8'), /"event":"rollback-end".*"status":"refused"/)
  } finally { f.dispose() }
})
