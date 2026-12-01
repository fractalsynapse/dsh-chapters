/**
 * THE MODEL TAPE — record/replay proxy for acceptance testing
 * (user directive 2026-09-19: "the local model is way too slow for regular
 * testing; distill responses that can simulate an LLM for acceptance tests").
 *
 * An OpenAI-compatible proxy between the harness and llama.cpp:
 *
 *   record  — forwards to the real model, appends each exchange (request +
 *             the RAW streamed response bytes) to the tape directory.
 *   replay  — answers ONLY from the tape: normalized-longest-prefix match of
 *             the incoming messages against recorded requests, then re-serves
 *             the recorded bytes verbatim. A miss is LOUD (503 + the miss
 *             journal) — never a silent hang.
 *
 * Prefix matching is natural here: an agent conversation is append-only, so
 * step N of a scenario is exactly step N−1's request plus new tail nodes.
 * Normalization strips run-volatile text (dates, ISO timestamps, uuid-ish
 * tokens) so a replay week later still matches. Usage fields ride along in
 * the recorded bytes — the token meter sees identical numbers, so pressure
 * thresholds fire at identical steps: acceptance tests become deterministic
 * AND seconds-fast, while the GPU model remains the distillation instrument
 * used once per scenario (and on demand).
 *
 * Test-only scaffolding, like tests/integration/http-git-server.ts: the
 * product never depends on any of this.
 */
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { createHash } from 'node:crypto'
import { estimateRequestTokens, windowRefusal } from './model-proxy-window.ts'

export interface ProxyHandle { url: string; close: () => Promise<void> }

const VOLATILE: Array<[RegExp, string]> = [
  [/\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?/g, '<DATE>'],
  // ELAPSED-BLIND (#56, measured 2026-10-26): the host's per-turn time snapshot states how long the previous
  // span was — minutes when the model is answering live, seconds when the tape answers. Keyed on the injected
  // form's colon so prose that merely mentions an elapsed duration stays conversation identity.
  // Consume to the end of the line, trailing period included: the first version matched up to the first
  // period, so `…: 12m 4s.` folded to `<ELAPSED>` while `…: unavailable` kept a different length — a
  // one-character difference between a request and a tape recorded minutes apart, and enough to fail the
  // whole leg. Fold the form, not a guess at its value's punctuation.
  // The value is a DURATION, so fold exactly one: `unavailable` or `12m 4s`-shaped tokens, optional
  // period. The earlier `[^\n"]+` class ate everything to the next quote — inside a plot-note excerpt
  // that swallowed the `assistant: …` segment after it (#178, measured), and in prose it eats genuine
  // text. A precise value class needs no boundary lookahead at all.
  [/(Elapsed since the preceding (?:model-visible message|step context)):\s*(?:unavailable|(?:\d+\s*[hms]\s*)+)\.?/g, '$1: <ELAPSED>'],
  // CHAPTER-COUNT-BLIND (#56, measured 2026-10-27): the checkpoint notice states how many chapters exist in
  // THIS session's archive, which auto-save timing decides — 8 on one run, 2 on the next, for the same
  // journey. The byte diff proved `heavy`'s replay died on exactly that count at char 729 while its system
  // header matched byte for byte. Same family as the est-token and char-count collapses already here.
  [/Chapter archive: \d+ chapter\(s\)/g, 'Chapter archive: <COUNT> chapter(s)'],
  // human dates measured crossing midnight: 'Sep 19' recorded, 'Sep 20' replayed
  [/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}(,? \d{4})?\b/g, '<DATE>'],
  // TZ-BLIND (#56, measured on CI 2026-10-27): the runtime-context line carries the machine's zone — a captured
  // `[America/New_York]` replayed on a runner that reports `[UTC]`, which made CI miss at msg3 with messages 0-2
  // matching. Scoped by the sentence that follows it, so a timezone written anywhere else in prose stays content.
  [/\[(?:[A-Za-z]+(?:\/[A-Za-z_]+)+|UTC)\](?= Browser time zone)/g, '[<TZ>]'],
  // The same line states the zone a SECOND time, as the value of "Browser time zone for this request: UTC." — CI
  // missed `fork`/`prompt-off` at commonPrefix=3 with both sides already reading `[<TZ>]`, because only the
  // bracketed half was folded. One fact, both spellings, both blind.
  [/(Browser time zone for this request: )(?:UTC|[A-Za-z]+(?:\/[A-Za-z_]+)+)/g, '$1<TZ>'],
  // RULENS-BLIND (measured 2026-11-07, acceptance run 42341868999, from the runner's OWN
  // uploaded diff): the rules-tier block of a continuation notice carries `[<harness>/001]`
  // ids — dev2 here, the runner's ephemeral name there — and the child's first request then
  // diverged at byte 255 of msg1 while every other byte agreed. The namespace segment is
  // machine identity; the number is conversation content. NOTE: substituteAll canonicalizes
  // escapes/whitespace BEFORE the fold table runs (the S0 rule: backslash-n becomes a space), so
  // no line-head anchor survives to be matched — the fold therefore takes EVERY `[token/NNN]`
  // id symmetrically. Both sides always: never a one-sided advantage; conversation prose that
  // spells an id in that exact shape folds too, identically on tape and on the wire.
  [/\[[a-z0-9][a-z0-9_-]{1,40}(?:\.[a-z0-9_-]+)*\/(\d{3})\]/g, '[<RULENS>/$1]'],
  [/(rules\/(?:[0-9a-f][0-9a-f-]{20,40}|<UUID>)\/)[a-z0-9][a-z0-9_-]{1,40}\/(\d{3})/gi, '$1<RULENS>/$2'],
  // HOSTPORT-BLIND (measured 2026-09-22, the root cause of the replay collapse):
  // the system head embeds the GUI URL `http://127.0.0.1:<port>` and the e2e
  // home path carries `var/e2e-home-<port>` — run-scheduling facts of the
  // port-keyed-home design, never product content. A run shifted off a busy
  // default port otherwise mismatched EVERY recorded entry at char ~5.9K of
  // the system message. Legacy stored prefixes re-substitute at load, so this
  // rule repairs the era's tapes without a re-record.
  [/(?:127\.0\.0\.1|localhost):\d{2,6}/g, '<HOSTPORT>'],
  [/e2e-home-\d+/g, 'e2e-home-<PORT>'],
  // est-token counts inside chapter TOC lines are DERIVED volatile numbers (they
  // move whenever a body-render detail shifts); the chapter path already
  // identifies the line, so pinning the exact count only makes tapes brittle.
  [/\(\d+ est tokens\)/g, '(<N> est tokens)'],
  // SESSIONID-BLIND (#85, measured): the compaction notice cites chapter paths under
  // `<store-root>/<rootSession>/…`, and `rootSession` is a per-boot uuid — so a replay that
  // compacted at the SAME step with the SAME bytes missed, because the path named a different
  // session. Same class as HOSTPORT-BLIND above: a run-scheduling fact of the port-keyed-home
  // design, never product content. Without it, `heavy` diverged at msg1 with commonPrefix=1 while
  // the tape held the matching entry all along (0003/0006: notice at index 1, normLen 5).
  [/\bs(?:ession|ubagent|ession-)?-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<SESSIONID>'],
  [/\bch-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<SESSIONID>'],
  // WORKSPACE-BLIND (#89, measured on hosted CI 2026-10-23): the recorded prefixes carry the
  // absolute path of the machine that distilled them (`/home/adrian/Projects/dsh-chapters/…` in the
  // system header's workspace line and in every `<path>…</path>` tool result), while GitHub Actions
  // runs the same journey at `/home/runner/work/dsh-chapters/dsh-chapters`. Nothing masked it, so CI
  // could not replay ANY tape recorded on a laptop: `[suite]` hung 25 minutes on
  // `button[aria-label="Fork with chapters"]` because the first turn's request never matched an entry
  // (no answer ⇒ no assistant row ⇒ no door). Same class as HOSTPORT/SESSIONID: a scheduling fact of
  // the checkout, never product content. Applied to BOTH sides (stored prefixes re-normalize at load),
  // so a laptop replay keeps working and a runner's paths fold to the same token.
  // ⟦omitted:host-injected …, N chars⟧ markers embed the injected document's
  // size — which shifts with any workspace-doc edit (and real target projects
  // edit their docs constantly). The marker's presence + label are the fact;
  // the byte count is volatile.
  [/⟦omitted:host-injected [^,]+, \d+ chars/g, '⟦omitted:host-injected <label>, <N> chars⟧'],
  // PLOT-EXCERPT fold (#661, measured on the CI compose miss): the plugin's plot-note helper is a
  // ONE-message request whose content embeds `EXCERPT: <the conversation so far>` — conversation
  // LENGTH at elicitation time is pure relief-timing race (#462: 'the replayed call-SET can differ
  // across machine timing'), and prose cannot be folded per-word. The instruction above the marker
  // is byte-stable product text; everything after `EXCERPT: ` is run state. Both sides, at load:
  // a plot helper keys to its contract, never to the moment it fired. Its ANSWERS are sidecar
  // bytes (no compose assertion gates on plot prose — the checkpoint-count note says so outright).
  [/(You maintain a plot note[\s\S]*? EXCERPT: )[\s\S]*?(?="})/g, '$1<PLOT-EXCERPT>'],
  // MARKER-RUN collapse (2026-09-25, hosted enrich): the enrich ladder's
  // annotation request carries the RENDERED chapter, whose injected spans
  // became N adjacent ⟦omitted⟧ markers — N depends on how many injections
  // a message happened to carry at the machine that recorded it (my box:
  // runtime snapshot + skills catalog = 2; a runner: 1). Post-canonicalization
  // the markers are byte-identical, so a run collapses to one token: the
  // FACT of injection stays; its tally is machine state.
  [/(?:⟦omitted:host-injected <label>, <N> chars(?: — [^⟧]*)?⟧[\s\n]*){2,}/g, '⟦omitted:host-injected <label>, <N> chars — project state, not conversation⟧ '],
  [/\b\d{1,2}:\d{2}(:\d{2})?\b/g, '<TIME>'],
  [/\b\d{13}\b/g, '<EPOCH>'],
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>'],
  [/"id"\s*:\s*"[^"]{8,}"/g, '"id":"<ID>"'],
  [/"callId"\s*:\s*"[^"]{8,}"/g, '"callId":"<CALL>"'],
  [/"toolCallId"\s*:\s*"[^"]{8,}"/g, '"toolCallId":"<CALL>"'],
  // 'seq' appears bare AND backslash-escaped (JSON-in-text title payloads);
  // one shape covers both (measured via the miss journal)
  [/"seq"\s*:\s*\d+/g, '"seq":<SEQ>'],
  // the injected skill catalog tracks the machine's plugin state and CAN
  // change between record and replay (measured mid-day); blanket it. The
  // harness CHANGED this reminder's wording once ("A skill is…" → "The
  // available skill catalog changed…"), so anchor on the STABLE structural
  // markers — a system-reminder carrying <available_skills> (or the legacy
  // opening phrase) — not on any particular sentence in the body.
  [/(?:<system-reminder>[\s\S]*?(?:<available_skills>|A skill is)[\s\S]*?<\/system-reminder>|A skill is[\s\S]*?(?:<\/system-reminder>|$))/g, '<SKILL-CATALOG>'],
  // CATALOG-CHANGE notices (2026-09-25): a mid-session swap announces itself as
  // 'The available skill catalog changed. This complete catalog replaces…' —
  // no 'A skill is' header, so the rule above never touched it and the notice
  // survived normalization as a REAL element (fork's replay request grew one
  // message past its recorded twin). Same family, same doctrine: harness
  // injection, machine- and timing-dependent, matched out entirely.
  [/(?:<system-reminder>)?\s*(?:\[System: )?The available skill catalog changed[\s\S]*?(?:<\/system-reminder>|$)/gi, '<SKILL-CATALOG>'],
  // AGENTS-BLIND (user decision 2026-09-20, reaffirmed 2026-10-01 with no
  // exceptions): workspace instruction files are DEVELOPMENT artifacts — every
  // real project ships its own; plugin behavior must not hinge on their bytes.
  // The tapes stand in for ANOTHER project, so masking the injected block
  // (header to the reminder close, or end of message) keeps doc edits FREE
  // forever: no AGENTS.md change ever requires a re-record, and a compaction
  // summary that paraphrases doc prose rides the tape as recorded model output.
  // Ordinary conversation mentions of 'AGENTS.md' are untouched: the pattern
  // demands the exact injected header. This is the LAST pipeline change: after
  // its one re-record, the corpus is stable against everything except product
  // prompts (persona, tools, notice).
  [/(?:updated |current |this is an automatically updated )?instructions from: AGENTS\.md[\s\S]*?(?=<\/system-reminder>|$)/gi, '<AGENTS-BLIND>'],
  // RUNTIME-BLIND: the harness re-injects its environment snapshot (file
  // policy, writable paths, approval policy — "Current runtime context. This
  // snapshot supersedes…") and its position/count in a conversation varies
  // with live state (measured: heavy replay missed on it). Development
  // artifact, masked like the AGENTS block; the surrounding product turns
  // still match exactly.
  [/Current runtime context\.[\s\S]*?(?=<\/system-reminder>|$)/gi, '<RUNTIME-BLIND>'],
  // #661 (rc.5 reminder reskin, measured on the 2026-12-01 CI miss at suite msg2): the host
  // reworded the environment snapshot — 'The following information describes your current
  // session: Current working directory: "/tmp/reanchor". Current DSH file policy: …' — and the
  // machine-bound absolute path now sits behind NEW wording, so the old family left it in the
  // key. Same class, same fold: the whole snapshot drops.
  [/The following information describes your current session[\s\S]*?(?=<\/system-reminder>|$)/gi, '<RUNTIME-BLIND>'],
  // EMBEDDED-RUNTIME-BLIND (#178, measured on the 2026-10-30 CI miss): when an injection is serialized
  // INSIDE another message — the plot-note aux call embeds the whole conversation as text — the mask above
  // fires but leaves its residue (`user: <RUNTIME-BLIND>`, optionally with the closing tag) inside the
  // embedding string, and whether that residue exists at all depends on WHEN the host injected relative to
  // elicitation: machine timing, not journey content. The standalone-message drop cannot reach inside a
  // string, so the residue is dropped here, symmetrically on both sides (stored prefixes re-substitute at
  // load). Must run AFTER the mask it cleans up after.
  // mid-excerpt injection (closing tag present): the mask fired, drop the residue whole.
  [/user: <RUNTIME-BLIND><\/system-reminder>\s*/g, ''],
  // end-of-excerpt injection (no closing tag): the mask's lazy run went to $ and swallowed the JSON
  // envelope with it — restore exactly those two bytes so a machine whose injection had not landed
  // yet at elicitation time normalizes IDENTICALLY. Both measured shapes come from the CI dump
  // (var/e2e-tape-diffs/000.json, 2026-10-30: divergence at char 1671 of 1673, the residue being
  // precisely `user: <RUNTIME-BLIND>`). A `"`-lookahead variant of the mask itself was tried first and
  // REVERTED: it stopped the fold at quotes inside the snapshot, which broke the presence-volatile DROP
  // predicate for standalone injections and MISSed all nine legs at msg5 on CI — folds are corpus-shape
  // changes; this pair is a no-op on every tape that does not embed the residue (verified: 0 marker
  // occurrences across the other eight legs' entries).
  [/user: <RUNTIME-BLIND>\s*$/g, '"}'],
  // TIME-BLIND (#178, measured on the third CI miss of 2026-10-30): the host's time-context snapshot
  // ("Time sampled while preparing turn N, step M: …") is injected by wall-clock timing — a cold CI boot
  // gets one at turn 1 where the warm recording machine did not, so the runner's prefix carried an extra
  // element the tape never held (incoming 15, census max 16, candidates []). Exactly the presence
  // volatility the runtime snapshots already drop for; the bound is the next role segment, a closing
  // tag, or end-of-string, so an embedded occurrence cannot eat the conversation after it.
  [/Time sampled while preparing turn \d+, step \d+:[\s\S]*?(?=<\/system-reminder>|\buser:|\bassistant:|\bsystem:|$)/g, '<TIME-BLIND>'],
  [/user: <TIME-BLIND>\s*$/g, '"}'],
  [/user: <TIME-BLIND>\s*/g, ''],
  // WS-BLIND (measured 2026-09-24, the hosted-CI miss family): the SYSTEM
  // PROMPT itself states the machine's live paths — 'Your working directory
  // is /home/…' and 'the DSH harness implementation checkout is at
  // /usr/lib/…'. RUNTIME-BLIND cannot reach them (they are not inside the
  // injected snapshot), and every tape recorded whatever the distilling
  // machine's cwd/install prefix happened to be. A GitHub runner rewrites
  // BOTH (/home/runner/work/… and /opt/hostedtoolcache/…), so these identity
  // values blind to machine-neutral tokens; every other system-prompt byte
  // CASE-INSENSITIVE (measured same day): the sentence ships as 'The DeepSeek
  // Harness implementation checkout' (capital H) — a lowercase-only pattern
  // never fired and every tape missed on msg0.
  // (product prompts, tool descriptions) still matches exactly. Legacy
  // stored prefixes get the same substitution at load time (substituteAll),
  // so tapes recorded before this rule still match on any machine.
  [/(Your working directory is )\/[^\s"]+/gi, '$1<WS-PATH>'],
  [/(harness implementation checkout is at )\/[^\s"]+/gi, '$1<DSH-CHECKOUT>'],
  // MSGCOUNT collapse (2026-09-25, hosted heavy run): digest lines carry
  // '— N user / M assistant messages' — counts over a chapter's swallowed
  // messages INCLUDING harness injections. The skills catalog is a user
  // message on a machine that has skills (my dev box: '4 user'); a runner
  // with none computes '3 user' — one byte apart, and the STILL-HERE
  // request after two compactions missed everything. Same derived-count
  // family as (N est tokens) and the omitted-char markers: the line
  // identifies the chapter; the counts are not matching material.
  [/\d+ user \/ \d+ assistant messages?/g, '<MSGCOUNT>'],
  // ANNOT-TITLE collapse (#331, found re-anchoring for #330, 2026-11-14): the
  // enrich ladder's annotate prompt embeds `CURRENT TITLE: <the session title at
  // drain time>` — and the title depends on whether the fork door's ASYNC rename
  // landed before the drain, a pure scheduling race of the port-keyed rig. Measured:
  // record ran `CURRENT TITLE: What does the read tool do? …`, replay ran
  // `# Continuation: … — branch (1)` — the annotate request diverged at char 1280,
  // missed every stored prefix, the ladder got no answer and the `generated:` marker
  // never landed. Same family as HOSTPORT-BLIND and MSGCOUNT: a run-scheduling fact,
  // never product content — the prompt IDENTIFIES the chapter by the body that follows,
  // and the annotator re-derives a title anyway.
  [/CURRENT TITLE:[^\n]*/g, 'CURRENT TITLE:<TITLE>'],
  // CH-ORDINAL collapse (2026-09-29, hosted fanout run): a continuation TOC
  // cites `chapters/NNN-<slug>.md`; NNN is a DERIVED COUNTER — how many
  // chapters the session had written when this compaction fired. The fanout
  // child sits ON the compaction boundary (its six-read cap is tuned to
  // cross it), so a dev box that tips one more split cites `002-` where a
  // runner cites `001-`; the whole request missed its stored exchange at
  // that one byte. Same derived-count family as MSGCOUNT: the slug
  // (read-var-e2e-paperb…) identifies the chapter, the ordinal is a
  // machine-borderline count, not matching material. Match-only — the
  // served response bytes are untouched, and this rule self-repairs tapes
  // recorded before it (substituteAll runs over stored prefixes at load).
  [/chapters\/\d+-/g, 'chapters/<CH>-'],
  // TOC-LINE collapse (#56, 2026-10-27): a checkpoint notice lists one line per chapter, and how many lines
  // exist is a derived count — a session that tips one extra split sends a longer message, so `heavy`'s replay
  // diverged at the FIRST miss for the same reason the hosted fanout run needed CH-ORDINAL above. Scoped to
  // lines that cite a path under `chapters/`, so an ordinary numbered list of files in real conversation is
  // never touched; the count is not the thing a leg claims.
  // The patterns here run on the JSON-escaped string, where a line break is a literal backslash-n — so an
  // anchored `^…$` /m rule can never fire (mine did not, and the row caught it). `[^\\]*` stops at the next
  // escape, which is the end of the line in that representation.
  [/\d+\.\s*\[[^\]]*\]\([^)]*\/chapters\/[^)]*\)[^\\]*/g, '<TOCLINE>'],
  // and the same for the defused product token (enricher inputs): runs across
  // NEWLINES too — the dump shows spaces only because normalization ate them
  [/(?:⟦injected-context⟧[ \t\n]*){2,}/g, '⟦injected-context⟧ '],
  // WORKSPACE-BLIND (#89, measured on hosted CI 2026-10-23): the recorded prefixes carry the
  // runner's checkout path; a local re-record carries the developer's. #661 extends the family:
  // a checkout may live ANYWHERE three shapes cover — including /tmp/<name> (measured 2026-12-01
  // CI: got=<WORKSPACE>/var/e2e-book.md vs the stored /tmp/reanchor/… — the fold rewrote the
  // runner path but not the recording machine's /tmp root, so the same journey keyed apart).
  // /tmp/dsh-e2e (the homes' ancestor, E2E_HOME_ROOT) keeps its own family — exclude it here.
  [/(?:\/home\/runner\/work\/[\w.-]+\/[\w.-]+|\/(?:home|Users)\/[\w.-]+\/(?:Projects\/)?[\w.-]+|\/tmp(?!\/dsh-e2e)\/[\w-]+(?![\w.-]))/g, '<WORKSPACE>'],
]
/** substitution pass over ALREADY-textual content.
 *
 * FIRST STEP collapses backslash-escaped quotes at ANY nesting depth to plain
 * quotes: a title prompt carries JSON-in-text-in-JSON, so "seq":8 appears as
 * "seq":8, \"seq\":8, … depending on stringify depth. Collapsing before
 * substituting makes every depth converge to identical canonical text — on
 * both the incoming side AND legacy stored prefixes (which still hold their
 * escaped forms from the old rules). */
export function substituteAll(str: string): string {
  let t = str
  if (/^\{\s*"role"\s*:\s*"tool"/.test(t)) return '{"role":"tool"}'
  // canonical escape/whitespace equivalence class (measured S0 diff): legacy
  // stored strings round-tripped through JSON.parse carry REAL newlines/quotes,
  // incoming stringified text carries literal two-char escape sequences. Both
  // forms must collapse to identical canonical text or nothing ever matches.
  t = t.replace(/\\*"/g, '"') // escaped quotes at any depth -> plain
  t = t.replace(/\\[nrt]/g, ' ') // literal backslash-n/t/r -> space
  t = t.replace(/\s+/g, ' ') // real whitespace runs -> single space
  for (const [re, rep] of VOLATILE) t = t.replace(re, rep)
  // RE-CLOSE injection-only fragments eaten to end-of-string (measured
  // 2026-09-24, the local-green/CI-red gap): rules ending in a `$` lookahead
  // consume the JSON terminator too when the injected block runs to the
  // message end — which depends on whether the harness closed it with
  // </system-reminder> (machine/version dependent). The unterminated
  // fragment then fails the pure-noise test and survives as a phantom
  // array element. Restoring the closing quote+brace lets the existing
  // noise filter drop the message on EVERY machine; messages with genuine
  // text never match this token-only shape, so real content is untouchable.
  t = t.replace(/^(\{"role":"(?:user|system)","content":")((?:\s|<\/?system-reminder>|<(?:SKILL-CATALOG|AGENTS-BLIND|RUNTIME-BLIND|TIME-BLIND)>)*<(?:SKILL-CATALOG|AGENTS-BLIND|RUNTIME-BLIND|TIME-BLIND)>)$/, '$1$2"}')
  // PRESENCE-volatile injections (skill-catalog change notices, AGENTS
  // re-injects, runtime-context snapshots) may exist in one run's transcript
  // at a position and be entirely absent in another's — equalizing their
  // CONTENT is not enough, the arrays differ in length. Once masked, a
  // message consisting ONLY of such markers is dropped from matching (''),
  // and both array sides filter empties. Real conversation text can never
  // reduce to bare markers, so no genuine message is ever dropped.
  return /^\{"role":"(?:user|system)","content":"(?:\s|<\/?system-reminder>|<(?:SKILL-CATALOG|AGENTS-BLIND|RUNTIME-BLIND|TIME-BLIND)>)*"\}$/.test(t) ? '' : t
}
/** canonical form of a message OBJECT: one stringify + substitutions. */
/**
 * The reasoning fold, in ONE place so both sides of a match use the identical rule (#90).
 * `⟦REASONING⟧` replaces the prose of any `reasoning_content` string; the field survives, so a
 * reasoning-bearing turn is still distinguishable from one without. Applied to the INCOMING side via
 * `normalize` and to STORED prefixes at load — which are already-serialized strings, where re-running
 * `normalize` would double-stringify them (the S0 lesson in `loadTape`), so the fold is done textually
 * on the same token. Without the stored side folded, adding the blind would have made every
 * reasoning-bearing turn UNMATCHABLE rather than fixing anything.
 */
/**
 * Drop prefix elements that fold to nothing, so both sides of a replay match mean the same list (#132).
 *
 * The incoming request is normalized per message and empty results are filtered out (`findReplay`); stored prefixes
 * were only re-substituted, so a turn whose text, reasoning and ids all fold away stayed as an empty element — a
 * hole that offset every later index. `heavy`'s `commonPrefix=2 divergeAt=msg2` on all machines was that hole, not
 * model behavior: a fold change moved the miss, which is the tell. Symmetry at load, not tolerance at match time.
 */
export function normalizeStoredPrefix(prefix: unknown[]): string[] {
  return prefix
    .map((p) => (typeof p === 'string' ? substituteAll(foldReasoning(p)) : normalize(p)))
    .filter((p) => p !== '')
}

export const REASONING_TOKEN = '⟦REASONING⟧'
const REASONING_RE = /"reasoning_content"\s*:\s*"(?:[^"\\]|\\.)*"/g
export function foldReasoning(text: string): string {
  return text.replace(REASONING_RE, `"reasoning_content":"${REASONING_TOKEN}"`)
}

export function normalize(v: unknown): string {
  // TOOL RESULTS ARE HARNESS-GENERATED, never model output: their bytes
  // depend on the workspace state at replay time (measured: a src/ edit
  // between record and replay missed the recorded read result). They carry
  // zero signal for matching — model side, the scripted tool CALLS and
  // their args come from the tape; live tool behavior is asserted via the
  // durable plane (spec effects), not via tape equality. This rule is FINAL:
  // any further normalizer change invalidates existing tapes by definition.
  if (typeof v === 'object' && v !== null && (v as { role?: unknown }).role === 'tool') return '{"role":"tool"}'
  // REASONING-BLIND (#90, measured 2026-10-24). A replay missed its VERY FIRST turn with
  // `divergeAt=msg2` where both sides were `{"role":"assistant","content":null,
  // "reasoning_content":"…"}` and only the reasoning prose differed ("The user asks: which file
  // defines…" vs "Also check primaryMatch and merge decision…"). Reasoning text is model-internal
  // volatility: it is not what the user was answered, not what this plugin claims, and the harness
  // re-enters whatever bytes it was served — so equality on it is a lottery. Treating it as
  // conversation identity meant no answer was served, no assistant row rendered, and the fork door
  // never appeared: the 25-minute hang, caused by prose nobody controls. Same class as
  // HOSTPORT/SESSIONID/WORKSPACE-BLIND, and applied to BOTH sides (stored prefixes re-normalize at
  // load), so tapes recorded before this change keep matching. The FIELD is folded, not deleted: a
  // reasoning-bearing turn stays distinguishable from one without, and visible `content` must still
  // match exactly.
  return substituteAll(foldReasoning(JSON.stringify(v)))
}

const messagesOf = (body: Record<string, unknown>): unknown[] => Array.isArray(body.messages) ? body.messages : []

export interface TapeEntry { key: string; prefix: unknown[]; status: number; contentType: string; bytes: string /* base64 */; model: string; recordedAt: string;
  /** stamped at load (line ~292) and what the HIT journal prints as `served=`; the interface had never
   *  admitted it, so `hit.file` was a type error the unchecked plane had been living with. */
  file?: string }

export interface ProxyOpts {
  mode: 'record' | 'replay'
  tapeDir: string
  /** The boot's throwaway home; when present the proxy checks declared-vs-registered tools once. */
  homeDir?: string
  /**
   * #78: the context window the rig ENFORCES. A hosted upstream accepts a 33K prompt happily, so
   * a context-pressure journey distilled against it never produces the `context-overflow` trigger
   * the pinned 32K regime exists to exercise — it measures a boot where nothing is wrong. The
   * local stress server refuses; this makes the refusal a property of the rig, identical on
   * rented hardware. 0/unset means no enforcement: replay and deliberately-unwindowed runs are
   * untouched.
   */
  windowTokens?: number
  /** journal override; default is next to the tapes */
  journalPath?: string
  upstream?: string // e.g. http://localhost:8080 — required in record mode
  /** #54: the credential the PROXY presents upstream, replacing whatever the
   * harness sent. The e2e profile must never hold a real key — it is a fixture —
   * and the local vLLM rig does not check one at all, so leaving this unset keeps
   * the passthrough behavior the GPU box has always had. */
  upstreamKey?: string
  /** #54: rewrite the REQUESTED model name on the way out, so the fixture can keep
   * the id its profile pins (`qwen3.8-flash-next`, the 32K stress regime) while a
   * hosted upstream is addressed by the id it actually serves. The tape stores the
   * profile's name — never the remote's — because a tape is a fixture of THIS rig,
   * not of whatever service distilled it. */
  upstreamModel?: string
  /** #54: how long the proxy waits for upstream RESPONSE HEADERS before it calls the
   * request dead. The profile pins `timeoutMs: 3600000` (an hour) on the harness side,
   * so with nothing on the proxy a stalled distill is indistinguishable from a slow one
   * — measured: a `suite` leg produced no tape entry for 20 minutes and no log line
   * anywhere could say which of the two it was. 10 minutes is generous for a real
   * prefill at the stress regime and short enough to end a run with an answer. */
  upstreamTimeoutMs?: number
  /** #54: journal path for in-flight upstream activity. Defaults next to the tapes. */
  activityLog?: string
  /** #54: how often a request that has NOT sent its first byte re-logs itself. */
  stallWarnMs?: number
  /** replay + liveFallback: a miss goes to the real model AND lands on the
   * tape (journal the gap, self-heal); strict replay keeps misses LOUD so
   * suites fail fast when a scenario legitimately changed. */
  liveFallback?: boolean
}

function loadTape(tapeDir: string): TapeEntry[] {
  const out: TapeEntry[] = []
  for (const f of fs.readdirSync(tapeDir).filter((f) => f.endsWith('.json')).sort()) {
    try {
      const e = JSON.parse(fs.readFileSync(path.join(tapeDir, f), 'utf8')) as TapeEntry
      // tapes recorded under older normalizer rules carry residue ('Sep 19'
      // literals); applying the SUBSTITUTION pass to stored strings keeps both
      // sides of the match on current rules without a re-record. (The earlier
      // attempt here re-RAN normalize(), which double-stringified stored
      // strings and broke every legacy match — the S0 root cause.)
      e.prefix = normalizeStoredPrefix(e.prefix).filter((x) => x !== '')
      ;(e as Record<string, unknown>).file = f
      out.push(e)
    } catch { /* skip torn */ }
  }
  return out
}

/**
 * Recorded request must match the incoming one ENTIRELY after normalization —
 * plain prefix matching collided ACROSS scenarios (all specs share a
 * normalized system+reminder header; replayed one spec's answer into
 * another's first call, ending its turn with zero assistant messages —
 * measured). The conversation's append-only nature means the right exchange
 * is present at full length; requiring equality also on the LAST message
 * pins that. A legit re-run whose volatile content normalized identically
 * still matches.
 */
/**
 * Say WHAT DIVERGED, not only that something missed (#56).
 *
 * A bare MISS line told me `messages=5` and the last message's text — which could not answer the
 * only question that matters when replay breaks: *which recorded turn* does this continue, and at
 * which message do the bytes stop agreeing? The answer is what separates "the host asked a shorter
 * conversation because an injection went missing" from "the tape is from a different journey
 * entirely". Exported so a row can pin it, because an instrument that only runs inside a failing
 * leg is an instrument nobody trusts.
 */
export function describeMiss(tape: TapeEntry[], incoming: unknown[], label = '?'): string {
  const inc = incoming.map((x) => substituteAll(typeof x === 'string' ? x : JSON.stringify(x) ?? '')).filter((x) => x !== '')
  // #319: an EMPTY tape (a journey authored but not yet recorded) used to fall through with
  // best.common = -1, and the report's own inc[-1].slice crashed the proxy — a project-level
  // death a test.fail() annotation cannot absorb. A new journey must fail its tests LOUDLY,
  // not kill the rig.
  if (tape.length === 0) {
    const preview = inc.slice(0, 3).map((x) => x.slice(0, 80)).join(' | ')
    return `tape ${label}: EMPTY (journey not recorded yet) — first requests: ${preview}`.slice(0, 600)
  }
  // `file` is filled by the tape loader; a caller without it (a test, a partially built tape)
  // still gets a usable index rather than a mysterious `?`
  let best = { entry: '?', common: -1, idx: -1 }
  const scored: Array<{ entry: string, common: number }> = []
  for (let ti = 0; ti < tape.length; ti += 1) {
    const e = tape[ti]
    const stored = (e.prefix ?? []).map((x) => substituteAll(typeof x === 'string' ? x : JSON.stringify(x) ?? '')).filter((x) => x !== '')
    let n = 0
    while (n < stored.length && n < inc.length && stored[n] === inc[n]) n += 1
    const name = e.file ?? `entry#${String(ti)}`
    scored.push({ entry: name, common: n })
    if (n > best.common) best = { entry: name, common: n, idx: ti }
  }
  // Ties were a lie: with msg0 matching every entry and msg1 matching none, the first entry won by
  // accident and reported the QUESTION-bearing entry as "closest" — pointing a reader at the wrong
  // turn. Report every entry that ties at the maximum, so "the notice matches no recorded notice"
  // is visible as such.
  const tied = scored.filter((x) => x.common === best.common).map((x) => x.entry)
  const at = best.common
  const wantIdx = at < inc.length ? String(at) : 'end'
  const got = at < inc.length ? (inc[at] ?? '').slice(0, 110) : ''
  const exp = (() => {
    const e = best.idx >= 0 ? tape[best.idx] : tape.find((t) => t.file === best.entry)
    if (e === undefined || at >= (e.prefix ?? []).length) return ''
    const s = (e.prefix ?? [])[at]
    return substituteAll(typeof s === 'string' ? s : JSON.stringify(s) ?? '').slice(0, 110)
  })()
  if (process.env.E2E_MISS_DUMP !== undefined && best.idx >= 0) {
    // Opt-in, and it changes nothing about matching: the 400-char previews can show THAT two long
    // notices differ without showing WHERE, and "where" is the whole diagnosis (#85). Both full
    // normalized arrays go to the file named by the env var, once per divergence.
    try {
      const bestEntry = tape[best.idx]
      const stored = (bestEntry.prefix ?? []).map((x) => substituteAll(typeof x === 'string' ? x : JSON.stringify(x) ?? '')).filter((x) => x !== '')
      fs.appendFileSync(process.env.E2E_MISS_DUMP,
        `=== MISS tape=${label} closest=${best.entry} commonPrefix=${String(best.common)}\n`
        + `--- INCOMING (${String(inc.length)}) ---\n${inc.join('\n<<<msg>>>\n')}\n`
        + `--- STORED (${String(stored.length)}) ---\n${stored.join('\n<<<msg>>>\n')}\n\n`)
    } catch (error) {
      // A diagnostic must never break a request — but swallowing the error outright is how this
      // block silently produced NO dump for a whole run while the journal kept saying MISS
      // (it referenced a variable that is not in scope here, and tsconfig.json never checks
      // tests/e2e, so nothing compile-time caught it either). Say so on stderr instead.
      console.error(`e2e: MISS dump failed (matching is unaffected): ${String(error)}`)
    }
  }
  return `closest=${best.entry}${tied.length > 1 ? ` tied=[${tied.join(',')}]` : ''} commonPrefix=${String(best.common)} divergeAt=msg${wantIdx}`
    + ` got=${JSON.stringify(got)} expected=${JSON.stringify(exp)}`
}

export function findReplay(tape: TapeEntry[], incoming: unknown[]): TapeEntry | null {
  const inc = incoming.map(normalizeSingle).filter((x) => x !== '')
  let best: TapeEntry | null = null
  for (const e of tape) {
    const p = e.prefix
    if (p.length !== inc.length) continue
    let ok = true
    for (let i = 0; i < p.length; i++) if (p[i] !== inc[i]) { ok = false; break }
    // ties resolve to the NEWEST recording: re-record appends, and the
    // freshest capture of a conversation is the truthful one
    if (ok && (best === null || e.recordedAt > best.recordedAt)) best = e
  }
  if (best === null && process.env.E2E_TAPE_DIFF) {
    // The payload is a function so a row can pin it, and so the shape that fooled us twice is
    // now asserted rather than re-derived under pressure (see `tapeDiffPayload`).
    const dir = process.env.E2E_TAPE_DIFF
    fs.mkdirSync(dir, { recursive: true })
    const n = fs.readdirSync(dir).length
    fs.writeFileSync(path.join(dir, `${String(n).padStart(3, '0')}.json`),
      JSON.stringify(tapeDiffPayload(inc, tape), null, 1).slice(0, 4_000_000))
  }
  return best
}
/**
 * What a tape MISS writes to `E2E_TAPE_DIFF`, as a pure function so it can be tested (#132, #141).
 *
 * Two mistakes this closes, both of which cost CI cycles:
 *  - a flat `slice(0, 3)` of same-length prefixes surfaced unrelated scenarios that merely shared a normalized
 *    length, hiding the one candidate that diverged by a byte (measured 2026-09-24);
 *  - filtering to SAME LENGTH ONLY meant that when the run produced a different REQUEST COUNT — exactly how
 *    `heavy` failed on run 40763699443 (`messages=16`, `storedCandidates: []`) — the artifact held an incoming
 *    history with nothing to compare it to, and every conclusion after that was reasoning about a diff that could
 *    not show the byte.
 *
 * So: same-length candidates, best-sharing first, still the primary; when there are none, the near-length ones
 * (±2) are offered too, plus a census of every recorded prefix length, so a count mismatch is READABLE — you can
 * see the corpus recorded 12/13/20 and the run asked with 14, which is a different investigation than "no match".
 */
export function tapeDiffPayload(incoming: string[], tape: TapeEntry[]): {
  incoming: string[]
  storedCandidates: unknown[][]
  nearLengthCandidates: unknown[][]
  prefixLengthCensus: number[]
} {
  const shared = (prefix: unknown[]): number => {
    let i = 0
    while (i < prefix.length && i < incoming.length && String(prefix[i]) === String(incoming[i])) i++
    return i
  }
  const sameLen = tape
    .filter((e) => e.prefix.length === incoming.length)
    .sort((a, b) => shared(b.prefix) - shared(a.prefix))
    .slice(0, 3)
    .map((e) => e.prefix)
  const near = sameLen.length > 0 ? [] : tape
    .map((e) => ({ prefix: e.prefix, delta: Math.abs(e.prefix.length - incoming.length), sharing: shared(e.prefix) }))
    .filter((x) => x.delta <= 2)
    .sort((a, b) => a.delta - b.delta || b.sharing - a.sharing)
    .slice(0, 3)
    .map((x) => x.prefix)
  return {
    incoming,
    storedCandidates: sameLen,
    nearLengthCandidates: near,
    prefixLengthCensus: tape.map((e) => e.prefix.length).sort((a, b) => a - b),
  }
}

export function normalizeSingle(m: unknown): string {
  // SHAPE fold (#319, measured on the acceptance runner): the registry-built host serializes
  // body.messages as PRE-ENCODED STRINGS while a linked dev build sends objects — the same
  // conversation arriving in two shapes. Unwrap (capped at two layers so no pathological
  // recursion) before the content folds; lengths never change, so every existing tape keeps
  // matching under its own load-time re-normalization.
  let v = m
  for (let i = 0; i < 2 && typeof v === 'string'; i += 1) {
    const t = v.trim()
    if (!(t.startsWith('{') || t.startsWith('[') || t.startsWith('"'))) break
    try { const p = JSON.parse(t); if (p === null || typeof p !== 'string') { v = p; break } v = p } catch { break }
  }
  return JSON.stringify(v) === '' ? '' : normalize(v)
}

/**
 * A single upstream attempt, buffered, with bounded throttle-retry (#54).
 *
 * Why buffered rather than streamed: a 429 must be RETRYABLE, and the only safe moment to
 * decide that is before any byte reaches the client or the tape — once an SSE body has been
 * half-forwarded, retrying either duplicates output downstream or writes a throttle into the
 * corpus as if it were an answer. Record mode is a distill, not a chat: the client is the
 * harness, its own client timeout is an hour, and replay never takes this path at all (it is
 * served from the tape). So buffering costs nothing measurable and buys quota survival.
 *
 * Every watchdog is cleared on every exit path and unref'd: an armed timer is a process that
 * will not exit, which is how a green test file hung for ten minutes while its rows had
 * already finished (measured, same evening).
 */
interface PumpOpts {
  transport: typeof http | typeof https
  upstreamUrl: URL
  method: string
  headers: Record<string, unknown>
  body: Buffer
  tapeDir: string
  journal: (line: string) => void
  res: import('node:http').ServerResponse
  keyOf: () => string
  prefixOf: () => string[]
  modelOf: () => string
  timeoutMs: number
  stallMs: number
  retryMax: number
  retryMs: number
  startedAt: number
  onInflight: (delta: number) => void
  onBytes: (n: number) => void
}

interface PumpOutcome { status: number; contentType: string; chunks: Buffer[] }

const sleep = (ms: number): Promise<void> => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.() })

async function attemptOnce(o: PumpOpts, attempt: number): Promise<PumpOutcome> {
  return await new Promise<PumpOutcome>((resolve) => {
    let settled = false
    const finish = (v: PumpOutcome): void => {
      if (settled) return
      settled = true
      clearInterval(stall)
      clearTimeout(dead)
      resolve(v)
    }
    const chunks: Buffer[] = []
    let firstLogged = false
    const up = o.transport.request(o.upstreamUrl, { method: o.method, headers: { ...o.headers } }, (resUp) => {
      const status = resUp.statusCode ?? 200
      const contentType = String(resUp.headers['content-type'] ?? 'text/event-stream')
      resUp.on('data', (c) => {
        const b = c as Buffer
        chunks.push(b)
        o.onBytes(b.length)
        if (!firstLogged) {
          firstLogged = true
          clearInterval(stall)
          o.journal(`FIRSTBYTE status=${String(status)} elapsed=${String(Date.now() - o.startedAt)}ms attempt=${String(attempt)}`)
        }
      })
      resUp.on('end', () => finish({ status, contentType, chunks }))
      resUp.on('error', () => finish({ status: 0, contentType: 'text/event-stream', chunks }))
    })
    const stall = setInterval(() => {
      o.journal(`STALLED attempt=${String(attempt)} elapsed=${String(Date.now() - o.startedAt)}ms bytes=${String(chunks.length)}`)
    }, o.stallMs)
    const dead = setTimeout(() => {
      o.journal(`DEAD attempt=${String(attempt)} elapsed=${String(Date.now() - o.startedAt)}ms no-response-headers — destroying (E2E_UPSTREAM_TIMEOUT_MS=${String(o.timeoutMs)})`)
      try { up.destroy() } catch { /* already gone */ }
      finish({ status: 504, contentType: 'application/json', chunks: [Buffer.from(JSON.stringify({ error: { message: `tape proxy upstream: no response after ${String(o.timeoutMs)}ms (${o.upstreamUrl.pathname})`, type: 'upstream_timeout' } })) ] })
    }, o.timeoutMs)
    up.on('error', (e) => {
      // a transport failure is a RETRY candidate too; the old code answered 502 on the first sneeze
      o.journal(`XERROR attempt=${String(attempt)} elapsed=${String(Date.now() - o.startedAt)}ms :: ${String(e).slice(0, 160)}`)
      finish({ status: 0, contentType: 'application/json', chunks: [Buffer.from(JSON.stringify({ error: { message: `tape proxy upstream: ${String(e)}`, type: 'upstream_error' } })) ] })
    })
    stall.unref?.()
    dead.unref?.()
    up.write(o.body)
    up.end()
  })
}

async function pumpUpstream(o: PumpOpts): Promise<void> {
  let attempt = 0
  for (;;) {
    attempt += 1
    o.onInflight(1)
    const out = await attemptOnce(o, attempt)
    const throttled = out.status === 429 || out.status === 0 || out.status >= 500
    if (throttled && attempt <= o.retryMax) {
      o.journal(`RETRY attempt=${String(attempt)} status=${String(out.status)} waiting=${String(o.retryMs)}ms (E2E_UPSTREAM_RETRY_MAX=${String(o.retryMax)})`)
      o.onInflight(-1)
      await sleep(o.retryMs)
      continue
    }
    if (out.status === 429 || out.status >= 500) {
      o.journal(`LIMITED status=${String(out.status)} elapsed=${String(Date.now() - o.startedAt)}ms attempts=${String(attempt)} — distill throttled by the upstream; the answer is NOT recorded. Re-run later, or against the local stress server (:8080), which is what the pinned regime is for`)
    }
    try { o.res.writeHead(out.status, { 'content-type': out.contentType }) } catch { /* client gone */ }
    for (const b of out.chunks) { try { o.res.write(b) } catch { /* client gone mid-write */ } }
    try { o.res.end() } catch { /* client gone */ }
    o.journal(`DONE elapsed=${String(Date.now() - o.startedAt)}ms status=${String(out.status)} attempts=${String(attempt)} bytes=${String(out.chunks.reduce((n, b) => n + b.length, 0))}`)
    o.onInflight(-1)
    if (out.status >= 300) return // a failed answer is not a fixture
    const entry: TapeEntry = {
      key: o.keyOf(),
      prefix: o.prefixOf(),
      status: out.status,
      contentType: out.contentType,
      bytes: Buffer.concat(out.chunks).toString('base64'),
      model: o.modelOf(),
      recordedAt: new Date().toISOString(),
    }
    const n = fs.readdirSync(o.tapeDir).filter((f) => /^\d+\.json$/.test(f)).length
    fs.writeFileSync(path.join(o.tapeDir, `${String(n).padStart(4, '0')}.json`), JSON.stringify(entry))
    return
  }
}


/**
 * A declared tool row that produced no registered tool is a FAULT, not a pass — and it must be said out loud.
 *
 * Measured on 2026-10-27: the runner boots a host whose installed bytes are provably identical to this machine's
 * (79/79 declared deps present, 289 packages, `allIntegrityMatch=true`), with the SAME 44-id profile including
 * 21 `tool-*` rows — and registers only our seven plugin tools, while this host registers 34. The boot's own log
 * says nothing (CI's server log is 292 bytes), so every mismatch that follows arrives disguised as a corrupt
 * tape. AGENTS.md: a detected failure is a delivered failure. This is the delivery.
 *
 * The map is deliberately narrow — one representative tool per declared row family, the tools every leg needs —
 * rather than an attempt to mirror the host's whole surface, which would drift the moment the host renames one.
 */
export const MOUNT_REQUIREMENTS: Record<string, string> = {
  'tool-bash': 'bash',
  'tool-fs': 'read',
  'tool-goal': 'create_goal',
  'tool-jobs': 'job_list',
  'tool-todo': 'todo_write',
  'tool-web': 'web_fetch',
}

/** Module scope on purpose: inside the request handler `path` is a LOCAL string (`const path = req.url!`), so a
`path.join` written there silently becomes string concatenation and fails to compile — which is exactly what my
first version of the mount check did (TS2448/TS2339). */
export function rigProfilePatchPath(homeDir: string): string { return path.join(homeDir, 'profiles', 'web', 'cordis.patch.yml') }

// The minimum surface every e2e journey actually uses — `read`/`bash`/`edit`/`write` appear in the prompts of
// the legs, so a session without them cannot reproduce any recorded conversation. Expressed as a fixed core
// rather than derived from the profile because I measured that the profile's `tool-*` rows are NOT a reliable
// signal at request time: the host rewrites the patch mid-run, so the file can read 43 ids when the first
// request is already in flight and carry the rows only later.
export const RIG_CORE_TOOLS = ['bash', 'read', 'edit', 'write'] as const

export function mountFault(declaredIds: string[], registeredNames: string[]): string | null {
  const missingCore = RIG_CORE_TOOLS.filter((t) => !registeredNames.includes(t))
  if (missingCore.length > 0) {
    return `MOUNT FAULT: the session registered none of the core tools every journey needs — missing: `
      + `${missingCore.join(', ')} (declared=${String(declaredIds.length)} registered=${String(registeredNames.length)} `
      + `registered=${registeredNames.slice(0, 8).join('|')}) — this boot cannot produce a tape any other machine `
      + `will replay, so it is refused rather than recorded`
  }
  const missing = Object.entries(MOUNT_REQUIREMENTS)
    .filter(([row, tool]) => declaredIds.includes(row) && !registeredNames.includes(tool))
    .map(([, tool]) => tool)
  if (missing.length === 0) return null
  return `MOUNT FAULT: the profile declares tool rows the host never registered — missing: `
    + `${missing.join(', ')} (declared=${String(declaredIds.length)} registered=${String(registeredNames.length)})`
    + ` — this boot cannot produce a tape any other machine will replay, so it is refused rather than recorded`
}

export async function startModelProxy(opts: ProxyOpts): Promise<ProxyHandle> {
  // Which project's tape this is — a miss must name itself (see the journal line).
  const tapeName = path.basename(opts.tapeDir)
  fs.mkdirSync(opts.tapeDir, { recursive: true })
  const missLog = opts.journalPath ?? path.join(opts.tapeDir, '..', 'e2e-tape-misses.log')
  // #54: the DISTELLER's visibility. A tape miss is loud by design; a request that
  // simply never comes back was silent for as long as the harness's own hour timeout.
  // Every upstream attempt now logs start / stalled / first-byte / done / dead, with
  // elapsed and byte counts, so "is it progressing" is a lookup, not an inference.
  // beside the MISS journal, not inside the tape directory: tests/fixtures/model-tape
  // is the corpus, and a runtime log dropped in it is an untracked file that outlives
  // the run and gets committed by the next broad `git add`.
  const activityLog = opts.activityLog ?? process.env.E2E_UPSTREAM_LOG
    ?? path.join(path.dirname(missLog), 'e2e-upstream.log')
  const upstreamTimeoutMs = opts.upstreamTimeoutMs ?? Number(process.env.E2E_UPSTREAM_TIMEOUT_MS ?? 600_000)
  const stallWarnMs = opts.stallWarnMs ?? Number(process.env.E2E_UPSTREAM_STALL_MS ?? 60_000)
  let inFlight = 0
  // E2E_DUMP_HEADER=1 writes the first system header this boot composes, once, to var/e2e-header-<tape>.log.
  // Motivation is measurement hygiene, not logging: three rounds of reasoning about a 7,276-char header here
  // against 2,783 on a runner could not be settled by inference, and the miss journal truncates `got=` to 110
  // chars. The artifact CI already uploads can carry the whole text, so the diff is byte-exact and offline.
  // No secrets: this is the composed prompt, and the bearer header never reaches this path.
  let headerDumped = false
  // Up to THREE requests, not just the first: if the runner's tools grow between requests, the 34-vs-7 gap is a
  // mount-TIMING race (the preset finishing after turn one) and not a capability difference — and that distinction
  // decides whether the fix is a boot-readiness gate or a profile change. One dump cannot tell those apart.
  let dumpQuota = 3
  let mountChecked = false
  const dumpHeader = (messages: string[], tools?: unknown): void => {
    if (headerDumped || dumpQuota <= 0 || process.env.E2E_DUMP_HEADER !== '1') return
    dumpQuota -= 1
    const sys = messages.find((m) => m.includes(String.fromCharCode(34) + "role" + String.fromCharCode(34) + ":" + String.fromCharCode(34) + "system" + String.fromCharCode(34)))
    if (sys === undefined) return
    headerDumped = dumpQuota <= 0
    try {
      // Derived, not hardcoded: model-proxy has no ROOT of its own, and re-typing the repo path is how the
      // #89 class of drift is born. The tape dir is `<repo>/tests/fixtures/model-tape/<name>`.
      const repoRoot = path.resolve(opts.tapeDir, '..', '..', '..', '..')
      // Tools ride along, because every sentence a runner was missing was tool guidance: the header is a strict
      // subset of ours (2,847 chars / 26 sentences against 7,276 / 64, zero CI-only sentences), which means the
      // runner EXPOSES FEWER TOOLS rather than composing different prose. Names only, never descriptions.
      const names = Array.isArray(tools)
        // OpenAI-wire shape: `{ type:'function', function:{ name } }`. Reading only `t.name` printed seven
        // question marks on CI — a probe whose output is unknowable is worse than no probe (AGENTS.md: measure
        // the payload SHAPE, not its presence).
        ? (tools as Array<Record<string, unknown>>).map((t) => {
            const fn = t?.function as Record<string, unknown> | undefined
            return String(fn?.name ?? t?.name ?? '?')
          }).sort().join(',')
        : 'none-reported'
      fs.appendFileSync(path.join(repoRoot, 'var', `e2e-header-${tapeName}.log`), `chars=${String(sys.length)}\ntools=${String(Array.isArray(tools) ? tools.length : 0)}\nnames=${names}\n${sys}\n`)
    } catch { /* diagnostics never break a leg */ }
  }

  const journal = (line: string): void => {
    try { fs.appendFileSync(activityLog, `${new Date().toISOString()} tape=${tapeName} ${line}\n`) } catch { /* visibility never breaks the run */ }
  }
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c as Buffer))
    req.on('end', () => {
      void (async () => {
        // #54: `let`, not `const` — the upstream model rewrite below rebinds it, and a
        // TypeError thrown inside a try/catch that swallows everything is how a
        // translation silently does nothing while the client still sees a 200.
        let raw = Buffer.concat(chunks)
        let body: Record<string, unknown> = {}
        try { body = JSON.parse(raw.toString('utf8')) as Record<string, unknown> } catch { /* non-json passthrough below */ }
        const inc = messagesOf(body)
        // DUMP AT THE REQUEST-RECEIVED POINT, not inside the forwarding branch: replay answers from the tape and
        // never reaches the upstream path, and my first version therefore produced a header file locally (record)
        // and NOTHING on CI (replay) — a probe that only fires in the mode I already understand is not a probe.
        // Serialize the way the matcher does: `messagesOf()` yields parsed objects, and String(object) would
        // silently never match.
        dumpHeader(inc.map((m) => (typeof m === "string" ? m : JSON.stringify(m) ?? "")), (body as Record<string, unknown>).tools)
        // Once per boot: does every tool the profile DECLARES actually appear in the registered list? The
        // runner's silent 7-against-44 is the case this exists for; without it the gap surfaces only as a
        // corpus that no other machine can replay.
        if (opts.homeDir !== undefined && !mountChecked) {
          mountChecked = true
          try {
            const patchText = fs.readFileSync(rigProfilePatchPath(opts.homeDir), 'utf8')
            const declared: string[] = [...patchText.matchAll(/^\s*-?\s*id:\s*(\S+)\s*$/gm)].map((x) => x[1] ?? '')
            const rawTools = (body as Record<string, unknown>).tools
            const names = Array.isArray(rawTools)
              ? (rawTools as Array<Record<string, unknown>>).map((t) => {
                  const fnm = t?.function as Record<string, unknown> | undefined
                  return String(fnm?.name ?? t?.name ?? '')
                })
              : []
            const fault = mountFault(declared, names)
            if (fault !== null) {
              // Delivery is the point, and `journal()` alone was not enough: it writes the ACTIVITY log
              // (`var/e2e-upstream.log`), while the rig-fault guard aborts on the misses journal and the CI
              // annotation reads stdout. My first version therefore printed a fault on CI that nothing watched
              // and nothing showed — a detected failure delivered to a file no one reads is the same bug as not
              // detecting it (AGENTS.md). So: activity log, the watched journal, and stderr.
              journal(fault)
              try {
                if (opts.journalPath !== undefined) fs.appendFileSync(opts.journalPath, `${new Date().toISOString()} tape=${tapeName} ${fault}\n`)
              } catch { /* delivery is best effort, never a second failure */ }
              console.error(fault)
            }
          } catch { /* an unreadable profile is not this check's business; the boot itself reports that */ }
        }
        // #78: enforced in BOTH modes, before anything else. The regime is part of what the tape
        // records — a distill that saw a refusal and retried after relief must see the same refusal
        // on replay, or the request sequence diverges and the chain fails for a reason that looks
        // like prompt drift. Refusals are never recorded and never consume an entry.
        const win = opts.windowTokens ?? Number(process.env.E2E_WINDOW_TOKENS ?? 0)
        const refusal = windowRefusal(body, win)
        if (refusal !== null) {
          journal(`OVERFLOW refused mode=${opts.mode} est=${String(estimateRequestTokens(body))} tokens window=${String(win)} — rig-enforced (E2E_WINDOW_TOKENS); nothing recorded, no tape entry consumed`)
          try { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify(refusal)) } catch { /* client gone */ }
          return
        }
        if (opts.mode === 'replay') {
          // The journal must show replay's requests too. When enforcement was hoisted above this
          // branch, `START` stayed down in the record/live path and replay went unobservable —
          // which is how a divergence hunt ended up reasoning from silence. One line per request,
          // same fields, mode named.
          journal(`REQUEST mode=replay path=${(req.url ?? '/').split('?')[0]} msgs=${String(inc.length)} reqBytes=${String(raw.length)}`)
          const tape = loadTape(opts.tapeDir)
          const hit = findReplay(tape, inc)
          if (hit !== null) {
            if (process.env.E2E_TAPE_HITS) {
              // instrumentation: normalized shape + which entry file served the request
              const norm = inc.map(normalizeSingle).filter((x) => x !== '')
              fs.appendFileSync(process.env.E2E_TAPE_HITS,
                `${new Date().toISOString()} HIT raw=${inc.length} norm=${norm.length} served=${hit.file ?? '?'} lastNorm=${String(norm[norm.length - 1] ?? '').slice(0, 110)}\n`)
            }
            res.writeHead(hit.status, { 'content-type': hit.contentType })
            res.end(Buffer.from(hit.bytes, 'base64'))
            return
          }
          // The old line said "project-tape" for every project, which made a red
          // chain undiagnosable: two boots append to one journal, so a miss from
          // `heavy` looked like the failure of whichever project died last. Name
          // the tape AND how many entries it loaded — "entries=0" is a different
          // bug (missing/untracked tape) than a prefix mismatch.
          fs.appendFileSync(missLog, `${new Date().toISOString()} MISS tape=${tapeName} entries=${String(tape.length)} messages=${String(inc.length)} ${describeMiss(tape, inc, tapeName)}\n`)
          // A miss is fatal (503) — UNLESS liveFallback is on, where it falls
          // through to the record path: the real model answers the drifted
          // request AND it lands on the tape, so the next clean replay
          // self-heals this exact prefix without a full re-record. Hits keep
          // coming from the tape; only the drifted remainder pays the GPU.
          if (opts.liveFallback !== true) {
            res.writeHead(503, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: `e2e model tape miss: no recorded exchange prefixes the ${inc.length}-message request (see ${missLog}) — re-record this scenario with E2E_MODEL=record` }, type: 'tape_miss' }))
            return
          }
        }
        // ---- record: stream through, capture bytes, append tape
        // Join, do not concatenate. The base for an OpenAI-compatible provider conventionally INCLUDES its
        // `/v1` (the Alibaba token-plan route is `…/compatible-mode/v1`) while the request path the harness
        // sends also starts with `/v1/`, so naive `base + req.url` produced
        // `/compatible-mode/v1/v1/chat/completions` → 404 → no assistant message → "Fork with chapters element
        // not found" across every leg. The doubled prefix, not the model or the key, was the blocker.
        const base = (opts.upstream ?? 'http://localhost:8080').replace(/\/+$/, '')
        const path = req.url!
        const upstreamUrl = new URL(base.match(/\/v1$/) && path.startsWith('/v1/') ? base + path.slice(3) : base + path)
        const transport = upstreamUrl.protocol === 'https:' ? https : http
        const fwd: Record<string, unknown> = { ...req.headers, host: upstreamUrl.host }
        if (opts.upstreamKey !== undefined && opts.upstreamKey !== '') {
          // ONE credential leaves this process toward the upstream, and it is not the
          // profile's — the harness keeps talking to a keyless local fixture
          fwd.authorization = `Bearer ${opts.upstreamKey}`
        }
        if (opts.upstreamModel !== undefined && opts.upstreamModel !== '') {
          try {
            const parsed = JSON.parse(raw.toString('utf8')) as { model?: unknown }
            if (typeof parsed.model === 'string' && parsed.model !== opts.upstreamModel) {
              parsed.model = opts.upstreamModel
              raw = Buffer.from(JSON.stringify(parsed), 'utf8')
              // and say how long it is: a stale content-length makes the upstream
              // read the OLD body (measured — the rewrite silently did nothing while
              // the client still saw a 200)
              fwd['content-length'] = String(raw.length)
            }
          } catch { /* not a JSON body (models/info) — pass it through untouched */ }
        }
        const startedAt = Date.now()
        inFlight += 1
        let sawBytes = 0
        let firstByteMs = -1
        journal(`START path=${upstreamUrl.pathname} msgs=${inc.length} reqBytes=${raw.length} inflight=${inFlight} timeoutMs=${upstreamTimeoutMs}`)
        // watchdogs live in pumpUpstream now, PER ATTEMPT — arming them here too would
        // double-answer the client and keep the process alive after the run (#54).
        // Buffered pump with bounded throttle-retry (#54). The only behavioral difference
        // from the inline relay it replaces: a RECORD answer is forwarded when it completes
        // instead of chunk-by-chunk, which is what makes a 429 retryable without half-writing
        // an SSE body or recording a throttle as an answer. Replay never takes this path.
        const retryMax = opts.upstreamRetryMax ?? Number(process.env.E2E_UPSTREAM_RETRY_MAX ?? 3)
        const retryMs = opts.upstreamRetryMs ?? Number(process.env.E2E_UPSTREAM_RETRY_MS ?? 20_000)
        await pumpUpstream({
          transport, upstreamUrl, method: req.method ?? 'POST', headers: fwd, body: raw,
          tapeDir: opts.tapeDir, journal, res,
          keyOf: () => createHash('sha256').update(normalize(body)).digest('hex').slice(0, 16),
          prefixOf: () => { const x = inc.map(normalizeSingle); if (process.env.E2E_PREFIX_TRACE === '1') console.log(`[prefix-trace] raw=${String(x.length)} empties=${String(x.filter((e) => e === '').length)} roles=${JSON.stringify(x.map((e) => { try { return JSON.parse(e).role } catch { return e === '' ? 'EMPTY' : '?' } }))}`); return x },
          modelOf: () => String(body.model ?? ''),
          timeoutMs: upstreamTimeoutMs, stallMs: stallWarnMs,
          retryMax, retryMs, startedAt,
          onInflight: (delta) => { inFlight += delta },
          onBytes: (n) => { sawBytes += n },
        })
      })()
    })
  })
  // Port-parameterized (measured 2026-09-22): a killed run left the proxy
  // listening on the hard-coded 41799 and EVERY later boot died on EADDRINUSE.
  // Derive from the e2e boot port (E2E_PROXY_PORT, set by boot.ts from the same
  // env that keys the home) so projects and re-runs never collide.
  // #78: when nothing asks for a specific port, take an EPHEMERAL one. The fixed default
  // (41799) was already the subject of the 2026-09-22 note above, but the derivation only
  // covers boots: two unit-test files in the same `node --test` pass both defaulted to it, so
  // one bound it and the other hung on EADDRINUSE with an error that read like a leaked
  // process. `boot.ts` still sets E2E_PROXY_PORT (port+1000) because the profile patch must
  // name the proxy URL before the proxy exists — that requirement is preserved exactly.
  const wantPort = process.env.E2E_PROXY_PORT !== undefined ? Number(process.env.E2E_PROXY_PORT) : 0
  // Bind the derived port when it is free and ANY port when it is not. The derivation prevents collisions
  // between CONCURRENT legs; it cannot prevent an orphan from a run that was killed mid-boot, and two chain
  // runs today died on `listen EADDRINUSE … 42733` reading like a product failure. Falling back is safe here
  // specifically because tape matching is HOSTPORT-BLIND and the profile receives the proxy's real bound URL
  // (below), so no behavior depends on the number being predictable.
  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      if (error.code !== 'EADDRINUSE' || wantPort === 0) { reject(error); return }
      console.warn(`[tape-proxy] port ${String(wantPort)} is held (likely an orphaned boot); falling back to an ephemeral port`)
      server.removeListener('error', onError)
      server.once('error', (e) => { reject(e) })
      server.listen(0, '127.0.0.1', () => { resolve() })
    }
    server.once('error', onError)
    server.listen(wantPort, '127.0.0.1', () => { server.removeListener('error', onError); resolve() })
  })
  const bound = server.address() as { port: number } | null
  if (bound === null) throw new Error('tape proxy: listen reported no address — the URL cannot be built')
  return {
    url: `http://127.0.0.1:${String(bound.port)}/v1`,
    close: async () => { await new Promise<void>((resolve, reject) => server.close((e) => e ? reject(e) : resolve())) },
  }
}
