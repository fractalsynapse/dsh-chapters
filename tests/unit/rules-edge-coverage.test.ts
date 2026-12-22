/**
 * Small branch-coverage rows for shared rule identity, pin, and collection
 * helpers. They intentionally use only APIs present on all P0/P1/P2 branches so
 * the same rows can travel with the stacked coverage fix.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  renderRuleFile, parseRuleNumber, normalizeRuleId, ruleSlug, formatRuleCollisions,
  findRuleIdCollisions, loadRulePins, appendRulePinFact, loadRuleStatusFacts,
  collectMirrorRules, collectStoreRules, selectRules,
} from '../../src/rules.ts'

test('rule id helpers — invalid forms, empty slugs, and empty collision formatting', () => {
  assert.equal(parseRuleNumber(7), 7)
  assert.equal(parseRuleNumber(0), null)
  assert.equal(parseRuleNumber('abc'), null)
  assert.equal(parseRuleNumber(undefined), null)
  assert.equal(normalizeRuleId('', 'hA'), null)
  assert.equal(normalizeRuleId('a/b/c', 'hA'), null)
  assert.equal(normalizeRuleId('/5', 'hA'), null)
  assert.equal(normalizeRuleId('hA/abc', 'hA'), null)
  assert.equal(normalizeRuleId('5'), null)
  assert.deepEqual(normalizeRuleId('5', 'hA'), { id: 'hA/005', harness: 'hA', number: 5 })
  assert.equal(ruleSlug('', ''), 'rule-untitled')
  assert.equal(formatRuleCollisions([]), '')
  assert.equal(formatRuleCollisions(findRuleIdCollisions([])), '')
})

test('rule pin and status facts — missing files, unpin, and malformed entries', () => {
  const mirror = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-edge-facts-'))
  try {
    assert.equal(loadRulePins(mirror, 'hA').size, 0)
    assert.equal(loadRuleStatusFacts(mirror, 'hA').size, 0)
    appendRulePinFact(mirror, 'hA', { rule: 'hA/001', pinned: true, at: 't' })
    assert.equal(loadRulePins(mirror, 'hA').has('hA/001'), true)
    appendRulePinFact(mirror, 'hA', { rule: 'hA/001', pinned: false, at: 't2' })
    assert.equal(loadRulePins(mirror, 'hA').has('hA/001'), false)
    const file = path.join(mirror, 'edits', 'hA', 'curation.jsonl')
    fs.appendFileSync(file, 'not json\n')
    fs.appendFileSync(file, `${JSON.stringify({ type: 'rule-pin', pinned: true, at: 't3' })}\n`)
    assert.equal(loadRulePins(mirror, 'hA').has('hA/001'), false, 'malformed/wrong-shape facts are ignored')
  } finally { fs.rmSync(mirror, { recursive: true, force: true }) }
})

test('rule collection edge — missing roots, non-md files, invalid rules, and directory walks', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-edge-collection-'))
  try {
    const mirror = path.join(cwd, 'mirror')
    const store = path.join(cwd, 'store')
    assert.deepEqual(collectMirrorRules(mirror, 'PK', 'hA'), [])
    assert.deepEqual(collectStoreRules(store, 'hA'), [])

    const mdir = path.join(mirror, 'rules', 'PK', 'hX', 'nested')
    fs.mkdirSync(mdir, { recursive: true })
    fs.writeFileSync(path.join(mirror, 'rules', 'PK', 'hX', 'note.txt'), 'ignore')
    fs.writeFileSync(path.join(mirror, 'rules', 'PK', 'hX', 'bad.md'), 'not a rule file')
    fs.writeFileSync(path.join(mirror, 'rules', 'PK', 'hX', '000-zero.md'), [
      '---', 'number: 0', 'kind: rule', 'category: general', 'title: Zero',
      'status: proposed', 'sourceSession: s', 'authoredAt: t', '---', 'zero', '',
    ].join('\n'))
    fs.writeFileSync(path.join(mdir, '002-general-nested.md'), renderRuleFile({
      number: 2, category: 'general', title: 'Nested', sourceSession: 's', at: 't', body: 'nested body\n',
    }))
    const mirrorRules = collectMirrorRules(mirror, 'PK', 'hA')
    assert.equal(mirrorRules.length, 1)
    assert.equal(mirrorRules[0]!.id, 'nested/002')

    const sdir = path.join(store, 'rules', 'hA', 'nested')
    fs.mkdirSync(sdir, { recursive: true })
    fs.writeFileSync(path.join(store, 'rules', 'hA', 'note.txt'), 'ignore')
    fs.writeFileSync(path.join(store, 'rules', 'hA', 'bad.md'), 'not a rule file')
    fs.writeFileSync(path.join(sdir, '003-general-nested.md'), renderRuleFile({
      number: 3, category: 'general', title: 'Nested store', sourceSession: 's', at: 't',
      body: 'store body\n', scope: 'session', session: 's', derivedFrom: 'marker',
    }))
    const storeRules = collectStoreRules(store, 'hA')
    assert.equal(storeRules.length, 1)
    assert.equal(storeRules[0]!.id, 'nested/003')
  } finally { fs.rmSync(cwd, { recursive: true, force: true }) }
})

test('rule selection edge — pinned first with equal relevance and stable category/id ties', () => {
  const base = { relPath: 'x', status: 'core' as const, body: 'body', bodyTokens: 1, session: '', derivedFrom: 'human' as const, reviewOnly: false, basis: 'human' as const, chapter: 0 }
  const rules = [
    { ...base, id: 'hA/002', category: 'b', title: 'B', scope: 'project' as const, pinned: false },
    { ...base, id: 'hA/001', category: 'b', title: 'A', scope: 'project' as const, pinned: false },
    { ...base, id: 'hA/003', category: 'a', title: 'C', scope: 'project' as const, pinned: false },
    { ...base, id: 'hA/004', category: 'z', title: 'Pinned', scope: 'project' as const, pinned: true },
  ]
  assert.deepEqual(selectRules(rules, undefined).map((r) => r.id), ['hA/004', 'hA/003', 'hA/001', 'hA/002'])
})
