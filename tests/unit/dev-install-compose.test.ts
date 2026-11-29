/**
 * Pins the dev-instance compose stack contract (#629 rewrite: real models, live
 * config mount, no local model server — vLLM removed from the repo entirely).
 *
 * The lessons this file carries forward (each cost a debugging cycle; see the
 * issue numbers):
 *   - #19: exec-form argv never interpolates ${VAR}; heredocs in continued RUNs
 *     land EMPTY under the legacy builder; healthchecks must be able to go green
 *     against what the 0.2.x host actually serves (no /api/health; SPA index 401s
 *     pre-token — TCP probes only);
 *   - #25: profile-dir settings.yaml is read by NOTHING — config rides cordis
 *     patch layers; zero-byte profile manifests must self-heal; a volume on the
 *     credentials FILE path is a mode-755 death loop;
 *   - #629: published ports arrive on eth0 while 0.2.x binds loopback only —
 *     web needs the socat forwarder, the gateway needs a wildcard bind INSIDE
 *     and a loopback publish OUTSIDE; the user's live config mounts read-only
 *     and rides verbatim, with container rows on a separate --patch overlay.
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

// ── acceptance ───────────────────────────────────────────────────────────────

test('acceptance: docker compose config renders the #629 stack without error', { skip: !dockerAvailable && 'docker not available on this machine' }, () => {
  const out = execFileSync('docker', ['compose', '-f', join(DIR, 'compose.yml'), 'config'], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, GATEWAY_TOKEN: 'render-test' },
  })
  assert.doesNotMatch(out, /\$\{[A-Z_]+\}/, 'rendered compose output still carries an unexpanded ${VAR} literal')
})

// ── #629 architecture: vLLM gone, real providers, one command ────────────────

test('#629: the vLLM surface is fully removed from the repo', () => {
  for (const f of ['compose.vllm.yml', 'vllm.Dockerfile', 'compose.sdk.yml']) {
    assert.equal(existsSync(join(DIR, f)), false, `${f} must be gone (vLLM removed; sdk folded into compose.yml)`)
  }
  const compose = stripComments(read('compose.yml'))
  assert.doesNotMatch(compose, /vllm/i, 'no vllm service or env surface survives in compose.yml (comments may tell the history)')
  const installer = read('install.sh')
  assert.doesNotMatch(installer, /vllm|8080|sk-local/, 'install.sh carries no vLLM-era defaults (#25: it wrote a file nothing reads)')
})

test('#629: one compose file boots BOTH daily surfaces — web UI and SDK gateway', () => {
  const compose = read('compose.yml')
  assert.match(compose, /^ {2}dsh-web:/m, 'web service present')
  assert.match(compose, /^ {2}dsh-agent-api:/m, 'gateway service folded into the default stack (was compose.sdk.yml)')
  assert.match(compose, /DSH_ROLE: gateway/, 'the gateway role selects via env')
  assert.match(compose, /^ {2}dsh-test:/m, 'the test runner stays available')
  assert.match(compose, /profiles: \["test"\]/, 'dsh-test is opt-in (never a dependency of the daily boot)')
  assert.doesNotMatch(compose, /depends_on:[\s\S]{0,80}service_healthy/, 'no boot gates on a model-server health that no longer exists')
})

test('#629: the live config mounts READ-ONLY and the entrypoint copies it verbatim', () => {
  const compose = read('compose.yml')
  assert.match(compose, /\$\{DSH_USER_CONFIG_HOST:-\$\{HOME\}\/\.dsh\/profiles\/web\/cordis\.patch\.yml\}:\/user-config\/cordis\.patch\.yml:ro/, 'the live patch mounts at a neutral path, read-only, for BOTH services')
  const entry = read('docker-entrypoint.sh')
  assert.match(entry, /cp "\$USER_CONFIG" "\$profile_dir\/cordis\.patch\.yml"/, 'mounted config is copied verbatim into the profile')
  assert.match(entry, /USER CONFIG mounted/, 'the mode is announced in the boot log')
  assert.match(compose, /\$\{DSH_USER_CREDENTIALS:-\$\{HOME\}\/\.dsh\/\.credentials\.yaml\}:\/user-config\/.credentials.yaml:ro/, 'the live credentials document mounts read-only too — marketplace grants ride it (#629: "use its configuration AND CREDENTIALS")')
  assert.match(entry, /credentials: USER DOCUMENT adopted \(mode 600, contents not logged\)/, 'the entrypoint adopts the credential doc at 600 and never logs it')
})

test('#629: published ports bind host loopback — web via socat forwarder, gateway inside-out', () => {
  const compose = stripComments(read('compose.yml'))
  const mappings = [...compose.matchAll(/^\s*-\s*"([^"]+:8765|[^"]+:3090)"/gm)].map((m) => m[1]!)
  assert.ok(mappings.length >= 1, 'web + gateway port mappings expected')
  for (const map of mappings) assert.match(map, /^127\.0\.0\.1:/, `"${map}" must publish on host loopback only (the API executes code)`)
  const entry = read('docker-entrypoint.sh')
  // dsh refuses 0.0.0.0 (host RC safety): the web role bridges published→loopback.
  assert.match(entry, /socat TCP-LISTEN:"\$DSH_PROXY_PORT",fork,reuseaddr "TCP:127\.0\.0\.1:\$DSH_PORT"/, 'web role runs the container-local forwarder')
  assert.match(entry, /DSH_GATEWAY_BIND="\$\{DSH_GATEWAY_BIND:-0\.0\.0\.0\}"/, 'gateway binds wildcard INSIDE the namespace (measured: loopback bind + published port = RST from the host)')
})

test('#629: web owns the repo workspace; the gateway gets its OWN volume workspace', () => {
  const compose = read('compose.yml')
  const webSection = compose.slice(compose.indexOf('dsh-web:'), compose.indexOf('dsh-agent-api:'))
  const gwSection = compose.slice(compose.indexOf('dsh-agent-api:'), compose.indexOf('dsh-test:'))
  assert.match(webSection, /\.\.\/\.\.\/:\/workspace/, 'live web sessions run in THIS repo (real chapters on real code)')
  assert.match(gwSection, /dsh-sdk-workspace:\/workspace/, 'hosted children use a separate volume — one store must never serve two registries (#620 writers-lesson)')
})

test('#629: gateway token handling — pin or generate+persist, never boot anonymous', () => {
  const entry = read('docker-entrypoint.sh')
  assert.match(entry, /GATEWAY_TOKEN was empty — generated and persisted/, 'generation path exists')
  assert.match(entry, /umask 077\s+printf '%s\\n' "\$GATEWAY_TOKEN" > "\$DSH_HOME\/gateway\.token"/, 'the generated token lands mode-600 in the sdk home volume')
  assert.match(entry, /GATEWAY_TOKEN was empty|reuse/, 'no silent unauthenticated surface')
})

test('#629: provider defaults are REAL (qwen-token-plan / qwen3.8-flash) in compose and entrypoint', () => {
  const compose = read('compose.yml')
  assert.match(compose, /LLM_PROVIDER: \$\{LLM_PROVIDER:-qwen-token-plan\}/)
  assert.match(compose, /LLM_MODEL: \$\{LLM_MODEL:-qwen3\.8-flash\}/)
  const entry = read('docker-entrypoint.sh')
  assert.match(entry, /LLM_PROVIDER="\$\{LLM_PROVIDER:-qwen-token-plan\}"/, 'template-mode default is the real provider, not local')
  assert.match(entry, /LLM_MODEL="\$\{LLM_MODEL:-qwen3\.8-flash\}"/)
})

test('#629: template-mode patch composition avoids the self-redirect trap (tmp+mv)', () => {
  const entry = read('docker-entrypoint.sh')
  assert.match(entry, /\} > "\$profile_dir\/cordis\.patch\.yml\.tmp"\s+mv "\$profile_dir\/cordis\.patch\.yml\.tmp" "\$profile_dir\/cordis\.patch\.yml"/,
    'the composed block must land in a tmp file — a { } redirect to the SAME file the block cats produces an empty patch (measured while writing #629)')
})

// ── durable lessons, re-pinned against the new surface ───────────────────────

test('regression: dsh-web launches with the 0.2.x launcher form, loopback bind, and the overlay patch (#19, #629)', () => {
  const entry = read('docker-entrypoint.sh')
  assert.doesNotMatch(entry, /dsh --profile web web/, 'the 0.2.x launcher rejects "--profile web web" (too many arguments)')
  assert.match(entry, /exec dsh --profile web --patch "\$PROFILE_DIR\/container-overlay\.yml" --host/, 'web boots the canonical launcher form (--profile <name> --patch <overlay> --host/--port — measured parse on the installed bin)')
  assert.doesNotMatch(entry, /exec dsh --patch [^"]*" web/, '--patch must not precede a bare subcommand (that form demands --profile and died live)')
  assert.match(entry, /DSH_HOST="\$\{DSH_HOST:-127\.0\.0\.1\}"/, 'default DSH_HOST must be loopback; 0.0.0.0 aborts the boot')
  assert.match(entry, /mkdir -p "\$profile_dir"/, 'the profile dir is created before writing its patch (bind-wiped homes hit this)')
})

test('regression: healthchecks probe something that can go green on host 0.2.x (#19, #629)', () => {
  const dockerfile = read('Dockerfile')
  const compose = read('compose.yml')
  for (const [name, text] of [['Dockerfile', dockerfile], ['compose.yml', compose]] as const) {
    assert.doesNotMatch(text, /curl[^\n]*\/api\/health/, `${name} still probes /api/health, which 404s on host 0.2.x`)
    assert.doesNotMatch(text, /curl -fsS[^\n]*(localhost|127\.0\.0\.1):3080\//, `${name} probes the SPA index over HTTP, which 401s pre-auth`)
  }
  // compose web probe rides the FORWARDER port (#629): green means the exact
  // path a host browser takes (published port → proxy → loopback dsh) is alive.
  assert.match(compose, /connect\(3090,\\"127\.0\.0\.1\\"/, 'compose web healthcheck TCP-probes the forwarder port 3090')
  assert.match(dockerfile, /HEALTHCHECK[\s\S]{0,700}require\(\\"net\\"\)[\s\S]*connect\(3080,\\"127\.0\.0\.1\\"/, 'Dockerfile keeps a TCP fallback probe for the web role')
})

test('regression: profile package.json survives the legacy builder (#19)', () => {
  const dockerfile = read('Dockerfile')
  assert.doesNotMatch(dockerfile, /RUN cat > .*package\.json <</, 'heredoc in a continued RUN writes an empty file on the legacy builder')
  assert.match(dockerfile, /RUN printf .* > "\$\{PROFILE_DIR\}\/package\.json"/, 'profile manifest must be written with single-line printf')

  const entry = read('docker-entrypoint.sh')
  assert.match(
    entry,
    /\$DSH_HOME\/profiles"\/\*\/package\.json[\s\S]*\[ ! -s "\$p" \][\s\S]*rm -f/,
    'entrypoint must delete a zero-byte manifest so app-boot re-initializes it',
  )
})

test('regression: no volume on the credentials file path; entrypoint seeds mode 600 (#25)', () => {
  const compose = read('compose.yml')
  // #25 lesson, precise: a NAMED VOLUME at a file path arrives as a mode-755
  // DIRECTORY and credentials-local refuses it (death loop). A read-only BIND of
  // the real file is different and REQUIRED since #629 (marketplace grants).
  assert.doesNotMatch(compose, /^\s*-\s*[A-Za-z0-9_-]+:\/dsh-home\/.credentials\.yaml/m, 'no NAMED VOLUME may sit on the credentials file path')
  const entry = read('docker-entrypoint.sh')
  assert.match(entry, /umask 077[\s\S]*chmod 600 "\$CREDENTIALS_FILE"/, 'entrypoint seeds .credentials.yaml owner-only (600)')
})

test('#629 SECURITY: the entrypoint never echoes key VALUES — only configured/NOT-SET states', () => {
  const entry = read('docker-entrypoint.sh')
  const bad = entry.split('\n').filter(l =>
    /echo/.test(l) && /(QWEN_TOKEN_PLAN_API_KEY|TINYFISH_API_KEY)/.test(l) &&
    /\$\{(QWEN_TOKEN_PLAN_API_KEY|TINYFISH_API_KEY):-/.test(l))
  assert.deepEqual(bad, [], 'a ${KEY:-default} expansion in an echo prints the WHOLE key when set (the leak this row bans):\n' + bad.join('\n'))
  const safe = entry.split('\n').filter(l => /echo/.test(l) && /QWEN_TOKEN_PLAN_API_KEY/.test(l))
  assert.ok(safe.length >= 2, 'the states must still be reported (configured/NOT-SET)')
})

// ── the daily-loop surface ───────────────────────────────────────────────────

test('#629: dev.sh exposes the daily loop and refuses boot without the key', () => {
  const sh = read('dev.sh')
  for (const verb of ['up)', 'url)', 'token)', 'proof)', 'test)', 'logs)', 'down)']) {
    assert.ok(sh.includes(verb), `dev.sh missing subcommand ${verb.replace(')', '')}`)
  }
  assert.match(sh, /QWEN_TOKEN_PLAN_API_KEY is not in your environment/, 'refuses the no-credential boot with a named reason')
  assert.match(sh, /external-proof\.mjs/, 'the proof verb wires to the shipped script')
})

test('#629: the live-model test surface exists — npm script + external proof', () => {
  const pkg = JSON.parse(readFileSync(join(DIR, '../../package.json'), 'utf8')) as { scripts: Record<string, string> }
  assert.match(pkg.scripts['test:e2e:live'] ?? '', /E2E_MODEL=live/, 'the repo offers a live-model e2e entry')
  assert.ok(existsSync(join(DIR, 'external-proof.mjs')), 'external-proof.mjs ships: a dependency-free host-side client of the gateway')
})
