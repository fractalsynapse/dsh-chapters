/**
 * #801 — a restarted host must wake the enrichment queue without waiting for
 * compaction, a sync pass, or the manual `/chapters-rule reprocess` path.
 *
 * This drives the real engine and queue: the storage table is seeded with one
 * pending chapter, the engine is constructed (the restart), and its constructor
 * wake must mine the chapter and write its session rule + receipt.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ChaptersCompactionEngine } from '../../src/engine.ts'
import { collectStoreRules } from '../../src/rules.ts'
import { sha256 } from '../../src/render.ts'

const ANSWER = JSON.stringify({
  title: 'Enriched title',
  summary: 'A summary that is informative enough.',
  topics: ['auth'],
  rules: [{ text: 'Always run the focused tests before opening a pull request.', category: 'testing', quote: '', basis: 'inferred' }],
})

async function harness() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-restart-'))
  const sid = 'session-restart'
  const rel = `.dsh-chapters/${sid}/chapters/001-topic.md`
  const body = '# Topic\n\n**User:** always run the focused tests before opening a pull request\n\n**Assistant:** done\n'
  const text = `---\ntitle: "legacy fragment"\nsummary: deterministic summary text\ntopics: ["src/a.ts"]\n---\n${body}`
  fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true })
  fs.writeFileSync(path.join(ws, rel), text)
  const tables = new Map<string, Map<string, unknown>>()
  const table = (name: string) => {
    let m = tables.get(name)
    if (m === undefined) { m = new Map(); tables.set(name, m) }
    return {
      get: (k: string) => m!.get(k),
      put: async (k: string, v: unknown) => { m!.set(k, v) },
      entries: () => m!.entries(),
      get size() { return m!.size },
    }
  }
  await table('sessions').put(sid, {
    cwd: ws,
    chapters: [{
      number: 1, path: rel, title: 'legacy fragment', summary: 'deterministic summary text',
      topics: ['src/a.ts'], sha256: sha256(text), startSeq: 0, endSeq: 5, estimatedTokens: 10, messages: 4,
    }],
  })
  const domainLike = { table, close: async () => {} }
  const ctx = new Context() as unknown as Record<string, unknown> & {
    provide: (n: string, v: unknown) => unknown
    dispose?: () => unknown
  }
  ctx.provide('storageDomain', { open: async () => domainLike, get: () => domainLike })
  ctx.provide('tokenMeter', { measure: () => ({ totalTokens: 12 }), estimateMessage: (m: unknown) => Math.ceil(JSON.stringify(m).length / 4) })
  ctx.provide('llm', {
    resolveModelInfo: async () => ({ context: { contextWindow: 32_000 } }),
    stream: async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: ANSWER }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: ANSWER } }
    },
  })
  ctx.provide('sessions', {})
  ctx.provide('registry', {})
  ctx.provide('sessionProjections', { register: () => Promise.resolve({ stateOf: () => null }) })
  // The exact construction is the restart event: no compaction/sync/manual call follows.
  new ChaptersCompactionEngine(ctx as never, {
    thresholdRatio: 0.9, retainRatio: 0.15, summarizationProvider: '', summarizationModel: '',
    maxTokens: 900, compactionRetries: 1, maxOverflowRetries: 0, auto: false,
    artifactStoreRoot: '.dsh-chapters', chapterTokenTarget: 4000,
    harnessId: 'hA', rulesEnrichment: true, rulesAutoActivate: true,
    enrichmentEnabled: true, enrichmentModel: 'p/m1', enrichmentTrigger: 'both',
    elicitedPlot: false, plansInCheckpoint: false,
  } as never)
  return {
    ws, sid,
    dispose: () => {
      try { (ctx.fiber as { dispose?: () => unknown } | undefined)?.dispose?.() } catch { /* best-effort */ }
      fs.rmSync(ws, { recursive: true, force: true })
    },
  }
}

test('restart: engine construction wakes the enrichment queue and mines a pending session rule', async () => {
  const h = await harness()
  try {
    const storeDir = path.join(h.ws, '.dsh-chapters')
    let rules = collectStoreRules(storeDir, 'hA')
    for (let i = 0; i < 200 && rules.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
      rules = collectStoreRules(storeDir, 'hA')
    }
    assert.equal(rules.length, 1, 'startup drain wrote the session rule without manual reprocess')
    assert.equal(rules[0]!.session, h.sid)
    assert.equal(rules[0]!.scope, 'session')
    assert.equal(rules[0]!.basis, 'inferred')
    assert.equal(rules[0]!.chapter, 1)
    const receiptFile = path.join(storeDir, 'rule-mining', 'hA', 'receipts.jsonl')
    assert.ok(fs.existsSync(receiptFile), 'startup drain wrote the mining receipt')
    const receipts = fs.readFileSync(receiptFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { session?: string; chapter?: number })
    assert.ok(receipts.some((r) => r.session === h.sid && r.chapter === 1))
  } finally { h.dispose() }
})
