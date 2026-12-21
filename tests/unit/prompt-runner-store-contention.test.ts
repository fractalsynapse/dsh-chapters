/**
 * #766: the live vanished-boundary shape, reproduced through the REAL store section lock.
 *
 * A turn/end handler must claim its prompt row while another door (archive/enrichment) holds
 * the same session's section. The shared `inside` set used to refuse that claim as "re-entry";
 * the runner's chain swallowed the refusal and the boundary vanished with no row and no log.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeDomainStore } from '../../src/store.ts'
import { makePromptRoundRunner } from '../../src/prompt-runner.ts'
import { freshSession } from '../../src/registry.ts'

function storeFakeDomain() {
  const maps = new Map<string, Map<string, unknown>>()
  return {
    table: (name: string) => {
      let m = maps.get(name)
      if (m === undefined) { m = new Map<string, unknown>(); maps.set(name, m) }
      return {
        get: (k: string) => m!.get(k),
        put: async (k: string, v: unknown) => { m!.set(k, structuredClone(v)) },
        delete: async (k: string) => m!.delete(k),
        entries: () => m!.entries(),
      }
    },
  }
}

const waitFor = async (pred: () => Promise<boolean>, ms = 1000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!(await pred()) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(await pred(), 'the prompt boundary did not claim within the bound')
}

test('#766: a turn/end claim queues behind a held archive section and still lands — no vanished boundary', async () => {
  const store = makeDomainStore(storeFakeDomain() as never)
  await store.put('S', freshSession('S'))
  const warnings: string[] = []
  let calls = 0
  const run = makePromptRoundRunner({
    enabled: () => true,
    eligible: () => true,
    store,
    now: () => '2026-12-21T00:00:00.000Z',
    log: () => {},
    warn: (m) => { warnings.push(m) },
    generate: async () => {
      calls += 1
      return { ok: true, text: 'Land the fix, then cut the release.' }
    },
  })
  // The concurrent archive/enrichment door holds the section first.
  const holder = store.mutate('S', async (row) => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    return { ...row, nextChapterNumber: 2 }
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  run({ id: 'S' }, { type: 'turn/end', seq: 41, data: { turn: 1 } })
  await Promise.all([holder, waitFor(async () => (await store.get('S')).promptSuggestion.status === 'ready')])
  const row = await store.get('S')
  assert.equal(row.promptSuggestion.status, 'ready', 'the boundary claim and outcome landed despite the concurrent section')
  assert.equal(row.promptSuggestion.turnSeq, 41)
  assert.equal(row.nextChapterNumber, 2, 'the concurrent door\'s commit survived too')
  assert.equal(calls, 1, 'exactly one generation')
  assert.deepEqual(warnings, [], 'a legitimate concurrent writer is not a rejected re-entry')
})
