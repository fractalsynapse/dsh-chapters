/**
 * #819: the current-session chapter inventory the model can call instead of
 * shelling out to list chapters. Enriched frontmatter, active-record filtering,
 * plan exclusion and workspace-openable paths are the observable contract.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listSessionChapters } from '../../src/chapter-list.ts'

const store = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'chapter-list-'))
const chapter = (lines: string[], body = '**Assistant:** body\n'): string => ['---', ...lines, '---', '', body].join('\n')

test('chapters_list helper lists active session chapters with enriched frontmatter, excludes plans and never crosses sessions', () => {
  const root = store()
  try {
    const dir = path.join(root, 'sess-a', 'chapters')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '002-two.md'), chapter([
      'title: "Two title"',
      `summary: ${JSON.stringify('First line\nSecond line')}`,
      'topics: ["alpha", "beta"]',
      'seqRange: [8, 930]',
      'events: 42',
      'tokens: 1234  # chars/4 estimate',
      'sha256: 120e9c08bde8240c6fb036cca0635a369af97fab13c49f90f55b65cdf915a5b4',
      'generated:',
      '  title:',
      '    - by: model',
      '      model: test-model',
      '      at: 2026-12-22T17:52:31.509Z',
      '      pluginVersion: 0.2.90',
    ]))
    fs.writeFileSync(path.join(dir, '001-one.md'), chapter(['title: "One title"', 'summary: "one"', 'topics: []', 'seqRange: [1, 7]', 'events: 3', 'tokens: 5', 'sha256: one']))
    fs.writeFileSync(path.join(dir, 'plan-003-plan.md'), chapter(['kind: plan', 'title: "A plan"', 'summary: "plan"', 'topics: []']))
    fs.mkdirSync(path.join(root, 'sess-b', 'chapters'), { recursive: true })
    fs.writeFileSync(path.join(root, 'sess-b', 'chapters', '001-other.md'), chapter(['title: "Other session"', 'summary: "no"', 'topics: []']))

    const listed = listSessionChapters(root, 'sess-a', { pathPrefix: '.dsh-chapters' })
    assert.equal(listed.sessionId, 'sess-a')
    assert.equal(listed.total, 2)
    assert.deepEqual(listed.chapters.map((c) => c.number), [1, 2])
    const two = listed.chapters[1]!
    assert.equal(two.title, 'Two title')
    assert.equal(two.summary, 'First line\nSecond line')
    assert.deepEqual(two.topics, ['alpha', 'beta'])
    assert.deepEqual(two.seqRange, [8, 930])
    assert.equal(two.events, 42)
    assert.equal(two.tokens, 1234)
    assert.equal(two.sha256, '120e9c08bde8240c6fb036cca0635a369af97fab13c49f90f55b65cdf915a5b4')
    assert.equal(two.path, path.join('.dsh-chapters', 'sess-a', 'chapters', '002-two.md'))
    assert.equal(two.generated?.title?.[0]?.model, 'test-model')
    assert.equal(two.generated?.title?.[0]?.pluginVersion, '0.2.90')
    assert.equal(listed.chapters.some((c) => c.title === 'A plan'), false, 'plans are not chapters')
    assert.equal(listed.chapters.some((c) => c.title === 'Other session'), false, 'other sessions never leak in')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('an empty session returns an empty list with a note, and state filters superseded chapters', () => {
  const root = store()
  try {
    const empty = listSessionChapters(root, 'never-archived', { pathPrefix: '.dsh-chapters' })
    assert.equal(empty.total, 0)
    assert.deepEqual(empty.chapters, [])
    assert.match(empty.note ?? '', /no archived chapters for this session yet/)
    const dir = path.join(root, 'sess-s', 'chapters')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '001-old.md'), chapter(['title: "Old"', 'summary: "old"', 'topics: []']))
    fs.writeFileSync(path.join(dir, '002-new.md'), chapter(['title: "New"', 'summary: "new"', 'topics: []']))
    const listed = listSessionChapters(root, 'sess-s', {
      pathPrefix: '.dsh-chapters',
      state: { chapters: [{ number: 1, status: 'superseded' }, { number: 2, messages: 7 }] } as never,
    })
    assert.deepEqual(listed.chapters.map((c) => c.number), [2])
    assert.equal(listed.chapters[0]?.messages, 7)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('missing metadata is omitted honestly, and unreadable/non-chapter files are handled', () => {
  const root = store()
  try {
    const dir = path.join(root, 'sess-min', 'chapters')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '001-minimal.md'), ['---', 'title: "Minimal"', '---', '', 'body'].join('\n'))
    fs.writeFileSync(path.join(dir, 'notes.md'), 'not a chapter number\n')
    fs.writeFileSync(path.join(dir, '002-rule.md'), ['---', 'kind: rule', 'title: "Not a chapter"', '---', '', 'rule'].join('\n'))
    const listed = listSessionChapters(root, 'sess-min', { pathPrefix: '.dsh-chapters' })
    assert.equal(listed.total, 1)
    const c = listed.chapters[0]!
    assert.equal(c.title, 'Minimal')
    assert.equal(c.summary, '')
    assert.deepEqual(c.topics, [])
    assert.equal(c.seqRange, undefined)
    assert.equal(c.events, undefined)
    assert.equal(c.tokens, undefined)
    assert.equal(c.sha256, undefined)
    assert.equal(c.generated, undefined)
    assert.equal(listSessionChapters(root, '', { pathPrefix: '.dsh-chapters' }).note, 'no calling session id')
    fs.mkdirSync(path.join(root, 'sess-bad'), { recursive: true })
    fs.writeFileSync(path.join(root, 'sess-bad', 'chapters'), 'not a directory')
    assert.match(listSessionChapters(root, 'sess-bad', { pathPrefix: '.dsh-chapters' }).note ?? '', /could not be read/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
