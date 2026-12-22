/**
 * #50 §7.5 — the session tier's capture path.
 *
 * Two speeds, deliberately (this is §6.2's single-slot constraint applied to
 * rules, not a new policy):
 *
 *   - **marker**: `ADD RULE: <text>` on a line of a HUMAN message becomes an
 *     active session rule at the existing `turn/end` boundary — deterministic,
 *     zero model tokens (§1 invariant 1), the body is the human's own words.
 *   - **enrichment** (src/enrich-wire.ts): idle-batched, default on; the quote
 *     check labels stated/inferred while `rulesAutoActivate` decides authority.
 *
 * Session rules are **files, not registry rows**: their activation derives from
 * the ancestor path (§7.5), so they need no record to resolve status, no linked
 * project (an unlinked checkout still gets its rules — the whole point of the
 * tier), and no fact in a pool-synced curation file. The registry keeps holding
 * the shared tier's pre-sync records exactly as before.
 *
 * Idempotent by body: repeated `turn/end`s on a continuable child, and the
 * after-loss re-derivation walk over the durable log, both FILL GAPS and never
 * duplicate — the same posture `rehydrateStoreFromMirror` takes.
 *
 * Pure module: events and paths in, files out. The engine listener mounts it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { isHumanAuthored, stripReminderSpans } from './injections.ts'
import { turnSpanOf } from './signature.ts'
import {
  buildRulesSection, canonicalRuleId, canonicalRuleNumber, collectStoreRules, parseRuleMarkers, parseRuleNumber, renderRuleFile, ruleSlug,
  ruleBodyTokens, ruleBodySimilarity,
  type RuleBasis, type RuleRecord, type RulesSectionResult,
} from './rules.ts'
import { redactText } from './redact.ts'
import type { SessionEventLike } from './types.ts'
import type { MiningFunnel } from './enrich.ts'

/** One captured rule: the human's body, anchored to the seq it came from. */
export interface CapturedRule {
  body: string
  seq: number
}

const messageText = (data: Record<string, unknown>): string => {
  const message = (data.message ?? data) as Record<string, unknown>
  const content = Array.isArray(message.content) ? message.content as { type?: string; text?: string }[] : []
  return content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
}

/**
 * The markers a turn's HUMAN messages contain. Two screens, both load-bearing:
 *
 *   - `isHumanAuthored` — the same shared predicate signatures use (r28: injected
 *     context moves chapter boundaries and would here too). A host-injected
 *     instruction file that happens to contain a line starting with the marker is
 *     NOT a rule request.
 *   - `stripReminderSpans` — `<system-reminder>` spans ride INSIDE human
 *     messages. The human's own lines survive; the injected span does not (§15
 *     amendment, "host-injected context is not conversation").
 */
export function humanRuleMarkers(events: readonly SessionEventLike[], prefix: string): CapturedRule[] {
  const out: CapturedRule[] = []
  const seen = new Set<string>()
  for (const ev of events) {
    if (ev.type !== 'user/message') continue
    const data = (ev.data ?? {}) as Record<string, unknown>
    if (!isHumanAuthored(data)) continue
    const text = stripReminderSpans(messageText(data)).text
    for (const body of parseRuleMarkers(text, prefix)) {
      if (seen.has(body)) continue
      seen.add(body)
      out.push({ body, seq: ev.seq })
    }
  }
  return out
}

/**
 * The next free number in the SHARED per-machine sequence. Both tiers author
 * into `rules/<harness>/`, and ids are `<harness>/<NNN>`, so a session rule must
 * not take a number a project rule already holds — neither the registry's (pre-
 * sync) records' nor the disk's (a killed write leaves a file without a record;
 * the r39 walk-past rule). Numbers are allocated, never scanned-for-content.
 */
export function nextRuleNumber(opts: {
  records: Iterable<[string, RuleRecord]>
  harnessId: string
  rulesDir: string
}): number {
  let max = 0
  const tail = new RegExp(`^${opts.harnessId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(\\d+)$`)
  for (const [id] of opts.records) {
    const m = tail.exec(id)
    if (m !== null) {
      const n = parseRuleNumber(m[1])
      if (n !== null && n > max) max = n
    }
  }
  if (fs.existsSync(opts.rulesDir)) {
    for (const f of fs.readdirSync(opts.rulesDir)) {
      const m = /^(\d+)-/.exec(f)
      if (m !== null) {
        const n = parseRuleNumber(m[1])
        if (n !== null && n > max) max = n
      }
    }
  }
  return max + 1
}

export interface CaptureDeps {
  /** workspace store root, e.g. `<cwd>/.dsh-chapters` */
  storeDir: string
  harnessId: string
  /** the session whose tree these rules bind (§7.5 activation) */
  sessionId: string
  /** for id-collision avoidance with the shared tier's pre-sync records */
  records: Iterable<[string, RuleRecord]>
  prefix: string
  /** the completed turn's events */
  events: readonly SessionEventLike[]
  /** Activation tree of `sessionId`, including itself when resolved. Absent or
   * truncated ⇒ own-session-only dedupe (never suppress against an unseen tree). */
  ancestorSessions?: ReadonlySet<string> | undefined
  ancestryTruncated?: boolean | undefined
  /** Project-tier bodies visible on this machine, including the linked mirror. */
  projectRuleBodies?: Iterable<string> | undefined
  warn?: ((message: string) => void) | undefined
  now?: () => string
}

export interface CaptureResult {
  written: string[]
  skipped: number
}

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * The bodies that may suppress a capture for this session tree. Session rules
 * only count when their session can activate for the target (self or ancestor);
 * project rules keep global body dedupe. A truncated/unresolved tree falls back
 * to self-only so an unseen ancestor never silently suppresses a usable rule.
 */
interface ScopedCaptureRule {
  id: string
  body: string
  norm: string
  tokens: Set<string>
}

/**
 * P1 #785: the same in-scope/out-of-scope split exact capture uses, retaining
 * rule ids and token sets so near-duplicate diagnostics can name matches without
 * a second scope predicate. Project rules are global in scope; session rules
 * outside the target tree are reported (not suppressing) for the funnel.
 */
function scopedCaptureRules(opts: {
  storeDir: string
  harnessId: string
  sessionId: string
  ancestorSessions?: ReadonlySet<string> | undefined
  ancestryTruncated?: boolean | undefined
  projectRuleBodies?: Iterable<string> | undefined
  warn?: ((message: string) => void) | undefined
}): { inScope: ScopedCaptureRule[]; otherTree: ScopedCaptureRule[] } {
  const tree = new Set<string>([opts.sessionId])
  if (opts.ancestryTruncated === true) {
    opts.warn?.('session-rule capture ancestry truncated — deduping against the own session only')
  } else if (opts.ancestorSessions !== undefined) {
    for (const s of opts.ancestorSessions) tree.add(s)
  }
  const inScope: ScopedCaptureRule[] = []
  const otherTree: ScopedCaptureRule[] = []
  for (const r of collectStoreRules(opts.storeDir, opts.harnessId)) {
    const entry: ScopedCaptureRule = { id: r.id, body: r.body, norm: norm(r.body), tokens: ruleBodyTokens(r.body) }
    if (r.scope === 'project') inScope.push(entry)
    else if (r.scope === 'session' && tree.has(r.session)) inScope.push(entry)
    else if (r.scope === 'session') otherTree.push(entry)
  }
  for (const body of opts.projectRuleBodies ?? []) {
    inScope.push({ id: '', body, norm: norm(body), tokens: ruleBodyTokens(body) })
  }
  return { inScope, otherTree }
}

function existingCaptureBodies(opts: {
  storeDir: string
  harnessId: string
  sessionId: string
  ancestorSessions?: ReadonlySet<string> | undefined
  ancestryTruncated?: boolean | undefined
  projectRuleBodies?: Iterable<string> | undefined
  warn?: ((message: string) => void) | undefined
}): Set<string> {
  return new Set(scopedCaptureRules(opts).inScope.map((r) => r.norm))
}

/**
 * Capture this turn's markers. Returns the rule ids written (empty when nothing
 * matched), and never throws into the session — the caller contains failures the
 * way the signature listener does.
 */
export function captureSessionRules(deps: CaptureDeps): CaptureResult {
  const markers = humanRuleMarkers(deps.events, deps.prefix)
  if (markers.length === 0) return { written: [], skipped: 0 }
  const rulesDir = path.join(deps.storeDir, 'rules', deps.harnessId)
  const existing = existingCaptureBodies(deps)
  let written = 0
  const ids: string[] = []
  for (const m of markers) {
    if (existing.has(norm(m.body))) continue
    // §9 applies to rule bodies like any other archived bytes: a captured rule
    // can carry a credential, and this tier is local but still a file on disk.
    const body = redactText(m.body).text
    const number = nextRuleNumber({ records: deps.records, harnessId: deps.harnessId, rulesDir })
    const title = body.split(/[.!?\n]/)[0]!.trim().slice(0, 60)
    const name = `${canonicalRuleNumber(number)}-${ruleSlug('general', title)}.md`
    fs.mkdirSync(rulesDir, { recursive: true })
    const file = path.join(rulesDir, name)
    // write-once: the file is created complete, never edited in place (§1.3)
    fs.writeFileSync(file, renderRuleFile({
      number,
      category: 'general',
      title,
      sourceSession: deps.sessionId,
      at: (deps.now !== undefined ? deps.now() : new Date().toISOString()),
      body: `${body}\n`,
      scope: 'session',
      session: deps.sessionId,
      derivedFrom: 'marker',
    }), { flag: 'wx' })
    ids.push(canonicalRuleId(deps.harnessId, number))
    existing.add(norm(body))
    written += 1
  }
  return { written: ids, skipped: markers.length - written }
}

/**
 * The current session's ancestor path, root-first — the async mirror of
 * `registry.ancestorPath`, which takes a synchronous getter the realm does not
 * have. §7.5 activation is "this rule's session is on MY path", so every render
 * site needs this walk; a missing parent stops the walk instead of throwing,
 * because a rules render must never break a compaction (the same containment
 * the notice path uses).
 */
export async function ancestorSessionIds(
  get: (id: string) => Promise<{ parentSession: string | null } | undefined>,
  sessionId: string,
  maxDepth = 1000,
): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  let cursor: string | undefined = sessionId
  while (cursor !== undefined && !seen.has(cursor) && seen.size < maxDepth) {
    seen.add(cursor)
    out.push(cursor)
    const state = await get(cursor)
    if (state === undefined) break
    cursor = state.parentSession ?? undefined
  }
  return out.reverse()
}

/** One mined rule candidate, as the enrichment pass proposes it (§7.5). */
/**
 * Rule ancestry crosses BOTH lineage edges (#52, user decision 2026-10-21).
 *
 * Our registry is the sole authority on CONTINUATION lineage and deliberately
 * ignores the kernel header's `parentSession` — right for chapter numbering and
 * the TOC, and it left a whole session shape uncovered: a delegated subagent is an
 * unrelated root by that view, so it inherited no activated rules from ANY door.
 * The rule tier now walks both edges, READ-ONLY, writing nothing:
 *
 *   registry parentSession (ours)  ∪  header parentSession (the host's)
 *
 * transitively, so a subagent of a continuation child of a delegating parent sees
 * the whole chain — and still walks UP only, which keeps the direction one-way: a
 * child's inferences never govern the session that delegated them. Two bounds,
 * because this runs inside a head rebuild: an expansion cap, and a reader that
 * throws contributes no edge — a rule walk must never break a turn.
 */
export const RULE_LINEAGE_MAX_EXPANSIONS = 64

export interface RuleAncestryWalk { ancestors: Set<string>; truncated: boolean }

export async function ruleAncestorSet(opts: {
  /** Usually [sessionId]; the session always belongs to its own ancestry. */
  seeds: readonly string[]
  /** Our registry chain (continuation lineage). */
  registryAncestors?: ((id: string) => Promise<readonly string[]>) | undefined
  /** The host header's delegation edge, for any session id. */
  parentOf?: ((id: string) => Promise<string | null | undefined>) | undefined
  maxExpansions?: number
}): Promise<RuleAncestryWalk> {
  const cap = opts.maxExpansions ?? RULE_LINEAGE_MAX_EXPANSIONS
  const ancestors = new Set<string>()
  for (const s of opts.seeds) if (s !== '') ancestors.add(s)
  const queue = [...ancestors]
  let expansions = 0
  let truncated = false
  while (queue.length > 0) {
    if (expansions >= cap) { truncated = true; break }
    const id = queue.shift() as string
    expansions += 1
    const edges: string[] = []
    if (opts.parentOf !== undefined) {
      try {
        const p = await opts.parentOf(id)
        if (typeof p === 'string' && p !== '') edges.push(p)
      } catch { /* unreadable header ⇒ not an ancestor */ }
    }
    if (opts.registryAncestors !== undefined) {
      try { edges.push(...(await opts.registryAncestors(id))) } catch { /* shrink, never fail */ }
    }
    for (const e of edges) if (e !== '' && !ancestors.has(e)) { ancestors.add(e); queue.push(e) }
  }
  return { ancestors, truncated }
}

/**
 * A `parentOf` from whatever session views this plane can reach: a live agent
 * handle first, then `sessionQuery`'s durable headers. undefined when NEITHER
 * exists — which degrades the walk to registry edges only.
 *
 * Cordis `ctx.get` THROWS for an unregistered service and a plugin plane may have
 * neither, so every lookup is guarded (the #43 lesson: a strict host makes a
 * plausible service name throw).
 */
export function makeHeaderParentReader(get?: (name: string) => unknown): ((id: string) => Promise<string | null | undefined>) | undefined {
  if (get === undefined) return undefined
  // `agents` is a SERVICE: ctx.get('agents').get(id) hands back the live handle —
  // the same two-step auto-save uses, and the only way to read a session other
  // than the one currently rendering.
  const liveParent = (id: string): string | null => {
    try {
      const svc = get('agents') as { get?(id: string): unknown } | undefined
      const handle = svc?.get?.(id) as { agent?: { session?: { header?: { parentSession?: string } } }; session?: { header?: { parentSession?: string } } } | undefined
      const session = handle?.agent?.session ?? handle?.session
      const p = session?.header?.parentSession
      return typeof p === 'string' && p !== '' ? p : null
    } catch { return null }
  }
  let durable: Map<string, string | null> | null = null
  const durableParent = async (id: string): Promise<string | null> => {
    if (durable === null) {
      try {
        const sq = get('sessionQuery') as { listSessions?(signal?: unknown): Promise<Array<{ header?: { id?: string; parentSession?: string } }>> } | undefined
        if (sq?.listSessions === undefined) return null
        const m = new Map<string, string | null>()
        for (const r of await sq.listSessions() ?? []) {
          const sid = r?.header?.id
          if (typeof sid === 'string' && sid !== '') {
            const p = r.header?.parentSession
            m.set(sid, typeof p === 'string' && p !== '' ? p : null)
          }
        }
        durable = m
      } catch { return null }
    }
    return durable.get(id) ?? null
  }
  return async (id: string) => {
    // live handle first: it is the current session's own edge, and the freshest
    // answer for any session still open in this process
    const live = liveParent(id)
    if (live !== null) return live
    return durableParent(id)
  }
}

export interface MinedRule {
  text: string
  category: string
  /** optional human words behind the rule — the quote classifies stated/inferred */
  quote: string
}

const normQuote = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').trim()

/**
 * The quote CHECK (§7.5, amended 2026-10-21). It classifies a warrant — `stated`
 * when the quote appears (whitespace-normalized) in the chapter's USER text,
 * `inferred` otherwise. Assistant prose is not admissible even as a label: the
 * model restating an instruction it was given is the amplification path, and a
 * quote it invented is a guess wearing a citation.
 */
export function quoteIsHuman(humanText: string, quote: string): boolean {
  const q = normQuote(quote)
  if (q.length < 3) return false
  return normQuote(humanText).includes(q)
}

export interface MineDeps {
  storeDir: string
  harnessId: string
  /** the session whose tree the mined rules bind — the chapter's OWN session */
  sessionId: string
  records: Iterable<[string, RuleRecord]>
  /** the chapter's human-authored bytes (its `**User…:**` chunks joined) */
  humanText: string
  rules: readonly MinedRule[]
  /** per-chapter cap: one conversation must not mint a dozen standing orders */
  maxPerChapter: number
  /** the chapter these came from (provenance rendered into the head) */
  chapterNumber: number
  /**
   * §7.5 policy (amended 2026-10-21): may a mined rule govern on arrival? TRUE by
   * default — a rule the model inferred from context is the reason this tier
   * exists; the human may not have known to say it. When false every mined rule is
   * written `reviewOnly: true` and stays inert until this machine approves it, the
   * conservative posture a shared box may want.
   */
  autoActivate: boolean
  /** Activation tree of `sessionId`; absent/truncated ⇒ own-session-only dedupe. */
  ancestorSessions?: ReadonlySet<string> | undefined
  ancestryTruncated?: boolean | undefined
  /** Project-tier bodies visible on this machine, including the linked mirror. */
  projectRuleBodies?: Iterable<string> | undefined
  /** P1 #785 deterministic near-duplicate threshold (default 0.8). */
  nearDuplicateThreshold?: number | undefined
  warn?: ((message: string) => void) | undefined
  now?: () => string
}

export type MinedCaptureFunnel = Pick<MiningFunnel,
  'dedupedSameTree' | 'dedupedOtherTree' | 'nearDuplicateSameTree' | 'nearDuplicateOtherTree' |
  'written' | 'capped' | 'droppedLength'>

/**
 * Write the mined candidates. Each records its warrant (`stated` / `inferred`) and
 * the chapter it came from; whether it governs on arrival is the `autoActivate`
 * POLICY, not an evidence test (§7.5, amended 2026-10-21 — the tier's premise is
 * that the human may not have known to say the rule). Deduped by normalized body
 * against what the machine already holds, so re-running the ladder (or a
 * chapter annotated by a newer model) fills gaps and never duplicates.
 */
export function captureMinedRules(deps: MineDeps): {
  ids: string[]; stated: number; inferred: number; pending: number; funnel: MinedCaptureFunnel
} {
  const rulesDir = path.join(deps.storeDir, 'rules', deps.harnessId)
  const scoped = scopedCaptureRules(deps)
  const inScope = scoped.inScope
  const otherTree = scoped.otherTree
  const threshold = deps.nearDuplicateThreshold ?? 0.8
  const written: string[] = []
  let stated = 0
  let inferred = 0
  let pending = 0
  const cap = Math.max(0, deps.maxPerChapter)
  const funnel: MinedCaptureFunnel = {
    dedupedSameTree: 0, dedupedOtherTree: 0, nearDuplicateSameTree: 0, nearDuplicateOtherTree: 0,
    written: 0, capped: 0, droppedLength: 0,
  }
  for (const m of deps.rules) {
    const body = redactText(m.text.trim().replace(/\s+/g, ' ')).text
    if (body.length < 10) { funnel.droppedLength += 1; continue }
    const bodyNorm = norm(body)
    if (inScope.some((r) => r.norm === bodyNorm)) { funnel.dedupedSameTree += 1; continue }
    if (otherTree.some((r) => r.norm === bodyNorm)) funnel.dedupedOtherTree += 1
    const tokens = ruleBodyTokens(body)
    if (inScope.some((r) => ruleBodySimilarity(tokens, r.tokens) >= threshold)) {
      funnel.nearDuplicateSameTree += 1
      continue
    }
    if (otherTree.some((r) => ruleBodySimilarity(tokens, r.tokens) >= threshold)) {
      funnel.nearDuplicateOtherTree += 1
    }
    // Cap counts rules WRITTEN, after every screen. A surviving candidate still
    // enters the in-scope index so a later duplicate is deduped, not counted twice
    // as capped.
    if (written.length >= cap) {
      funnel.capped += 1
      inScope.push({ id: '', body, norm: bodyNorm, tokens })
      continue
    }
    // The quote check CLASSIFIES, it does not authorize (§7.5, amended
    // 2026-10-21): `stated` = a human sentence is behind this, `inferred` = the
    // model judged it useful and nobody said it. Both govern unless the plugin is
    // configured to hold mined rules for review, and the difference is SHOWN in
    // the rendered rule line — which is where a judgement call belongs.
    const basis: RuleBasis = quoteIsHuman(deps.humanText, m.quote) ? 'stated' : 'inferred'
    const reviewOnly = !deps.autoActivate
    const number = nextRuleNumber({ records: deps.records, harnessId: deps.harnessId, rulesDir })
    const category = (m.category || 'general').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) || 'general'
    const title = body.split(/[.!?]/)[0]!.trim().slice(0, 60)
    const name = `${canonicalRuleNumber(number)}-${ruleSlug(category, title)}.md`
    fs.mkdirSync(rulesDir, { recursive: true })
    fs.writeFileSync(path.join(rulesDir, name), renderRuleFile({
      number, category, title, sourceSession: deps.sessionId,
      at: (deps.now !== undefined ? deps.now() : new Date().toISOString()),
      body: `${body}\n`,
      scope: 'session', session: deps.sessionId, derivedFrom: 'model',
      reviewOnly, basis, chapter: deps.chapterNumber,
    }), { flag: 'wx' })
    written.push(canonicalRuleId(deps.harnessId, number))
    inScope.push({ id: canonicalRuleId(deps.harnessId, number), body, norm: bodyNorm, tokens })
    if (basis === 'stated') stated += 1
    else inferred += 1
    if (reviewOnly) pending += 1
  }
  funnel.written = written.length
  return { ids: written, stated, inferred, pending, funnel }
}

/** Turn a task description into the relevance term set §7.4 selects on — the same
 * normalization the rule-term index uses, so a query and a rule body meet in one
 * vocabulary instead of two. */
export function queryTopics(query: string): string[] {
  const out: string[] = []
  for (const tok of query.toLowerCase().split(/[^a-z0-9]+/)) {
    if (tok.length < 3 || tok.length > 28 || out.includes(tok)) continue
    out.push(tok)
  }
  return out.slice(0, 40)
}

/** The registry view the renderer needs — kept structural so tests can hand it a map. */
export interface RulesStoreLike {
  get(id: string): Promise<{ parentSession: string | null; collections: { terms: string[] }[] } | undefined>
}

export interface RenderRulesOpts {
  mirrorDir: string
  storeDir: string
  projectKey: string
  harnessId: string
  budgetTokens: number
  projectCap?: number | undefined
  sessionCap?: number | undefined
  /** §7.4 relevance on; off ⇒ deterministic category→id order (the tape order). */
  relevance: boolean
  /** §7.6: a BRANCH head carries the project tier only — zero session bytes. */
  includeSession: boolean
  /** P2 #786: include the project tier (default true). */
  includeProject?: boolean | undefined
  /** P2 #786: exact category slug filter. */
  category?: string | undefined
  /** When supplied, selection uses THESE terms (the assembly door passes the
   * task query) instead of the session's own recent signatures. */
  topicsOverride?: readonly string[] | undefined
  store: RulesStoreLike
  sessionId: string
  /** #52: reads the host header's parentSession for any id in the chain. Absent
   * ⇒ the walk follows registry edges only, so delegation contributes nothing. */
  parentOf?: ((id: string) => Promise<string | null | undefined>) | undefined
}

/**
 * THE one rules renderer for a rebuilt head. Both doors (continue / fork) and the
 * compaction checkpoint call this and nothing else, so the same session can never
 * see two different rule sets depending on which path rebuilt its head — the same
 * one-builder discipline as `search.rankEntries` and `deterministicCommand`.
 *
 * Relevance topics come from the session’s OWN stored turn signatures:
 * deterministic, already on disk, zero model tokens (§1 invariant 1).
 */
export async function renderRulesBlock(opts: RenderRulesOpts): Promise<RulesSectionResult> {
  const walk = opts.includeSession
    ? await ruleAncestorSet({
        seeds: [opts.sessionId],
        registryAncestors: async (id) => await ancestorSessionIds(async (s) => await opts.store.get(s), id),
        ...(opts.parentOf !== undefined ? { parentOf: opts.parentOf } : {}),
      })
    : { ancestors: new Set<string>(), truncated: false }
  const ancestors = walk.ancestors
  const state = opts.relevance ? await opts.store.get(opts.sessionId) : undefined
  const topics = opts.topicsOverride !== undefined && opts.topicsOverride.length > 0
    ? opts.topicsOverride
    : opts.relevance && state !== undefined
      ? state.collections.slice(-6).flatMap((c) => c.terms).slice(0, 40)
      : undefined
  return buildRulesSection(opts.mirrorDir, {
    projectKey: opts.projectKey,
    harnessId: opts.harnessId,
    budgetTokens: opts.budgetTokens,
    projectCap: opts.projectCap,
    sessionCap: opts.sessionCap,
    ...(opts.includeSession ? { storeDir: opts.storeDir, ancestorSessions: ancestors } : {}),
    ...(opts.includeProject !== undefined ? { includeProject: opts.includeProject } : {}),
    ...(opts.category !== undefined ? { category: opts.category } : {}),
    ...(topics !== undefined ? { relevanceTopics: topics } : {}),
    ...(walk.truncated ? { lineageTruncated: true } : {}),
  })
}

/**
 * The `turn/end` listener (the same boundary the topic signatures collect on —
 * §7.5: this extends the existing door, it is not a sixth archive moment).
 *
 * Never-break containment: every failure lands in `warn`, because a rule that
 * could not be written must not cost a user their turn.
 */
export function makeRuleCaptureListener(deps: {
  enabled: () => boolean
  prefix: () => string
  harnessId: () => string
  storeRoot: (cwd: string) => string
  store: () => Promise<{ store: { rules(): IterableIterator<[string, RuleRecord]> } }>
  /** The same activation walk the renderer uses; absent ⇒ own-session-only dedupe. */
  ancestors?: (sessionId: string) => Promise<{ ancestors: ReadonlySet<string>; truncated: boolean }>
  /** Project-tier bodies visible for this capture (local store + linked mirror). */
  projectRuleBodies?: (cwd: string) => Promise<Iterable<string>>
  warn: (error: unknown) => void
  onCaptured?: (sessionId: string, ids: string[]) => void
}): (session: unknown, event: unknown) => void {
  const chains = new Map<string, Promise<void>>()
  return (session, event) => {
    try {
      if (!deps.enabled()) return
      if ((event as { type?: string })?.type !== 'turn/end') return
      const id = (session as { id?: string } | undefined)?.id
      const events = (session as { snapshotEvents?: () => readonly SessionEventLike[] } | undefined)?.snapshotEvents?.()
      const cwd = (session as { header?: { cwd?: string } } | undefined)?.header?.cwd
      const endSeq = (event as { seq?: number }).seq
      if (id === undefined || events === undefined || cwd === undefined || endSeq === undefined) return
      const span = turnSpanOf(events, endSeq)
      if (span.length === 0) return
      // cheap pre-screen OUTSIDE the async chain: no marker in this turn is the
      // overwhelmingly common case, and it must cost one regex over one message.
      if (humanRuleMarkers(span, deps.prefix()).length === 0) return
      const job = async (): Promise<void> => {
        const { store } = await deps.store()
        let ancestorSessions: ReadonlySet<string> | undefined
        let ancestryTruncated = false
        if (deps.ancestors !== undefined) {
          try {
            const walk = await deps.ancestors(id)
            ancestorSessions = walk.ancestors
            ancestryTruncated = walk.truncated
          } catch (error) {
            // A failed walk must not lose the marker: fall back to own-session dedupe.
            deps.warn(error)
          }
        }
        let projectRuleBodies: Iterable<string> | undefined
        if (deps.projectRuleBodies !== undefined) {
          try { projectRuleBodies = await deps.projectRuleBodies(cwd) } catch (error) { deps.warn(error) }
        }
        const res = captureSessionRules({
          storeDir: deps.storeRoot(cwd),
          harnessId: deps.harnessId(),
          sessionId: id,
          records: store.rules(),
          prefix: deps.prefix(),
          events: span,
          ...(ancestorSessions !== undefined ? { ancestorSessions } : {}),
          ancestryTruncated,
          ...(projectRuleBodies !== undefined ? { projectRuleBodies } : {}),
          warn: (message) => deps.warn(message),
        })
        if (res.written.length > 0) deps.onCaptured?.(id, res.written)
      }
      const prev = chains.get(id)
      void (prev === undefined ? job() : prev.then(job)).catch(deps.warn).finally(() => chains.delete(id))
    } catch (error) {
      deps.warn(error)
    }
  }
}
