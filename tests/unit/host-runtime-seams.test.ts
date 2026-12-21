/**
 * #768 — the installed-host seam gate.
 *
 * The 0.3.0-rc.4 matrix cell went green while the prompt bar was dead: the split kernel
 * moved `appendPluginRecord` from `@deepseek-ai/dsh-session` to `@deepseek-ai/dsh-session-store`,
 * and no unit row exercised the plugin's real host-anchored resolution against the installed
 * package tree. These rows use the real local `node_modules` host generation (the matrix cell's
 * swapped tree in CI), not an injected require/import seam:
 *   - every runtime `@deepseek-ai/*` value import resolves with the expected export;
 *   - `resolvePushWriter` finds the host's `appendPluginRecord` in the installed generation;
 *   - a record appended through that writer lands in a real Session from the same generation.
 * A new host line that moves or renames one of these seams fails the unit leg before the README
 * can call it supported.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import {
  PROMPT_RECORD_TYPE, promptRecordPayload, resolvePushWriter,
} from '../../src/prompt-push.ts'

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const LOCAL_NM = path.join(ROOT, 'node_modules')
const localRequire = createRequire(path.join(ROOT, 'package.json'))
const PUSH_API_MIN = '0.2.1-alpha.2'

interface ParsedVersion { core: [number, number, number]; pre: string[] }

function parseVersion(v: string): ParsedVersion | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(v.trim())
  if (m === null) return null
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] === undefined ? [] : m[4].split('.') }
}

function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (pa === null || pb === null) return a.localeCompare(b)
  for (let i = 0; i < 3; i++) {
    const d = pa.core[i]! - pb.core[i]!
    if (d !== 0) return d
  }
  if (pa.pre.length === 0 || pb.pre.length === 0) return pa.pre.length === 0 ? (pb.pre.length === 0 ? 0 : 1) : -1
  const n = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < n; i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return Number(x) - Number(y)
    if (nx !== ny) return nx ? -1 : 1
    return x.localeCompare(y)
  }
  return 0
}

function localPkgDir(name: string): string {
  return path.join(LOCAL_NM, ...name.split('/'))
}

function localPkgFile(name: string, rel: string): string | null {
  const p = path.join(localPkgDir(name), rel)
  return fs.existsSync(p) ? p : null
}

function readPkgVersion(name: string): string | null {
  const p = localPkgFile(name, 'package.json')
  if (p === null) return null
  try { return (JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string }).version ?? null } catch { return null }
}

function resolveLocal(spec: string): string | null {
  try {
    const p = localRequire.resolve(spec)
    const real = fs.realpathSync(p)
    const nm = fs.realpathSync(LOCAL_NM)
    return real.startsWith(nm + path.sep) ? p : null
  } catch { return null }
}

async function importLocal(name: string): Promise<Record<string, unknown> | null> {
  const p = localPkgFile(name, 'package.json')
  if (p === null) return null
  try {
    const pkg = JSON.parse(fs.readFileSync(p, 'utf8')) as { main?: string; module?: string }
    const rel = pkg.main ?? pkg.module ?? 'lib/index.js'
    const file = localPkgFile(name, rel)
    if (file === null) return null
    return await import(pathToFileURL(file).href) as Record<string, unknown>
  } catch { return null }
}

interface LocalHost {
  version: string | null
  generation: 'monolithic' | 'split' | null
  types: Record<string, unknown> | null
  store: Record<string, unknown> | null
  data: Record<string, unknown> | null
}

async function inspectLocalHost(): Promise<LocalHost> {
  const version = readPkgVersion('@deepseek-ai/dsh')
    ?? readPkgVersion('@deepseek-ai/dsh-session')
    ?? readPkgVersion('@deepseek-ai/dsh-session-store')
  const types = await importLocal('@deepseek-ai/dsh-session')
  const store = await importLocal('@deepseek-ai/dsh-session-store')
  const data = await importLocal('@deepseek-ai/dsh-session-data')
  const monoSession = types?.Session as { create?: unknown } | undefined
  const splitSession = store?.Session as { fromData?: unknown } | undefined
  let generation: LocalHost['generation'] = null
  if (typeof types?.appendPluginRecord === 'function' && typeof monoSession?.create === 'function') generation = 'monolithic'
  else if (typeof store?.appendPluginRecord === 'function' && typeof splitSession?.fromData === 'function') generation = 'split'
  return { version, generation, types, store, data }
}

function createRealSession(host: LocalHost): { snapshotEvents?: () => readonly Record<string, unknown>[] } {
  if (host.generation === 'monolithic') {
    const types = host.types as {
      SessionId: (name: string) => unknown
      Session: { create: (id: unknown, seed: unknown[], projections: unknown, inherited: number) => { snapshotEvents?: () => readonly Record<string, unknown>[] } }
    }
    return types.Session.create(types.SessionId('seam-probe'), [], undefined, 0)
  }
  if (host.generation === 'split') {
    const types = host.types as {
      SessionId: (name: string) => unknown
      buildSessionHeader: (id: unknown) => unknown
      checkSessionLog: (id: unknown, header: unknown, seed: unknown[], inherited: number, mode: string) => unknown
    }
    const store = host.store as {
      Session: { fromData: (data: unknown, opts: unknown) => { snapshotEvents?: () => readonly Record<string, unknown>[] } }
    }
    const data = host.data as { ArraySessionData: new (log: unknown) => unknown }
    const id = types.SessionId('seam-probe')
    const log = types.checkSessionLog(id, types.buildSessionHeader(id), [], 0, 'create')
    return store.Session.fromData(new data.ArraySessionData(log), { mode: 'create' })
  }
  throw new Error('no host generation to create a Session from')
}

test('#768: the installed host generation provides a working push writer and real Session append', async (t: TestContext) => {
  const host = await inspectLocalHost()
  if (host.version === null && host.generation === null) {
    t.skip('no local @deepseek-ai/dsh host packages installed')
    return
  }
  if (host.generation === null) {
    if (host.version !== null && compareVersions(host.version, PUSH_API_MIN) < 0) {
      t.skip(`host ${host.version} predates appendPluginRecord (introduced at ${PUSH_API_MIN})`)
      return
    }
    assert.fail(`installed host ${host.version ?? 'unknown'} has no resolvable appendPluginRecord generation — ` +
      'search the host packages for the moved export and update HOST_RECORD_PACKAGES in src/prompt-push.ts')
  }
  const logs: string[] = []
  const writer = await resolvePushWriter({
    anchor: path.join(ROOT, 'package.json'),
    requireFn: () => ({ resolve: (spec: string) => {
      const p = resolveLocal(spec)
      if (p === null) throw new Error(`not installed in this host tree: ${spec}`)
      return p
    } }),
    log: (m) => { logs.push(m) },
  })
  assert.ok(writer !== null, `installed ${String(host.generation)} host ${host.version ?? ''} must resolve its appendPluginRecord (logs: ${logs.join(' | ')})`)

  const session = createRealSession(host)
  const payload = promptRecordPayload({
    status: 'ready', text: 'seam gate probe', turnSeq: 1, error: '',
    intent: 'worker-step', goalRevision: null, autorun: 'disarmed', at: '2026-12-21T00:00:00.000Z',
  })
  assert.equal(writer!.append(session, payload), true, 'appendPluginRecord accepts a real Session of the installed generation')
  const events = session.snapshotEvents?.() ?? []
  const last = events[events.length - 1]
  assert.equal(last?.type, PROMPT_RECORD_TYPE, 'the plugin record is the last durable event')
  assert.equal(last?.ignorable, true, 'plugin records stay out of the surface vocabulary')
  assert.deepEqual(last?.data, payload, 'the payload rides verbatim')
})

test('#768: every runtime @deepseek-ai value import resolves with the expected export in the installed host', async () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
  const wanted = new Map<string, Set<string>>()
  for (const file of walk(path.join(ROOT, 'src'))) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    for (const stmt of source.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
      const spec = stmt.moduleSpecifier.text
      if (!spec.startsWith('@deepseek-ai/')) continue
      const clause = stmt.importClause
      if (clause === undefined || clause.isTypeOnly) continue
      const set = wanted.get(spec) ?? new Set<string>()
      if (clause.name !== undefined) set.add('default')
      const bindings = clause.namedBindings
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          if (el.isTypeOnly) continue
          set.add(el.propertyName?.text ?? el.name.text)
        }
      } else if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        set.add('*')
      }
      wanted.set(spec, set)
    }
  }
  assert.ok(wanted.size > 0, 'the runtime-import scan found no @deepseek-ai imports — the probe is broken, not clean')
  for (const [spec, names] of [...wanted.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const mod = await import(spec) as Record<string, unknown>
    for (const name of names) {
      if (name === '*') { assert.ok(Object.keys(mod).length > 0, `${spec} exports nothing`); continue }
      if (name === 'default') { assert.notEqual(mod.default, undefined, `${spec} no longer has a default export (runtime import in src)`) ; continue }
      assert.notEqual(mod[name], undefined, `${spec} no longer exports ${name} — re-anchor src/ before the matrix can call this host supported`)
    }
  }
})
