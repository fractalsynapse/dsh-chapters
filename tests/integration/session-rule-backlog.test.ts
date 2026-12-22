/**
 * #795 acceptance at the product boundary: a Chapters session's rules are written to the
 * local session-rule store and rendered by the same head builder the model sees.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createEnrichWiring, type EnrichWiringDeps } from '../../src/enrich-wire.ts'
import { captureMinedRules } from '../../src/session-rules.ts'
import { buildRulesSection, collectStoreRules } from '../../src/rules.ts'
import { sha256 } from '../../src/render.ts'
import { withMutate } from '../fake-store.ts'

async function pump(w: { isDraining(): boolean }): Promise<void> {
  for (let i = 0; i < 400 && w.isDraining(); i += 1) for (let j = 0; j < 6; j += 1) await Promise.resolve()
}

const miningPrompt = (prompt: string): boolean => /STANDING ORDERS/.test(prompt)
const minedAnswer = '{"rules":[{"text":"Always run the focused tests before opening a pull request.","category":"testing","quote":"","basis":"inferred"}]}'
const annotationAnswer = '{"title":"Enriched title","summary":"Model summary sentence here.","topics":["auth"]}'

function makeState(ws: string, sid: string, sentinel = ''): Record<string, unknown> {
  const rel = `.dsh-chapters/${sid}/chapters/001-topic.md`
  const body = `# Topic ${sid}\n\n**User:** always run the focused tests before opening a pull request${sentinel}\n\n**Assistant:** done\n`
  const text = `---\ntitle: "Enriched title"\nsummary: "Model summary sentence here."\ntopics: ["auth"]\n---\n${body}`
  fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true })
  fs.writeFileSync(path.join(ws, rel), text)
  return {
    cwd: ws,
    chapters: [{
      number: 1, path: rel, title: 'Enriched title', summary: 'Model summary sentence here.',
      topics: ['auth'], sha256: sha256(text), startSeq: 0, endSeq: 5, estimatedTokens: 10, messages: 4,
    }],
  }
}

test('#795: a chapters session gets an active session rule and the rebuilt head renders it', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-795-'))
  const sessions = new Map<string, Record<string, unknown>>([
    ['session-old-fail', makeState(ws, 'session-old-fail', ' OLD_FAIL')],
    ['session-active', makeState(ws, 'session-active')],
  ])
  const settings = new Map<string, string>()
  const store = withMutate({
    get: async (id: string) => sessions.get(id),
    put: async (id: string, next: { chapters: unknown[] }) => { sessions.get(id)!.chapters = next.chapters },
    sessions: () => sessions.entries(),
    getSetting: (k: string) => settings.get(k),
    putSetting: async (k: string, v: string) => { settings.set(k, v) },
  }) as unknown as EnrichWiringDeps['store']
  const deps: EnrichWiringDeps = {
    store,
    cwd: () => ws,
    activeSessionId: () => 'session-active',
    config: { enabled: true, model: 'p/m1', trigger: 'manual', idleMs: 10, batchCap: 5, mineRules: true, mineCap: 3, rulesAutoActivate: true },
    fetch: async (prompt) => {
      if (prompt.includes('OLD_FAIL')) throw new Error('older chapter model failure')
      return miningPrompt(prompt) ? minedAnswer : annotationAnswer
    },
    conversationRoute: () => ({ provider: 'p', model: 'm1' }),
    harnessId: 'h1',
    onMinedRules: async ({ sessionId, chapterNumber, humanText, rules, max, autoActivate, nearDuplicateThreshold }) => {
      const res = captureMinedRules({
        storeDir: path.join(ws, '.dsh-chapters'), harnessId: 'h1', sessionId,
        records: new Map(), humanText, rules, maxPerChapter: max, chapterNumber,
        autoActivate, ancestorSessions: new Set([sessionId]), nearDuplicateThreshold,
      })
      return { written: res.ids.length, stated: res.stated, inferred: res.inferred, pending: res.pending, ids: res.ids, funnel: res.funnel }
    },
    log: () => undefined,
    warn: () => undefined,
    setTimer: (fn) => { const t = setTimeout(fn, 100_000); return { cancel: () => clearTimeout(t) } },
  }
  try {
    const w = createEnrichWiring(deps)
    w.runNow(ws, 1)
    await pump(w)

    const rules = collectStoreRules(path.join(ws, '.dsh-chapters'), 'h1')
    assert.equal(rules.length, 1, 'one session rule was written')
    assert.equal(rules[0]!.session, 'session-active')
    assert.equal(rules[0]!.scope, 'session')
    assert.equal(rules[0]!.basis, 'inferred')
    assert.equal(rules[0]!.chapter, 1)
    const receipt = path.join(ws, '.dsh-chapters', 'rule-mining', 'h1', 'receipts.jsonl')
    assert.equal(fs.readFileSync(receipt, 'utf8').trim().split('\n').length, 1)

    const section = buildRulesSection(path.join(ws, '.dsh-knowledge'), {
      projectKey: 'PK795', harnessId: 'h1', budgetTokens: 1200,
      storeDir: path.join(ws, '.dsh-chapters'), ancestorSessions: new Set(['session-active']),
    })
    assert.equal(section.kind, 'ok', JSON.stringify(section))
    assert.match(section.text, /Always run the focused tests before opening a pull request/)
    assert.match(section.text, /inferred from ch\.1 — nobody said it/)
  } finally { fs.rmSync(ws, { recursive: true, force: true }) }
})
