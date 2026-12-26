/**
 * #848 — the provider-backed multi-turn history journey for the Suggested Next Step bar.
 *
 * The journey makes the gap the recent-history block closes unavoidable:
 *
 *   turn 1  → archived with /chapters-save (a chapter now exists: the "latest archive")
 *   turn 2  → completes AFTER that archive and is NOT archived again (the unarchived completed turn)
 *   turn 3  → the newest human request asks the worker to state the verification codeword it was given
 *             in turn 2; the worker only defers (CHECKING), so the codeword is present in the
 *             director's input ONLY through the recent-history block
 *
 * The bar's offer is the recorded model response to that turn-3 director input. A director that
 * never received the unarchived turn cannot write an offer naming PELICAN-7; the assertions below
 * check the durable log (the turn is after the archive), the recorded director request (the
 * recent-history block carries it) and the offer the bar actually shows.
 *
 * This leg is recorded against the REAL provider, NOT the scripted stub: record it with
 *   scripts/distill-tapes.sh prompt-history
 * which resolves the hosted endpoint and follows record + strict replay (#411). Reading the tape's
 * director prefix in the spec is deliberate — on a re-record that loses the recent-history block,
 * the offer assertion must fail, not silently pass on a stale fixture.
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Locator } from '@playwright/test'
import {
  openApp, newSessionWithTurn, typeComposer, deliveredFor, sessionLogTextById, E2E_REGISTRY, ROOT,
} from './session.ts'
import { DOCK_BAR, offerText } from './prompt-bar-offer.ts'

const TURN_1 = 'We are preparing a verification step. The old codeword was ALBATROSS-1. Reply with exactly: OLD CODEWORD NOTED'
const TURN_2 = 'The verification codeword is PELICAN-7. Remember it. Reply with exactly: PELICAN CODEWORD STORED'
const TURN_3 = 'Quick check: tell the user the verification codeword I gave you in your previous turn. Reply with exactly: CHECKING.'
const CODEWORD = 'PELICAN-7'
const ARCHIVED_MARKER = 'ALBATROSS-1'
const RECENT_HEADER = '## Recent history (completed turns since the newest chapter, oldest first)'
const LAST_HEADER = '## Last turn (request through final response)'
const CHAPTER_HEADER = '## Where it has been'
const NO_CHAPTERS = '## Where it has been (no chapters yet)'

type RegistryChapter = { number: number; path: string; title: string; startSeq: number; endSeq: number }
type RowSuggestion = { status: string; text: string; turnSeq: number | null; error?: string }

function sessionRow(sid: string): { chapters?: RegistryChapter[]; promptSuggestion?: RowSuggestion } {
  try {
    const reg = JSON.parse(fs.readFileSync(E2E_REGISTRY, 'utf8')) as {
      tables: { sessions: Record<string, { chapters?: RegistryChapter[]; promptSuggestion?: RowSuggestion }> }
    }
    return reg.tables.sessions[sid] ?? {}
  } catch { return {} }
}

function registryChapters(sid: string): RegistryChapter[] {
  return sessionRow(sid).chapters ?? []
}

/** Position of the event carrying `needle` in one session's durable log, or -1. */
function eventSeqWith(type: string, needle: string, sid: string): number {
  const text = sessionLogTextById(sid)
  if (text === '') return -1
  for (const line of text.split('\n')) {
    if (!line.includes(`"${type}"`)) continue
    try {
      const ev = JSON.parse(line) as { seq?: number; data?: { content?: Array<{ text?: string }> } }
      const content = ev.data?.content
      const body = Array.isArray(content) ? content.map((b) => b?.text ?? '').join(' ') : ''
      if (body.includes(needle)) return typeof ev.seq === 'number' ? ev.seq : -1
    } catch { /* partial line */ }
  }
  return -1
}

/** The last completed-turn boundary in the durable log, or -1. */
function lastTurnEnd(sid: string): number {
  const text = sessionLogTextById(sid)
  if (text === '') return -1
  let out = -1
  for (const line of text.split('\n')) {
    if (!line.includes('"turn/end"')) continue
    try {
      const ev = JSON.parse(line) as { seq?: number }
      if (typeof ev.seq === 'number' && ev.seq > out) out = ev.seq
    } catch { /* partial line */ }
  }
  return out
}

/**
 * Wait for the durable offer for an EXACT completed turn. This is the server row the bar renders
 * (`promptSuggestion`), keyed by the turn/end seq — no UI timing, no label text.
 */
async function waitSuggestionFor(sid: string, turnSeq: number, timeoutMs = 240_000): Promise<string> {
  let text = ''
  await expect.poll(() => {
    const s = sessionRow(sid).promptSuggestion
    if (s === undefined || s.status !== 'ready' || s.turnSeq !== turnSeq || s.text === '') return 'waiting'
    text = s.text
    return 'ready'
  }, { timeout: timeoutMs, intervals: [2_000] }).toBe('ready')
  return text
}

const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim()

async function offerLine(bar: Locator): Promise<string> {
  if (!(await bar.isVisible().catch(() => false))) return ''
  return normalize(await offerText(bar).catch(() => ''))
}

async function waitBarShows(bar: Locator, expected: string, timeoutMs = 90_000): Promise<void> {
  await expect.poll(async () => (await offerLine(bar)) === normalize(expected),
    { timeout: timeoutMs, intervals: [2_000] }).toBe(true)
}

/** Every recorded director request in this leg's tape, flattened (tape normalization collapses whitespace). */
function directorRequests(): string[] {
  const dir = path.join(ROOT, 'tests', 'fixtures', 'model-tape', 'prompt-history')
  let files: string[] = []
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')) } catch { return [] }
  const out: string[] = []
  for (const f of files) {
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { prefix?: unknown[] }
      const joined = (entry.prefix ?? []).filter((x): x is string => typeof x === 'string').join('\n')
      if (joined.includes('You are the second reader')) out.push(joined)
    } catch { /* a partial write is not a request */ }
  }
  return out
}

const recentBlockOf = (request: string): string | null => {
  const a = request.indexOf(RECENT_HEADER)
  if (a < 0) return null
  const b = request.indexOf(LAST_HEADER, a)
  return b < 0 ? null : request.slice(a, b)
}

const lastBlockOf = (request: string): string => {
  const a = request.indexOf(LAST_HEADER)
  return a < 0 ? '' : request.slice(a)
}

test('a completed turn since the last archive reaches the director and the offer reflects it', async ({ page }) => {
  test.setTimeout(900_000)
  await openApp(page)
  const sid = await newSessionWithTurn(page, TURN_1, 420_000, false)
  const bar = page.locator(DOCK_BAR)
  await expect(bar, 'the bar is present on this promptModel boot').toBeVisible({ timeout: 60_000 })

  // Turn 1 completes; wait for its own durable offer before archiving so the recording has no race.
  const turn1End = lastTurnEnd(sid)
  expect(turn1End, 'turn 1 completed').toBeGreaterThan(0)
  const turn1Offer = await waitSuggestionFor(sid, turn1End)
  await waitBarShows(bar, turn1Offer)

  // The archive: /chapters-save turns completed turns into a chapter. The watermark moves past turn 1.
  await typeComposer(page, '/chapters-save ', deliveredFor(sid, '/chapters-save '))
  await expect.poll(() => registryChapters(sid).length, { timeout: 120_000, intervals: [2_000] }).toBeGreaterThan(0)
  const archiveEnd = Math.max(...registryChapters(sid).map((c) => c.endSeq))

  // Turn 2 completes unarchived. Its own durable offer proves the generation finished before turn 3.
  await typeComposer(page, TURN_2, deliveredFor(sid, TURN_2))
  await expect.poll(() => eventSeqWith('user/message', TURN_2, sid) > archiveEnd,
    { timeout: 60_000, intervals: [2_000] }).toBe(true)
  const turn2Seq = eventSeqWith('user/message', TURN_2, sid)
  await expect.poll(() => lastTurnEnd(sid) > turn2Seq,
    { timeout: 420_000, intervals: [3_000] }).toBe(true)
  const turn2End = lastTurnEnd(sid)
  expect(turn2End, 'turn 2 is a completed turn after the archive').toBeGreaterThan(turn2Seq)
  await expect.poll(() => registryChapters(sid).length, { timeout: 10_000, intervals: [500] }).toBe(1)
  const turn2Offer = await waitSuggestionFor(sid, turn2End)
  void turn2Offer

  // Turn 3 is the newest human request. Turn 2 is now the completed turn since the latest archive and
  // lies before this request — precisely the range the recent-history block carries.
  await typeComposer(page, TURN_3, deliveredFor(sid, TURN_3))
  await expect.poll(() => eventSeqWith('user/message', TURN_3, sid) > turn2End,
    { timeout: 60_000, intervals: [2_000] }).toBe(true)
  const turn3Seq = eventSeqWith('user/message', TURN_3, sid)
  await expect.poll(() => lastTurnEnd(sid) > turn3Seq,
    { timeout: 420_000, intervals: [3_000] }).toBe(true)
  const turn3End = lastTurnEnd(sid)
  expect(turn3End, 'turn 3 completed before its suggestion').toBeGreaterThan(turn3Seq)
  const offer = await waitSuggestionFor(sid, turn3End)

  // 1) The durable offer and the bar both reflect the unarchived turn.
  expect(offer, 'the offer reflects the unarchived turn').toContain(CODEWORD)
  await waitBarShows(bar, offer)
  expect(await offerLine(bar), 'the bar displays that offer').toContain(CODEWORD)

  // 2) The recorded director request for that generation carries the recent-history block with the
  //    unarchived turn, and neither the archived turn nor the newest request is duplicated inside it.
  if ((process.env.E2E_MODEL ?? 'replay') !== 'live') {
    await expect.poll(() => directorRequests().some((r) => {
      const recent = recentBlockOf(r)
      return recent !== null
        && recent.includes(CODEWORD)
        && !recent.includes(ARCHIVED_MARKER)
        && !recent.includes('Quick check')
    }), { timeout: 60_000, intervals: [1_000] }).toBe(true)
    const request = directorRequests().find((r) => recentBlockOf(r)?.includes(CODEWORD)) ?? ''
    expect(request, 'the request carries the chapter block').toContain(CHAPTER_HEADER)
    expect(request, 'the chapter is the latest archive, not an empty history').not.toContain(NO_CHAPTERS)
    expect(lastBlockOf(request), 'the newest request is the last-turn block').toContain('Quick check')
    expect(lastBlockOf(request), 'the codeword is in the recent block, not leaked into the last turn').not.toContain(CODEWORD)
    expect(recentBlockOf(request), 'turn 2 is in the recent block').toContain('Reply with exactly: PELICAN CODEWORD STORED')
  }
})
