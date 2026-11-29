/**
 * Pins the contract of the SDK gateway service (folded into compose.yml by #629;
 * the former compose.sdk.yml is gone), the sdk profile generation in the
 * `docker-entrypoint.sh` / `Dockerfile`, and the WebSocket↔stdio relay.
 * Outside-in, mirroring dev-install-compose.test.ts discipline:
 *
 *   1. acceptance — `docker compose config` renders the stack (web + gateway)
 *      without an unexpanded `${VAR}` literal (the #19 failure class), skipped
 *      only when docker is absent;
 *   2. regression — no exec-form JSON-array argument carries a `${...}` token
 *      anywhere (same family as #19);
 *   3. contract — the sdk profile bundle list carries base + sdk-app + ALL dev
 *      plugins (chapters/codegraph/tinyfish): "keep the Web UI configuration"
 *      is a load-bearing requirement, so a dropped plugin must go red here;
 *   4. contract (#629) — config delivery: the USER'S LIVE patch mounts read-only
 *      and rides VERBATIM; container necessities go to a separate `--patch`
 *      overlay; no local model server exists anywhere in the surface;
 *   5. contract — .env.example declares every variable compose.yml reads;
 *   6. unit — the gateway relay logic over a fake runtime child: auth refuses
 *      before spawn, frames relay verbatim both directions, child death closes
 *      the peer, idle TTL reaps.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const DIR = join(import.meta.dirname!, '../../dev/install')
const read = (f: string): string => readFileSync(join(DIR, f), 'utf8')
const stripComments = (text: string): string =>
  text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')

const dockerAvailable = (() => {
  try {
    execFileSync('docker', ['version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

// ── 1. acceptance ────────────────────────────────────────────────────────────

test('acceptance: docker compose config renders the dev stack (web + gateway + test) without error', { skip: !dockerAvailable && 'docker not available on this machine' }, () => {
  const out = execFileSync('docker', ['compose', '-f', join(DIR, 'compose.yml'), 'config'], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, GATEWAY_TOKEN: 'render-test' },
  })
  assert.doesNotMatch(out, /\$\{[A-Z_]+\}/, 'rendered compose output still carries an unexpanded ${VAR} literal')
})

// ── 2. regression: the #19 interpolation family ─────────────────────────────

test('regression: no exec-form instruction passes a ${VAR} literal into argv (#19 family)', () => {
  for (const file of ['compose.yml', 'Dockerfile']) {
    const body = stripComments(read(file))
    // JSON-array form: ["x", "${VAR}", ...] — Docker performs NO shell
    // expansion inside exec form; the literal reaches argv.
    const execArrays = [...body.matchAll(/\[(?:[^\][\n]*"[^"\n]*"[^\][\n]*)\]/g)].map((m) => m[0])
    for (const arr of execArrays) {
      assert.doesNotMatch(arr, /"\$\{[A-Z_]+\}"/, `${file}: exec-form element holds an unexpanded \${VAR}: ${arr.slice(0, 120)}`)
    }
  }
})

// ── 3. contract: the sdk profile carries the full dev plugin set ────────────

test('contract: sdk profile bundles include base + sdk-app + all three dev plugins', () => {
  const dockerfile = read('Dockerfile')
  // find the printf that writes profiles/sdk/package.json
  const sdkManifest = /printf '[^']*dsh-profile-sdk[^']*'/.exec(dockerfile)
  assert.ok(sdkManifest !== null, 'Dockerfile must write a profiles/sdk/package.json manifest (name dsh-profile-sdk)')
  const decoded = decodePrintf(sdkManifest![0]!)
  const manifest = JSON.parse(decoded) as { dsh?: { profile?: { bundles?: string[] } } }
  const bundles = manifest.dsh?.profile?.bundles ?? []
  for (const required of [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-sdk-app',
    '@fractalsynapse/dsh-chapters',
    '@jiangzhenguo/dsh-codegraph',
    'dsh-tinyfish-search',
  ]) {
    assert.ok(bundles.includes(required), `sdk profile drops ${required} — hosted agents would lose its tools (bundles: ${bundles.join(', ')})`)
  }
})

test('contract: sdk profile installs the same npm deps as the web profile', () => {
  const dockerfile = read('Dockerfile')
  const sdkSection = dockerfile.slice(dockerfile.indexOf('dsh-profile-sdk'))
  assert.ok(sdkSection.length > 0, 'no sdk profile section found in Dockerfile')
  // chapters via file:/app, codegraph via github:, tinyfish pinned — same trio
  assert.match(sdkSection, /@fractalsynapse\/dsh-chapters\\?": "file:\/app/, 'sdk profile must resolve dsh-chapters from the built /app')
  assert.match(sdkSection, /npm install .*--legacy-peer-deps/, 'sdk profile install needs --legacy-peer-deps (#19: silent skips swallowed the conflict)')
})

// ── 4. contract (#629): live config verbatim + overlay; NO local model server ─

test('contract: the entrypoint mounts the USER CONFIG verbatim and rides container rows on a --patch overlay (#629)', () => {
  const entry = read('docker-entrypoint.sh')
  assert.match(entry, /cp "\$USER_CONFIG" "\$profile_dir\/cordis\.patch\.yml"/, 'the mounted live patch must be copied VERBATIM into the profile (never rewritten)')
  assert.match(entry, /compose_overlay\(\)/, 'container necessities compose into a separate overlay file')
  assert.match(entry, /--patch "\$PROFILE_DIR\/container-overlay\.yml"/, 'both roles must hand the overlay to the launcher (--patch applies AFTER cordis.patch.yml — measured order)')
  assert.match(entry, /DSH_PROFILE_PATCH="\$PROFILE_DIR\/container-overlay\.yml"/, 'the gateway forwards the overlay to every spawned sdk child')
  const gateway = read('sdk-gateway/gateway.ts')
  assert.match(gateway, /profilePatch/, 'gateway config must carry the overlay')
  assert.match(gateway, /--patch/, 'gateway spawn must pass --patch to the child')
})

test('regression: entrypoint never relies on profile-dir settings.yaml (#25 finding)', () => {
  const entry = read('docker-entrypoint.sh')
  const writesSettings = /cat > "\$PROFILE_DIR\/settings\.yaml"|profiles\/[a-z]+\/settings\.yaml/.test(stripHeredocs(entry))
  assert.equal(writesSettings, false, 'profile settings.yaml is read by NOTHING on 0.2.x — config rides patch layers only (#25)')
  assert.match(entry, /cordis\.patch\.yml/, 'the patch file remains the delivery mechanism')
})

test('regression #629: NO local model server anywhere in the dev surface (vLLM removed)', () => {
  assert.equal(existsSync(join(DIR, 'compose.vllm.yml')), false, 'compose.vllm.yml must be gone')
  assert.equal(existsSync(join(DIR, 'vllm.Dockerfile')), false, 'vllm.Dockerfile must be gone')
  assert.equal(existsSync(join(DIR, 'compose.sdk.yml')), false, 'compose.sdk.yml folded into compose.yml')
  assert.equal(existsSync(join(DIR, 'dev.sh')), true, 'dev.sh is the one-command surface')
  assert.equal(existsSync(join(DIR, 'external-proof.mjs')), true, 'the external-app proof ships with the repo')
  const compose = read('compose.yml')
  assert.doesNotMatch(compose, /vllm|8080|qwen3-4b|LOCAL_API_KEY|sk-local/, 'compose.yml carries no vLLM-era surface')
  const entry = read('docker-entrypoint.sh')
  assert.doesNotMatch(entry, /LLM_BASE_URL|SYSTEMONE|sk-local/, 'entrypoint carries no vLLM-era defaults')
  for (const f of ['profile-cordis.patch.yml', 'profile-sdk-cordis.patch.yml']) {
    assert.doesNotMatch(read(f), /^ {6}local:/m, `${f} must not declare a local: provider route`)
  }
})

test('contract: compose.yml passes the real-provider env and pins the host version (#629)', () => {
  const compose = read('compose.yml')
  assert.match(compose, /QWEN_TOKEN_PLAN_API_KEY: \$\{QWEN_TOKEN_PLAN_API_KEY:-\}/, 'the marketplace key rides the environment passthrough (never a file, never committed)')
  assert.match(compose, /DSH_HOST_VERSION: \$\{DSH_HOST_VERSION:-0\.2\.2-rc\.5\}/, 'the host pin equals the live host (the #54 floating-tag lesson)')
  assert.match(compose, /cordis\.patch\.yml:ro/, 'the live profile patch mounts READ-ONLY')
  assert.match(compose, /\.\.\/\.\.\/:\/workspace/, 'the repo is the web workspace (live sessions work on the real codebase)')
  assert.match(compose, /dsh-sdk-workspace:\/workspace/, 'the gateway gets its OWN volume workspace — never a shared store with two registries (#629 split-fact rule)')
})

// ── 5. contract: env surface declared in .env.example ───────────────────────

test('contract: compose.yml gateway/service variables all appear in .env.example with matching defaults', () => {
  const compose = read('compose.yml')
  const example = read('.env.example')
  const vars = new Map<string, string | undefined>()
  for (const m of compose.matchAll(/\$\{([A-Z_]+)(?::-([^}]*))?\}/g)) vars.set(m[1]!, m[2])
  for (const name of ['GATEWAY_PORT', 'GATEWAY_TOKEN', 'GATEWAY_IDLE_MS', 'DSH_PORT', 'DSH_HOST_VERSION', 'LLM_PROVIDER', 'LLM_MODEL', 'DSH_USER_CONFIG_HOST']) {
    assert.ok(vars.has(name), `compose.yml does not reference ${name}`)
    const declared = new RegExp(`^#?${name}=(.*)$`, 'm').exec(example)
    assert.ok(declared !== null, `.env.example must declare ${name}`)
    const fallback = vars.get(name)
    if (fallback !== undefined && fallback !== '' && !fallback.includes('${')) {
      assert.equal(declared![1], fallback, `compose default for ${name} drifted from .env.example`)
    }
  }
})

test('contract: published ports are loopback-bound on the host side (#629 security boundary)', () => {
  const compose = stripComments(read('compose.yml'))
  // port mappings look like "[127.0.0.1:]<host>:<container>"; extra_hosts and
  // other quoted list items are not mappings and must not be swept up.
  const mappings = [...compose.matchAll(/^\s*-\s*"([^"]*:\$\{[A-Z_]+:-\d+\}:\d+|[^"]*:\d+:\d+)"/gm)].map((m) => m[1]!)
  assert.ok(mappings.length >= 2, `expected web + gateway port mappings, found: ${mappings.join(' | ')}`)
  for (const map of mappings) assert.match(map, /^127\.0\.0\.1:/, `published mapping "${map}" must bind host loopback — the API executes code`)
  assert.doesNotMatch(compose, /DSH_HOST:\s*"?0\.0\.0\.0/, 'host 0.2.x refuses wildcard binds (RCU safety)')
})

test('contract: sdk profile pins an absolute chapter-store root inside its own workspace volume (#33, #629)', () => {
  const entry = read('docker-entrypoint.sh')
  assert.match(entry, /DSH_CHAPTERS_STORE_ROOT="\$\{DSH_CHAPTERS_STORE_ROOT:-\/workspace\/\.dsh-chapters\}"/, 'entrypoint defaults the store root to /workspace/.dsh-chapters')
  assert.match(entry, /artifactStoreRoot: %s/, 'the overlay row emits the EXPANDED value via printf (patch YAML has NO runtime interpolation — a literal ${VAR} would reach Cordis as text)')
  const compose = read('compose.yml')
  assert.match(compose, /dsh-sdk-workspace:\/workspace/, 'compose mounts a named volume AT the store-root parent (/workspace) — recreate keeps the archive')
  assert.match(compose, /name: dsh-chapters-sdk-workspace/, 'the workspace volume has a stable name (down does not destroy it)')
})

test('regression: the store-root row lands only for non-web profiles (#33)', () => {
  const entry = read('docker-entrypoint.sh')
  const idx = entry.indexOf('artifactStoreRoot: %s')
  assert.ok(idx > 0, 'store row emitted')
  const guardStart = entry.lastIndexOf('if ! grep -q "dsh-web-app"', idx)
  assert.ok(guardStart > 0 && idx - guardStart < 900, 'the store-root row sits inside the no-web-app guard — the web UI manages per-project stores in its own workspaces')
})

test('contract: sdk profile mounts the workspace-changes recorder (#37)', () => {
  const entry = read('docker-entrypoint.sh')
  assert.match(entry, /dsh-workspace-changes/, 'entrypoint must mount @deepseek-ai/dsh-workspace-changes for hosted profiles')
  const idx = entry.indexOf('dsh-workspace-changes')
  const guardStart = entry.lastIndexOf('if ! grep -q "dsh-web-app"', idx)
  assert.ok(guardStart > 0 && idx - guardStart < 900, 'the mount sits inside the no-web-app guard — web already has it via its bundle')
})

test('contract: external-consumer recipe exists and names its artifacts (#40)', () => {
  // CONSUMER.md is the onboarding path for projects OUTSIDE this repo; it promises specific
  // artifact paths — a rename of connector/smoke without updating it strands every consumer.
  assert.ok(existsSync(join(DIR, 'sdk-gateway', 'CONSUMER.md')), 'CONSUMER.md must exist next to the connector')
  const doc = read('sdk-gateway/CONSUMER.md')
  assert.match(doc, /connector\.ts|connector\.mjs/, 'the recipe must name the connector artifact')
  assert.match(doc, /connectToGateway/, 'the recipe must show the real entry symbol')
  const dockerfile = read('Dockerfile')
  assert.match(dockerfile, /COPY --from=gateway-builder \/gw\/connector\.mjs \/gateway\/connector\.mjs/, 'the image must still ship the compiled connector at the promised path')
})

test('regression: gateway echoes the offered subprotocol — ws rejects un-echoed negotiations (#40 live-found)', async () => {
  // Every token-auth consumer (connector default, smoke client) offers dsh-auth.<token>.
  // The `ws` library fails the handshake unless handleProtocols returns one — that was
  // 'socket hang up' for ALL external consumers while in-container probes (injecting their
  // own createSocket) sailed past it. Pin the serve() construction contract by source shape.
  const src = read('sdk-gateway/gateway.ts')
  assert.match(src, /new WebSocketServer\(\{[^}]*handleProtocols/, 'serve() must pass handleProtocols to WebSocketServer')
  assert.match(src, /\[\.\.\.protocols\]\[0\]/, 'it must echo a selected offer (any first offered protocol; auth is the fence, not this)')
})

test('regression #629: external-proof.mjs sends the method FIELD — my first cut dropped it and every frame timed out', () => {
  // The proof script is what an external app copies; a proof missing `method`
  // in its JSON-RPC frames fails against a perfectly healthy gateway (measured,
  // twice, during this very issue). Pin the wire builder.
  const proof = read('external-proof.mjs')
  assert.match(proof, /ws\.send\(JSON\.stringify\(\{ jsonrpc: '2\.0', id, method,/, 'frames must carry jsonrpc/id/method/params')
  assert.match(proof, /params\.event/, 'event reads must use the MEASURED nested shape (params.event), with a flat fallback')
})

// ── 6. unit: the gateway relay ───────────────────────────────────────────────

test('unit: gateway module exists and exports the pure relay core', async () => {
  const mod = await import('../../dev/install/sdk-gateway/gateway.ts')
  assert.equal(typeof mod.relayLine, 'function', 'relayLine(socket-line → child-stdin) must be exported')
  assert.equal(typeof mod.childLineToSocket, 'function', 'childLineToSocket must be exported')
  assert.equal(typeof mod.authorizeProtocol, 'function', 'Sec-WebSocket-Protocol auth check must be exported')
  assert.equal(typeof mod.createRuntimeLink, 'function', 'per-connection runtime link factory must be exported')
})

test('unit: authorizeProtocol accepts dsh-auth.<token> and rejects everything else', async () => {
  const { authorizeProtocol } = await import('../../dev/install/sdk-gateway/gateway.ts')
  assert.equal(authorizeProtocol('dsh-auth.s3cret', 's3cret'), true)
  assert.equal(authorizeProtocol('dsh-auth.wrong', 's3cret'), false)
  assert.equal(authorizeProtocol(undefined, 's3cret'), false, 'missing protocol header must refuse')
  assert.equal(authorizeProtocol('chat, dsh-auth.s3cret', 's3cret'), true, 'browser-style multi-protocol lists carry ours second')
  assert.equal(authorizeProtocol('dsh-auth.s3cret', ''), false, 'empty server token must refuse every client (fail closed)')
})

// ── #32: optional Bearer API-key mode ────────────────────────────────────────

test('unit: parseApiKeys reads a comma-separated env list and drops blanks', async () => {
  const { parseApiKeys } = await import('../../dev/install/sdk-gateway/gateway.ts')
  assert.deepEqual(parseApiKeys('a1,a2 , a3'), ['a1', 'a2', 'a3'])
  assert.deepEqual(parseApiKeys(''), [])
  assert.deepEqual(parseApiKeys(undefined), [])
  assert.deepEqual(parseApiKeys(' , '), [], 'whitespace-only entries never become empty keys that accept everyone')
})

test('unit: authorizeBearer matches listed keys via Authorization or dsh-bearer subprotocol', async () => {
  const { authorizeBearer } = await import('../../dev/install/sdk-gateway/gateway.ts')
  const keys = ['key-one', 'key-two']
  assert.equal(authorizeBearer('Bearer key-one', undefined, keys), true)
  assert.equal(authorizeBearer('bearer key-two', undefined, keys), true, 'scheme case-insensitive per RFC 7235')
  assert.equal(authorizeBearer(undefined, 'dsh-bearer.key-two', keys), true, 'subprotocol form for browser-less clients')
  assert.equal(authorizeBearer('Basic Zm9vOg==', undefined, keys), false, 'other schemes refused')
  assert.equal(authorizeBearer('Bearer nope', undefined, keys), false)
  assert.equal(authorizeBearer(undefined, undefined, keys), false)
  assert.equal(authorizeBearer('Bearer key-one', undefined, []), false, 'feature OFF when no keys configured — zero behavior change')
})

test('contract: gateway config carries apiKeys from GATEWAY_API_KEYS with empty default', async () => {
  const { configFromEnv } = await import('../../dev/install/sdk-gateway/gateway.ts')
  assert.deepEqual(configFromEnv({}).apiKeys, [], 'unset means the bearer path is dead')
  assert.deepEqual(configFromEnv({ GATEWAY_API_KEYS: 'k1,k2' }).apiKeys, ['k1', 'k2'])
})

test('contract: gateway config carries the #629 profile patch overlay from DSH_PROFILE_PATCH', async () => {
  const { configFromEnv } = await import('../../dev/install/sdk-gateway/gateway.ts')
  assert.equal(configFromEnv({}).profilePatch ?? '', '', 'unset means no overlay (zero behavior change)')
  assert.equal(configFromEnv({ DSH_PROFILE_PATCH: '/dsh-home/profiles/sdk/container-overlay.yml' }).profilePatch, '/dsh-home/profiles/sdk/container-overlay.yml')
})

test('contract: compose.yml passes GATEWAY_API_KEYS and .env.example declares it', () => {
  const compose = read('compose.yml')
  assert.match(compose, /GATEWAY_API_KEYS: \$\{GATEWAY_API_KEYS:-\}/, 'the knob must reach the container env')
  const example = read('.env.example')
  assert.match(example, /^#?GATEWAY_API_KEYS=/m, '.env.example declares the (empty-default) knob')
})

test('unit: relayLine forwards verbatim (framing is the protocol, not ours to touch)', async () => {
  const { relayLine } = await import('../../dev/install/sdk-gateway/gateway.ts')
  const frame = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"cwd":"/w","provider":"qwen-token-plan","model":"qwen3.8-flash"}}'
  assert.equal(relayLine(frame), frame, 'relay must not rewrite frames')
  assert.equal(relayLine(''), null, 'blank lines are not frames — drop, never forward')
  assert.equal(relayLine('  '), null)
})

test('unit: childLineToSocket wraps a raw line into a single socket message', async () => {
  const { childLineToSocket } = await import('../../dev/install/sdk-gateway/gateway.ts')
  assert.equal(childLineToSocket('{"a":1}\n'), '{"a":1}')
  assert.equal(childLineToSocket('{"a":1}'), '{"a":1}', 'unterminated final chunk stays whole')
  assert.equal(childLineToSocket(''), null, 'empty chunk emits nothing')
})

test('unit: createRuntimeLink spawns once, relays both directions, reaps on close', async () => {
  const { createRuntimeLink } = await import('../../dev/install/sdk-gateway/gateway.ts')
  const events: string[] = []
  let spawns = 0
  // fake runtime: echo every request back as a result, then stay open
  const fakeSpawn = () => {
    spawns += 1
    return {
      writeStdin(line: string) { events.push(`to-child:${line}`) },
      onChildLine(handler: (line: string) => void) { this._emit = handler },
      close() { events.push('closed') },
      _emit: undefined as ((line: string) => void) | undefined,
    }
  }
  const link = createRuntimeLink({ spawnRuntime: fakeSpawn, onSocketLine: (l) => events.push(`to-socket:${l}`) })
  link.handleSocketLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}')
  assert.equal(spawns, 1, 'first socket line spawns the runtime child')
  assert.match(events[0]!, /^to-child:\{"jsonrpc/)
  link.handleSocketLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}')
  assert.equal(spawns, 1, 'later lines reuse the same child (one connection = one runtime)')
  // child → socket direction relays verbatim
  const child = (link as unknown as { child: ReturnType<typeof fakeSpawn> }).child
  child._emit!('{"jsonrpc":"2.0","id":1,"result":{}}')
  assert.ok(events.some((e) => e === 'to-socket:{"jsonrpc":"2.0","id":1,"result":{}}'), `child frames must reach the socket sink, got: ${events.join(' | ')}`)
  link.close()
  assert.ok(events.includes('closed'), 'close() reaps the child')
})

test('unit: createRuntimeLink reports child death to the socket sink exactly once', async () => {
  const { createRuntimeLink } = await import('../../dev/install/sdk-gateway/gateway.ts')
  let deaths = 0
  const link = createRuntimeLink({
    spawnRuntime: () => ({
      writeStdin() {},
      onChildLine(h: (l: string) => void) { this._emit = h },
      onChildDeath(h: () => void) { this._death = h },
      close() {},
      _emit: undefined as ((l: string) => void) | undefined,
      _death: undefined as (() => void) | undefined,
    }),
    onSocketLine() {},
    onRuntimeGone() { deaths += 1 },
  })
  // lazy spawn: wire the death hook by sending one line first
  link.handleSocketLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}')
  const child = (link as unknown as { child: { _death?: () => void } }).child
  child._death!()
  child._death!()
  assert.equal(deaths, 1, 'runtime death is one edge, not a stream')
})

test('unit: idle TTL reaps a quiet link and disarms on activity', async () => {
  const { createIdleTimer } = await import('../../dev/install/sdk-gateway/gateway.ts')
  let fired = 0
  const timer = createIdleTimer(50, () => { fired += 1 })
  timer.touch()   // activity at t≈0 must push the deadline to t≈50
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(fired, 0, 'touch() within the window must postpone the reap')
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(fired, 1, 'silence past the window reaps once')
  timer.dispose()
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(fired, 1, 'dispose stops the timer entirely')
})

// ── helpers ──────────────────────────────────────────────────────────────────

/** Decode a Dockerfile printf format string ('...' quoted, \n escapes) to text. */
function decodePrintf(instruction: string): string {
  const m = /printf '([^']*)'/.exec(instruction)
  assert.ok(m !== null, 'printf format not found')
  return m[1]!.replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/%%/g, '%')
}

/** Remove heredoc bodies (between <<MARKER and MARKER) so redirect detection
 * doesn't match prose inside generated content. */
function stripHeredocs(script: string): string {
  const out: string[] = []
  let marker: string | null = null
  for (const line of script.split('\n')) {
    if (marker !== null) {
      if (line.trim() === marker) marker = null
      continue
    }
    const hd = /<<-?\s*['"]?([A-Z_]+)['"]?/.exec(line)
    if (hd !== null) marker = hd[1]
    out.push(line)
  }
  return out.join('\n')
}
