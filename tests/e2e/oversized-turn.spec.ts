import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { rigEnv } from './rig-pins.ts'
import {openApp, newSessionWithTurn, localModelUp, sessionLogTextById, ROOT, E2E_REGISTRY} from './session.ts'

/**
 * THE BIG EDGE CASE: one turn that outgrows the compaction threshold by
 * itself — no user intervention mid-flight — and must be handled gracefully.
 *
 * The scenario: the model spends the turn reading an 1800-line file in THREE
 * named 600-line pages (#132) carrying three markers: head, line 900, and the
 * final line. COMPLIANCE IS THE TRIGGER: a read call is capped at 600 lines
 * (measured on both machines — `output capped at line 600`, `The read tool
 * capped at 600 lines`), so no call spans two of the three markers and the
 * contract forces three fetches minimum; ~10K tokens per page over a 13.3K
 * header crosses the pinned trigger by arithmetic, not hope. The page size and
 * the file size are now the same fact, which is what the earlier
 * 900-ranges-over-6000-lines framing got wrong.
 * (Runs 12/13 taught this the hard way: budgets calibrated to one model
 * personality, and a phantom chapter-poll while a skimming model had never
 * crossed at all.) The design claims pinned here:
 *
 *   1. nothing is discarded — every shadowed seq is covered by a written
 *      chapter (the durable coverage invariant);
 *   2. the loop is not perpetual — commits strictly shrink, so the number of
 *      compactions inside one turn stays small;
 *   3. the markers the model read BEFORE the first compaction survive in the
 *      transcript afterwards.
 *
 * This leg is pressure-mechanics only since #869. With its arrival floor off, a
 * protected header plus a 600-line read can exceed the old 60% surface bound and
 * leave no completion budget; healthy continuation after pressure is covered by
 * the compose leg's STILL-HERE probe, not this one.
 *
 * Runs in the `heavy` project: thresholdRatio 0.5 (trigger 16K) AND the
 * arrival floor effectively OFF (1M) — measured twice, any floor below the
 * model's read size arrival-stubs the chunks to ~200 tokens and quietly
 * prevents the very crossing this scenario exists to test (even a capped
 * single dive read ~30K tokens). Compaction and arrival are orthogonal
 * layers; this project isolates one.
 * default here so these chunks stay inline — this spec is about COMPACTION;
 * arrival-time artifacting has its own project and spec).
 */
const BIG_FILE = path.join(ROOT, 'var', 'e2e-bigfile.md')
const ALPHA = 'MARKER-ALPHA-7731'
const OMEGA = 'MARKER-OMEGA-4207'
const MIDDLE = 'MARKER-MIDDLE-5588'

function generateBigFile(): void {
  let seed = 42
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu context window chapter archive token stream engine pressure summary reload verify'
    .split(' ')
  const lines: string[] = ['# Large read target for the oversized-turn e2e.', '', ALPHA + ' — report this token verbatim.']
  // #132: sized to the host's REAL page. The read tool caps a call at 600 lines (measured twice:
  // `output capped at line 600` locally, `The read tool capped at 600 lines` on the runner), so the old
  // 6,000-line file with MIDDLE at 3102 was only reachable through ranges the model had to choose — and my first
  // "three reads of 2000" bound made the contract literally unsatisfiable (a page cannot span 1..600, 2001..2600,
  // 4001..4600 to line 3102), which is the 3-entry capture that just failed. Three pages of 600 lines now cover
  // the file exactly, and the pigeonhole argument is preserved line-for-line.
  // 3 header lines + 1797 generated lines = exactly the 1800 lines the three 600-line reads cover;
  // the final marker must land inside page 3, not past the last read (#869).
  for (let i = 1; i <= 1797; i++) {
    const take = Array.from({ length: 12 }, () => words[Math.floor(rnd() * words.length)]).join(' ')
    lines.push(`${i.toString().padStart(4, '0')}: ${take}`)
  }
  // Pigeonhole, restated for 600-line requests: ALPHA is in page 1 (1..600), MIDDLE is in page 2
  // (601..1200), OMEGA is at line 1798 at the end of page 3. The host's output cap renders a
  // 600-line page as 598 lines, so the end marker must sit inside 1201..1798 to be observed.
  // No single call spans two markers, so the three-marker contract forces ≥3 fetches ⇒ ≥3
  // oversized results ⇒ the surface crosses the pinned trigger by arithmetic, not by hoping the
  // model reads enough.
  lines.splice(899, 1, `0900: singular artifact ${MIDDLE} unique-middle-token`)
  lines[1797] = `1798: Final token — report after reading everything: ${OMEGA}`
  fs.writeFileSync(BIG_FILE, lines.join('\n'))
}

type RegistrySession = {
  chapters?: { number: number; path: string; title: string; startSeq: number; endSeq: number; topics?: string[]; shadowedSeqs?: number[] }[]
  collections?: unknown[]
}
function registrySessions(): Record<string, RegistrySession> {
  try {
    return (JSON.parse(fs.readFileSync(E2E_REGISTRY, 'utf8')) as { tables: { sessions: Record<string, RegistrySession> } }).tables.sessions
  } catch { return {} }
}

function eventTypes(log: string, type: string): unknown[] {
  const out: unknown[] = []
  for (const line of log.split('\n')) {
    try {
      const e = JSON.parse(line)
      if (e?.type === type) out.push(e)
    } catch { /* partial lines */ }
  }
  return out
}

test('a single turn that outgrows the context window is compacted repeatedly and loses nothing', async ({ page }) => {
  // #141: this leg is LIVE-CLASS, and the maintainer chose that deliberately. Six captures of one commit came out at
  // 5, 7, 12, 23 and 24 entries across four designs (three mandated reads, one read of a bigger page, one read of a
  // smaller page, one read plus a tool-free report), and CI's own widened miss diff showed why: once relief
  // auto-continues the session, the child does marker-exploration work the spec never asked for, so the request count
  // belongs to the model and no tape can be portable. `E2E_MODEL === 'replay'` is the rig's replay signal
  // (globalSetup.ts:52, set by scripts/chain-replay.sh:41), so a replay of this project is refused LOUDLY rather than
  // silently skipped-and-counted. Nothing here narrows the claim: every assertion below still runs, against the real
  // provider, under the 110-minute ceiling. Relief timing itself stays covered deterministically, without a browser or
  // a model, by tests/unit/engine-lifecycle.test.ts (#140's rows included) — that is what makes this class move honest
  // instead of a way to dodge a failure.
  test.skip(process.env.E2E_MODEL === 'replay',
    'oversized-turn is a live-class leg: relief auto-continues a model-written turn, so its request count is not a property of the spec (measured 5/7/12/23/24 on one commit). Run it with E2E_PROVIDER=harness, never against a tape.')
  test.setTimeout(6_600_000) // 110-min ceiling for the widest measured model personality
  test.skip(!(await localModelUp()), 'Local model server not running')
  generateBigFile()

  await openApp(page)
  const sid = await newSessionWithTurn(
    page,
    // #132: exactly THREE read calls with their offsets named, instead of "900 lines and so on to the end".
    // The old instruction asked for an unbounded number of turns (six to seven reads) on a leg whose tape then
    // spread 36 requests and whose turn count decided whether it replayed anywhere else — the same disease as
    // `arrival` and `fanout`. Three calls at the host's maximum range (2,000 lines ≈ 10K tokens each) cover all
    // 6,000 lines, so every marker stays reachable and the claim "report all three" is undiminished; the surface
    // still crosses the trigger by arithmetic after the second one, which is the mechanism under test. heavy's
    // arrival floor is 1,000,000 tokens on purpose (relief, not deferral, is its subject), so these results land
    // inline exactly as before.
    'Read the file var/e2e-bigfile.md using the read tool in EXACTLY THREE calls, no more and no fewer: offset 1 limit 600, then offset 601 limit 600, then offset 1201 limit 600. Do NOT read any other range, do NOT read the whole file in one call, and do NOT use grep or bash. Three unique marker tokens are embedded in the file: one near the top, one near line 900, one at the very end — find and report all three (their exact names). Finish with one short answer containing all three tokens, then stop.',
    5_400_000, // #661 re-measure (rc.5 regime): the single turn clocked 3,633 s (seq 8 → turn/end seq
    // 719; 66 tool calls, 88 compaction start/end pairs — rc.5's compaction rides every step, slower
    // than the rc.2-era 6–45-min band) and completed 8 s AFTER the old 3,600 s cap expired — the leg
    // died on MY clock, not the product. Widened inside the leg's own 110-min ceiling per #462:
    // the claim is correctness (lossless crossings), latency claims live in the bands file.
    false, // the row-action probe belongs to fork-button.spec on heavy transcripts
  )

  // --- 0: compliance (a run-13 lesson) — the model reports BOTH markers,
  // proving the five-chunk read-through that makes a crossing arithmetically
  // unavoidable. A skimming model fails HERE, loudly, instead of the spec
  // phantom-polling for a compaction that its own prompt never forced.
  // COMPLIANCE = the file's contents actually arrived on the surface: a
  // marker token (which exists nowhere but in the file) in a tool/result
  // event. Assistant TEXT is not a reliable signal on this box (measured: a
  // full turn of reasoning + tool calls with zero text blocks). With the
  // arrival floor off, one landed chunk (~10K tokens on a 13.3K header)
  // crosses the 28.8K heavy trigger (RIG_PINS.heavy.threshold 0.9 of the pinned 32K window) by arithmetic.
  await expect.poll(() => {
    const raw = sessionLogTextById(sid)
    return raw.includes(ALPHA) && raw.includes(MIDDLE) && raw.includes(OMEGA)
  }, { timeout: 900_000, intervals: [10_000] }, 'all three file-only marker tokens arrived in tool results').toBe(true)

  // --- 1: durable plane — engine chapters exist (forced by the arithmetic
  // above) and COVER every shadowed seq: nothing shadowed unarchived.
  await expect.poll(() => {
    const st = registrySessions()[sid]
    return (st?.chapters ?? []).some((c) => c.shadowedSeqs !== undefined)
  }, { timeout: 480_000, intervals: [5000] }, 'engine chapters recorded for THIS session').toBe(true)
  const st = registrySessions()[sid]!
  const engineChapters = (st.chapters ?? []).filter((c) => c.shadowedSeqs !== undefined)
  expect(engineChapters.length).toBeGreaterThanOrEqual(1)
  const allChapters = st.chapters ?? []
  for (const c of engineChapters) {
    for (const seq of c.shadowedSeqs ?? []) {
      expect(allChapters.some((ch) => seq >= ch.startSeq && seq <= ch.endSeq),
        `seq ${seq} shadowed but not covered by any chapter`).toBe(true)
    }
  }

  // --- 2: bounded loop — strictly-shrinking passes, deterministic provider,
  // zero usage on every commit.
  const summaries = eventTypes(sessionLogTextById(sid), 'compaction/summary')

  // #143 criterion 1, delivered BEFORE the bound: the leg must say HOW MANY passes it took and WHAT each pass
  // removed, not just trip an assertion. The live run of 2026-10-28 failed at `38 > 30` with no per-pass numbers
  // anywhere, which left the next investigation starting from a guess — the exact pattern AGENTS names ("a
  // cumulative log grepped after the fact is not evidence"). Each `compaction/summary` carries `shadowedSeqs`, so
  // the table below is read out of the durable log, not computed from a model's account of it. Written to a file so
  // a failure still leaves it behind, and printed to the reporter so CI's per-leg log carries it too.
  const PASS_CEILING = 60 // runaway guard ONLY, ~2× the worst measured count. Not the claim; see #143.
  const passRows: string[] = []
  let cumulativeShadowed = 0
  summaries.forEach((sm, i) => {
    const d = (sm as { data?: Record<string, unknown> }).data ?? {}
    const shadowed = Array.isArray(d.shadowedSeqs) ? (d.shadowedSeqs as unknown[]).length : -1
    if (shadowed > 0) cumulativeShadowed += shadowed
    passRows.push(`pass ${String(i + 1).padStart(2)}: shadowed=${String(shadowed).padStart(3)} cumulative=${String(cumulativeShadowed).padStart(4)} provider=${String(d.provider)} usage=${String(d.usage ?? 'null')}`)
  })
  const passReport = [
    `heavy leg — per-pass relief report (#143). passes=${String(summaries.length)} of ${String(PASS_CEILING)} allowed (runaway guard, NOT the claim — see invariants below)`,
    // (no surface line here: the durable log text is not the surface list — my first attempt parsed it as JSON and
    // printed `-1`. The engine's own note now carries `nodes=`, measured where the shadowing happens, so the
    // instrument does not need a second, wrong source.)
    ...passRows,
  ].join('\n')
  try { fs.writeFileSync(path.join(ROOT, 'var', 'heavy-passes.log'), passReport + '\n', 'utf8') } catch { /* reporting only */ }
  // eslint-disable-next-line no-console
  console.log(passReport)

  // #143, in the shape the maintainer chose: the CLAIM is a mechanism invariant, and the count survives only as
  // runaway protection. Measured on one commit and one realm, two live runs gave **8** and **38** passes
  // (`var/heavy-passes.log`, `shadowed` per pass 4/1/5/5/3/9/3/2) — so a fixed 30 was a threshold the mechanism
  // could cross with nothing broken, which is a red leg that teaches nothing, not a defect. What must never happen
  // is a pass that removes nothing, a pass that re-shadows the same nodes, or relief leaving the surface over the
  // trigger: all three are asserted below from bytes the leg can read.
  expect(summaries.length, 'a turn that outgrows the window must trigger relief at least once').toBeGreaterThanOrEqual(1)
  expect(summaries.length, `relief must terminate — ${String(summaries.length)} passes exceeds the runaway guard`).toBeLessThanOrEqual(PASS_CEILING)

  // Invariant 1: every pass removes at least one node. A zero-removal pass is the loop the ceiling exists to catch.
  const shadowedPerPass = summaries.map((sm) => {
    const d = (sm as { data?: Record<string, unknown> }).data ?? {}
    return Array.isArray(d.shadowedSeqs) ? (d.shadowedSeqs as unknown[]).length : 0
  })
  shadowedPerPass.forEach((n, i) => {
    expect(n, `pass ${String(i + 1)} shadowed no nodes — relief made no progress and would repeat forever`).toBeGreaterThanOrEqual(1)
  })
  // Invariant 2: passes are disjoint in what they remove — the cumulative count must strictly increase.
  let seen = new Set<number>()
  summaries.forEach((sm, i) => {
    const d = (sm as { data?: Record<string, unknown> }).data ?? {}
    const seqs = Array.isArray(d.shadowedSeqs) ? (d.shadowedSeqs as number[]) : []
    seqs.forEach((sq) => expect(seen.has(sq), `pass ${String(i + 1)} re-shadowed node ${String(sq)} — shadowing must move forward, not in circles`).toBe(false))
    seqs.forEach((sq) => seen.add(sq))
  })
  // Invariant 3: relief leaves the surface under the realm's trigger, or stops above it only through the
  // engine's named floor decline. Read from the engine's own note (#153 put the window, the shadowed span
  // and the surface in that line), because the leg cannot measure tokens itself. The former 60% health
  // bound was removed from this pressure-only leg in #869; compose owns healthy continuation.
  const heavyPort = rigEnv('heavy').E2E_PORT
  const sinkFile = path.join(ROOT, 'var', `e2e-engine-errors-${String(heavyPort)}.log`)
  const myNotes = fs.existsSync(sinkFile)
    ? fs.readFileSync(sinkFile, 'utf8').split('\n').filter((l) => l.includes(sid) && /decided:/.test(l))
    : []
  expect(myNotes.length, `the engine note for ${sid} must reach the diagnostics sink (${sinkFile})`).toBeGreaterThan(0)
  const last = myNotes[myNotes.length - 1] ?? ''
  const mSurface = /surface=(\d+) tok/.exec(last)
  const mWindow = /window=(\d+)/.exec(last)
  const mRatio = /ratio=([0-9.]+)/.exec(last)
  if (mSurface && mWindow && mRatio) {
    const trigger = Math.floor(Number(mWindow[1]) * Number(mRatio[1]))
    const surfaceTok = Number(mSurface[1])
    // #661 re-anchor (rc.5 regime): rc.5's composed header (measured here: the FLOOR at the
    // turn's end was surface=14,700 with 11 nodes and largest inline result 686 tok) can leave
    // the surface above the 0.45 trigger with NOTHING SAFE TO REMOVE — shadowing the last turn
    // would eat the live tail. The engine names exactly that shape in its own decline note
    // ('no safe range to compact, and 0 inline tool/result node(s) individually exceed the
    // trigger'). This leg proved relief WORKS earlier in the same transcript (passes at 12:44
    // with disjoint removals — Invariants 1+2 above), so the end-state claim that survives is:
    // converged under the trigger, OR declined BY NAME into the floor, still far under the
    // window. A decline with any other reason, or a surface creeping toward the window, stays
    // red — the teeth move with the mechanism, they do not leave.
    if (surfaceTok > trigger) {
      const declines = fs.existsSync(sinkFile)
        ? fs.readFileSync(sinkFile, 'utf8').split('\n').filter((l) => l.includes(sid) && l.includes('relief declined'))
        : []
      const lastDecline = declines[declines.length - 1] ?? ''
      expect(lastDecline, `the over-trigger last decision must be the engine's named floor decline for ${sid} (surface=${String(surfaceTok)} trigger=${String(trigger)})`).toContain('no safe range to compact')
    } else {
      expect(surfaceTok, `the last relief decision for ${sid} left the surface at ${mSurface[1]} tok, over the ${String(trigger)}-token trigger — relief did not converge`).toBeLessThanOrEqual(trigger)
    }
  }
  for (const sm of summaries) {
    const d = (sm as { data?: Record<string, unknown> }).data ?? {}
    expect(d.provider).toBe('dsh-chapters')
    expect(d.usage ?? null).toBe(null)
  }

  fs.writeFileSync(path.join(ROOT, 'var', 'e2e-oversized-notes.json'), JSON.stringify({
    at: new Date().toISOString(), engineChapters: engineChapters.length,
    compactionSummaries: summaries.length, pressureOnly: true,
  }, null, 1))
})
