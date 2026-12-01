/** S0 normalization pipeline: the object side and the legacy-string side must
 * land on the SAME canonical text (that equality is the whole matcher). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalize, substituteAll } from './model-proxy.ts'

test('object normalization substitutes volatile shapes', () => {
  const msg = { role: 'user', content: 'On Sep 19 at 14:22 with "id":"abc1234567890abc", "callId":"def1234567890def", "toolCallId":"ghi1234567890ghi", "seq":12, ref 0d4f2a66-1111-2222-3333-444455556666, and A skill is a catalogue </system-reminder>' }
  const n = normalize(msg)
  assert.ok(!n.includes('Sep 19') && n.includes('<DATE>'))
  assert.ok(!n.includes('14:22') && n.includes('<TIME>'))
  assert.ok(n.includes('<UUID>') && n.includes('<CALL>') && n.includes('<ID>'))
  assert.ok(n.includes('<SKILL-CATALOG>'))
})

test('legacy stored strings reach the SAME text via substituteAll (no double stringify)', () => {
  const msg = { role: 'user', content: 'Sep 19 rolled at 09:00' }
  const once = normalize(msg)
  const legacyDoubleNormalized = substituteAll(once) // what loadTape now does to stored strings
  assert.equal(legacyDoubleNormalized, once, 'substitutions are idempotent on their own output')
  assert.ok(once.includes('<DATE>') && once.includes('<TIME>'))
})

test('seq shapes normalize in bare AND escaped forms', () => {
  assert.ok(normalize({ text: 'payload {"seq":42} end' }).includes('"seq":<SEQ>'))
  assert.ok(normalize({ text: 'payload [{\\"seq\\":8,\\"text\\":\\"hi\\"}]' }).includes('<SEQ>'))
})

test('tool-role messages normalize to identity on BOTH sides (harness-generated content is not model signal)', async () => {
  const { normalize: n } = await import('./model-proxy.ts')
  const a = n({ role: 'tool', content: [{ type: 'text', text: 'FILE VERSION A ' + 'x'.repeat(500) }] })
  const b = n({ role: 'tool', content: [{ type: 'text', text: 'COMPLETELY DIFFERENT REPLAY-TIME CONTENT' }] })
  assert.equal(a, b)
  assert.equal(a, '{"role":"tool"}')
  const u = n({ role: 'user', content: 'a tool-looking string {"role":"tool"} inside user text stays intact' })
  assert.ok(u.includes('stays intact'), 'user messages untouched')
})

test('AGENTS-blind: injected instruction blocks mask across versions; conversation text survives', async () => {
  const { normalize } = await import('./model-proxy.ts')
  const v1 = { role: 'user', content: 'Current runtime context.\n\n<system-reminder>Updated instructions from: AGENTS.md\n\n# dsh-chapters — agent core\n\nWorking spec with 216 unit/integration claims.\n</system-reminder>\n\nWhat does sync.ts do?' }
  const v2 = { role: 'user', content: 'Current runtime context.\n\n<system-reminder>Updated instructions from: AGENTS.md\n\n# dsh-chapters — agent core\n\nCOMPLETELY REWRITTEN FILE with 231 claims and a rules section.\n</system-reminder>\n\nWhat does sync.ts do?' }
  assert.equal(normalize(v1), normalize(v2), 'different AGENTS bytes must converge')
  const quoted = { role: 'assistant', content: 'The AGENTS.md file says to verify claims.' }
  const q = normalize(quoted)
  assert.ok(q.includes('AGENTS.md file says'), 'a conversation MENTION of the file is not masked')
})

test('AGENTS-blind fires on the CAPITAL-I header form the host actually injects', async () => {
  const { normalize } = await import('./model-proxy.ts')
  const a = normalize({ role: 'user', content: '<system-reminder>\nInstructions from: AGENTS.md\n# old file text AAA\n</system-reminder>\nReal question?' })
  const b = normalize({ role: 'user', content: '<system-reminder>\nInstructions from: AGENTS.md\n# COMPLETELY DIFFERENT BBB\n</system-reminder>\nReal question?' })
  assert.equal(a, b, 'the exact real-world form must converge')
})

test('skill-catalog blanket catches the NEW harness wording (structural anchor, not a sentence)', async () => {
  const { normalize } = await import('./model-proxy.ts')
  const oldForm = normalize({ role: 'user', content: '<system-reminder>\nA skill is a reusable set of task-specific instructions.\n…old body…\n</system-reminder>\nReal question?' })
  const newForm = normalize({ role: 'user', content: '<system-reminder>\nThe available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:\n<available_skills>\n- `hf-cli`: Hugging Face Hub CLI…\n</available_skills>\n</system-reminder>\nReal question?' })
  assert.ok(oldForm.includes('<SKILL-CATALOG>') && !oldForm.includes('A skill is'), 'legacy form collapses')
  assert.ok(newForm.includes('<SKILL-CATALOG>') && !newForm.includes('hf-cli'), 'new form collapses via <available_skills> anchor')
})

test('RUNTIME-BLIND: harness environment snapshots mask identically across runs', async () => {
  const { normalize } = await import('./model-proxy.ts')
  const a = normalize({ role: 'user', content: '<system-reminder>Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nCurrent DSH file policy: workspace-write.\nWorking directory: /home/adrian/Projects/dsh-chapters</system-reminder>Actual user question.' })
  const b = normalize({ role: 'user', content: '<system-reminder>Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nCurrent DSH file policy: read-only.\nSomething entirely different here</system-reminder>Actual user question.' })
  assert.equal(a, b, 'differing environment blocks must converge')
  assert.ok(a.includes('Actual user question'), 'the conversation itself survives')
})

test('RUNTIME-BLIND (rc.5 wording): the re-skinned session snapshot folds too (#661)', async () => {
  // Measured on the 2026-12-01 CI tape-replay miss at suite msg2: rc.5 replaced 'Current
  // runtime context.' with 'The following information describes your current session:
  // Current working directory: "<absolute checkout path>"…' — machine-bound bytes behind
  // NEW wording, invisible to the old family, so two machines' identical journeys keyed apart.
  const { normalize } = await import('./model-proxy.ts')
  const a = normalize({ role: 'user', content: '<system-reminder>The following information describes your current session: Current working directory: "/tmp/reanchor". Current DSH file policy: workspace-write. Anything else is a file.</system-reminder>\nActual user question: which file?' })
  const b = normalize({ role: 'user', content: '<system-reminder>The following information describes your current session: Current working directory: "/home/runner/work/dsh-chapters/dsh-chapters". Current DSH file policy: workspace-write. Anything else is a file.</system-reminder>\nActual user question: which file?' })
  assert.equal(a, b, 'the two machines\' re-skinned snapshots must converge')
  assert.ok(a.includes('Actual user question'), 'and the conversation still survives')
  assert.ok(!a.includes('reanchor') && !a.includes('runner'), 'no absolute path may remain in the key')
})

test('WORKSPACE-BLIND (rc.5 campaign): /tmp roots fold like runner paths (#661)', async () => {
  // The measured CI miss: the runner path folded to <WORKSPACE> while the recording machine's
  // /tmp/reanchor stayed raw — one journey, two keys. All three checkout shapes must converge.
  const { normalize } = await import('./model-proxy.ts')
  const a = normalize({ role: 'user', content: 'read /tmp/reanchor/var/e2e-book.md once' })
  const b = normalize({ role: 'user', content: 'read /home/runner/work/dsh-chapters/dsh-chapters/var/e2e-book.md once' })
  const c = normalize({ role: 'user', content: 'read /home/adrian/Projects/dsh-chapters/var/e2e-book.md once' })
  assert.equal(a, b, 'the /tmp checkout and the runner checkout must key identically')
  assert.equal(b, c, 'and both with the developer-home shape')
  assert.ok(!a.includes('reanchor') && !a.includes('runner') && !a.includes('adrian'), 'no machine path survives')
  assert.ok(normalize({ role: 'user', content: 'open /tmp/other.txt please' }).includes('/tmp/other.txt'), 'a FILE path is not a checkout root — no general scrub (#89 contract)')
  const d = normalize({ role: 'user', content: 'store under /tmp/dsh-e2e/e2e-home-41731/chapters' })
  assert.ok(!d.includes('reanchor'), 'the e2e-home family keeps its own handling')
})

test('PLOT-EXCERPT fold: the plot helper keys on its contract, not its timing race (#661)', async () => {
  // Measured CI compose miss: the first unmatched request was the plot-note helper — a ONE-message
  // call whose content carries `EXCERPT: <conversation so far>`. When relief fires one step apart
  // across machines (#462 race), the excerpts differ and the key diverges with them. The helper
  // must key on the instruction alone; whatever was compacted is run state.
  const { substituteAll } = await import('./model-proxy.ts')
  const head = 'You maintain a plot note for a conversation about to be compacted. State on one line beginning exactly with PLOT: what the agent is mid-way through. No tools, no prose around the line. EXCERPT: '
  const short = JSON.stringify({ role: 'user', content: head + 'system: intro\nuser: first turn' })
  const long = JSON.stringify({ role: 'user', content: head + 'system: intro\nuser: first turn\nassistant: did work\n"quoted prose"\ntool: results galore' })
  assert.equal(substituteAll(short), substituteAll(long), 'two elicitation moments must key identically')
  assert.ok(substituteAll(short).includes('<PLOT-EXCERPT>'), 'the fold is named in the key')
  assert.ok(!substituteAll(short).includes('results galore'), 'no excerpt content survives')
  const other = JSON.stringify({ role: 'user', content: 'EXCERPT: unrelated prose stays put' })
  assert.ok(substituteAll(other).includes('unrelated prose'), 'the fold is plot-helper-scoped, not a global EXCERPT scrub')
})

test('presence-volatile: pure-injection messages drop from matching; real text never drops', async () => {
  const { normalizeSingle } = await import('./model-proxy.ts')
  const catalogMsg = { role: 'user', content: '<system-reminder>\nThe available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:\n\n<available_skills>\n- `hf-cli`: whatever\n</available_skills>\nUse only names in this replacement catalog.\n</system-reminder>' }
  assert.equal(normalizeSingle(catalogMsg), '', 'pure catalog injection drops')
  const agentsMsg = { role: 'user', content: '<system-reminder>Updated instructions from: AGENTS.md\n# whole rewritten file\n</system-reminder>' }
  assert.equal(normalizeSingle(agentsMsg), '', 'pure AGENTS re-inject drops')
  const real = { role: 'user', content: 'Please run the tests.' }
  assert.ok(normalizeSingle(real).length > 10, 'real message survives')
  const mixed = { role: 'user', content: '<system-reminder>Current runtime context. blah blah</system-reminder>Now answer my question.' }
  assert.ok(normalizeSingle(mixed).includes('Now answer my question'), 'injection+text keeps the text')
})

test('HOSTPORT-BLIND: the run port in the GUI URL and e2e-home path never breaks matching', async () => {
  // measured root cause 2026-09-22: a shifted E2E_PORT mismatched the system
  // head at char ~5.9K ('http://127.0.0.1:41731' vs ':41801') and collapsed
  // the strict-replay era until this rule landed. Legacy stored prefixes
  // re-substitute at load — the fix repairs old tapes without re-recording.
  const { normalizeSingle } = await import('./model-proxy.ts')
  const head = (port) => ({ role: 'system', content: `You are interacting with the user through the DeepSeek Harness Web GUI at http://127.0.0.1:${port}. Workspace /home/u/p/var/e2e-home-${port} is writable.` })
  assert.equal(normalizeSingle(head(41731)), normalizeSingle(head(41801)), 'port shift collapses')
  const realQuestion = { role: 'user', content: 'Which port does the service listen on? Answer: port 41731 is in the config.' }
  assert.ok(normalizeSingle(realQuestion).length > 20, 'human text survives (masking matching, not history)')
})

test('derived counts collapse: est-token figures and host-injected char counts', async () => {
  const { normalizeSingle } = await import('./model-proxy.ts')
  const a = normalizeSingle({ role: 'user', content: '# Chapter 1 (1104 est tokens) cites x — ⟦omitted:host-injected agent-instructions, 29518 chars — project state⟧' })
  const b = normalizeSingle({ role: 'user', content: '# Chapter 1 (1126 est tokens) cites x — ⟦omitted:host-injected agent-instructions, 29746 chars — project state⟧' })
  assert.equal(a, b, 'two runs of the same chapter shape match despite drifting derived counts')
  assert.ok(a.includes('Chapter 1'), 'the identifying text survives the collapse')
})

test('EMBEDDED-RUNTIME-BLIND: an injection serialized INSIDE another message drops out whole (#178)', () => {
  // Measured from the CI miss dump (run of 2026-10-30, var/e2e-tape-diffs/000.json): the plot-note aux call
  // embeds the conversation as TEXT. On the recording machine a runtime-context injection had landed before
  // elicitation, so the stored excerpt carried `user: <RUNTIME-BLIND>` (21 bytes) at its end; on the runner the
  // injection had not landed yet, so its excerpt ended at the previous sentence. RUNTIME-BLIND masks the
  // injection's CONTENT but left the residue — role prefix plus marker — inside the embedding string, and a
  // standalone-message drop cannot reach inside another message's text. Symmetric content-level fold: both sides
  // end without the residue, so elicitation timing stops being machine identity. common=1671/1673 in the dump,
  // divergence exactly at the residue.
  const stored = '{"role":"user","content":"state in at most 60 words. EXCERPT: system: You are an agent. user: Which file defines the merge rule? user: Current runtime context. This snapshot supersedes earlier runtime-context snapshots. Current DSH file policy: danger-full-access.'
  const incoming = '{"role":"user","content":"state in at most 60 words. EXCERPT: system: You are an agent. user: Which file defines the merge rule? '
  assert.equal(substituteAll(stored + '"}'), substituteAll(incoming + '"}'),
    'a trailing embedded injection must normalize away entirely')
  const midStored = '{"role":"user","content":"EXCERPT: user: hello user: Current runtime context. This snapshot supersedes. </system-reminder> assistant: hi there"}'
  const midIncoming = '{"role":"user","content":"EXCERPT: user: hello assistant: hi there"}'
  assert.equal(substituteAll(midStored), substituteAll(midIncoming),
    'a mid-excerpt injection (with its closing tag) must drop without eating the segments after it')
})

test('TIME-BLIND: the time-context snapshot is presence-volatile like the runtime snapshot (#178)', () => {
  // Measured from the third CI miss dump (2026-10-30, msg5→msg17 across runs): the runner's request carried
  // `Time sampled while preparing turn 1, step 1: <DATE>[<TZ>] …` as an EXTRA prefix element the recorded
  // journey never had (incoming 15, census max 16, storedCandidates []). The host injects these by wall-clock
  // timing — a cold CI boot gets one at turn 1 where the warm recording machine did not — the exact presence
  // volatility the runtime snapshots already drop for. Same treatment: mask, re-close, drop.
  const standalone = '{"role":"user","content":"Time sampled while preparing turn 1, step 1: 2026-10-30T03:00:00-04:00[America/New_York] Browser time zone for this request: unavailable. Ask the user to clarify otherwise-unqualified dates and times. Elapsed since the preceding step context: unavailable."}'
  assert.equal(substituteAll(standalone), '', 'a pure time snapshot drops from matching on every machine')
  const real = '{"role":"user","content":"Which file defines the merge rule?"}'
  const withT = [standalone, real].map(substituteAll).filter((x) => x !== '')
  const without = [real].map(substituteAll).filter((x) => x !== '')
  assert.deepEqual(withT, without, 'presence parity: an extra time element normalizes away on both sides')
  // embedded inside another message (a plot-note excerpt serializes the conversation as text)
  const excStored = '{"role":"user","content":"EXCERPT: user: Which file? user: Time sampled while preparing turn 2, step 3: 2026-10-30T03:00:00-04:00[America/New_York] Browser time zone for this request: unavailable. Elapsed since the preceding step context: unavailable. assistant: compose.ts"}'
  const excIncoming = '{"role":"user","content":"EXCERPT: user: Which file? assistant: compose.ts"}'
  assert.equal(substituteAll(excStored), substituteAll(excIncoming), 'an embedded time segment folds away symmetrically')
  // real prose that merely quotes the phrase is never DROPPED (it may fold, but it survives as a message)
  const prose = '{"role":"user","content":"The log once said Time sampled while preparing turn 1 and we moved on."}'
  assert.notEqual(substituteAll(prose), '', 'genuine text is untouchable by the drop')
})
