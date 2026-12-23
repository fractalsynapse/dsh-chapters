/**
 * #819: a pool hit must not suppress a local chapter. The shared scorer ranks
 * both corpora together, local paths are workspace-openable, and a duplicate
 * chapter is emitted once with the local copy preferred.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { searchBoth } from '../../src/search.ts'

const root = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix))
const doc = (title: string, summary: string, body: string): string =>
  ['---', `title: ${JSON.stringify(title)}`, `summary: ${JSON.stringify(summary)}`, 'topics: ["renderer"]', '---', '', body].join('\n')

test('chapters_search searches the local store even when the pool mirror has a matching rule', () => {
  const tmp = root('search-merged-')
  try {
    const mirror = path.join(tmp, '.dsh-knowledge')
    const store = path.join(tmp, '.dsh-chapters')
    fs.mkdirSync(path.join(mirror, 'rules', 'PK', 'hA'), { recursive: true })
    fs.writeFileSync(path.join(mirror, 'rules', 'PK', 'hA', '001-rule.md'), [
      '---', 'kind: rule', 'title: "Renderer rule"', 'category: security', '---', '', 'renderer body logging guidance', '',
    ].join('\n'))
    fs.mkdirSync(path.join(store, 'sess-1', 'chapters'), { recursive: true })
    fs.writeFileSync(path.join(store, 'sess-1', 'chapters', '001-renderer.md'), doc('Renderer chapter', 'renderer body details', 'The renderer writes the body.'))
    const both = searchBoth(mirror, store, 'renderer body', 800, { localPathPrefix: '.dsh-chapters' })
    assert.ok(both.sources.poolMatches > 0, 'the mirror rule matches')
    assert.ok(both.sources.localMatches > 0, 'the local chapter matches')
    assert.ok(both.results.some((r) => r.kind === 'chapter' && r.path === path.join('.dsh-chapters', 'sess-1', 'chapters', '001-renderer.md')), `local chapter is retained: ${JSON.stringify(both.results)}`)
    assert.ok(both.results.some((r) => r.kind === 'rule' && r.path.startsWith('rules/PK/')), 'the pool rule is retained too')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('a chapter present in both corpora is emitted once, with the local path', () => {
  const tmp = root('search-dedupe-')
  try {
    const mirror = path.join(tmp, '.dsh-knowledge')
    const store = path.join(tmp, '.dsh-chapters')
    fs.mkdirSync(path.join(mirror, 'chapters', 'PK', 'sess-1', 'chapters'), { recursive: true })
    fs.mkdirSync(path.join(store, 'sess-1', 'chapters'), { recursive: true })
    const text = doc('Renderer chapter', 'renderer body details', 'The renderer writes the body.')
    fs.writeFileSync(path.join(store, 'sess-1', 'chapters', '001-renderer.md'), text)
    fs.writeFileSync(path.join(mirror, 'chapters', 'PK', 'sess-1', 'chapters', '001-renderer.md'), text)
    const both = searchBoth(mirror, store, 'renderer body', 800, { localPathPrefix: '.dsh-chapters' })
    const hits = both.results.filter((r) => r.path.endsWith('001-renderer.md'))
    assert.equal(hits.length, 1, `duplicate chapter was not collapsed: ${JSON.stringify(both.results)}`)
    assert.equal(hits[0]!.path, path.join('.dsh-chapters', 'sess-1', 'chapters', '001-renderer.md'))
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('blank and non-matching queries are distinguishable from missing documents', () => {
  const tmp = root('search-empty-')
  try {
    const mirror = path.join(tmp, '.dsh-knowledge')
    const store = path.join(tmp, '.dsh-chapters')
    fs.mkdirSync(path.join(store, 'sess-1', 'chapters'), { recursive: true })
    fs.writeFileSync(path.join(store, 'sess-1', 'chapters', '001-renderer.md'), doc('Renderer chapter', 'renderer body details', 'The renderer writes the body.'))
    const blank = searchBoth(mirror, store, '   ', 400, { localPathPrefix: '.dsh-chapters' })
    assert.equal(blank.total, 0)
    assert.equal(blank.sources.localDocuments, 1)
    assert.equal(blank.sources.poolDocuments, 0)
    const none = searchBoth(mirror, store, 'zzz nonexistent qqq', 400, { localPathPrefix: '.dsh-chapters' })
    assert.equal(none.total, 0)
    assert.equal(none.sources.localMatches, 0)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})
