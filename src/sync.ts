/**
 * The sync loop (knowledge-repo.md §3.1, §5): workspace store → git mirror →
 * remote. The mirror lives INSIDE the workspace (`.dsh-knowledge`) so it is
 * transport, not storage (§3.1); the read path (the read tool) never touches
 * the clone.
 *
 * Best-effort by rule (§5.3): runSync never throws into the conversation
 * path — every failure returns `{ok: false, detail}` and lands in the status
 * file the /chapters-status command reads.
 */
import fs from 'node:fs'
import path from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { type CommitAuthor, type RemoteSpec } from './gitops.ts'
import { selectProvider, type ProviderKind, type SyncProvider } from './provider.ts'
import { buildIndexShards, entryFromChapter, parseCuration, stitchFragments, type CurationFact, type IndexEntry, type IndexManifest } from './indexing.ts'
import { analyzeTopics, planAppends, type VocabOpts } from './vocabulary.ts'
import { resolveStoreRoot } from './store.ts'
import { isSessionRuleFile } from './rules.ts'
import { isRemovedChapter } from './registry.ts'

/** A linked knowledge project (record §2.1, §8): one record per linked
 * workspace cwd; deepest-cwd match resolves the active project. */
export interface ProjectRecord {
  projectKey: string
  slug: string
  remote: string
  harnessId: string
  linkedAt: string
  /** Workspace cwd this record was linked from (deepest-prefix match, record §8). */
  cwd: string
  /** Transport kind (§15 amendment); absent = 'git' (pre-provider records). */
  kind?: ProviderKind
  /** TreeDX: the server-assigned repository id (resolved at link time). */
  repoId?: string | undefined
}

export interface SyncResult {
  ok: boolean
  /** What actually happened, for the status command and tests. */
  steps: string[]
  detail: string
  /** 'synced' only when the remote accepted the push; 'local-only' when the
   * mirror is current but the remote did not take it (record §5.3). */
  mode: 'synced' | 'local-only'
}

/**
 * Per-project credentials — stored under the DSH HOME, never the workspace
 * (user directive 2026-09-18: the project tree is the agent's reading room;
 * the plugin is the only accessor). 0600 file per projectKey. Note honestly:
 * same-uid files are a hygiene boundary, not a cryptographic one — the real
 * guarantee is that the plugin never echoes the token anywhere an agent sees.
 */
export const tokenPath = (projectKey: string): string =>
  dshHomePath('dsh-chapters', 'credentials', projectKey)

/** Pre-move location, migrated on first read (delete after copying). */
const legacyTokenPath = (cwd: string, storeRoot: string, projectKey: string): string =>
  path.join(resolveStoreRoot(cwd, storeRoot), '.git-auth', projectKey)

export function readToken(cwd: string, storeRoot: string, projectKey: string): string | undefined {
  try {
    const raw = fs.readFileSync(tokenPath(projectKey), 'utf8').trim()
    if (raw.length > 0) return raw
  } catch { /* not in home yet */ }
  const legacy = legacyTokenPath(cwd, storeRoot, projectKey)
  try {
    const raw = fs.readFileSync(legacy, 'utf8').trim()
    if (raw.length === 0) return undefined
    fs.mkdirSync(path.dirname(tokenPath(projectKey)), { recursive: true, mode: 0o700 })
    fs.writeFileSync(tokenPath(projectKey), raw + '\n', { mode: 0o600 })
    fs.rmSync(legacy, { force: true })
    return raw
  } catch {
    return undefined
  }
}

export function writeToken(projectKey: string, token: string): void {
  const p = tokenPath(projectKey)
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 })
  fs.writeFileSync(p, token + '\n', { mode: 0o600 })
}

export interface SyncOpts {
  /** Workspace root — the store and the mirror both live under it. */
  cwd: string
  /** Store root relative to cwd (`.dsh-chapters`). */
  storeRoot: string
  /** Mirror directory relative to cwd (`.dsh-knowledge`). */
  cloneDir: string
  project: ProjectRecord
  /** Per-harness token for this project (record §2.1); undefined for file remotes. */
  token?: string
  /** Collection files to (re)publish: one JSONL file per session's signatures. */
  collections?: { sessionId: string; lines: string[] }[]
  /** P2 §6.3 vocabulary pass over the mirror's chapters (undefined = off). */
  vocab?: VocabPassOpts
  /** Force a run even when the lock is held (tests). Default false. */
  force?: boolean
  /** Transport provider (tests inject a fake; default resolves from the
   * project record's kind via src/provider.ts — 'git' when absent). */
  provider?: SyncProvider
  /** #255: names the operator removed from THIS project's store. Rehydration skips them;
   * the count lands in the steps. Absent ⇒ guard inert (the pre-#255 behavior). */
  removed?: RemovedGuard
}

/**
 * Deepest-cwd match (record §8): the active knowledge project for a
 * workspace path. Shared by the notice line, the scheduler, and the commands.
 */
export function projectForCwd(records: Iterable<[string, ProjectRecord]>, cwd: string): ProjectRecord | undefined {
  let best: ProjectRecord | undefined
  for (const [, rec] of records) {
    if (cwd === rec.cwd || cwd.startsWith(`${rec.cwd}/`) || cwd.startsWith(`${rec.cwd}${path.sep}`)) {
      if (best === undefined || rec.cwd.length > best.cwd.length
        || (rec.cwd.length === best.cwd.length && rec.linkedAt > best.linkedAt)) best = rec
    }
  }
  return best
}

/** The mirror directory, relative to the workspace (record §3.1). */
export const DEFAULT_CLONE_DIR = '.dsh-knowledge'

const LOCK_STALE_MS = 10 * 60 * 1000

/**
 * File lock around store transactions and clone ops (§5.2): the host-plane
 * plugin and the realm engine may be different module instances in the same
 * process, so an in-process mutex is not safe — a file is the honest lock.
 * Stale locks (>10 min) are stolen; live ones make runSync skip, not block.
 */
export function syncLockPath(storeDir: string): string {
  return path.join(storeDir, '.sync.lock')
}

function acquireLock(lockPath: string, force: boolean): { held: boolean; release(): void; detail?: string } {
  const payload = JSON.stringify({ pid: process.pid, at: Date.now() })
  try {
    if (!force) {
      const existing = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { at: number } : null
      if (existing !== null && Date.now() - existing.at < LOCK_STALE_MS) {
        return { held: false, release() {}, detail: 'another sync is in progress (lock held) — skipped, will retry at the next archive' }
      }
    }
    fs.mkdirSync(path.dirname(lockPath), { recursive: true })
    fs.writeFileSync(lockPath, payload)
    return { held: true, release() { try { fs.unlinkSync(lockPath) } catch { /* best-effort */ } } }
  } catch (error) {
    // A lock that cannot be written is reported as such, not as "held" —
    // conflating the two would hide a real failure as a benign skip.
    return { held: false, release() {}, detail: `lock unavailable at ${lockPath}: ${String((error as Error)?.message ?? error)}` }
  }
}

/**
 * Map workspace-store files to repo paths (record §2.2):
 *   <storeRoot>/<rootSession>/chapters/x.md  → chapters/<projectKey>/<rootSession>/x.md
 *   <storeRoot>/<rootSession>/artifacts/ab/ab….txt → artifacts/<projectKey>/ab/ab….txt
 * Artifacts are content-addressed and shared across sessions, so their
 * per-session prefix is dropped; chapters keep it.
 */
export function planStoreToRepo(
  storeDir: string, projectKey: string, removedChapterKeys?: ReadonlySet<string>,
): { abs: string; rel: string }[] {
  const out: { abs: string; rel: string }[] = []
  const seen = new Set<string>()
  const push = (abs: string, rel: string): void => {
    // Content-addressed artifacts can be reachable from BOTH layouts below —
    // one rel path must map to exactly one file (last-writer races would
    // otherwise commit duplicates under identical keys).
    if (seen.has(rel)) return
    seen.add(rel)
    out.push({ abs, rel })
  }
  const walkArtifacts = (dir: string, rel: string): void => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name)
      if (f.isDirectory()) walkArtifacts(p, path.join(rel, f.name))
      else push(p, path.join('artifacts', projectKey, rel, f.name))
    }
  }
  for (const sessionDir of fs.existsSync(storeDir) ? fs.readdirSync(storeDir, { withFileTypes: true }) : []) {
    if (!sessionDir.isDirectory() || sessionDir.name.startsWith('.')) continue
    // P3: the rules author tree is project-level, not session-level
    if (sessionDir.name === 'rules') continue
    // Store-root artifacts (measured 2026-09-28, the treeseed pool audit):
    // arrival-time deferral writes blobs to <storeRoot>/artifacts/aa/<sha>.txt
    // — shared and content-addressed, NOT per-session. Publishing these is
    // what makes 'every byte remains retrievable' hold across machines;
    // before this, pools shipped chapter stubs pointing at unpublished blobs.
    // The session loop must not double-walk it (sessions' 'chapters'/'artifacts'
    // children do not exist under 'artifacts', so the rel-dedupe covers both).
    if (sessionDir.name === 'artifacts') { walkArtifacts(path.join(storeDir, 'artifacts'), ''); continue }
    const chaptersDir = path.join(storeDir, sessionDir.name, 'chapters')
    if (fs.existsSync(chaptersDir)) {
      for (const f of fs.readdirSync(chaptersDir)) {
        if (!f.endsWith('.md')) continue
        // #256: a pulled tombstone is a pool DECISION. The removing machine (#255) and the
        // machines that merely share the pool are refused the same resurrection, in the same
        // key dialect. Artifacts are deliberately NOT keyed here: shared blobs belong to
        // #255's orphan rule, and skipping one would break a live chapter's citation.
        if (removedChapterKeys !== undefined && removedChapterKeys.has(`${sessionDir.name}#${f}`)) continue
        push(path.join(chaptersDir, f), path.join('chapters', projectKey, sessionDir.name, f))
      }
    }
    // legacy per-session layout (design record §2.2) stays planned for stores
    // that wrote artifacts under the session directory.
    const artifactsDir = path.join(storeDir, sessionDir.name, 'artifacts')
    if (fs.existsSync(artifactsDir)) walkArtifacts(artifactsDir, '')
  }
  // rules/<harness>/*.md -> rules/<projectKey>/<harness>/*.md (record §7.1:
  // rules are chapters of a different kind, same transport, author-partitioned)
  //
  // §7.5 (issue #50): the SESSION tier is skipped HERE and nowhere else. Session
  // rules are machine-local directives captured from one person's chat; the pool
  // is a team's memory. Staging them would put one machine's mis-generalizations
  // in everyone else's review queue — the exact "growing list of potential
  // rules" pain the tier exists to avoid. This is the single store→repo path
  // mapper, so no provider verb and no second filter: git and TreeDX both get
  // the exclusion for free (both proven in integration).
  const rulesRoot = path.join(storeDir, 'rules')
  if (fs.existsSync(rulesRoot)) {
    for (const h of fs.readdirSync(rulesRoot, { withFileTypes: true })) {
      if (!h.isDirectory()) continue
      for (const f of fs.readdirSync(path.join(rulesRoot, h.name))) {
        if (!f.endsWith('.md')) continue
        const abs = path.join(rulesRoot, h.name, f)
        if (isSessionRuleFile(abs)) continue
        push(abs, path.join('rules', projectKey, h.name, f))
      }
    }
  }
  return out
}

/**
 * Copy store files into the mirror. A file absent in the mirror is new; a
 * file present with DIFFERENT bytes is rewritten (P2 enrichment legitimately
 * updates the frontmatter of chapter files — model-owned fields only, with
 * the body hash guard in enrich-store.ts ensuring the verbatim body never
 * changes). Cross-machine safety is the same argument that already governs
 * collection JSONL (§3.3): paths are partitioned by rootSession, a session
 * belongs to exactly one machine, so only its author rewrites its files and
 * ff-only stays conflict-free. Byte-identical files are skipped.
 */
function copyNewFiles(cloneDir: string, files: { abs: string; rel: string }[]): { copied: number; skipped: number } {
  let copied = 0
  let skipped = 0
  for (const f of files) {
    const dst = path.join(cloneDir, f.rel)
    if (fs.existsSync(dst)) {
      try {
        if (fs.readFileSync(dst).equals(fs.readFileSync(f.abs))) { skipped += 1; continue }
      } catch { skipped += 1; continue }
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(f.abs, dst)
    copied += 1
  }
  return { copied, skipped }
}

export const statusFilePath = (cwd: string, storeRoot: string): string => path.join(resolveStoreRoot(cwd, storeRoot), '.sync-status.json')

const topicSlug = (topic: string): string =>
  topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'topic'

/**
 * Build the Layer-2 index inside the clone (record §10.2): entries from every
 * chapter/rule file (frontmatter), curation facts from every harness's
 * curation.jsonl, the manifest from the clone's index/manifest.json. Returns
 * true when shards or the manifest changed (the commit step then ships them).
 * Deterministic: the index is a pure function of the clone's corpus, so any
 * machine can rebuild it identically (the recovery path, record §10.2).
 */
export function buildIndexInClone(cloneDir: string): boolean {
  const entries: IndexEntry[] = []
  const collect = (top: string, kind: 'chapter' | 'rule') => {
    const root = path.join(cloneDir, top)
    if (!fs.existsSync(root)) return
    const walk = (dir: string, rel: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p, rel === '' ? e.name : path.join(rel, e.name)); continue }
        if (e.name.endsWith('.md')) {
          const relPath = rel === '' ? e.name : path.join(rel, e.name)
          const text = fs.readFileSync(p, 'utf8')
          const entry = entryFromChapter(path.join(top, relPath), text, fs.statSync(p).mtimeMs)
          entries.push({ ...entry, kind })
        }
      }
    }
    walk(root, '')
  }
  collect('chapters', 'chapter')
  collect('rules', 'rule')
  const curation: CurationFact[] = []
  const editsDir = path.join(cloneDir, 'edits')
  if (fs.existsSync(editsDir)) {
    for (const harness of fs.readdirSync(editsDir, { withFileTypes: true })) {
      if (!harness.isDirectory()) continue
      const file = path.join(editsDir, harness.name, 'curation.jsonl')
      if (fs.existsSync(file)) curation.push(...parseCuration(fs.readFileSync(file, 'utf8')))
    }
  }
  const manifestPath = path.join(cloneDir, 'index', 'manifest.json')
  let manifest: IndexManifest = {}
  if (fs.existsSync(manifestPath)) {
    try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as IndexManifest } catch { manifest = {} }
  }
  const { shards, manifest: next, changed } = buildIndexShards(stitchFragments(entries), curation, manifest)
  const indexDir = path.join(cloneDir, 'index')
  // The stale-shard sweep, ONCE for both branches, compared in FILENAME terms: `topicSlug(topic)`
  // is the stem, the directory lists `stem.md`. The first cut of this cleanup compared bare slugs
  // against filenames, matched nothing, and DELETED EVERY shard on any unchanged build — measured
  // 2026-11-02 while testing the #255 removal sweep (a topic's last chapter removed must take its
  // shard with it; an unchanged rebuild must take NOTHING with it). One predicate, one comparison.
  const sweepStaleShards = (): void => {
    if (!fs.existsSync(indexDir)) return
    const expectedFiles = new Set([...shards.keys()].map((topic) => `${topicSlug(topic)}.md`))
    for (const f of fs.readdirSync(indexDir)) {
      if (f.endsWith('.md') && !expectedFiles.has(f)) fs.unlinkSync(path.join(indexDir, f))
    }
  }
  if (!changed) {
    sweepStaleShards()
    return false
  }
  fs.mkdirSync(indexDir, { recursive: true })
  for (const [topic, content] of shards) {
    fs.writeFileSync(path.join(indexDir, `${topicSlug(topic)}.md`), content)
  }
  // #255: the sweep runs on CHANGED builds too — when the LAST entry of a topic dies (an operator
  // removal is exactly that), the shard that named it must die with it. Without this, "the index is
  // a pure function of the corpus" would be true only while the corpus never shrinks.
  sweepStaleShards()
  fs.writeFileSync(manifestPath, JSON.stringify(next, null, 1))
  return true
}

/**
 * Publish the store + collections into the mirror and rebuild its index.
 * Returns the count of newly written/changed files (the commit trigger).
 * Shared by the normal pass and the diverged-rebuild pass.
 */
function publishIntoClone(
  cloneDir: string, storeDir: string, opts: SyncOpts,
): { copied: number; skipped: number; vocabReport?: string; removalFactsSkipped: number; tombstonesCleared: number; tombstoneProblems: string[] } {
  let vocabReport: string | undefined
  // #256: the tombstones the pool carries (every machine's deletions, including this one's).
  const facts = readRemovalFacts(cloneDir, opts.project.projectKey)
  const claimed = new Set<string>([...(opts.removed?.chapterKeys ?? []), ...facts.keys])
  const storeFiles = planStoreToRepo(storeDir, opts.project.projectKey, claimed.size > 0 ? claimed : undefined)
  const removalFactsSkipped = claimed.size > 0
    ? planStoreToRepo(storeDir, opts.project.projectKey).length - storeFiles.length
    : 0
  const { copied: storeCopied, skipped } = copyNewFiles(cloneDir, storeFiles)
  let copied = storeCopied
  const tombstoneProblems: string[] = []
  // #256 second half: tombstoned bytes must leave the MIRROR too, not merely avoid re-entering
  // it. Without this, a divergence-rebuild restores the remote copy of a chapter this pool has
  // decided away, and the deletion commit never re-appears — the tombstone would guard only the
  // forward path. Only files whose STORE side is gone are unlinked (the #255 invariant: a live
  // local copy is truth and keeps its mirror byte).
  let tombstonesCleared = 0
  if (claimed.size > 0) {
    const chaptersRoot = path.join(cloneDir, 'chapters', opts.project.projectKey)
    if (fs.existsSync(chaptersRoot)) {
      for (const session of fs.readdirSync(chaptersRoot, { withFileTypes: true })) {
        if (!session.isDirectory()) continue
        const dir = path.join(chaptersRoot, session.name)
        for (const f of fs.readdirSync(dir)) {
          if (!f.endsWith('.md')) continue
          if (!claimed.has(`${session.name}#${f}`)) continue
          if (fs.existsSync(path.join(storeDir, session.name, 'chapters', f))) continue
          try {
            fs.unlinkSync(path.join(dir, f))
            tombstonesCleared += 1
          } catch (error) {
            tombstoneProblems.push(`tombstone clear ${session.name}/${f} failed: ${String((error as Error)?.message ?? error)}`)
          }
        }
      }
    }
  }
  // collection files: write-if-changed. Unlike chapters they are REGENERATED
  // (a session keeps collecting signatures, so its JSONL grows); only THIS
  // harness writes its own sessions' files, so ff-only stays conflict-free.
  // #256 corollary: regeneration must not EVAPORATE the tombstones already in the file —
  // a fact is pool content every machine may have appended, so the existing fact lines are
  // merged back after the signatures, deduped by exact bytes (never reordered into a rewrite).
  for (const c of opts.collections ?? []) {
    const rel = path.join('collections', opts.project.projectKey, `${c.sessionId}.jsonl`)
    const abs = path.join(cloneDir, rel)
    const existing: string[] = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8').split('\n') : []
    const nextSet = new Set(c.lines)
    const factLines: string[] = []
    const seenFact = new Set<string>()
    for (const raw of existing) {
      const t = raw.trim()
      if (!t.startsWith('{')) continue
      let type: unknown
      try { type = (JSON.parse(t) as { type?: unknown }).type } catch { continue }
      if (type !== 'chapter-removed') continue
      if (seenFact.has(t) || nextSet.has(t)) continue // regenerated already carries this exact fact
      seenFact.add(t)
      factLines.push(t)
    }
    const content = [...c.lines, ...factLines].join('\n') + (c.lines.length + factLines.length > 0 ? '\n' : '')
    if (!fs.existsSync(abs) || fs.readFileSync(abs, 'utf8') !== content) {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, content)
      copied += 1
    }
  }
  // P2 §6.3: emergent vocabulary pass. Shadow mode (default) only reports;
  // applied merges append topic-alias facts to edits/<author>/curation.jsonl
  // — every merge git-visible and revertible, consumed by the index build
  // just below on the NEXT rebuild and by the one here.
  try {
    const vr = runVocabularyPass(cloneDir, opts.project, opts.vocab)
    if (vr !== undefined) {
      vocabReport = vr.report
      copied += vr.wrote
    }
  } catch (error) {
    vocabReport = `vocabulary pass failed (${String((error as Error)?.message ?? error).slice(0, 80)})`
  }
  let indexChanged = false
  try {
    indexChanged = buildIndexInClone(cloneDir)
    if (indexChanged) copied += 1
    // record §6.3: the derived vocabulary artifact — deterministic (no
    // timestamps), so identical inputs never dirty the mirror
    emitVocabularyJson(cloneDir)
  } catch { /* index failure never blocks the pass (record §5.3) */ }
  return { copied, skipped, removalFactsSkipped, tombstonesCleared, tombstoneProblems, ...(vocabReport !== undefined ? { vocabReport } : {}) }
}

/** topics/vocabulary.json: canonical labels, live aliases, frequency. */
function emitVocabularyJson(cloneDir: string): void {
  const root = path.join(cloneDir, 'chapters')
  if (!fs.existsSync(root)) return
  const labels = new Map<string, number>()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!e.name.endsWith('.md')) continue
      try { for (const t of entryFromChapter('', fs.readFileSync(p, 'utf8')).topics) labels.set(t, (labels.get(t) ?? 0) + 1) } catch { /* skip */ }
    }
  }
  walk(root)
  const alias = new Map<string, string>()
  const editsRoot = path.join(cloneDir, 'edits')
  if (fs.existsSync(editsRoot)) {
    for (const h of fs.readdirSync(editsRoot, { withFileTypes: true })) {
      if (!h.isDirectory()) continue
      const file = path.join(editsRoot, h.name, 'curation.jsonl')
      if (!fs.existsSync(file)) continue
      for (const f of parseCuration(fs.readFileSync(file, 'utf8'))) if (f.type === 'topic-alias') alias.set(f.from, f.to)
    }
  }
  const resolve = (l: string): string => { let x = l; for (let i = 0; i < 10 && alias.has(x); i++) x = alias.get(x)!; return x }
  const canonical = new Map<string, number>()
  for (const [l, n] of labels) canonical.set(resolve(l), (canonical.get(resolve(l)) ?? 0) + n)
  const doc = {
    canonical: Object.fromEntries([...canonical.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1)),
    aliases: Object.fromEntries([...alias.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1)),
    unvetted: [...labels.keys()].filter((l) => alias.has(l)).sort(),
  }
  const text = JSON.stringify(doc, null, 1) + '\n'
  const out = path.join(cloneDir, 'topics', 'vocabulary.json')
  if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== text) {
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, text)
  }
}

export interface VocabPassOpts extends VocabOpts {
  /** write applied aliases? false (shadow) = report only — the default */
  apply: boolean
}

/** one line of the sync report describing the vocabulary pass outcome. */
function runVocabularyPass(
  cloneDir: string,
  project: SyncOpts['project'],
  opts: VocabPassOpts | undefined,
): { report: string; wrote: number } | undefined {
  if (opts === undefined) return undefined
  const root = path.join(cloneDir, 'chapters', project.projectKey)
  if (!fs.existsSync(root)) return { report: 'vocabulary: no chapters yet', wrote: 0 }
  const chapterTopics: string[][] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { walk(path.join(dir, e.name)); continue }
      if (!e.name.endsWith('.md')) continue
      try {
        const entry = entryFromChapter('', fs.readFileSync(path.join(dir, e.name), 'utf8'))
        if (entry.topics.length > 0) chapterTopics.push(entry.topics)
      } catch { /* unreadable chapter: skip, the index build reports it */ }
    }
  }
  walk(root)
  const { candidates } = analyzeTopics(chapterTopics, opts)
  // existing aliases from EVERY edits/<harness>/curation.jsonl (chain-aware)
  const existing = new Map<string, string>()
  const editsRoot = path.join(cloneDir, 'edits')
  if (fs.existsSync(editsRoot)) {
    for (const h of fs.readdirSync(editsRoot, { withFileTypes: true })) {
      if (!h.isDirectory()) continue
      const file = path.join(editsRoot, h.name, 'curation.jsonl')
      if (!fs.existsSync(file)) continue
      for (const f of parseCuration(fs.readFileSync(file, 'utf8'))) {
        if (f.type === 'topic-alias') existing.set(f.from, f.to)
      }
    }
  }
  const { lines, plan } = planAppends(candidates, existing, new Date().toISOString())
  if (lines.length === 0) {
    return { report: `vocabulary: ${candidates.length} candidate(s), ${existing.size} alias(es) known, nothing new`, wrote: 0 }
  }
  if (!opts.apply) {
    return { report: `vocabulary: ${lines.length} merge candidate(s) SHADOWED (set vocabApply): ${lines.slice(0, 3).map((l) => { const o = JSON.parse(l) as { from: string; to: string }; return `${o.from}->${o.to}` }).join(', ')}${lines.length > 3 ? ' …' : ''}`, wrote: 0 }
  }
  const authorDir = path.join(editsRoot, project.harnessId)
  fs.mkdirSync(authorDir, { recursive: true })
  fs.appendFileSync(path.join(authorDir, 'curation.jsonl'), lines.join('\n') + '\n')
  return { report: `vocabulary: applied ${lines.length} topic-alias curation entr${lines.length === 1 ? 'y' : 'ies'} (author ${project.harnessId})`, wrote: 1 }
}

/**
 * One sync pass (record §5): lock → ensure clone (offline init fallback) →
 * publish → commit → pull → push. Failure semantics §5.3: EVERY remote-path
 * failure (clone, pull, push) degrades to local-only mode — the mirror stays
 * current for search and the status file says so with detail; only a local
 * commit failure or lock loss returns without a current mirror. A diverged
 * pull rebuilds the mirror from the remote (safe: the mirror is transport,
 * the store is truth, §3.1). ok=true means the remote accepted the push.
 */
/**
 * Store rehydration (0.1.5 — treeseed workspace-wipe incident, 2026-10-08):
 * the pool is not only a downstream copy. When a workspace store loses files
 * (accidental rm of dot-dirs, cleanup, fresh checkout) the registry rows and
 * continuation TOCs still cite the store paths — `read` dangles silently.
 * The freshly cloned/pulled mirror is usually the ONLY surviving copy of
 * those exact bytes, so every sync restores before it publishes:
 *   mirror chapters/<projectKey>/<session>/<file>.md → <storeRoot>/<session>/chapters/<file>
 *   mirror artifacts/<projectKey>/<path>             → <storeRoot>/artifacts/<path>
 * Only ABSENT files are filled (the store stays ground truth for anything it
 * still holds — rehydration fills gaps, it never arbitrates drift); other
 * projects' prefixes are out of scope; counts land in the sync steps so the
 * recovery is never silent.
 *
 * #255: an operator REMOVAL deletes the store file with intent. Without a guard, the next pass
 * would copy the still-present mirror file straight back over the operator's decision — the
 * deletion resurrecting itself between unlink and push. `removed` names those files (session#file
 * for chapters and plan docs, blob basename for artifacts) and rehydration skips them, counting
 * every skip so the pass says what it refused.
 */
export interface RemovedGuard {
  /** `<sessionDir>#<file>` — the mirror walk's identity for a chapter or plan document. */
  chapterKeys: ReadonlySet<string>
  /** Artifact basenames (`<sha>.txt`) — content-addressed, unique by construction. */
  blobKeys: ReadonlySet<string>
}

/**
 * #256 — one cross-machine removal tombstone. It rides the pool's already-synced, append-only
 * per-session collections JSONL (the channel #255's design record named): `apply` on the
 * removing machine appends the fact, every machine's sync consumes it. The key dialect matches
 * `RemovedGuard.chapterKeys` exactly (`<sessionDir>#<file>`) so the two sources of the same
 * decision — local stubs and pulled facts — union into ONE guard with no translation.
 */
export interface RemovalFact {
  type: 'chapter-removed'
  /** `<session>/chapters/<file>.md` — the stored-path dialect, forward slashes, pool-canonical. */
  tail: string
  span: [number, number]
  by: string
  at: string
}

/** Parse fact lines out of a collections stream, TOLERANTLY (#256 acceptance: a malformed line
 *  skips, it never blocks a pass). Anything that is not a `chapter-removed` object is somebody
 *  else's line — signatures included — and passes silently. A line that CLAIMS to be a fact and
 *  is not shaped like one is a NAMED problem: a deletion decision that silently fails to parse
 *  is how a tombstone evaporates. */
export function removalFactsFromLines(lines: readonly string[]): { keys: Set<string>; problems: string[] } {
  const keys = new Set<string>()
  const problems: string[] = []
  lines.forEach((raw, i) => {
    const t = raw.trim()
    if (t === '') return
    let parsed: unknown
    try { parsed = JSON.parse(t) } catch { return } // unparseable: not claimably a fact, silently not ours
    if (parsed === null || typeof parsed !== 'object') return
    const o = parsed as Record<string, unknown>
    if (o.type !== 'chapter-removed') return
    if (typeof o.tail !== 'string') { problems.push(`line ${String(i + 1)}: chapter-removed fact without a string tail`); return }
    const segs = o.tail.split('/').filter((s) => s !== '')
    const ci = segs.lastIndexOf('chapters')
    if (ci < 1 || ci !== segs.length - 2) {
      problems.push(`line ${String(i + 1)}: fact tail "${o.tail}" is not <session>/chapters/<file>`)
      return
    }
    keys.add(`${segs[ci - 1]}#${segs[ci + 1]}`)
  })
  return { keys, problems }
}

/** Append facts to a session's collections file in the mirror — APPEND only, never a rewrite:
 *  the channel is durable pool content and a rewrite would re-open the resurrection window.
 *  Throws only on filesystem failure, which the caller reports as a problem. */
export function appendRemovalFacts(
  cloneDir: string, projectKey: string, sessionId: string, facts: readonly RemovalFact[],
): void {
  if (facts.length === 0) return
  const dir = path.join(cloneDir, 'collections', projectKey)
  fs.mkdirSync(dir, { recursive: true })
  fs.appendFileSync(path.join(dir, `${sessionId}.jsonl`), facts.map((f) => JSON.stringify(f)).join('\n') + '\n')
}

/** Every fact the pool carries for this project — signatures of machines that deleted. */
export function readRemovalFacts(cloneDir: string, projectKey: string): { keys: Set<string>; problems: string[] } {
  const keys = new Set<string>()
  const problems: string[] = []
  const dir = path.join(cloneDir, 'collections', projectKey)
  if (!fs.existsSync(dir)) return { keys, problems }
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue
    let text = ''
    try { text = fs.readFileSync(path.join(dir, f), 'utf8') } catch (error) {
      problems.push(`${f}: unreadable (${String((error as Error)?.message ?? error)}) — facts in it are skipped this pass`)
      continue
    }
    const parsed = removalFactsFromLines(text.split('\n'))
    for (const k of parsed.keys) keys.add(k)
    problems.push(...parsed.problems.map((p) => `${f} ${p}`))
  }
  return { keys, problems }
}

export function rehydrateStoreFromMirror(
  cloneDir: string, storeDir: string, projectKey: string, removed?: RemovedGuard,
): { restored: number; skippedRemoved: number } {
  let restored = 0
  let skippedRemoved = 0
  const tryRestore = (absSrc: string, absDst: string, kind: 'chapter' | 'blob', key: string): void => {
    if (fs.existsSync(absDst)) return
    // #255: a removed name is a DECISION, not a gap to fill.
    if (removed !== undefined && (kind === 'chapter' ? removed.chapterKeys.has(key) : removed.blobKeys.has(key))) {
      skippedRemoved += 1
      return
    }
    try {
      fs.mkdirSync(path.dirname(absDst), { recursive: true })
      fs.copyFileSync(absSrc, absDst)
      restored += 1
    } catch { /* per-file best effort; a half-restored chapter is still better than none, and the next sync retries */ }
  }
  const chaptersRoot = path.join(cloneDir, 'chapters', projectKey)
  if (fs.existsSync(chaptersRoot)) {
    for (const session of fs.readdirSync(chaptersRoot, { withFileTypes: true })) {
      if (!session.isDirectory()) continue
      const dir = path.join(chaptersRoot, session.name)
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.md')) tryRestore(path.join(dir, f), path.join(storeDir, session.name, 'chapters', f), 'chapter', `${session.name}#${f}`)
      }
    }
  }
  const artRoot = path.join(cloneDir, 'artifacts', projectKey)
  if (fs.existsSync(artRoot)) {
    const walk = (dir: string, rel: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p, path.join(rel, e.name))
        else tryRestore(p, path.join(storeDir, 'artifacts', rel, e.name), 'blob', e.name)
      }
    }
    walk(artRoot, '')
  }
  return { restored, skippedRemoved }
}

export async function runSync(opts: SyncOpts): Promise<SyncResult> {
  const steps: string[] = []
  const storeDir = resolveStoreRoot(opts.cwd, opts.storeRoot)
  const cloneDir = path.join(opts.cwd, opts.cloneDir)
  // #803: shared ratification policy/ledger are mirror-only facts. A normal
  // sync can diverge from the remote and rebuild the mirror from the store;
  // keep the local append-only ledger (and an unpushed policy) across that
  // rebuild instead of silently losing a human's pending record.
  const readOptional = (file: string): string | undefined => {
    try { return fs.readFileSync(file, 'utf8') } catch { return undefined }
  }
  const sharedDir = path.join(cloneDir, 'rules', opts.project.projectKey)
  const localLedger = readOptional(path.join(sharedDir, 'ratifications.jsonl'))
  const localPolicy = readOptional(path.join(sharedDir, 'ratification-policy.json'))
  const localCuration = readOptional(path.join(cloneDir, 'edits', opts.project.harnessId, 'curation.jsonl'))
  const preserveSharedState = (): void => {
    const targetDir = path.join(cloneDir, 'rules', opts.project.projectKey)
    if (localPolicy !== undefined && !fs.existsSync(path.join(targetDir, 'ratification-policy.json'))) {
      fs.mkdirSync(targetDir, { recursive: true })
      fs.writeFileSync(path.join(targetDir, 'ratification-policy.json'), localPolicy)
    }
    if (localLedger === undefined) return
    const ledgerFile = path.join(targetDir, 'ratifications.jsonl')
    const base = readOptional(ledgerFile) ?? ''
    const seen = new Set<string>()
    const seenLines = new Set<string>()
    for (const raw of base.split(/\r?\n/)) {
      const line = raw.trim()
      if (line === '') continue
      seenLines.add(line)
      try {
        const rec = JSON.parse(line) as { recordId?: unknown }
        if (typeof rec.recordId === 'string') seen.add(rec.recordId)
      } catch { /* malformed base lines stay visible rather than being rewritten */ }
    }
    const append: string[] = []
    for (const raw of localLedger.split(/\r?\n/)) {
      const line = raw.trim()
      if (line === '' || seenLines.has(line)) continue
      try {
        const rec = JSON.parse(line) as { recordId?: unknown }
        if (typeof rec.recordId === 'string') {
          if (seen.has(rec.recordId)) continue
          seen.add(rec.recordId)
        }
      } catch { /* preserve a malformed local line for the reader's diagnostic */ }
      seenLines.add(line)
      append.push(line)
    }
    if (append.length === 0) {
      if (base === '' && localLedger.trim() !== '') {
        fs.mkdirSync(targetDir, { recursive: true })
        fs.writeFileSync(ledgerFile, localLedger)
      }
    } else {
      fs.mkdirSync(targetDir, { recursive: true })
      const prefix = base === '' ? '' : base.endsWith('\n') ? base : base + '\n'
      fs.writeFileSync(ledgerFile, prefix + append.join('\n') + '\n')
    }
    if (localCuration !== undefined) {
      const curationFile = path.join(cloneDir, 'edits', opts.project.harnessId, 'curation.jsonl')
      const curBase = readOptional(curationFile) ?? ''
      const curSeen = new Set(curBase.split(/\r?\n/).filter((line) => line.trim() !== ''))
      const curAppend = localCuration.split(/\r?\n/).filter((line) => line.trim() !== '' && !curSeen.has(line))
      if (curAppend.length > 0) {
        fs.mkdirSync(path.dirname(curationFile), { recursive: true })
        const curPrefix = curBase === '' ? '' : curBase.endsWith('\n') ? curBase : curBase + '\n'
        fs.writeFileSync(curationFile, curPrefix + curAppend.join('\n') + '\n')
      }
    }
  }
  const record = (ok: boolean, mode: 'synced' | 'local-only', detail: string): SyncResult => {
    const result = { ok, steps, detail, mode }
    try {
      fs.mkdirSync(storeDir, { recursive: true })
      fs.writeFileSync(statusFilePath(opts.cwd, opts.storeRoot), JSON.stringify({
        at: new Date().toISOString(),
        projectKey: opts.project.projectKey,
        lastOk: ok, mode, detail, steps,
      }, null, 1))
    } catch { /* status is best-effort too */ }
    return result
  }
  let provider: SyncProvider
  try {
    provider = opts.provider ?? selectProvider(opts.project)
  } catch (error) {
    return record(false, 'local-only', `provider unavailable: ${String((error as Error)?.message ?? error)}`)
  }
  const lock = acquireLock(syncLockPath(storeDir), opts.force ?? false)
  if (!lock.held) {
    return record(false, 'local-only', lock.detail ?? 'lock unavailable')
  }
  const remote: RemoteSpec = { url: opts.project.remote, ...(opts.token !== undefined ? { token: opts.token } : {}) }
  const author: CommitAuthor = { name: 'dsh-chapters', email: `${opts.project.harnessId}@dsh-chapters.local` }
  const publishCommit = async (): Promise<{ copied: number; committed: boolean }> => {
    const { copied, skipped, vocabReport, removalFactsSkipped, tombstonesCleared, tombstoneProblems } = publishIntoClone(cloneDir, storeDir, opts)
    steps.push(`published ${copied} new file(s), ${skipped} already mirrored`)
    if (removalFactsSkipped > 0) {
      steps.push(`removal facts: ${removalFactsSkipped} store chapter(s) SKIPPED from re-publish (#256: another machine deleted them)`)
    }
    if (tombstonesCleared > 0) {
      steps.push(`tombstones: ${tombstonesCleared} mirror chapter copy(ies) cleared for the commit to carry (#256)`)
    }
    for (const p of tombstoneProblems) steps.push(`⚠ ${p}`)
    if (vocabReport !== undefined) steps.push(vocabReport)
    // P3: the commit is ATTEMPTED EVEN WHEN copied === 0. Command-written
    // curation facts (rule approvals) change the worktree without any store
    // copy; post-r37, stageAllAndCommit's workdir-vs-HEAD diff is the honest
    // gate and reports 'nothing to commit' when the tree truly is clean.
    const commit = await provider.stageAllAndCommit(cloneDir, `dsh-chapters: ${opts.project.projectKey} (+${copied} file(s)) — harness ${opts.project.harnessId}`, author)
    steps.push(commit.detail)
    return { copied, committed: commit.ok && commit.changed === true }
  }
  try {
    let offline = false
    let rebuild = false
    let clone = await provider.ensureClone(cloneDir, remote)
    if (!clone.ok && clone.code === 'origin-mismatch') {
      // the workspace re-linked to a different repo: the mirror is transport
      // for the CURRENT project — rebuild it (never sync into the wrong pool)
      steps.push(`origin changed (${clone.detail}) — rebuilding mirror`)
      rebuild = true
      clone = { ok: true, detail: 'rebuild' }
    }
    if (clone.ok && !rebuild) {
      steps.push(clone.detail)
    } else {
      if (rebuild) {
        const rm = await provider.removeMirror(cloneDir)
        if (!rm.ok) return record(false, 'local-only', `rebuild remove: ${rm.detail}`)
        const recl = await provider.ensureClone(cloneDir, remote)
        if (!recl.ok) {
          const init = await provider.initLocal(cloneDir, remote)
          if (!init.ok) return record(false, 'local-only', `rebuild clone: ${recl.detail}; init: ${init.detail}`)
          offline = true
        } else steps.push(recl.detail)
      } else {
        // §5.3: unreachable remote ⇒ offline mirror. publish/commit/index/
        // search all keep working; the push lands when the remote returns.
        const init = await provider.initLocal(cloneDir, remote)
        if (!init.ok) return record(false, 'local-only', `clone: ${clone.detail}; local init: ${init.detail}`)
        offline = true
        steps.push(`${clone.code === 'auth' ? 'credentials rejected' : 'remote unreachable'} (${clone.detail}) — ${init.detail}`)
      }
    }
    preserveSharedState()

    // #256: the tombstones the PULL just landed — read BEFORE rehydration, so a machine whose
    // own registry never saw the deletion still refuses to resurrect it (store skip below,
    // rehydrate skip here; one dialect, one read, both consumers).
    const poolFacts = readRemovalFacts(cloneDir, opts.project.projectKey)
    if (poolFacts.problems.length > 0) {
      steps.push(`⚠ ${String(poolFacts.problems.length)} malformed removal fact line(s) skipped, never blocked: ${poolFacts.problems.slice(0, 3).join(' | ')}${poolFacts.problems.length > 3 ? ' …' : ''}`)
    }
    const guard: RemovedGuard | undefined = opts.removed === undefined && poolFacts.keys.size === 0
      ? undefined
      : {
          chapterKeys: new Set<string>([...(opts.removed?.chapterKeys ?? []), ...poolFacts.keys]),
          blobKeys: opts.removed?.blobKeys ?? new Set<string>(),
        }
    const { restored, skippedRemoved } = rehydrateStoreFromMirror(cloneDir, storeDir, opts.project.projectKey, guard)
    if (restored > 0 || skippedRemoved > 0) {
      steps.push(`rehydrated ${restored} file(s) from the pool into the store${skippedRemoved > 0 ? ` — ${skippedRemoved} SKIPPED as removed (#255: a deletion is a decision, not a gap)` : ''}`)
    }

    const { committed } = await publishCommit()
    void committed

    // Divergence is resolved by REBUILDING from the store (record §5.2 via
    // §15): destroy transport, republish from truth, re-derive, push. Shared
    // by every place divergence surfaces — pull, first push (TreeDX commit
    // 409 under a race), or retry push. Bounded: rebuildAndPush never
    // re-enters itself.
    const rebuildAndPush = async (why: string): Promise<SyncResult> => {
      steps.push(`diverged (${why}) — rebuilding mirror from remote`)
      const rm = await provider.removeMirror(cloneDir)
      if (!rm.ok) return record(false, 'local-only', `rebuild remove: ${rm.detail}`)
      const recl = await provider.ensureClone(cloneDir, remote)
      if (!recl.ok) return record(false, 'local-only', `rebuild clone: ${recl.detail}`)
      preserveSharedState()
      await publishCommit()
      const repush = await provider.push(cloneDir, remote)
      steps.push(repush.detail)
      return repush.ok
        ? record(true, 'synced', 'rebuilt and pushed')
        : record(false, 'local-only', `rebuild push: ${repush.detail}`)
    }

    if (offline) {
      // The clone failure's OWN reason rides into the status (live-TreeDX
      // lesson: a 401 reported only as "unreachable" sends the user chasing
      // the wrong ghost — the auth detail must survive the offline fallback).
      return record(false, 'local-only', clone.code === 'auth'
        ? `credentials rejected at clone time (${clone.detail}) — re-link with /chapters-link <url> <token>; local mirror current; push deferred`
        : `remote unreachable at clone time (${clone.detail}) — local mirror current; push deferred`)
    }

    const pull = await provider.pullFastForward(cloneDir, remote)
    if (!pull.ok) {
      if (pull.code === 'diverged') return rebuildAndPush(pull.detail)
      return record(false, 'local-only', `pull unavailable (${pull.detail}) — local mirror current; push deferred`)
    }
    steps.push(pull.detail)

    let pushed = await provider.push(cloneDir, remote)
    if (!pushed.ok && pushed.code === 'diverged') return rebuildAndPush(`push: ${pushed.detail}`)
    if (!pushed.ok && pushed.code === 'rejected') {
      const retryPull = await provider.pullFastForward(cloneDir, remote)
      if (!retryPull.ok) {
        if (retryPull.code === 'diverged') return rebuildAndPush(retryPull.detail)
        return record(false, 'local-only', `retry pull: ${retryPull.detail}`)
      }
      pushed = await provider.push(cloneDir, remote)
      steps.push('push rejected — ff-retried')
    }
    if (!pushed.ok) {
      return record(false, 'local-only', `push failed (${pushed.detail}) — local mirror current; push deferred`)
    }
    steps.push(pushed.detail)
    return record(true, 'synced', 'synced')
  } catch (error) {
    return record(false, 'local-only', String((error as Error)?.message ?? error))
  } finally {
    lock.release()
  }
}

/**
 * Pull-only pass for the pre-fork refresh point (record §5.1): ensure the
 * mirror exists (clone, offline-init fallback) and ff-pull it. Never throws,
 * never pushes, never commits — a read-side refresh.
 */
export async function runPull(opts: Omit<SyncOpts, 'force'>): Promise<{ ok: boolean; detail: string }> {
  let provider: SyncProvider
  try {
    provider = opts.provider ?? selectProvider(opts.project)
  } catch (error) {
    return { ok: false, detail: `provider unavailable: ${String((error as Error)?.message ?? error)}` }
  }
  const cloneDir = path.join(opts.cwd, opts.cloneDir)
  const remote: RemoteSpec = { url: opts.project.remote, ...(opts.token !== undefined ? { token: opts.token } : {}) }
  try {
    const clone = await provider.ensureClone(cloneDir, remote)
    if (!clone.ok) {
      const init = await provider.initLocal(cloneDir, remote)
      return { ok: false, detail: `clone: ${clone.detail}${init.ok ? ' (offline mirror present)' : `; init: ${init.detail}`}` }
    }
    const pull = await provider.pullFastForward(cloneDir, remote)
    return { ok: pull.ok, detail: `${clone.detail}; ${pull.detail}` }
  } catch (error) {
    return { ok: false, detail: String((error as Error)?.message ?? error) }
  }
}

/**
 * A workspace-scoped collections reader for the scheduler (§5): only session
 * trees whose store directory lives in THIS workspace publish. Shared by the
 * host plugin and the realm engine (the two schedulers are the same code over
 * different module copies — the file lock keeps them honest).
 */
export function makeCollectionsReader(
  sessions: () => IterableIterator<[string, import('./registry.ts').SessionState]>,
  storeRoot: string,
  harnessFor: (cwd: string) => string = () => 'unknown',
): (cwd: string) => { sessionId: string; lines: string[] }[] {
  return (cwd: string) => {
    const out: { sessionId: string; lines: string[] }[] = []
    const harness = harnessFor(cwd)
    for (const [sid, st] of sessions()) {
      const lines = (st.collections ?? []).map((c: unknown) => JSON.stringify(c))
      // #256: this machine's own removal stubs EMIT their facts every pass. The apply-time
      // mirror append is immediate, but a divergence-rebuild destroys the mirror worktree and
      // republishes — if facts lived only there, the tombstone would evaporate exactly on the
      // machine that made the decision, and the pool would re-open. Registry rows are durable;
      // regenerating from them makes the fact survive any number of rebuilds. Byte-identical
      // to the apply-time line by construction (same key order, stub holds the same values),
      // so the merge dedup keeps one copy.
      for (const c of st.chapters ?? []) {
        if (!isRemovedChapter(c)) continue
        const segs = (c.path ?? '').split('/').filter((s) => s !== '')
        const ci = segs.lastIndexOf('chapters')
        if (ci < 1 || ci !== segs.length - 2) continue
        const fact: RemovalFact = {
          type: 'chapter-removed',
          tail: `${segs[ci - 1]}/chapters/${segs[ci + 1]}`,
          span: [c.startSeq, c.endSeq],
          by: harness,
          at: c.removedAt ?? '',
        }
        lines.push(JSON.stringify(fact))
      }
      if (lines.length === 0) continue
      if (!fs.existsSync(path.join(resolveStoreRoot(cwd, storeRoot), st.rootSession))) continue
      out.push({ sessionId: sid, lines })
    }
    return out
  }
}

/**
 * The debounced scheduler (§5.2: "consecutive archive events within the
 * configured window coalesce into one push"). Pure wiring — the plane that
 * owns it (host plugin or realm engine) injects how to find the project, the
 * token, and the collection files. Never throws; a failed pass lands in the
 * status file like any other.
 */
export interface SyncSchedulerDeps {
  storeRoot: string
  cloneDir?: string
  debounceMs: number
  resolveProject(cwd: string): ProjectRecord | undefined
  tokenFor(cwd: string, projectKey: string): string | undefined
  /** Collection JSONL lines per session, read from the registry (may be empty). */
  collectionsFor(cwd: string): { sessionId: string; lines: string[] }[]
  /** #255: the removed-stub guard for this cwd's project, read from the registry rows.
   * The planes that own a store handle supply it; a scheduler without one simply never
   * guards, and the pass says so nowhere it cannot know. */
  removedFor?(cwd: string): RemovedGuard | undefined
  /** P2 §6.3 vocabulary pass options for every scheduled pass (undefined = off). */
  vocab?: VocabPassOpts
  /** Injectable timer (tests). Defaults to setTimeout/clearTimeout. */
  setTimer?: (fn: () => void, ms: number) => { cancel(): void }
  provider?: SyncProvider
  /** P2: fired after a REAL sync pass completes (success or degraded) — the
   * enrichment queue's natural idle point. Not fired for 'no project
   * linked' early-outs (nothing was published, nothing to enrich). */
  onSyncDone?: (cwd: string, ok: boolean) => void
}

export interface SyncScheduler {
  /** Debounced push after an archive event (compaction/fork). */
  schedule(cwd: string, why: string): void
  /** Immediate pass (a link, an explicit sync). An explicit project wins
   * over the cwd lookup — a re-link must sync the NEW record, not whichever
   * record the cwd tie-break happens to pick. */
  run(cwd: string, why: string, project?: ProjectRecord): Promise<SyncResult>
  /** Pre-fork refresh (§5.1): pull-only, bounded, never blocks long. */
  pullFor(cwd: string): Promise<{ ok: boolean; detail: string }>
  hasPending(cwd: string): boolean
  /** Await any in-flight/scheduled pass (tests + shutdown). */
  drain(): Promise<void>
}

export function createSyncScheduler(deps: SyncSchedulerDeps): SyncScheduler {
  const cloneDir = deps.cloneDir ?? DEFAULT_CLONE_DIR
  const timers = new Map<string, { cancel(): void }>()
  const inFlight = new Map<string, Promise<SyncResult>>()
  const pendingSettled: Array<Promise<void>> = []
  const mkTimer = deps.setTimer ?? ((fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return { cancel: () => clearTimeout(t) }
  })
  const start = (cwd: string, projectOverride?: ProjectRecord): Promise<SyncResult> => {
    const existing = inFlight.get(cwd)
    if (existing !== undefined) return existing
    const project = projectOverride ?? deps.resolveProject(cwd)
    if (project === undefined) {
      return Promise.resolve({ ok: false, steps: [], detail: 'no knowledge project linked for this workspace', mode: 'local-only' })
    }
    const token = deps.tokenFor(cwd, project.projectKey)
    // exactOptionalPropertyTypes: a `removed: undefined` arm is NOT an absent arm — spread only when set.
    const guard = deps.removedFor?.(cwd)
    const pass = runSync({
      cwd,
      storeRoot: deps.storeRoot,
      cloneDir,
      project,
      ...(token !== undefined ? { token } : {}),
      collections: deps.collectionsFor(cwd),
      ...(guard !== undefined ? { removed: guard } : {}),
      ...(deps.vocab !== undefined ? { vocab: deps.vocab } : {}),
      ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    }).finally(() => { inFlight.delete(cwd) })
    if (deps.onSyncDone !== undefined) {
      const notify = (r: SyncResult): void => { try { deps.onSyncDone?.(cwd, r.ok) } catch { /* never break the pass */ } }
      pass.then(notify, () => notify({ ok: false, steps: [], detail: 'pass rejected', mode: 'local-only' }))
    }
    inFlight.set(cwd, pass)
    return pass
  }
  return {
    schedule(cwd: string, _why: string): void {
      timers.get(cwd)?.cancel()
      const timer = mkTimer(() => {
        timers.delete(cwd)
        pendingSettled.push(start(cwd).then(() => undefined))
        if (pendingSettled.length > 32) pendingSettled.splice(0, pendingSettled.length - 32)
      }, deps.debounceMs)
      timers.set(cwd, timer)
    },
    run(cwd: string, _why: string, project?: ProjectRecord): Promise<SyncResult> {
      timers.get(cwd)?.cancel()
      timers.delete(cwd)
      return start(cwd, project)
    },
    async pullFor(cwd: string) {
      const project = deps.resolveProject(cwd)
      if (project === undefined) return { ok: false, detail: 'no linked project' }
      const token = deps.tokenFor(cwd, project.projectKey)
      const prior = inFlight.get(cwd)
      if (prior !== undefined) { await prior; return { ok: true, detail: 'awaited in-flight sync instead of a second pull' } }
      return runPull({
        cwd,
        storeRoot: deps.storeRoot,
        cloneDir,
        project,
        ...(token !== undefined ? { token } : {}),
        ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
      })
    },
    hasPending(cwd: string): boolean {
      return timers.has(cwd) || inFlight.has(cwd)
    },
    async drain(): Promise<void> {
      for (const t of timers.values()) t.cancel()
      timers.clear()
      let batch: Array<Promise<void>>
      do {
        batch = pendingSettled.splice(0)
        await Promise.all(batch.map((p) => p.catch(() => undefined)))
      } while (pendingSettled.length > 0)
      await Promise.all([...inFlight.values()].map((p) => p.catch(() => undefined)))
    },
  }
}

/** Read the last sync status (for /chapters-status). Null when never run. */
export function readSyncStatus(cwd: string, storeRoot: string): { at: string; projectKey: string; lastOk: boolean; mode?: string; detail: string; steps: string[] } | null {
  try {
    return JSON.parse(fs.readFileSync(statusFilePath(cwd, storeRoot), 'utf8'))
  } catch {
    return null
  }
}
