import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { openApp, newSessionWithTurn, localModelUp, sessionLogTextById, ROOT, allSessionDirs, } from './session.ts'

/**
 * THE FAN-OUT CASE, driven the way the user described it: one parent agent
 * spawns subagent readers over documents, each with only the 32K stress
 * window. Papers are ~1600 lines (~30K tokens) — deliberately LARGER than
 * any single reader's window minus the header: every child must read in
 * ranges and crosses its compaction threshold mid-turn (the filing cabinet
 * earning its keep at a window that physically cannot hold the paper).
 *
 * What this pins:
 *   1. children complete their reading tasks and return reports (the mid-
 *      turn compaction path works INSIDE spawned sessions);
 *   2. the parent ingests both reports and synthesizes an answer citing
 *      each paper's unique marker + DONE token — nothing lost across two
 *      compaction domains reporting into one desk;
 *   3. (observation, not a gate) whether the PARENT itself crossed its own
 *      threshold collecting the reports — recorded for the notes sidecar.
 *
 * The 'one paper too big to load at all' case is structurally identical
 * from the engine's view (chunked reads, threshold crossings) and is
 * covered at larger scale by oversized-turn.spec.ts.
 */
const PAPER_A = path.join(ROOT, 'var', 'e2e-paperA.md')
const PAPER_B = path.join(ROOT, 'var', 'e2e-paperB.md')
const A_MARK = 'PAPER-A-MARKON-7731'
const B_MARK = 'PAPER-B-MARKON-4207'

function generatePapers(): void {
  const build = (file: string, title: string, mark: string, seed0: number): void => {
    let seed = seed0
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const words = 'gradient descent attention head sparse mixture expert routing recall precision embedding quantization distillation benchmark ablation perplexity retrieval corpus document chunk window recursion summary synthesis evaluation metric'
      .split(' ')
    const lines: string[] = [`# ${title}`, '', `Unique finding token: ${mark}`, '', `This paper ${title.toLowerCase()} studies recursive reading under small context windows. It claims that filing excerpts beats holding everything in attention.`]
    for (let i = 1; i <= 1600; i++) {
      const take = Array.from({ length: 12 }, () => words[Math.floor(rnd() * words.length)]).join(' ')
      lines.push(`${i.toString().padStart(4, '0')}: ${take}`)
    }
    lines.push('', 'Report ending: state the finding token and finish.')
    fs.writeFileSync(file, lines.join('\n'))
  }
  build(PAPER_A, 'Paper Alpha', A_MARK, 7)
  build(PAPER_B, 'Paper Beta', B_MARK, 991)
}

test('a parent fans out two subagent readers whose papers exceed their own windows; reports come back and synthesize', async ({ page }) => {
  test.setTimeout(7_200_000) // 120 min ceiling for local-hardware variance
  test.skip(!(await localModelUp()), 'Local model server not running')
  generatePapers()

  await openApp(page)
  const sid = await newSessionWithTurn(page, [
    'Research task. You have TWO subagent tool calls to make, sequentially (run_in_background false on each), in this exact order:',
    '',
    // #132: ONE bounded read per child rather than six 300-line ranges. Each of those ranges is ~8K tokens — right at
    // the 8,000-token deferral floor — so whether a given read got stubbed depended on machine-specific header bytes,
    // and the capture varied from 10 to 20 tape entries on the same build and regime. The paper is 1,600 numbered
    // lines (~179 KB), so a single call at the host's maximum range (limit 2000) is unambiguously oversized: the same
    // mechanism is exercised (result deferred at arrival, the mark recovered through `chapters_artifact`), with far
    // fewer degrees of freedom. Every assertion below is content-based — both marks and both DONE words in the
    // parent's answer, ≥2 child reports as tool results — none counts reads, so nothing is weakened by this.
    '1) Spawn ONE subagent whose prompt is: "Read var/e2e-paperA.md with the read tool exactly ONCE, at offset 1, limit 2000. Do not read it again and do not use shell commands: an oversized result is handled by the system. Then recover the paper\'s finding token ' + A_MARK + ' using ONLY the chapters_artifact tool (action search), and answer in under 60 words: what the paper claims, including that token verbatim."',
    '2) Do exactly the same for var/e2e-paperB.md, recovering the token ' + B_MARK + '.',
    '',
    'After BOTH subagents have returned, write ONE final paragraph comparing their claims. Your final paragraph MUST contain both finding tokens verbatim and both words PAPER-A-DONE and PAPER-B-DONE.',
  ].join('\n'), 3_900_000, false) // 65-min turn: two child readers share one llama.cpp slot

  // --- 2: the parent's final answer carries BOTH children's worlds
  const texts: string[] = []
  for (const line of sessionLogTextById(sid).split('\n')) {
    try {
      const e = JSON.parse(line)
      if (e?.type !== 'assistant/message') continue
      const dd = (e.data ?? {}) as Record<string, unknown>
      const content = (((dd.message as { content?: unknown } | undefined)?.content ?? dd.content) ?? []) as { type?: string; text?: string }[]
      const t = content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      if (t.trim()) texts.push(t)
    } catch { /* partial */ }
  }
  expect(texts.length, 'parent produced assistant text').toBeGreaterThanOrEqual(1)
  const final = texts[texts.length - 1]!
  // #91 decision A — the claim is SPLIT, nothing removed. Product guarantee first: both children's
  // reports reached the parent, verbatim, in its durable log. Measured 2026-10-24: this leg went red
  // with `parent synthesis lost paper A` while the parent's log contained BOTH `PAPER-A-MARKON-7731`
  // and `PAPER-B-MARKON-4207` (121 KB, `agent/inbox/spliced` at seq 5 carrying both) and the final
  // message named both papers — the model summarized in 233 characters instead of quoting the tokens.
  // Without this line a delivery bug and a verbosity complaint are indistinguishable: #61a in the rig.
  const deliveryLog = sessionLogTextById(sid)
  expect(deliveryLog, 'DELIVERY: paper A never reached the parent context').toContain(A_MARK)
  expect(deliveryLog, 'DELIVERY: paper B never reached the parent context').toContain(B_MARK)
  // Then the prose assertions, kept verbatim as claims, but naming which half failed and what delivery
  // proved — so a red here can never again be read as "the plugin lost content".
  const quoteHint = `SYNTHESIS, not delivery: both markers ARE in the parent log (${String(deliveryLog.length)} bytes) and the final message (${String(final.length)} chars) did not quote them`
  expect(final, `parent synthesis lost paper A — ${quoteHint}`).toContain(A_MARK)
  expect(final, `parent synthesis lost paper B — ${quoteHint}`).toContain(B_MARK)
  expect(final).toContain('PAPER-A-DONE')
  expect(final).toContain('PAPER-B-DONE')

  // --- 1: children really ran as separate sessions (their OWN durable logs carry the marks)
  // #661 re-anchor (rc.5): the old gate demanded the marks arrive as PARENT tool/result rows.
  // rc.5 delivers subagent reports through `agent/inbox/spliced` (the rc.5 seam analysis:
  // subagent/end carries lastAssistantMessage; this leg's own older comment describes a 121 KB
  // inbox splice carrying both marks). The host-stable claim is the one this section states:
  // each child RAN AS ITS OWN SESSION — its durable log exists in this boot's home and carries
  // its mark — and the reports reached the parent's durable plane, in whatever shape THIS host
  // delivers them (tool/result or agent/inbox/spliced lines carrying the marks).
  const raw = deliveryLog
  const childLogs = { A: [] as string[], B: [] as string[] } // a plain object: indexed access stays non-undefined
  for (const dir of allSessionDirs()) {
    if (dir.name.includes(sid.replace(/^session-/, ''))) continue
    const text = sessionLogTextById(dir.name)
    if (text.includes(A_MARK)) childLogs.A.push(dir.name)
    if (text.includes(B_MARK)) childLogs.B.push(dir.name)
  }
  expect(childLogs.A.length, `paper-A child log with its mark must exist (found: ${String(childLogs.A)})`).toBeGreaterThanOrEqual(1)
  expect(childLogs.B.length, `paper-B child log with its mark must exist (found: ${String(childLogs.B)})`).toBeGreaterThanOrEqual(1)
  const parentCarriers = raw.split('\n').filter((l) => {
    try { const e = JSON.parse(l); return (e?.type === 'tool/result' || e?.type === 'agent/inbox/spliced') && l.includes('MARKON') } catch { return false }
  })
  expect(parentCarriers.length, 'subagent reports reached the parent durable plane').toBeGreaterThanOrEqual(1)

  // --- 3: observation sidecar (never a gate): did anyone compact inside?
  let compactsHere = 0
  for (const line of raw.split('\n')) {
    try { if (JSON.parse(line)?.type === 'compaction/summary') compactsHere++ } catch { /* skip */ }
  }
  fs.writeFileSync(path.join(ROOT, 'var', 'e2e-fanout-notes.json'), JSON.stringify({
    at: new Date().toISOString(), parentCompactions: compactsHere,
    parentAnswerTokens: [A_MARK, B_MARK, 'PAPER-A-DONE', 'PAPER-B-DONE'].every((t) => final.includes(t)),
  }, null, 1))
})
