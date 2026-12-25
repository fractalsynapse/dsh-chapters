/**
 * #841: human `/chapters-list` and `/chapters-search` commands must show the
 * exact agent payloads, including enriched frontmatter metadata (summary
 * included) and never chapter body content. The two surfaces share one
 * payload builder; these rows prove the wiring end to end through both doors.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildChaptersTools } from '../../src/tools.ts'
import { makeDomainStore } from '../../src/store.ts'
import { registerHostCommands } from '../../src/commands.ts'

type Cmd = { handler: (inv: { agent: unknown; rawInput?: string }) => Promise<{ kind: string; text?: string }> }

function world() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'human-chapter-commands-'))
  const tables = new Map<string, Map<string, unknown>>()
  const table = (name: string): unknown => {
    let m = tables.get(name)
    if (m === undefined) { m = new Map(); tables.set(name, m) }
    return { get: (k: string) => m!.get(k), put: async (k: string, v: unknown) => { m!.set(k, v) }, entries: () => m!.entries() }
  }
  const store = makeDomainStore({ table: table as never, close: async () => {} })
  const toolsCtx = {
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 131072 } }) },
    agents: { get: () => ({ followup: (_m?: unknown) => {} }), create: async () => ({ followup: (_m?: unknown) => {}, dispose: async () => {} }) },
    get: () => undefined,
    sessionProjections: { stateOf: () => 'chapters' },
    logger: { info: () => {}, warn: () => {} },
  } as never
  const config = {
    artifactStoreRoot: '.dsh-chapters', chapterTokenTarget: 8000, toolResultDeferFloorTokens: 200,
    continuationBudgetRatio: 0.25, fallbackPreset: 'chapters', mergeThreshold: 0.3, chapterLimit: 8000,
    harnessId: 'hC', searchMaxTokens: 800,
  } as never
  const built = buildChaptersTools(toolsCtx, store, config)
  const defs = new Map<string, Cmd>()
  const commandCtx = {
    logger: { info: () => {}, warn: () => {} },
    get: () => ({
      register: (d: Cmd & { name: string }) => {
        defs.set(d.name, d)
        return () => {}
      },
    }),
  }
  registerHostCommands(commandCtx as never, { table: table as never, close: async () => {} } as never, {
    artifactStoreRoot: '.dsh-chapters', harnessId: 'hC', store, searchMaxTokens: 800,
  })
  const caller = { session: { id: 'sess-9', header: { cwd: tmp } } }
  const seed = (): void => {
    const chapters = path.join(tmp, '.dsh-chapters', 'sess-9', 'chapters')
    fs.mkdirSync(chapters, { recursive: true })
    fs.writeFileSync(path.join(chapters, '001-renderer.md'), [
      '---', 'title: "Wire the renderer"', 'summary: "how bodies are written"',
      'topics: ["render", "chapter"]', 'seqRange: [8, 930]', 'events: 42', 'messages: 7', 'tokens: 1234',
      'sha256: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'generated:', '  summary:', '    - by: model', '      model: test-model', '      at: 2026-12-24T16:00:00.000Z', '      pluginVersion: 0.2.92',
      '---', '', 'BODY_MARKER that must not be printed', '',
    ].join('\n'))
    fs.writeFileSync(path.join(chapters, 'plan-002-plan.md'), [
      '---', 'kind: plan', 'title: "A plan"', 'summary: "not a chapter"', 'topics: ["render"]', '---', '',
      'PLAN_BODY_MARKER', '',
    ].join('\n'))
  }
  return { tmp, built, defs, caller, seed, dispose: () => fs.rmSync(tmp, { recursive: true, force: true }) }
}

const payloadText = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value, null, 1)

test('the human commands are registered on the host plane', () => {
  const w = world()
  try {
    assert.ok(w.defs.has('chapters-list'))
    assert.ok(w.defs.has('chapters-search'))
  } finally { w.dispose() }
})

test('/chapters-list prints exactly the chapters_list payload with summary and metadata, never chapter bodies', async () => {
  const w = world()
  try {
    w.seed()
    const out = await w.built.chaptersList.execute({} as never, { agent: w.caller } as never)
    const r = await w.defs.get('chapters-list')!.handler({ agent: w.caller })
    assert.equal(r.kind, 'success')
    assert.equal(r.text, payloadText(out))
    const parsed = JSON.parse(r.text ?? '') as { total: number; chapters: Array<Record<string, unknown>> }
    assert.equal(parsed.total, 1)
    assert.equal(parsed.chapters[0]?.summary, 'how bodies are written')
    assert.equal(parsed.chapters[0]?.title, 'Wire the renderer')
    assert.deepEqual(parsed.chapters[0]?.topics, ['render', 'chapter'])
    assert.equal(parsed.chapters[0]?.messages, 7)
    assert.equal(parsed.chapters[0]?.events, 42)
    assert.equal(parsed.chapters[0]?.tokens, 1234)
    assert.equal((parsed.chapters[0]?.generated as { summary?: Array<{ model?: string }> } | undefined)?.summary?.[0]?.model, 'test-model')
    assert.equal(r.text?.includes('BODY_MARKER'), false, 'chapter content must not leak into the list')
    assert.equal(r.text?.includes('A plan'), false, 'plans are not chapters')
    assert.equal(r.text?.includes('PLAN_BODY_MARKER'), false)
  } finally { w.dispose() }
})

test('/chapters-search prints exactly the chapters_search payload and accepts maxTokens in either form', async () => {
  const w = world()
  try {
    w.seed()
    const out = await w.built.chaptersSearch.execute({ query: 'renderer', maxTokens: 800 } as never, { agent: w.caller } as never)
    const expected = payloadText(out)
    const positional = await w.defs.get('chapters-search')!.handler({ agent: w.caller, rawInput: 'renderer 800' })
    assert.equal(positional.kind, 'success')
    assert.equal(positional.text, expected)
    const flagged = await w.defs.get('chapters-search')!.handler({ agent: w.caller, rawInput: 'renderer --max-tokens 800' })
    assert.equal(flagged.kind, 'success')
    assert.equal(flagged.text, expected)
    assert.ok(expected.includes('Wire the renderer'))
    assert.equal(expected.includes('BODY_MARKER'), false, 'chapter content must not leak into search results')
  } finally { w.dispose() }
})

test('/chapters-search and /chapters-list refuse bad invocations clearly, without throwing', async () => {
  const w = world()
  try {
    const search = w.defs.get('chapters-search')!
    const missing = await search.handler({ agent: w.caller, rawInput: '' })
    assert.equal(missing.kind, 'error')
    assert.match(missing.text ?? '', /usage: \/chapters-search <query>/)
    const badBudget = await search.handler({ agent: w.caller, rawInput: 'renderer --max-tokens many' })
    assert.equal(badBudget.kind, 'error')
    assert.match(badBudget.text ?? '', /maxTokens must be a positive whole number/)
    const noSession = await w.defs.get('chapters-list')!.handler({ agent: undefined })
    assert.equal(noSession.kind, 'error')
    assert.match(noSession.text ?? '', /no session context/)
  } finally { w.dispose() }
})

test('empty list and search responses preserve the tool notes exactly', async () => {
  const w = world()
  try {
    const emptyCaller = { session: { id: 'sess-empty', header: { cwd: w.tmp } } }
    const listOut = await w.built.chaptersList.execute({} as never, { agent: emptyCaller } as never)
    const list = await w.defs.get('chapters-list')!.handler({ agent: emptyCaller })
    assert.equal(list.kind, 'success')
    assert.equal(list.text, payloadText(listOut))
    assert.match(list.text ?? '', /no archived chapters for this session yet/)

    const searchOut = await w.built.chaptersSearch.execute({ query: 'nothing-here' } as never, { agent: emptyCaller } as never)
    const search = await w.defs.get('chapters-search')!.handler({ agent: emptyCaller, rawInput: 'nothing-here' })
    assert.equal(search.kind, 'success')
    assert.equal(search.text, payloadText(searchOut))
    assert.match(search.text ?? '', /nothing archived in this workspace yet/)
  } finally { w.dispose() }
})
