/**
 * Current-session chapter inventory for the agent surface (#819).
 *
 * Reads the same chapter files the archive writes; no pool mirror is required
 * and nothing is mutated. Enriched frontmatter (title/summary/topics and the
 * generated provenance block) is surfaced so a session does not have to shell
 * out to reconstruct what the archive already knows.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseFrontmatter } from './indexing.ts'
import { isActiveChapter } from './registry.ts'
import type { SessionState } from './registry.ts'

export type ChapterGeneratedEntry = Record<string, string>
export type ChapterGenerated = Record<string, ChapterGeneratedEntry[]>

export interface ChapterListEntry {
  number: number
  title: string
  summary: string
  topics: string[]
  seqRange?: [number, number]
  events?: number
  messages?: number
  tokens?: number
  sha256?: string
  path: string
  generated?: ChapterGenerated
}

export interface ChapterListResult {
  sessionId: string
  total: number
  chapters: ChapterListEntry[]
  note?: string
}

function frontmatterText(text: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  return match?.[1]
}

function decodeScalar(raw: string): string {
  const value = raw.trim()
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value) as string } catch { return value.slice(1, -1) }
  }
  return value.replace(/\\(["\\])/g, '$1')
}

function rawValue(lines: readonly string[], key: string): string | undefined {
  const line = lines.find((candidate) => new RegExp(`^${key}:\\s*`).test(candidate))
  if (line === undefined) return undefined
  return decodeScalar(line.slice(line.indexOf(':') + 1))
}

function parseGenerated(lines: readonly string[]): ChapterGenerated | undefined {
  const start = lines.findIndex((line) => /^generated:\s*$/.test(line))
  if (start < 0) return undefined
  const out: ChapterGenerated = {}
  let field: string | undefined
  let entry: ChapterGeneratedEntry | undefined
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]!
    if (!/^\s/.test(line)) break
    const fieldMatch = /^  ([A-Za-z][A-Za-z0-9]*):\s*$/.exec(line)
    if (fieldMatch !== null) {
      field = fieldMatch[1]!
      out[field] = []
      entry = undefined
      continue
    }
    const itemMatch = /^    - by:\s*(.*)$/.exec(line)
    if (itemMatch !== null && field !== undefined) {
      entry = { by: decodeScalar(itemMatch[1]!) }
      out[field]!.push(entry)
      continue
    }
    const propMatch = /^      ([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line)
    if (propMatch !== null && entry !== undefined) {
      entry[propMatch[1]!] = decodeScalar(propMatch[2]!)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function numberValue(value: string | string[] | undefined): number | undefined {
  if (Array.isArray(value) || value === undefined || value.trim() === '') return undefined
  const n = Number(value.split(/\s+#/)[0]!.trim())
  return Number.isFinite(n) ? n : undefined
}

/**
 * List one session's active archived chapters, sorted by chapter number.
 * `storeRoot` is the absolute/resolved scan directory; `pathPrefix` is the
 * configured store root used only for the returned (workspace-readable) paths.
 * When a registry state is supplied, superseded/removed records are filtered
 * out and their richer message counts are used; an absent/empty state lets the
 * file scan stand alone for fresh/unregistered archives.
 */
export function listSessionChapters(
  storeRoot: string,
  sessionId: string,
  opts: { pathPrefix?: string; state?: Pick<SessionState, 'chapters'> } = {},
): ChapterListResult {
  const displayRoot = opts.pathPrefix ?? storeRoot
  const dir = path.join(storeRoot, sessionId, 'chapters')
  const empty = (note?: string): ChapterListResult => ({
    sessionId, total: 0, chapters: [], ...(note !== undefined ? { note } : {}),
  })
  if (sessionId === '') return empty('no calling session id')
  if (!fs.existsSync(dir)) return empty('no archived chapters for this session yet')

  const records = new Map<number, SessionState['chapters'][number]>()
  const inactive = new Set<number>()
  for (const record of opts.state?.chapters ?? []) {
    if (!isActiveChapter(record)) {
      inactive.add(record.number)
      continue
    }
    records.set(record.number, record)
  }
  const chapters: ChapterListEntry[] = []
  let files: string[]
  try { files = fs.readdirSync(dir).filter((name) => name.endsWith('.md')).sort() } catch { return empty('chapter directory could not be read') }
  for (const file of files) {
    const numberMatch = /^(\d+)-/.exec(file)
    if (numberMatch === null) continue
    const number = Number(numberMatch[1])
    if (!Number.isFinite(number) || inactive.has(number)) continue
    const abs = path.join(dir, file)
    let text: string
    try { text = fs.readFileSync(abs, 'utf8') } catch { continue }
    const fm = parseFrontmatter(text)
    if (fm.kind === 'plan' || fm.kind === 'rule') continue
    const fmText = frontmatterText(text)
    const lines = fmText !== undefined ? fmText.split(/\r?\n/) : []
    const record = records.get(number)
    const seqPair = Array.isArray(fm.seqRange) ? fm.seqRange.map((x) => Number(x)) : []
    const seqRange = seqPair.length === 2 && seqPair.every((x) => Number.isFinite(x)) ? [seqPair[0], seqPair[1]] as [number, number] : undefined
    const messages = record?.messages ?? numberValue(fm.messages)
    const events = numberValue(fm.events)
    const tokens = numberValue(fm.tokens)
    const generated = parseGenerated(lines)
    chapters.push({
      number,
      title: rawValue(lines, 'title') ?? record?.title ?? file,
      summary: rawValue(lines, 'summary') ?? record?.summary ?? '',
      topics: Array.isArray(fm.topics) ? fm.topics : [],
      ...(seqRange !== undefined ? { seqRange } : {}),
      ...(events !== undefined ? { events } : {}),
      ...(messages !== undefined ? { messages } : {}),
      ...(tokens !== undefined ? { tokens } : {}),
      ...(typeof fm.sha256 === 'string' && fm.sha256 !== '' ? { sha256: fm.sha256 } : {}),
      path: path.join(displayRoot, sessionId, 'chapters', file),
      ...(generated !== undefined ? { generated } : {}),
    })
  }
  chapters.sort((a, b) => a.number - b.number)
  return {
    sessionId,
    total: chapters.length,
    chapters,
    ...(chapters.length === 0 ? { note: 'no archived chapters for this session yet' } : {}),
  }
}
