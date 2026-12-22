/**
 * #784 — the operator migration for collided local SESSION rule ids.
 *
 * Every row here checks the Amendment 2026-12-21 contract: dry-run is
 * read-only, apply quarantines every original and journals each step, rollback
 * verifies hashes before touching anything, and ambiguous curation facts or
 * project-scoped collisions refuse apply loudly.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderRuleFile, parseRuleFile, appendRuleStatusFact, type RuleRecord } from '../../src/rules.ts'
import {
  applyRuleIdMigration, formatMigrationPlan, planRuleIdMigration, rollbackRuleIdMigration,
} from '../../src/rule-migration.ts'
import { rulesCommand, type RulesIo } from '../../src/rules-commands.ts'
import type { ProjectRecord } from '../../src/sync.ts'

function migrationFixture(opts: { projection?: boolean } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-mig-'))
  const storeDir = path.join(cwd, '.dsh-chapters')
  const rulesDir = path.join(storeDir, 'rules', 'hA')
  fs.mkdirSync(rulesDir, { recursive: true })
  const survivor = path.join(rulesDir, '1000-general-a.md')
  const collided = path.join(rulesDir, '1000-general-b.md')
  const survivorText = renderRuleFile({
    number: 1000, category: 'general', title: 'A', sourceSession: 'sess-a', at: '2026-10-20T00:00:00Z',
    body: 'The survivor body stays byte-identical.\n', scope: 'session', session: 'sess-a', derivedFrom: 'model',
  })
  const collidedText = renderRuleFile({
    number: 1000, category: 'deploy', title: 'B', sourceSession: 'sess-b', at: '2026-10-21T00:00:00Z',
    body: 'The collided body needs a fresh number.\n', scope: 'session', session: 'sess-b', derivedFrom: 'model',
  })
  fs.writeFileSync(survivor, survivorText)
  fs.writeFileSync(collided, collidedText)
  if (opts.projection === true) {
    fs.writeFileSync(path.join(rulesDir, '1000-deploy-project.md'), renderRuleFile({
      number: 1000, category: 'deploy', title: 'Project', sourceSession: 'manual', at: '2026-10-21T00:00:00Z',
      body: 'A project rule with the collided id.\n',
    }))
  }
  return {
    cwd, storeDir, rulesDir, survivor, collided,
    survivorText, collidedText,
    dispose: () => fs.rmSync(cwd, { recursive: true, force: true }),
  }
}

const journalEvents = (storeDir: string, migrationId: string): Array<Record<string, unknown>> =>
  fs.readFileSync(path.join(storeDir, 'rule-migrations', migrationId, 'journal.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)

const tree = (root: string): string[] => {
  if (!fs.existsSync(root)) return []
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      out.push(path.relative(root, p))
      if (e.isDirectory()) walk(p)
    }
  }
  walk(root)
  return out.sort()
}

test('rule id migration — dry-run is read-only and prints the complete renumber plan', () => {
  const f = migrationFixture()
  try {
    const before = tree(f.cwd)
    const plan = planRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-dry', now: () => '2026-12-21T00:00:00.000Z' })
    assert.equal(plan.items.length, 1)
    assert.equal(plan.items[0]!.fromPath, 'rules/hA/1000-general-b.md')
    assert.equal(plan.items[0]!.toPath, 'rules/hA/1001-deploy-b.md')
    assert.equal(plan.items[0]!.toId, 'hA/1001')
    assert.equal(plan.collisionGroups[0]!.survivor, 'rules/hA/1000-general-a.md')
    const text = formatMigrationPlan(plan)
    assert.match(text, /read-only, no files written/)
    assert.match(text, /1000-general-b\.md -> rules\/hA\/1001-deploy-b\.md/)
    assert.deepEqual(tree(f.cwd), before, 'dry-run created no files or directories')
    assert.ok(!fs.existsSync(path.join(f.storeDir, 'rule-migrations')))
  } finally { f.dispose() }
})

test('rule id migration — apply quarantines originals, writes unique successors, and journals every step', () => {
  const f = migrationFixture()
  try {
    const res = applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-apply', now: () => '2026-12-21T00:00:00.000Z' })
    assert.equal(res.ok, true, res.error)
    assert.equal(res.applied, 1)
    assert.equal(fs.readFileSync(f.survivor, 'utf8'), f.survivorText, 'survivor untouched')
    assert.ok(!fs.existsSync(f.collided), 'original collided path is no longer active')
    const quarantine = path.join(f.storeDir, 'rule-migrations', 'mig-apply', 'quarantine', 'rules', 'hA', '1000-general-b.md')
    assert.equal(fs.readFileSync(quarantine, 'utf8'), f.collidedText, 'original bytes preserved in quarantine')
    const successor = path.join(f.rulesDir, '1001-deploy-b.md')
    const parsed = parseRuleFile(fs.readFileSync(successor, 'utf8'))!
    assert.equal(parsed.number, 1001)
    assert.equal(parsed.body, parseRuleFile(f.collidedText)!.body, 'body remains byte-identical')
    const events = journalEvents(f.storeDir, 'mig-apply').map((e) => e.event)
    assert.deepEqual(events, ['migration-start', 'item-intent', 'item-quarantined', 'item-written', 'item-done', 'migration-end'])
    const end = journalEvents(f.storeDir, 'mig-apply').at(-1)!
    assert.equal(end.status, 'complete')
  } finally { f.dispose() }
})

test('rule id migration — apply is idempotent when no collision remains', () => {
  const f = migrationFixture()
  try {
    assert.equal(applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-one' }).ok, true)
    const second = applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-two' })
    assert.equal(second.ok, true)
    assert.equal(second.idempotent, true)
    assert.equal(second.applied, 0)
    assert.ok(!fs.existsSync(path.join(f.storeDir, 'rule-migrations', 'mig-two')), 'idempotent no-op writes no journal')
  } finally { f.dispose() }
})

test('rule id migration — rollback restores original bytes and verifies successor hashes', () => {
  const f = migrationFixture()
  try {
    const applied = applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-roll' })
    assert.equal(applied.ok, true, applied.error)
    const back = rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-roll' })
    assert.equal(back.ok, true, back.error)
    assert.equal(back.restored, 1)
    assert.equal(fs.readFileSync(f.collided, 'utf8'), f.collidedText, 'original restored byte-for-byte')
    assert.ok(!fs.existsSync(path.join(f.rulesDir, '1001-deploy-b.md')), 'successor removed from the active rule tree')
    assert.ok(fs.existsSync(path.join(f.storeDir, 'rule-migrations', 'mig-roll', 'rolled-back', 'rules', 'hA', '1001-deploy-b.md')),
      'successor bytes preserved in rolled-back/')
    const again = rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-roll' })
    assert.equal(again.ok, true)
    assert.equal(again.idempotent, true)
  } finally { f.dispose() }
})

test('rule id migration — rollback refuses changed successors and preserves evidence', () => {
  const f = migrationFixture()
  try {
    assert.equal(applyRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-refuse' }).ok, true)
    const successor = path.join(f.rulesDir, '1001-deploy-b.md')
    const changed = fs.readFileSync(successor, 'utf8').replace('fresh number', 'edited after migration')
    fs.writeFileSync(successor, changed)
    const back = rollbackRuleIdMigration({ storeDir: f.storeDir, migrationId: 'mig-refuse' })
    assert.equal(back.ok, false)
    assert.match(back.error ?? '', /successor changed after migration/)
    assert.equal(fs.readFileSync(successor, 'utf8'), changed, 'changed successor is not deleted or overwritten')
    assert.ok(!fs.existsSync(f.collided), 'original is not restored over an unverified successor')
    const events = journalEvents(f.storeDir, 'mig-refuse')
    assert.equal(events.some((e) => e.event === 'rollback-refused'), true)
    assert.equal(events.at(-1)!.status, 'refused')
  } finally { f.dispose() }
})

test('rule id migration — ambiguous curation facts and project-scoped collisions refuse apply', () => {
  const facts = migrationFixture()
  try {
    const mirror = path.join(facts.cwd, '.dsh-knowledge')
    appendRuleStatusFact(mirror, 'hA', { rule: 'hA/1000', status: 'core', at: '2026-12-21T00:00:00Z' })
    const refused = applyRuleIdMigration({ storeDir: facts.storeDir, mirrorDir: mirror, migrationId: 'mig-facts' })
    assert.equal(refused.ok, false)
    assert.match(refused.error ?? '', /ambiguous curation facts/)
    assert.equal(fs.readFileSync(facts.collided, 'utf8'), facts.collidedText, 'refusal leaves the store untouched')
    const allowed = applyRuleIdMigration({
      storeDir: facts.storeDir, mirrorDir: mirror, migrationId: 'mig-facts-ok', allowAmbiguousFacts: true,
    })
    assert.equal(allowed.ok, true, allowed.error)
    assert.equal(fs.readFileSync(path.join(mirror, 'edits', 'hA', 'curation.jsonl'), 'utf8').includes('hA/1000'), true,
      'facts stay keyed to the surviving id; nothing is rewritten')
  } finally { facts.dispose() }

  const project = migrationFixture({ projection: true })
  try {
    const before = tree(project.rulesDir)
    const refused = applyRuleIdMigration({ storeDir: project.storeDir, migrationId: 'mig-project' })
    assert.equal(refused.ok, false)
    assert.match(refused.error ?? '', /out-of-scope project collision/)
    assert.deepEqual(tree(project.rulesDir), before, 'project-scoped collision is left untouched')
    assert.ok(!fs.existsSync(path.join(project.storeDir, 'rule-migrations')))
  } finally { project.dispose() }
})

test('rule id migration — /chapters-rule migrate-ids dry-run, apply, and rollback round-trip', async () => {
  const f = migrationFixture()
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
    now: () => new Date('2026-12-21T00:00:00.000Z'),
  }
  try {
    const dry = await rulesCommand(io, 'migrate-ids')
    assert.equal(dry.kind, 'success', dry.text)
    assert.match(dry.text, /read-only, no files written/)
    assert.ok(fs.existsSync(f.collided), 'dry-run via command writes nothing')
    const applied = await rulesCommand(io, 'migrate-ids apply')
    assert.equal(applied.kind, 'success', applied.text)
    assert.match(applied.text, /migration 20261221T000000000Z-/)
    assert.ok(!fs.existsSync(f.collided))
    const migrationId = /migration ([A-Za-z0-9._-]+)/.exec(applied.text)![1]!
    const rolled = await rulesCommand(io, `migrate-ids rollback ${migrationId}`)
    assert.equal(rolled.kind, 'success', rolled.text)
    assert.equal(fs.readFileSync(f.collided, 'utf8'), f.collidedText)
  } finally {
    f.dispose()
  }
})
