/**
 * Shared payload builders for the chapters_list / chapters_search surfaces (#841).
 *
 * The agent tools and the host-plane human commands must show the same bytes;
 * keeping the assembly here means the two cannot drift. This module performs
 * no retrieval accounting (the tool adapter owns that) and never reads chapter
 * bodies into the payload.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { listSessionChapters } from './chapter-list.ts'
import { searchBoth, searchLocalStore } from './search.ts'
import { DEFAULT_CLONE_DIR, projectForCwd } from './sync.ts'
import { resolveStoreRoot, type RegistryStore } from './store.ts'
import type { SessionState } from './registry.ts'

/** The read-only store slice the query builders need. */
export type ChapterQueryStore = Pick<RegistryStore, 'get' | 'projects'>

/** The config slice shared by the agent tools and host commands. */
export interface ChapterQueryConfig {
  artifactStoreRoot: string
  harnessId?: string
  rulesCoreBonus?: number
  searchMaxTokens?: number
}

export async function buildChaptersListPayload(
  store: ChapterQueryStore | undefined,
  config: ChapterQueryConfig,
  cwd: string,
  sessionId: string,
) {
  const storeRoot = resolveStoreRoot(cwd, config.artifactStoreRoot)
  let state: SessionState | undefined
  try { state = store !== undefined ? await store.get(sessionId) : undefined } catch { state = undefined }
  const listed = listSessionChapters(storeRoot, sessionId, {
    pathPrefix: config.artifactStoreRoot,
    ...(state !== undefined ? { state } : {}),
  })
  return {
    ok: true as const,
    sessionId: listed.sessionId,
    total: listed.total,
    chapters: listed.chapters.map((c) => ({
      number: c.number,
      title: c.title,
      summary: c.summary,
      topics: c.topics,
      ...(c.seqRange !== undefined ? { seqRange: c.seqRange } : {}),
      ...(c.events !== undefined ? { events: c.events } : {}),
      ...(c.messages !== undefined ? { messages: c.messages } : {}),
      ...(c.tokens !== undefined ? { tokens: c.tokens } : {}),
      ...(c.sha256 !== undefined ? { sha256: c.sha256 } : {}),
      path: c.path,
      ...(c.generated !== undefined ? { generated: c.generated } : {}),
    })),
    ...(listed.note !== undefined ? { note: listed.note } : {}),
  }
}

export function buildChaptersSearchPayload(
  store: ChapterQueryStore | undefined,
  config: ChapterQueryConfig,
  cwd: string,
  query: string,
  maxTokens?: number,
) {
  const cloneDir = path.join(cwd, DEFAULT_CLONE_DIR)
  const budget = maxTokens ?? config.searchMaxTokens ?? 400
  const doorTail = (): string => {
    let linked = false
    try { linked = store !== undefined && projectForCwd(store.projects(), cwd) !== undefined } catch { linked = false }
    return linked
      ? 'linked project has no pool mirror on disk yet — the sync loop pulls it; /chapters-status shows the last sync'
      : 'no pool mirror — link one with /chapters-link to reach other machines\u2019 work'
  }
  const localNote = (n: number): string => `searched this machine's store (${String(n)} indexed document(s); ${doorTail()})`
  const storeRoot = resolveStoreRoot(cwd, config.artifactStoreRoot)
  const localOpts = (): { rulesCoreBonus?: number; pathPrefix?: string } => ({
    ...(config.rulesCoreBonus !== undefined ? { rulesCoreBonus: config.rulesCoreBonus } : {}),
    pathPrefix: config.artifactStoreRoot,
  })
  if (!fs.existsSync(cloneDir)) {
    const local = searchLocalStore(storeRoot, query, budget, localOpts())
    return {
      ok: true as const,
      results: local.results.map((r) => ({ score: r.score, date: r.date, kind: r.kind, title: r.title, path: r.path, topics: r.topics })),
      total: local.total,
      shown: local.shown,
      line: local.line,
      budget: local.budget,
      ...(local.results.length > 0
        ? { note: localNote(local.documents) }
        : { note: local.documents === 0
          ? `nothing archived in this workspace yet — nothing to search (0 indexed documents; ${doorTail()})`
          : `no match in this machine's store (${String(local.documents)} indexed document(s) searched; ${doorTail()})` }),
    }
  }
  const both = searchBoth(cloneDir, storeRoot, query, budget, {
    ...(config.harnessId !== undefined ? { harnessId: config.harnessId } : {}),
    ...(config.rulesCoreBonus !== undefined ? { rulesCoreBonus: config.rulesCoreBonus } : {}),
    localPathPrefix: config.artifactStoreRoot,
  })
  const trimNote = both.total > both.shown
    ? `showing ${both.shown} of ${both.total} within ${both.budget.requested} tokens — raise maxTokens to see the rest`
    : undefined
  const doorNote = both.sources.poolMatches === 0 && both.sources.localMatches > 0
    ? `no pool match; found ${both.results.length} in this machine's store (${String(both.sources.localDocuments)} indexed document(s))`
    : both.sources.localMatches > 0 && both.sources.poolMatches > 0
      ? `searched this machine's store (${String(both.sources.localDocuments)} indexed document(s)) and the pool mirror; merged ${both.sources.localMatches} local and ${both.sources.poolMatches} pool match(es)`
      : both.sources.localMatches === 0 && both.sources.poolMatches === 0
        ? `nothing matched in the pool mirror or this machine's store (${String(both.sources.localDocuments)} local document(s) searched)`
        : undefined
  const note = [doorNote, trimNote].filter((part): part is string => part !== undefined).join('; ')
  return {
    ok: true as const,
    results: both.results.map((r) => ({ score: r.score, date: r.date, kind: r.kind, title: r.title, path: r.path, topics: r.topics })),
    total: both.total,
    shown: both.shown,
    ...(both.sources.localMatches > 0 ? { line: both.line } : {}),
    budget: both.budget,
    ...(note !== '' ? { note } : {}),
  }
}
