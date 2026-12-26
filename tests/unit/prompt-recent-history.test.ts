/**
 * #848 — the director's recent-history block: completed turns between the session's own archive
 * watermark and the newest human request. Before this block they were in neither the chapter
 * block (chapters stop at the watermark) nor the last-turn block (which starts at the newest
 * human message), so the director could not see them and could not recover them.
 *
 * Rows pin the range boundaries (watermark start, last completed turn before the newest human
 * message, in-flight work excluded), the one conversation screen and its labels, the omission
 * conditions, determinism, the protected-set refusal, and the watermarks the surface passes in.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PROMPT_SETTING_KEY, buildSuggestInput, createPromptSurface, lastHumanTurnSeq, recentTurnsFromEvents,
  tailFromEvents, type PromptRoute,
} from '../../src/prompt.ts'

const ROUTE: PromptRoute = { provider: 'local', model: 'qwen3.8-flash' }

const ev = (seq: number, type: string, data: Record<string, unknown> = {}) => ({ seq, type, data })
const human = (seq: number, text: string) => ev(seq, 'user/message', {
  id: `u${seq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
})
const assistant = (seq: number, text: string) => ev(seq, 'assistant/message', {
  message: { content: [{ type: 'text', text }] },
})
const turnEnd = (seq: number) => ev(seq, 'turn/end', { turn: seq })
const suggestion = (seq: number, text: string) => ev(seq, 'user/message', {
  id: `suggested-s-1-t${seq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
})

const twoTurnsPlusRequest = () => [
  human(0, 'FIRST REQUEST'), assistant(1, 'FIRST ANSWER'), turnEnd(2),
  human(3, 'SECOND REQUEST'), assistant(4, 'SECOND ANSWER'), turnEnd(5),
  human(6, 'LATEST REQUEST'), assistant(7, 'LATEST PARTIAL'),
]

test('#848: the range is the completed turns after the watermark and before the newest human request', () => {
  const events = twoTurnsPlusRequest()
  const newestHuman = lastHumanTurnSeq(events as never)
  assert.equal(newestHuman, 6, 'the newest HUMAN message is the cut, not the newest event')

  const all = recentTurnsFromEvents(events as never, 0, newestHuman)
  assert.deepEqual(all.map((m) => m.text), ['FIRST REQUEST', 'FIRST ANSWER', 'SECOND REQUEST', 'SECOND ANSWER'],
    'both completed turns flow in; the in-flight turn at 7 does not')

  const afterFirstChapter = recentTurnsFromEvents(events as never, 3, newestHuman)
  assert.deepEqual(afterFirstChapter.map((m) => m.text), ['SECOND REQUEST', 'SECOND ANSWER'],
    'the watermark starts the block: archived turns 0-2 are not repeated')

  assert.deepEqual(recentTurnsFromEvents(events as never, 6, newestHuman), [],
    'an archive through the newest human message leaves nothing to show')
})

test('#848: incomplete work is not history — a spliced human message cannot make a partial turn part of it', () => {
  const events = [
    human(0, 'DONE REQUEST'), assistant(1, 'DONE ANSWER'), turnEnd(2),
    human(3, 'SPLICED REQUEST'), assistant(4, 'PARTIAL ANSWER'),
    human(5, 'LATEST REQUEST'), assistant(6, 'LATEST PARTIAL'),
  ]
  const recent = recentTurnsFromEvents(events as never, 0, lastHumanTurnSeq(events as never))
  assert.deepEqual(recent.map((m) => m.text), ['DONE REQUEST', 'DONE ANSWER'],
    'only the last turn/end strictly before the newest human request closes the range')
  assert.equal(lastHumanTurnSeq(events as never), 5)
})

test('#848: no human message ⇒ no recent block; the whole-tail fallback already carries the conversation', () => {
  const events = [
    suggestion(0, '[auto] earlier advice'), assistant(1, 'answer 1'), turnEnd(2),
    suggestion(3, '[auto] newer advice'), assistant(4, 'answer 2'), turnEnd(5),
  ]
  assert.equal(lastHumanTurnSeq(events as never), -1)
  assert.deepEqual(recentTurnsFromEvents(events as never, 0, -1), [], 'nothing would duplicate the last-turn block')
})

test('#848: the range uses the ONE conversation screen and preserves suggestion provenance', () => {
  const events = [
    human(0, 'REQUEST'), assistant(1, 'ANSWER'), turnEnd(2),
    // host-injected context inside the unarchived range: dropped, never fed to the director
    ev(3, 'user/message', {
      id: 'ws', role: 'user', source: { kind: 'agent-instructions', form: 'instructions' },
      content: [{ type: 'text', text: 'private workspace instructions' }],
    }),
    suggestion(4, '[auto] delivered advice'),
    human(5, 'REQUEST WITH REMINDER <system-reminder>noise</system-reminder>'),
    assistant(6, 'ANSWER 2'), turnEnd(7),
    human(8, 'LATEST'), assistant(9, 'LATEST ANSWER'),
  ]
  const recent = recentTurnsFromEvents(events as never, 0, lastHumanTurnSeq(events as never))
  const texts = recent.map((m) => m.text)
  assert.ok(!texts.some((t) => t.includes('private workspace instructions')), 'injected context is screened out')
  assert.ok(texts.some((t) => t.includes('delivered advice')), 'a delivered suggestion stays as conversation')
  const sug = recent.find((m) => m.text.includes('delivered advice'))
  assert.equal(sug?.suggested, true, 'with its producer identity, so the renderer labels it and the cut ignores it')
  assert.ok(texts.includes('REQUEST WITH REMINDER'), 'reminder spans are stripped')
  assert.equal(lastHumanTurnSeq(events as never), 8, 'a delivered suggestion never becomes the human cut')
})

// ---------------------------------------------------------------- the assembled document

const factsOf = (recentHistory?: ReturnType<typeof recentTurnsFromEvents>) => ({
  title: 'X',
  chapters: [{ number: 1, title: 'Archived work', summary: 'did the archived part', plots: [] }],
  lastTurn: [{ role: 'user' as const, text: 'LATEST REQUEST' }, { role: 'assistant' as const, text: 'LATEST ANSWER' }],
  ...(recentHistory !== undefined ? { recentHistory } : {}),
})

test('#848: the block sits between the chapter block and the last turn, labelled like the last turn', () => {
  const facts = factsOf(recentTurnsFromEvents(twoTurnsPlusRequest() as never, 0, 6))
  const r = buildSuggestInput(facts, 8000, 240)
  assert.ok('input' in r)
  const input = r.input
  const chapterAt = input.indexOf('## Where it has been')
  const recentAt = input.indexOf('## Recent history (completed turns since the newest chapter, oldest first)')
  const lastAt = input.indexOf('## Last turn')
  assert.ok(chapterAt >= 0 && recentAt > chapterAt && lastAt > recentAt,
    'order is chapters → recent history → last turn')
  const block = input.slice(recentAt, lastAt)
  assert.match(block, /Human: FIRST REQUEST\nAssistant: FIRST ANSWER\nHuman: SECOND REQUEST\nAssistant: SECOND ANSWER/)
  assert.ok(!block.includes('LATEST REQUEST'), 'the newest request belongs only to the last-turn block')
  assert.ok(input.slice(lastAt).includes('Human: LATEST REQUEST'), 'the last-turn block still carries the present')
})

test('#848: an empty or absent recent history adds no bytes — single-turn inputs stay canonical', () => {
  const base = factsOf()
  const withEmpty = { ...base, recentHistory: [] }
  assert.deepEqual(buildSuggestInput(base, 8000, 240), buildSuggestInput(withEmpty, 8000, 240))
  const input = buildSuggestInput(base, 8000, 240)
  assert.ok('input' in input && !input.input.includes('## Recent history'),
    'no header, no scaffold when there is nothing recent to show')
  assert.ok('input' in input && input.input.indexOf('## Where it has been') < input.input.indexOf('## Last turn'))
})

test('#848: a delivered suggestion in the recent block is labelled and pulls the no-reissue rule in with it', () => {
  const facts = {
    ...factsOf([
      { role: 'user' as const, text: '[auto] delivered advice', suggested: true, human: false },
      { role: 'assistant' as const, text: 'did it' },
    ]),
    // the last-turn block itself carries no suggestion — the rule must still ride the input
    lastTurn: [{ role: 'user' as const, text: 'LATEST REQUEST' }],
  }
  const r = buildSuggestInput(facts, 8000, 240)
  assert.ok('input' in r)
  assert.match(r.input, /Earlier suggestion \(plugin-authored, ALREADY DELIVERED — never re-issue it\): \[auto\] delivered advice/)
  assert.ok(!r.input.includes('Human: [auto] delivered advice'), 'never rendered as a human request')
  assert.ok(r.input.includes('never re-issue one'), 'and the rule that names the label is present')
})

test('#848: the block is protected — chapters still drop first, and an unfittable protected set refuses', () => {
  const chapters = Array.from({ length: 20 }, (_, k) => ({
    number: k + 1, title: `Chapter ${String(k + 1)}`, summary: 'x'.repeat(400), plots: [],
  }))
  const recentHistory = [{ role: 'user' as const, text: 'RECENT COMPLETED TURN ' + 'y'.repeat(80) }, { role: 'assistant' as const, text: 'its answer' }]
  const facts = { ...factsOf(), chapters, recentHistory }
  const full = buildSuggestInput(facts, 200_000, 240)
  assert.ok('input' in full)
  const tight = buildSuggestInput(facts, Math.max(3000, full.input.length - 1000), 240)
  assert.ok('input' in tight, 'a tight-but-protected-fitting budget still yields an input')
  assert.ok(tight.input.includes('## Recent history'), 'the recent block is not dropped')
  assert.ok(tight.input.includes('RECENT COMPLETED TURN'), 'nor sliced inside')
  assert.match(tight.input, /older chapters dropped to fit/)

  const impossible = buildSuggestInput({ ...factsOf(), recentHistory }, 300, 240)
  assert.ok('refusal' in impossible, 'a protected set that cannot fit refuses rather than slices')
  assert.match(impossible.refusal, /recent history/, 'and names the protected set including the new block')
  assert.match(impossible.refusal, /300/, 'with the measured budget')
})

test('#848: same facts ⇒ same bytes, with the recent block present', () => {
  const facts = factsOf(recentTurnsFromEvents(twoTurnsPlusRequest() as never, 0, 6))
  assert.deepEqual(buildSuggestInput(facts, 8000, 240), buildSuggestInput(facts, 8000, 240))
})

// ---------------------------------------------------------------- the surface passes the watermark in

function surfaceWith(watermark: number, fetches: string[]) {
  const settings = new Map<string, string>([[PROMPT_SETTING_KEY, 'local/qwen3.8-flash']])
  const given: string[] = []
  let calls = 0
  const surface = createPromptSurface({
    getSetting: (k) => settings.get(k),
    putSetting: async (k, v) => { settings.set(k, v) },
    deleteSetting: async (k) => { settings.delete(k) },
    chaptersOf: async () => [],
    watermarkOf: async () => watermark,
    config: { model: '', contextChars: 8000, maxChars: 240 },
    conversationRoute: () => ROUTE,
    fetch: async (input) => {
      given.push(input)
      const next = fetches[Math.min(calls, fetches.length - 1)]
      calls += 1
      return next ?? ''
    },
  })
  return { surface, given }
}

test('#848: the surface feeds the session watermark into the recent block and keeps the last turn separate', async () => {
  const w = surfaceWith(0, ['next step'])
  const r = await w.surface.suggest({
    id: 's-1',
    events: twoTurnsPlusRequest().slice(0, 7) as never, // the newest human request, no partial after it
  })
  assert.equal(r.ok, true, r.text)
  const input = w.given[0]!
  assert.ok(input.includes('## Recent history (completed turns since the newest chapter, oldest first)'))
  assert.ok(input.includes('Human: FIRST REQUEST'), 'unarchived history reaches the director')
  const lastAt = input.indexOf('## Last turn')
  assert.ok(input.slice(lastAt).includes('Human: LATEST REQUEST'), 'the present stays in the last-turn block')

  // The watermark is respected: an archive through the second turn leaves only the newest request.
  const w2 = surfaceWith(6, ['next step'])
  const r2 = await w2.surface.suggest({ id: 's-1', events: twoTurnsPlusRequest().slice(0, 7) as never })
  assert.equal(r2.ok, true, r2.text)
  assert.ok(!w2.given[0]!.includes('## Recent history'), 'archived turns are not repeated in the recent block')
  assert.ok(!w2.given[0]!.includes('FIRST REQUEST'), 'nor as raw conversation')
})

test('#848: a done turn leaves the gap only when the archive actually covers it', async () => {
  // One completed turn, then a new human request, with no chapter written: it was the gap.
  const events = [
    human(0, 'FIRST REQUEST'), assistant(1, 'FIRST ANSWER'), turnEnd(2),
    human(3, 'LATEST REQUEST'), assistant(4, 'LATEST ANSWER'),
  ]
  const w = surfaceWith(0, ['next'])
  await w.surface.suggest({ id: 's-2', events: events as never })
  const input = w.given[0]!
  assert.ok(input.includes('Human: FIRST REQUEST'), 'the completed turn before the newest request is visible')
})

test('#848: tailFromEvents still treats the screened suggestion as conversation', () => {
  const tail = tailFromEvents([
    human(0, 'REQ'),
    suggestion(1, '[auto] advice'),
  ] as never)
  assert.deepEqual(tail.map((m) => ({ text: m.text, suggested: m.suggested, human: m.human })), [
    { text: 'REQ', suggested: undefined, human: true },
    { text: '[auto] advice', suggested: true, human: false },
  ])
})
