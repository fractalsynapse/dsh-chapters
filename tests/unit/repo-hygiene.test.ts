/**
 * #877 — release and branch hygiene. The workflow/allowlist and the user-visible policy are
 * checked statically, and scripts/repo-hygiene.mjs is exercised against a mock GitHub API so
 * branch preservation and nightly-handoff cleanup are behavior rows, not YAML comments.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const WF_DIR = join(ROOT, '.github', 'workflows')
const workflowPath = join(WF_DIR, 'repo-hygiene.yml')
const scriptPath = join(ROOT, 'scripts', 'repo-hygiene.mjs')

function parseWorkflow(path: string): Record<string, any> {
  const py = [
    'import json, sys, yaml',
    'd = yaml.safe_load(open(sys.argv[1]))',
    'def fix(x):',
    '    if isinstance(x, dict):',
    '        return {("on" if k is True else "off" if k is False else k): fix(v) for k, v in x.items()}',
    '    if isinstance(x, list):',
    '        return [fix(i) for i in x]',
    '    return x',
    'print(json.dumps(fix(d)))',
  ].join('\n')
  return JSON.parse(execFileSync('python3', ['-c', py, path], { encoding: 'utf8' }))
}

test('#877: hygiene workflow is scheduled, allowlisted and manual-dry-run by default', () => {
  const doc = parseWorkflow(workflowPath)
  assert.ok(Array.isArray(doc.on.schedule) && doc.on.schedule.length > 0, 'the scheduled sweep is registered')
  assert.equal(doc.on.workflow_dispatch.inputs.apply?.default, false, 'manual dispatch is a dry run by default')
  assert.equal(doc.jobs.hygiene.permissions.contents, 'write', 'branch deletion needs contents: write')
  assert.equal(doc.jobs.hygiene.permissions.issues, 'write', 'nightly handoffs need issues: write')
  assert.equal(doc.jobs.hygiene.permissions['pull-requests'], 'read', 'active PR heads are read-only')
  const steps = doc.jobs.hygiene.steps as Array<Record<string, any>>
  const labelStep = steps.find((step) => String(step.run ?? '').includes('gh label create release'))
  assert.ok(labelStep, 'release-hygiene labels are ensured by the workflow')
  for (const label of ['release', 'needs-live-proof', 'nightly-refresh', 'stale']) {
    assert.match(String(labelStep!.run), new RegExp(`gh label create ${label}\\b`), `label ${label} is ensured`)
  }
  const cleanStep = steps.find((step) => step.env?.HYGIENE_ALLOWLIST !== undefined)
  assert.ok(cleanStep, 'the cleanup step carries the long-lived allowlist')
  assert.equal(cleanStep.env.HYGIENE_ALLOWLIST, 'main,staging,gh-pages')
  assert.match(String(cleanStep.env.HYGIENE_APPLY), /schedule/)
  assert.match(String(cleanStep.env.HYGIENE_APPLY), /inputs\.apply/)
  assert.match(String(cleanStep.run), /node scripts\/repo-hygiene\.mjs/)
})

test('#877: release skill and development docs require closing keywords and name the labels', () => {
  const skill = readFileSync(join(ROOT, '.dsh', 'skills', 'dsh-release', 'SKILL.md'), 'utf8')
  assert.match(skill, /Closes #N/, 'release PRs use closing keywords for shipped issues')
  assert.match(skill, /non-closing `Refs #N`/, 'the release issue and live-proof issues stay open')
  for (const label of ['release', 'needs-live-proof', 'nightly-refresh']) {
    assert.ok(skill.includes(label), `skill names the ${label} label`)
  }
  const docs = readFileSync(join(ROOT, 'docs', 'development.md'), 'utf8')
  assert.match(docs, /## Repository hygiene/)
  assert.match(docs, /repo-hygiene\.yml/)
  assert.match(docs, /HYGIENE_ALLOWLIST/)
  const hostMatrix = readFileSync(join(WF_DIR, 'host-matrix.yml'), 'utf8')
  assert.match(hostMatrix, /--label nightly-refresh/, 'nightly handoff issues are labeled for the cleaner')
})

type Fixture = {
  calls: Array<{ method: string; path: string; body: string }>
}

async function serveHygieneMock() {
  const fixture: Fixture = { calls: [] }
  const sha = (letter: string) => letter.repeat(40)
  const branches = [
    { name: 'main', commit: { sha: 'm'.repeat(40) }, protected: false },
    { name: 'staging', commit: { sha: 's'.repeat(40) }, protected: false },
    { name: 'feature/merged', commit: { sha: 'a'.repeat(40) }, protected: false },
    { name: 'feature/closed', commit: { sha: 'b'.repeat(40) }, protected: false },
    { name: 'feature/open', commit: { sha: 'c'.repeat(40) }, protected: false },
    { name: 'feature/no-pr', commit: { sha: 'd'.repeat(40) }, protected: false },
    { name: 'feature/tip-moved', commit: { sha: 'e'.repeat(40) }, protected: false },
    { name: 'feature/protected', commit: { sha: 'p'.repeat(40) }, protected: true },
    { name: 'chore/refresh-202612251149', commit: { sha: 'f'.repeat(40) }, protected: false },
    { name: 'chore/refresh-202612261114', commit: { sha: sha('g') }, protected: false },
    { name: 'chore/refresh-protected', commit: { sha: 'q'.repeat(40) }, protected: true },
  ]
  const openPulls = [
    { number: 3, state: 'open', head: { ref: 'feature/open', sha: 'c'.repeat(40) } },
  ]
  const closedPulls = [
    { number: 1, state: 'closed', merged_at: '2026-12-21T00:00:00Z', head: { ref: 'feature/merged', sha: 'a'.repeat(40) } },
    { number: 2, state: 'closed', merged_at: null, head: { ref: 'feature/closed', sha: 'b'.repeat(40) } },
    { number: 4, state: 'closed', merged_at: null, head: { ref: 'feature/tip-moved', sha: '0'.repeat(40) } },
    { number: 5, state: 'closed', merged_at: null, head: { ref: 'chore/refresh-202612251149', sha: 'f'.repeat(40) } },
    { number: 0, state: 'closed', merged_at: '2026-12-20T00:00:00Z', head: { ref: 'feature/merged', sha: 'a'.repeat(40) } },
  ]
  const issues = [
    {
      number: 100,
      title: 'nightly table refresh ready: 2026-12-25 — merge chore/refresh branch',
      body: 'The host-matrix nightly pushed it to `chore/refresh-202612251149`.',
      labels: [],
      created_at: '2026-12-25T11:49:00Z',
    },
    {
      number: 101,
      title: 'nightly table refresh ready: 2026-12-26 — merge chore/refresh branch',
      body: 'The host-matrix nightly pushed it to `chore/refresh-202612261114`.',
      labels: [{ name: 'nightly-refresh' }],
      created_at: '2026-12-26T11:14:00Z',
    },
    { number: 200, title: 'Release 0.2.95', body: 'not a nightly handoff', labels: [{ name: 'release' }], created_at: '2026-12-27T00:00:00Z' },
  ]

  const server = createServer(async (request, response) => {
    const method = request.method || 'GET'
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    let raw = ''
    for await (const chunk of request) raw += chunk
    fixture.calls.push({ method, path: url.pathname, body: raw })
    const send = (status: number, payload?: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(payload === undefined ? '' : JSON.stringify(payload))
    }
    if (method === 'GET' && url.pathname === '/repos/acme/test/branches') return send(200, branches)
    if (method === 'GET' && url.pathname === '/repos/acme/test/pulls') {
      return send(200, url.searchParams.get('state') === 'open' ? openPulls : closedPulls)
    }
    if (method === 'GET' && url.pathname === '/repos/acme/test/issues') return send(200, issues)
    if (method === 'DELETE' && url.pathname.startsWith('/repos/acme/test/git/refs/heads/')) return send(204)
    if (method === 'POST' && url.pathname === '/repos/acme/test/issues/100/comments') return send(201, { id: 1 })
    if (method === 'PATCH' && url.pathname === '/repos/acme/test/issues/100') return send(200, { number: 100, state: 'closed' })
    return send(404, { message: `unexpected ${method} ${url.pathname}` })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('mock server did not bind')
  const base = `http://127.0.0.1:${address.port}`

  async function run(apply: boolean, overrides: Record<string, string> = {}, expectedCode = 0) {
    fixture.calls = []
    const child = spawn(process.execPath, [scriptPath], {
      cwd: ROOT,
      env: {
        ...process.env,
        GH_TOKEN: 'fixture-token',
        GITHUB_REPOSITORY: 'acme/test',
        GITHUB_API_URL: base,
        HYGIENE_APPLY: String(apply),
        HYGIENE_ALLOWLIST: 'main,staging,gh-pages',
        GITHUB_STEP_SUMMARY: '/dev/null',
        ...overrides,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const exit = await once(child, 'close')
    assert.equal(exit[0], expectedCode, `repo-hygiene exited ${String(exit[0])}: ${stderr || stdout}`)
    return { stdout, stderr, calls: [...fixture.calls] }
  }

  return { server, run }
}

test('#877: dry run performs no writes', async () => {
  const mock = await serveHygieneMock()
  try {
    const result = await mock.run(false)
    assert.match(result.stdout, /DRY RUN/)
    assert.deepEqual(result.calls.filter((call) => call.method !== 'GET'), [], 'dry-run performs no writes')
  } finally {
    mock.server.close()
    await once(mock.server, 'close')
  }
})

test('#877: missing credentials and API errors are loud, and GITHUB_TOKEN is accepted', async () => {
  const mock = await serveHygieneMock()
  try {
    const missingRepo = await mock.run(false, { GITHUB_REPOSITORY: '' }, 2)
    assert.match(missingRepo.stderr, /GH_TOKEN\/GITHUB_TOKEN and GITHUB_REPOSITORY are required/)
    const missingToken = await mock.run(false, { GH_TOKEN: '', GITHUB_TOKEN: '' }, 2)
    assert.match(missingToken.stderr, /GH_TOKEN\/GITHUB_TOKEN and GITHUB_REPOSITORY are required/)
    const apiError = await mock.run(false, { GITHUB_REPOSITORY: 'acme/missing' }, 1)
    assert.match(apiError.stderr, /GET \/repos\/acme\/missing\/branches\?.* failed: 404/)
    const fallback = await mock.run(false, { GH_TOKEN: '', GITHUB_TOKEN: 'fixture-token' })
    assert.match(fallback.stdout, /DRY RUN/)
  } finally {
    mock.server.close()
    await once(mock.server, 'close')
  }
})

test('#877: cleanup deletes only closed task branches and superseded nightly handoffs', async () => {
  const mock = await serveHygieneMock()
  try {
    const result = await mock.run(true)
    assert.match(result.stdout, /APPLY/)
    const writes = result.calls.filter((call) => call.method !== 'GET')
    const deleted = writes.filter((call) => call.method === 'DELETE').map((call) => call.path).sort()
    assert.deepEqual(deleted, [
      '/repos/acme/test/git/refs/heads/chore/refresh-202612251149',
      '/repos/acme/test/git/refs/heads/feature/closed',
      '/repos/acme/test/git/refs/heads/feature/merged',
    ])
    assert.ok(writes.some((call) => call.method === 'POST' && call.path.endsWith('/issues/100/comments')), 'the old nightly handoff is commented')
    const close = writes.find((call) => call.method === 'PATCH' && call.path.endsWith('/issues/100'))
    assert.ok(close, 'the old nightly handoff is closed')
    assert.deepEqual(JSON.parse(close!.body), { state: 'closed', state_reason: 'not_planned' })
    assert.ok(!writes.some((call) => call.path.endsWith('/issues/101')), 'the rolling nightly handoff stays open')
  } finally {
    mock.server.close()
    await once(mock.server, 'close')
  }
})
