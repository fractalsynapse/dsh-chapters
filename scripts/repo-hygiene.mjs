#!/usr/bin/env node
/**
 * Repository hygiene for DSH Chapters.
 *
 * Two deliberately narrow jobs:
 *  1. Close superseded nightly host-matrix handoffs and delete their generated branches,
 *     keeping only the newest open handoff as the rolling nightly branch.
 *  2. Delete task-owned branches whose latest PR is merged/closed and whose tip still matches
 *     that PR head. Long-lived branches, every open PR head, and the rolling nightly branch are
 *     never touched; branches without a PR and branches whose tip moved after the PR are kept for
 *     review.
 *
 * Manual workflow_dispatch runs are dry-run by default; the scheduled run applies. Nothing here
 * prints credential values. Writes are only branch deletions, issue comments, and issue state.
 */
import { appendFileSync } from 'node:fs'

const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
const repo = process.env.GITHUB_REPOSITORY
const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '')
const apply = /^(1|true|yes)$/i.test(process.env.HYGIENE_APPLY || '')
const allowlist = new Set(
  (process.env.HYGIENE_ALLOWLIST || 'main,staging,gh-pages')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
)
const NIGHTLY_LABEL = 'nightly-refresh'
const NIGHTLY_TITLE_PREFIX = 'nightly table refresh ready:'
const NIGHTLY_BRANCH_RE = /chore\/(?:refresh-[0-9A-Za-z._-]+|nightly-refresh)/
const NIGHTLY_BRANCH_PREFIX_RE = /^chore\/(?:refresh-|nightly-refresh$)/

if (!token || !repo) {
  console.error('repo-hygiene: GH_TOKEN/GITHUB_TOKEN and GITHUB_REPOSITORY are required')
  process.exit(2)
}

const repoPath = `/repos/${repo}`

async function api(path, init = {}) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${apiBase}${path}`, {
    method: init.method || 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300)
    throw new Error(`${init.method || 'GET'} ${path} failed: ${response.status} ${detail}`)
  }
  if (response.status === 204) return null
  return response.json()
}

async function paged(path, params = {}) {
  const rows = []
  for (let page = 1; page <= 100; page += 1) {
    const query = new URLSearchParams({ ...params, per_page: '100', page: String(page) })
    const batch = await api(`${path}?${query}`)
    if (!Array.isArray(batch)) throw new Error(`expected an array from ${path}`)
    rows.push(...batch)
    if (batch.length < 100) break
  }
  return rows
}

function branchFromIssue(issue) {
  const match = `${issue.title || ''}\n${issue.body || ''}`.match(NIGHTLY_BRANCH_RE)
  return match ? match[0] : null
}

function isNightlyIssue(issue) {
  return (
    (issue.labels || []).some((label) => label.name === NIGHTLY_LABEL) ||
    String(issue.title || '').startsWith(NIGHTLY_TITLE_PREFIX)
  )
}

function refPath(branch) {
  return `${repoPath}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`
}

function newestFirst(a, b) {
  return Date.parse(b.created_at || '') - Date.parse(a.created_at || '') || (b.number || 0) - (a.number || 0)
}

const branches = await paged(`${repoPath}/branches`)
const [openPulls, closedPulls, rawOpenIssues] = await Promise.all([
  paged(`${repoPath}/pulls`, { state: 'open' }),
  paged(`${repoPath}/pulls`, { state: 'closed' }),
  paged(`${repoPath}/issues`, { state: 'open' }),
])

const branchByName = new Map(branches.map((branch) => [branch.name, branch]))
const openBranches = new Set(openPulls.map((pull) => pull.head?.ref).filter(Boolean))
const openIssues = rawOpenIssues.filter((issue) => !issue.pull_request)

// The newest open nightly handoff is the rolling branch. A repo with no open handoff falls
// back to the newest refresh branch so an interrupted issue creation cannot make it deletable.
const nightlyIssues = openIssues.filter(isNightlyIssue).sort(newestFirst)
const rollingIssue = nightlyIssues[0]
const rollingBranch =
  (rollingIssue && branchFromIssue(rollingIssue)) ||
  branches
    .map((branch) => branch.name)
    .filter((name) => NIGHTLY_BRANCH_PREFIX_RE.test(name))
    .sort((a, b) => b.localeCompare(a))[0] ||
  null

const latestPullByBranch = new Map()
for (const pull of [...closedPulls, ...openPulls]) {
  const branch = pull.head?.ref
  if (!branch) continue
  const previous = latestPullByBranch.get(branch)
  if (!previous || pull.number > previous.number) latestPullByBranch.set(branch, pull)
}

const summary = []
const deletions = new Map()
const skipped = []

function preservedReason(branch) {
  if (allowlist.has(branch.name)) return 'allowlisted long-lived branch'
  if (branch.name === rollingBranch) return 'rolling nightly branch'
  if (branch.protected) return 'protected branch'
  if (openBranches.has(branch.name)) return 'head of an open PR'
  return null
}

function planDelete(branch, reason) {
  if (deletions.has(branch.name)) return
  deletions.set(branch.name, { branch, reason })
}

for (const branch of branches) {
  const reason = preservedReason(branch)
  if (reason) {
    skipped.push(`${branch.name}: ${reason}`)
    continue
  }
  const pull = latestPullByBranch.get(branch.name)
  if (!pull) {
    skipped.push(`${branch.name}: no PR; retained for review`)
    continue
  }
  if (pull.state !== 'closed') continue
  if (pull.head?.sha !== branch.commit?.sha) {
    skipped.push(`${branch.name}: tip differs from PR #${pull.number} head; retained for review`)
    continue
  }
  planDelete(branch, `${pull.merged_at ? 'merged' : 'closed'} PR #${pull.number}`)
}

// Nightly cleanup is allowed to delete generated branches that never acquired a PR, but only
// after keeping the rolling branch and every open PR head. This also clears orphans whose
// handoff issue was closed on an earlier run.
for (const branch of branches) {
  if (branch.name === rollingBranch || !NIGHTLY_BRANCH_PREFIX_RE.test(branch.name)) continue
  if (preservedReason(branch)) continue
  planDelete(branch, `superseded nightly branch (rolling is ${rollingBranch || 'none'})`)
}

const supersededNightly = nightlyIssues.slice(1)
if (supersededNightly.length) {
  summary.push(
    `${rollingIssue ? `keeping #${rollingIssue.number} as the rolling nightly handoff; ` : ''}` +
      `${apply ? 'closing' : 'would close'} ${supersededNightly.length} older nightly handoff(s)`,
  )
}
if (rollingBranch) summary.push(`rolling nightly branch: ${rollingBranch}`)
if (allowlist.size) summary.push(`always preserved: ${[...allowlist].join(', ')}`)

for (const issue of supersededNightly) {
  const comment =
    `Superseded by the current nightly refresh handoff` +
    `${rollingIssue ? ` #${rollingIssue.number}` : ''}. ` +
    'Closing this stale handoff during repository hygiene; its generated branch is removed when present.'
  if (apply) {
    await api(`${repoPath}/issues/${issue.number}/comments`, { method: 'POST', body: { body: comment } })
    await api(`${repoPath}/issues/${issue.number}`, {
      method: 'PATCH',
      body: { state: 'closed', state_reason: 'not_planned' },
    })
  }
  summary.push(`${apply ? 'closed' : 'would close'} nightly handoff #${issue.number}`)
}

for (const { branch, reason } of deletions.values()) {
  if (apply) await api(refPath(branch.name), { method: 'DELETE' })
  summary.push(`${apply ? 'deleted' : 'would delete'} branch ${branch.name} (${reason})`)
}

summary.push(`${branchByName.size} branch(es) inspected; ${deletions.size} ${apply ? 'deleted' : 'to delete'}`)
if (skipped.length) summary.push(...skipped.map((line) => `kept ${line}`))

const output = [
  `Repository hygiene — ${apply ? 'APPLY' : 'DRY RUN'}`,
  ...summary,
]
console.log(output.join('\n'))
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${output.join('\n')}\n`)
}
