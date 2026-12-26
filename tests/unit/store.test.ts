/**
 * L0/L1 tests for the store adapters. The domain here is a Map — the point is
 * the ADAPTER behavior (fresh-state defaulting, allocator read-modify-write,
 * gitignore add-once, ENOENT-vs-error) with zero harness. The real backend's
 * durability is the boot witness (docs/development.md § L2), not this file.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSessionState, chapterDomainSpec, ensureStoreGitignore, makeAllocator, makeArchiveFs, makeDomainStore, commitChapters, type DomainLike } from '../../src/store.ts'
import { freshSession, linkChild } from '../../src/registry.ts'
import type { ChapterRecord } from '../../src/archive.ts'

const record = (number: number): ChapterRecord => ({
  number, path: `.dsh-chapters/A/chapters/${number}-x.md`, title: `T${number}`, summary: 's',
  startSeq: 0, endSeq: 1, sha256: 'f'.repeat(64), estimatedTokens: 10, artifacts: [],
})

/** In-memory stand-in for the opened domain table (shape-compatible). */
const fakeDomain = (): { domain: DomainLike; map: Map<string, any> } => {
  const map = new Map<string, any>()
  const domain: DomainLike = {
    table() {
      return {
        get: (k) => map.get(k),
        put: async (k, v) => { map.set(k, structuredClone(v)) },
        entries: () => map.entries(),
        get size() { return map.size },
      }
    },
    close: async () => {},
  }
  return { domain, map }
}

test('domain spec declares the dsh_chapters name and sessions table', () => {
  assert.equal(chapterDomainSpec.name, 'dsh_chapters')
  assert.ok('sessions' in (chapterDomainSpec as any).tables)
})

test('store.get on an unknown session yields fresh state, not undefined', async () => {
  const { domain } = fakeDomain()
  const store = makeDomainStore(domain)
  const s = await store.get('new-one')
  assert.deepEqual(s, freshSession('new-one'))
})

test('makeAllocator reserves through the port and is idempotent per attempt', async () => {
  const { domain, map } = fakeDomain()
  const store = makeDomainStore(domain)
  const allocator = makeAllocator(store, 'A')
  assert.deepEqual(await allocator.reserve('A@100', 2), [1, 2])
  assert.deepEqual(await allocator.reserve('A@100', 2), [1, 2])   // retry: SAME numbers
  assert.deepEqual(await allocator.reserve('A@200', 1), [3])      // new attempt advances
  assert.equal(map.get('A').nextChapterNumber, 4)
})

test('commitChapters accumulates and skips a no-op write when nothing changed', async () => {
  const { domain, map } = fakeDomain()
  const store = makeDomainStore(domain)
  await commitChapters(store, 'A', [record(1)])
  const before = map.get('A')
  await commitChapters(store, 'A', [record(1)]) // duplicate number: state identical
  assert.equal(map.get('A'), before)            // untouched Map entry: no fake write
  await commitChapters(store, 'A', [record(2)])
  assert.deepEqual(map.get('A').chapters.map((c: ChapterRecord) => c.number), [1, 2])
})

test('ancestry links survive a store round-trip', async () => {
  const { domain, map } = fakeDomain()
  const store = makeDomainStore(domain)
  const b = linkChild(freshSession('B'), 'A', 'A')
  await store.put('B', b)
  assert.deepEqual(map.get('B').parentSession, 'A')
})

// ---------------------------------------------------------------- fs port

test('makeArchiveFs: nested mkdir on write, ENOENT reads undefined, other errors throw', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-ch-test-'))
  try {
    const fs = makeArchiveFs(base)
    assert.equal(await fs.read('nope/deep.txt'), undefined)
    await fs.write('a/b/c.md', 'body')
    assert.equal(await fs.read('a/b/c.md'), 'body')
    assert.equal(await fs.exists('a/b/c.md'), true)
    assert.equal(await fs.exists('a/b/missing.md'), false)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('ensureStoreGitignore adds once, no-ops when present, creates when absent', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-ch-test-'))
  try {
    const fs = makeArchiveFs(base)
    const first = await ensureStoreGitignore(fs, '.dsh-chapters')
    assert.match(first, /added \.dsh-chapters\/ to \.gitignore/)
    const text = await fs.read('.gitignore')
    assert.ok(text !== undefined && text.includes('.dsh-chapters/'))
    const second = await ensureStoreGitignore(fs, '.dsh-chapters')
    assert.match(second, /already in \.gitignore/)
    const after = await fs.read('.gitignore')
    assert.equal(after, text) // byte-stable on the second call
    // trailing-slash equivalence on the configured root
    assert.match(await ensureStoreGitignore(fs, '.dsh-chapters/'), /already in/)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('#71 deleteSetting: with table delete it REMOVES the row (absent ≠ stored-empty); without it, it refuses loudly', async () => {
  const withDelete = fakeDomain()
  // the shared fake table lacks delete — the refusal arm first:
  const store1 = makeDomainStore(withDelete.domain)
  await store1.putSetting('prompt.model', 'p/m')
  assert.equal(store1.getSetting('prompt.model'), 'p/m')
  await assert.rejects(() => store1.deleteSetting('prompt.model'), /lacks delete/)
  assert.equal(store1.getSetting('prompt.model'), 'p/m', 'the refusal changed nothing')

  // a table that DOES answer delete (every supported host — the 0.2.x domain contract):
  const map = new Map<string, any>()
  const domain: DomainLike = {
    table() {
      return {
        get: (k: string) => map.get(k),
        put: async (k: string, v: unknown) => { map.set(k, structuredClone(v)) },
        delete: async (k: string) => map.delete(k),
        entries: () => map.entries(),
        get size() { return map.size },
      } as never
    },
    close: async () => {},
  }
  const store2 = makeDomainStore(domain)
  await store2.putSetting('prompt.model', '')
  assert.equal(store2.getSetting('prompt.model'), '', 'stored empty is the OFF state')
  await store2.deleteSetting('prompt.model')
  assert.equal(store2.getSetting('prompt.model'), undefined, 'delete is the ABSENT state — config falls back')
})

test('#609/#620: the durable row parses every status the loop can WRITE — off, idle, running, analyzing, ready, failed', () => {
  // #609 shipped idle writes while this schema still enumerated four statuses: the landmine loads on
  // first idle write (parse-on-load throws and the row will not come back). Pinned for good, with
  // #620's running added the same way — writes and the durable schema cannot drift silently.
  for (const status of ['off', 'idle', 'running', 'analyzing', 'ready', 'failed'] as const) {
    const parsed = parseSessionState({
      rev: 1, chapters: [], nextChapterNumber: 1, parentSession: '', rootSession: 'S',
      promptSuggestion: { status, text: '', turnSeq: null, error: '', at: 'now', intent: 'worker-step', goalRevision: null },
    })
    assert.equal(parsed.promptSuggestion?.status, status, `${status} must round-trip the durable schema`)
  }
})

test('#852: the durable session-off flag parses when present and old rows without it still load', () => {
  const base = {
    rev: 1, chapters: [], nextChapterNumber: 1, parentSession: '', rootSession: 'S',
    promptSuggestion: { status: 'off', text: '', turnSeq: null, error: '', at: 'now', intent: 'worker-step', goalRevision: null },
  }
  const on = parseSessionState({ ...base })
  assert.equal(on.promptOff, undefined, 'a row written before #852 has no session-off fact')
  const off = parseSessionState({ ...base, promptOff: true })
  assert.equal(off.promptOff, true, 'the explicit session Off survives a durable parse')
})

// ─────────────── #634: one lock per domain, no unguarded overwrite ───────────────


// #634 helper: a fake DomainLike with real per-table maps (get/put/entries/delete).
function storeFakeDomain() {
  const maps: Record<string, Map<string, never>> = {}
  const mkTable = (name: string) => {
    const m = maps[name] ??= new Map<string, never>()
    return {
      get: (k: string): never => m.get(k) as never,
      put: async (k: string, v: never) => { m.set(k, v) },
      delete: async (k: string) => m.delete(k),
      entries: () => m.entries(),
    } as never
  }
  return { table: (name: string) => mkTable(name), domainName: 'test' }
}

test('#634: two makeDomainStore wrappers over ONE domain are the SAME instance — the section lock is process-real', () => {
  const domain = storeFakeDomain()
  const a = makeDomainStore(domain as never)
  const b = makeDomainStore(domain as never)
  assert.equal(a, b, 'per-instance sections maps were the bug: two wrappers, two locks, both reading rev 0 (the traced clobber)')
})

test('#634: put without expectedRev on an EXISTING row refuses with numbers; fresh rows still pass', async () => {
  const domain = storeFakeDomain()
  const store = makeDomainStore(domain as never)
  await store.mutate('S', (row) => ({ ...row, promptSuggestion: { ...row.promptSuggestion, status: 'analyzing', turnSeq: 19 } }))
  const stale = await store.get('S')
  await store.mutate('S', (row) => ({ ...row, note: 'lived' }))
  await assert.rejects(() => store.put('S', { ...stale }), /exists .* no expectedRev/, 'the stale whole-row write — the exact race the trace caught — must be REFUSED, not silently last')
  await store.put('FRESH-KID', freshSession('FRESH-KID'))
  assert.notEqual(await (domain as unknown as { table: (n: string) => { get: (k: string) => unknown } }).table('sessions').get('FRESH-KID'), undefined, 'new-row creation (continue-core links) stays unburdened')
})

test('#634: the raced interleaving is now impossible — a stale put cannot erase a live claim', async () => {
  const domain = storeFakeDomain()
  const store = makeDomainStore(domain as never)
  // writer A claims analyzing (as the boundary handler does)
  await store.mutate('S', (row) => ({ ...row, promptSuggestion: { ...row.promptSuggestion, status: 'analyzing', turnSeq: 19 } }))
  // writer B read BEFORE A (rev 0 era), commits AFTER A — the clobber shape from the trace
  const before = freshSession('S')
  await assert.rejects(() => store.put('S', { ...before, promptSuggestion: { ...before.promptSuggestion, status: 'off' } }))
  const row = await store.get('S')
  assert.equal(row.promptSuggestion?.status, 'analyzing', 'the claim survives; the eraser is refused with numbers')
})

test('#766/#634: concurrent independent mutations queue behind the section — they are not re-entry', async () => {
  const domain = storeFakeDomain()
  const a = makeDomainStore(domain as never)
  const b = makeDomainStore(domain as never)
  const order: string[] = []
  const first = a.mutate('S', async (row) => {
    order.push('first-start')
    await new Promise((resolve) => setTimeout(resolve, 25))
    order.push('first-end')
    return {
      ...row,
      promptSuggestion: { ...row.promptSuggestion, status: 'analyzing', turnSeq: 19 },
    }
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  // The prompt runner's turn/end claim and a concurrent archive/enrichment write are BOTH
  // legitimate callers of the one shared section. The old shared `inside` set refused this
  // second call with "re-entered the registry section"; the prompt chain then swallowed it.
  const second = b.mutate('S', (row) => {
    order.push('second-run')
    return { ...row, nextChapterNumber: row.nextChapterNumber + 1 }
  })
  await Promise.all([first, second])
  assert.deepEqual(order, ['first-start', 'first-end', 'second-run'], 'the second caller waits for the first section, then runs')
  const row = await a.get('S')
  assert.equal(row.promptSuggestion?.status, 'analyzing', 'the first writer committed')
  assert.equal(row.nextChapterNumber, 2, 'the second writer read the LIVE row after the first section and preserved its claim')
})

test('#766/#634: a true nested mutation for the same session is still refused, not deadlocked', async () => {
  const store = makeDomainStore(storeFakeDomain() as never)
  await assert.rejects(
    () => store.mutate('S', async (row) => {
      await store.mutate('S', (inner) => inner)
      return row
    }),
    /re-entered the registry section/,
    'a call descending from the held section would wait on its own gate — refuse it loudly',
  )
})

test('#766: a task scheduled inside a completed section can mutate later (the held marker is not sticky)', async () => {
  const store = makeDomainStore(storeFakeDomain() as never)
  let later: Promise<void> | undefined
  await store.mutate('S', (row) => {
    later = new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        store.mutate('S', (live) => ({ ...live, nextChapterNumber: 7 })).then(() => { resolve() }, reject)
      }, 5)
    })
    return row
  })
  await later
  assert.equal((await store.get('S')).nextChapterNumber, 7, 'async context inheritance from a finished job must not be mistaken for nesting')
})
