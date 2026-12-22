import { PLUGIN_VERSION } from './version.ts'
/**
 * P2 S1 — the enrichment pass, pure core (record §6.1).
 *
 * One structured call per ARCHIVED chapter, input = the cheap slice the user
 * specified (user requests + first/last assistant message, capped, plus the
 * first ~200 tokens of the chapter body), output = validated JSON:
 *   {"title": "...", "summary": "...", "topics": ["...", ...]}
 *
 * Rule mining is a separate P1 call (`buildMineInput`); the annotation parser
 * deliberately ignores a volunteered `rules` field so there is one writer.
 *
 * No fs, no harness, no model here — the queue (S2) wires the fetcher. This
 * module guarantees the properties the record stakes:
 *   - VALIDATION BEFORE COMMIT: parseEnrichResult accepts nothing malformed;
 *   - NEVER BLOCKS OR BLANKS: applyEnrich(null) is a pure no-op — the
 *     deterministic title/summary/topics from P1 survive any model failure.
 */

export interface EnrichSlice {
  requests: string[]
  firstAssistant?: string
  lastAssistant?: string
}

export interface EnrichResult {
  title: string
  summary: string
  topics: string[]
  /**
   * Retained for pre-P1 callers/type compatibility. Annotation no longer parses
   * or requests rules; this is always empty (P1 dedicated mining is the writer).
   */
  rules: MinedRuleOut[]
}

export interface MinedRuleOut {
  text: string
  category: string
  quote: string
  /** the model's own claim about its warrant; the plugin re-checks the quote and
   * records `stated` only when the material really contains it (§7.5) */
  basis?: 'stated' | 'inferred' | undefined
}

export type GeneratedMark =
  | { by: 'deterministic' }
  // `pluginVersion` (#61): which build wrote this annotation. The audit could only infer it from mtimes.
  | { by: 'model', model: string, at: string, pluginVersion?: string | undefined }

export interface GeneratedProvenance {
  title: GeneratedMark[]
  summary: GeneratedMark[]
  topics: GeneratedMark[]
}

export type EnrichableFields = 'title' | 'summary' | 'topics'

const TITLE_CAP = 160
// #188: 600 → 2400. The summary is no longer a retrieval blurb — it is the chapter's guidance
// value for the suggestion director, which reads title+summary+plots INSTEAD of the body. The cap
// stays (frontmatter hygiene) and its truncation stays LOUD (' …[truncated]'), but 2-3 sentences
// cannot carry a chapter's decisions, findings, and open threads.
const SUMMARY_CAP = 2400
const TOPIC_MAX = 10
const TOPIC_LEN = 48
// §7.5 mining bounds: few, short, and traceable. One chapter is not allowed to
// mint a dozen standing orders for a session tree.
const RULE_TEXT_MIN = 10
const RULE_TEXT_CAP = 320
const RULE_QUOTE_CAP = 200
const PART_CAP = 1200
const TOTAL_IN_CAP = 8000
const BODY_HEAD_TOKENS = 200

// P1 (#785): the dedicated mining call's own bounds and prompt identity. They
// are deliberately separate from the annotation constants above.
export const RULES_MINING_PROMPT_VERSION = 'rules-mine-v1'
export const RULES_MINING_SLICE_CHARS_DEFAULT = 16000
export const RULES_MINING_INPUT_CHARS_DEFAULT = 24000
export const RULES_MINING_MAX_TOKENS_DEFAULT = 4000
export const RULES_NEAR_DUPLICATE_THRESHOLD_DEFAULT = 0.8

/** Per-chapter funnel (#785): every stage the contract names, zeroed. */
export interface MiningFunnel {
  candidates: number
  schemaValid: number
  droppedLength: number
  droppedQuote: number
  dedupedSameTree: number
  dedupedOtherTree: number
  nearDuplicateSameTree: number
  nearDuplicateOtherTree: number
  written: number
  capped: number
}

export const zeroMiningFunnel = (): MiningFunnel => ({
  candidates: 0,
  schemaValid: 0,
  droppedLength: 0,
  droppedQuote: 0,
  dedupedSameTree: 0,
  dedupedOtherTree: 0,
  nearDuplicateSameTree: 0,
  nearDuplicateOtherTree: 0,
  written: 0,
  capped: 0,
})

// The default ceiling for ONE auxiliary completion — the annotation pass (which now
// also carries mined rules) and the conflicts report.
//
// 900 was the pre-mining number. Measured 2026-10-21, mining real chapters at
// `qwen3.8-flash`: the provider reported completion usage of 969–3237 tokens against a
// 700-token request, because REASONING tokens are counted in completion usage. A ceiling
// with room only for the visible JSON truncates mid-object, and a truncated answer
// parses as "no rules" — a silent loss that reads like a model with nothing to say. So
// the budget covers the thinking, not just the answer: 4000, configurable as
// `enrichmentMaxTokens` so no call site carries a literal.
//
// Unchanged: the input caps and the one-retry ladder. Cost is bounded by chapters per
// drain, not by this number.
export const ENRICH_MAX_TOKENS_DEFAULT = 4000

const INSTRUCTION =
  'You annotate one archived chapter of a coding-agent conversation for retrieval. '
  + 'Reply with ONLY one JSON object, no prose, no code fences, shaped exactly: '
  + '{"title": "<one descriptive sentence, <=120 chars>", '
  + '"summary": "<a DETAILED summary — one to three paragraphs capturing the decisions made, findings established, state changed, and threads left open, written for a reader who must direct future work from this chapter alone>", '
  + '"topics": ["<lowercase short labels, 3 to 10>"]}. '
  + 'Topics are semantic labels (concepts, not file paths). Base everything strictly on the material below.'

/** cap a piece of the slice; truncation is EXPLICIT, never silent. */
function cap(text: string, n: number): string {
  const t = defuseInjections(text).trim()
  if (t.length <= n) return t
  return t.slice(0, n) + ' …[truncated]'
}

/**
 * Host-injected spans enter the chapter as ⟦omitted:host-injected <label>,
 * N chars…⟧ markers whose COUNT and length are machine state (a dev box
 * carries a skills catalog message; a runner does not). The ladder annotates
 * CONVERSATION — record §"host-injected context is not conversation": in the
 * enricher's input every marker collapses to a fixed token. Without this the
 * 8000-char input cap lands at different offsets per machine (measured on
 * hosted CI 2026-09-25: recorded prompts cut ' …[truncated]' at offset 1771
 * while the runner's shorter material sent the full tail — the exchange
 * missed, the ladder starved).
 */
function defuseInjections(text: string): string {
  return text
    .replace(/⟦omitted:host-injected[^⟧]*⟧/g, '⟦injected-context⟧')
    .replace(/(?:⟦injected-context⟧[ \t\n]*){2,}/g, '⟦injected-context⟧ ')
}

/**
 * Assemble the model input: capped slice, stable order, hard total budget.
 * Deterministic — same chapter material always produces the same prompt,
 * which is what makes the queue's chapter+model idempotency key sound.
 *
 * @param codegraphContext Optional structural context from CodeGraph (symbols,
 *   call paths). When present, appended as a bounded block so the enricher can
 *   produce more precise topics. Absent → identical output to before this feature.
 */
export function buildEnrichInput(meta: { title: string }, slice: EnrichSlice, bodyHead: string, codegraphContext?: string): string {
  const parts: string[] = [INSTRUCTION, '', `CURRENT TITLE: ${cap(meta.title, TITLE_CAP)}`]
  if (slice.firstAssistant !== undefined) parts.push(`FIRST ASSISTANT: ${cap(slice.firstAssistant, PART_CAP)}`)
  if (slice.lastAssistant !== undefined) parts.push(`LAST ASSISTANT: ${cap(slice.lastAssistant, PART_CAP)}`)
  for (const [i, r] of slice.requests.slice(-3).entries()) parts.push(`REQUEST ${i + 1}: ${cap(r, PART_CAP)}`)
  parts.push('', 'CHAPTER BODY (opening):', cap(bodyHead, BODY_HEAD_TOKENS * 4))
  // CodeGraph structural context: symbols and their immediate relationships,
  // verified against the project index. Helps the enricher produce structurally
  // precise topics (e.g. "auth-middleware" instead of just "auth"). Capped at
  // 800 chars to stay within TOTAL_IN_CAP; absent → zero bytes added.
  if (codegraphContext !== undefined && codegraphContext.trim().length > 0) {
    parts.push('', 'CODE STRUCTURE (from CodeGraph index):', cap(codegraphContext, 800))
  }
  let text = parts.join('\n')
  if (text.length > TOTAL_IN_CAP) text = text.slice(0, TOTAL_IN_CAP) + '\n…[input truncated]'
  return text
}

/** label sanitizer: lowercase, bracket/quote-free, bounded; null if unusable. */
function cleanTopic(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim().toLowerCase().replace(/["'`[\]{}()<>|\\]/g, '').replace(/\s+/g, ' ').trim()
  if (t.length === 0 || t.length > TOPIC_LEN) return null
  return t
}

/**
 * The validator. Tolerates code fences and surrounding prose (extracts the
 * first JSON object), then requires every field well-shaped. Returns null —
 * never throws — on ANY failure; the retry-then-keep-deterministic ladder is
 * the caller's loop by design.
 */
export function parseEnrichResult(text: string): EnrichResult | null {
  const m = /\{[\s\S]*\}/.exec(text)
  if (m === null) return null
  let obj: unknown
  try { obj = JSON.parse(m[0]) } catch { return null }
  if (typeof obj !== 'object' || obj === null) return null
  const o = obj as Record<string, unknown>
  if (typeof o.title !== 'string' || typeof o.summary !== 'string' || !Array.isArray(o.topics)) return null
  const title = o.title.trim()
  const summary = o.summary.trim()
  if (title.length === 0 || summary.length === 0) return null
  const topics: string[] = []
  for (const t of o.topics) {
    const c = cleanTopic(t)
    if (c !== null && !topics.includes(c)) topics.push(c)
    if (topics.length >= TOPIC_MAX) break
  }
  if (topics.length === 0) return null
  return {
    title: title.slice(0, TITLE_CAP),
    // #188: the summary clamp stays LOUD — the input-side cap() has always announced itself
    // ("truncation is EXPLICIT, never silent"); the output side was a bare slice, which is the same
    // silence wearing a different hat. The marker fits INSIDE the cap, so the bound is real.
    summary: summary.length > SUMMARY_CAP
      ? `${summary.slice(0, SUMMARY_CAP - 13)} …[truncated]`
      : summary,
    topics,
    // P1: annotation is not a mining path. A volunteered rules array is ignored.
    rules: [],
  }
}

const MINE_INSTRUCTION =
  'You read one archived chapter of a coding-agent conversation and write the STANDING ORDERS that '
  + 'would keep this project focused. Reply with ONLY a JSON object: '
  + '{"rules": [{"text": "<one imperative, generalizable instruction>", "category": "<short slug>", "basis": "<stated|inferred>", "quote": "<a short verbatim phrase from the material, or empty>"}]}. '
  + 'A rule must be DURABLE and GENERAL: it should keep applying to future work in this project, not '
  + 'describe this chapter\u2019s one-off task or a detail that will never recur. Infer what the material implies '
  + 'even when nobody spelled it out — a convention, an invariant, a trap that bit this work and will bite '
  + 'again — but each rule must GENERALIZE beyond this chapter.\n'
  + 'Examples of durable/general rules that SHOULD be emitted:\n'
  + '- "When a command fails because a required credential is missing, stop and report the missing '
  + 'credential; never invent a placeholder token."\n'
  + '- "Run the focused test suite for the touched area before claiming a change works."\n'
  + 'Examples of chapter details that MUST NOT be emitted:\n'
  + '- "The user asked to rename one test file in this task."\n'
  + '- "The model chose the variable name `foo` in this chapter."\n'
  + 'If no durable, generalizable rule is supported by the chapter, return exactly {"rules":[]}. An '
  + 'empty answer is valid and expected; do not pad to the cap and do not emit a rule merely because '
  + 'text is available. `basis` is stated when a human sentence in the material backs it, inferred when '
  + 'you judged it. `quote` is optional: a short verbatim human phrase when one exists, or empty for '
  + 'an inferred rule; never fabricate one. At most 3. Do not restate the chapter\u2019s contents.'

/** The rules-only prompt for the dedicated P1 mining call (§7.5, `rulesModel`). */
export function buildMineInput(
  slice: EnrichSlice,
  bodyHead: string,
  opts?: { sliceChars?: number | undefined; inputChars?: number | undefined },
): string {
  const sliceChars = opts?.sliceChars ?? RULES_MINING_SLICE_CHARS_DEFAULT
  const inputChars = opts?.inputChars ?? RULES_MINING_INPUT_CHARS_DEFAULT
  const parts: string[] = [`RULE MINING PROMPT VERSION: ${RULES_MINING_PROMPT_VERSION}`, MINE_INSTRUCTION, '']
  for (const [i, r] of slice.requests.slice(-4).entries()) parts.push(`REQUEST ${i + 1}: ${cap(r, PART_CAP)}`)
  if (slice.lastAssistant !== undefined) parts.push(`LAST ASSISTANT: ${cap(slice.lastAssistant, PART_CAP)}`)
  parts.push('', 'CHAPTER BODY:', cap(bodyHead, sliceChars))
  let text = parts.join('\n')
  if (text.length > inputChars) text = text.slice(0, inputChars) + '\n…[input truncated]'
  return text
}

/**
 * Validate a mining-only answer and report the parser half of the funnel. A valid
 * JSON object with a `rules` array is a completed call (including the empty
 * answer); malformed output/JSON is not, so the receipt writer can retry later.
 */
export interface ParsedMinedAnswer {
  ok: boolean
  rules: MinedRuleOut[]
  funnel: Pick<MiningFunnel, 'candidates' | 'schemaValid' | 'droppedLength' | 'droppedQuote'>
}

export function parseMinedRulesDetailed(text: string): ParsedMinedAnswer {
  const empty = (): Pick<MiningFunnel, 'candidates' | 'schemaValid' | 'droppedLength' | 'droppedQuote'> => ({
    candidates: 0, schemaValid: 0, droppedLength: 0, droppedQuote: 0,
  })
  const m = /\{[\s\S]*\}/.exec(text)
  if (m === null) return { ok: false, rules: [], funnel: empty() }
  let obj: unknown
  try { obj = JSON.parse(m[0]) } catch { return { ok: false, rules: [], funnel: empty() } }
  const o = obj as Record<string, unknown>
  if (typeof o !== 'object' || o === null || !Array.isArray(o.rules)) return { ok: false, rules: [], funnel: empty() }
  const funnel = { candidates: o.rules.length, schemaValid: 0, droppedLength: 0, droppedQuote: 0 }
  const out: MinedRuleOut[] = []
  for (const raw of o.rules) {
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    if (typeof r.text !== 'string') continue
    funnel.schemaValid += 1
    if (r.quote !== undefined && typeof r.quote !== 'string') {
      funnel.droppedQuote += 1
      continue
    }
    const textOk = r.text.trim()
    if (textOk.length < RULE_TEXT_MIN || textOk.length > RULE_TEXT_CAP * 3) {
      funnel.droppedLength += 1
      continue
    }
    const quote = typeof r.quote === 'string' ? r.quote.trim().slice(0, RULE_QUOTE_CAP) : ''
    const category = typeof r.category === 'string' ? r.category.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) : ''
    out.push({ text: textOk.slice(0, RULE_TEXT_CAP), category, quote, basis: r.basis === 'stated' ? 'stated' : 'inferred' })
  }
  return { ok: true, rules: out, funnel }
}

/** Compatibility wrapper: the historical array-only answer (invalid output ⇒ []). */
export function parseMinedRules(text: string): MinedRuleOut[] {
  return parseMinedRulesDetailed(text).rules
}

export interface CurrentValues {
  title: string
  summary: string
  topics: string[]
  generated?: Partial<GeneratedProvenance>
}

/**
 * Merge an enrichment result into the chapter's model-owned fields.
 * - result === null (ladder bottomed out) → PURE no-op, values + provenance
 *   untouched (deterministic P1 values survive forever).
 * - same values AND same newest model author → no-op (idempotent re-run).
 * - otherwise: fields update; each provenance chain grows newest-first, one
 *   entry per model (re-annotation by a newer model never erases history).
 * The verbatim BODY is not in this module's universe — callers may only
 * rewrite frontmatter fields (record §6.2), body hash-verified elsewhere.
 */
export function applyEnrich(
  current: CurrentValues,
  result: EnrichResult | null,
  model: string,
  at: string,
): { values: CurrentValues; changed: boolean } {
  if (result === null) return { values: current, changed: false }
  const sameValues = current.title === result.title
    && current.summary === result.summary
    && current.topics.join('\u0000') === result.topics.join('\u0000')
  const authoredBySame = (['title', 'summary', 'topics'] as const).every((f) => {
    const top = current.generated?.[f]?.[0]
    return top?.by === 'model' && (top as { model?: string }).model === model
  })
  if (sameValues && authoredBySame) return { values: current, changed: false }
  const gen: GeneratedProvenance = { title: [], summary: [], topics: [] }
  // pluginVersion rides with the model name (#61): a row must say WHICH build annotated it, not just
  // when, or attribution is mtime-archaeology for the next person.
  const mark: GeneratedMark = { by: 'model', model, at, pluginVersion: PLUGIN_VERSION }
  for (const f of ['title', 'summary', 'topics'] as const) {
    const chain = current.generated?.[f] ?? []
    gen[f] = [mark, ...chain.filter((c) => !(c.by === 'model' && (c as { model?: string }).model === model))]
  }
  return { values: { ...current, title: result.title, summary: result.summary, topics: result.topics, generated: gen }, changed: true }
}
