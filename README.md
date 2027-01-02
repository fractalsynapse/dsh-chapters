# dsh-chapters

**Long memory for local AI: a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
plugin that archives agent conversations as verbatim chapters, continues sessions from a Table of
Contents at zero inference-token cost, and turns that archive into a shared, searchable knowledge
pool.** Published on npm as [`@fractalsynapse/dsh-chapters`](https://www.npmjs.com/package/@fractalsynapse/dsh-chapters);
source at [fractalsynapse/dsh-chapters](https://github.com/fractalsynapse/dsh-chapters).

> **All documentation lives on the documentation site — this README is a doorway, not a duplicate.**
> ### 📖 https://fractalsynapse.github.io/dsh-chapters/

## Supported DSH host versions

Every published Deepseek Session Harness version **from 0.2.0 up** gets the real test suites
run against it, per version: the runner `scripts/matrix-run.mts` swaps the whole
`@deepseek-ai/dsh-*` family to that version and runs the legs, and the
`.github/workflows/host-matrix.yml` workflow (nightly + manual dispatch) assembles the table
below from the executed verdicts — per version BOTH planes: the deterministic suites
(unit+integration) AND the compose probe (does a new chapters session actually compose on
that host, #454), rendered side by side so suite-green never stands alone. Each nightly
refresh also commits the per-version verdict JSONs under `matrix-verdicts/` as durable
receipts cross-checked against the table, and a liveness sentinel in CI reddens if the
sweep nightly itself dies (#455). GitHub registers scheduled workflows only from the default
branch, so the nightly fires once the next release carries `host-matrix.yml` to `main`; until
then the table is refreshed by sweep runs of the committed code. Either way the line above the
table names the plane that actually executed the sweep — a verdict is only ever as good as the
run that produced it, and which run that was is part of the record.

The unit leg includes installed-host seam checks: it resolves the cell's real host package tree
for every runtime host import, exercises the plugin's actual `appendPluginRecord` writer across
both published kernel layouts (monolithic `dsh-session` and split `dsh-session-store`), commits a
record into a real `Session` from that generation, and awaits the real projection registration.
A newer host line that moves or renames one of those seams fails the cell before the table can
call it supported (#768). The compose/boot leg additionally requires the plugin's own
`[chapters-push] transport LIVE` boot witness on hosts that expose `appendPluginRecord`, so a
version that composes a chapters session but cannot deliver prompt suggestions fails as
`fail-push`. The Suggested Next Step bar specifically needs that plugin-record seam (host
`0.2.1-alpha.2`+); the other chapters features cover the 0.2.0+ block.

<!-- versions:begin -->

> Regenerated from the verdicts of the host-matrix GitHub Actions workflow on 2027-01-02 11:46 UTC — real test-suite legs per version with the whole hat family re-resolved. Verdicts from REAL runs, not compose probes.

| DSH host version | Verdict | Real-leg results | Last run (UTC) |
|---|---|---|---|
| 0.2.0-rc.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.0-rc.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-alpha.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-alpha.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-alpha.3 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-alpha.4 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-alpha.5 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-rc.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-rc.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-rc.3 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-rc.4 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.1-rc.5 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.2-alpha.2 | ❌ fail — declared dead (#553): preset mount crashes in host code | unit:✅ integration:✅ compose:❌ | 2027-01-02 |
| 0.2.2-alpha.3 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.2-rc.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.2-rc.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.2-rc.3 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.2-rc.4 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.2-rc.5 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.3-alpha.1 | ❌ fail — declared dead (#553): server never boots from a clean tree | unit:✅ integration:✅ compose:❌ | 2027-01-02 |
| 0.2.3-alpha.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.3-alpha.3 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.2.3-alpha.4 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.3.0-alpha.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.3.0-rc.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.3.0-rc.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.3.0-rc.3 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.3.0-rc.4 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.3.0-rc.5 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.4.0-alpha.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.4.0-alpha.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.4.0-alpha.3 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.4.0-rc.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.4.0-rc.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.4.1-alpha.1 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |
| 0.4.1-alpha.2 | ✅ supported | unit:✅ integration:✅ compose:✅ | 2027-01-02 |

<!-- versions:end -->

## Install (the whole setup)

```bash
dsh plugin --profile web add @fractalsynapse/dsh-chapters      # install into your harness profile
dsh plugin --profile web update @fractalsynapse/dsh-chapters   # keep current — restart `dsh web` after
```

`--profile <name>` is required on every `dsh plugin` command (`web` = the browser harness profile).
After restart you have the fork button, eight agent tools, twelve `/chapters-*` commands (through
`0.2.17`, including `/chapters-remove`) — and the optional `chapters` preset that routes `/compact`
through the zero-token engine.

## Find the right page for your question

| You want to… | Go to |
|---|---|
| understand what this is / why (the ten benefits) | [Home → “What it gives you”](https://fractalsynapse.github.io/dsh-chapters/) |
| install, upgrade, uninstall, verify provenance | [§23 Install, upgrade, provenance](https://fractalsynapse.github.io/dsh-chapters/operations/install/) |
| run your first compaction/continuation | [§1 Quickstart](https://fractalsynapse.github.io/dsh-chapters/start/quickstart/) → [§2 Your first continuation](https://fractalsynapse.github.io/dsh-chapters/start/first-continuation/) |
| link a shared knowledge pool (git or TreeDX) | [§3 Link a knowledge pool](https://fractalsynapse.github.io/dsh-chapters/start/link-pool/) · [§10 The pool](https://fractalsynapse.github.io/dsh-chapters/knowledge/pool/) |
| run any command — exact syntax, scope, outputs | [§15 Commands](https://fractalsynapse.github.io/dsh-chapters/reference/commands/) |
| delete a bad chapter (the wrong-project prompt) | [§15 Commands → `/chapters-remove`](https://fractalsynapse.github.io/dsh-chapters/reference/commands/#chapters-remove--delete-a-bad-chapter-for-real) |
| know what the agent-facing tools do | [§16 Agent tools](https://fractalsynapse.github.io/dsh-chapters/reference/tools/) |
| tune a threshold, budget, or trigger | [§17 Configuration](https://fractalsynapse.github.io/dsh-chapters/reference/configuration/) |
| understand *why not summaries* / the economics | [§5 Why not summaries?](https://fractalsynapse.github.io/dsh-chapters/concepts/why-not-summaries/) |
| read the design rules the system won't break | [§6 The four invariants](https://fractalsynapse.github.io/dsh-chapters/concepts/invariants/) |
| the theory behind retrieval-over-compression (RLM) | [§8 Recursive context theory](https://fractalsynapse.github.io/dsh-chapters/concepts/recursive-context/) |
| propose/approve rules for agents | [§13 Rules & governance](https://fractalsynapse.github.io/dsh-chapters/knowledge/rules/) |
| let a second model propose your next prompt | [§28 Prompt recommendations](https://fractalsynapse.github.io/dsh-chapters/concepts/prompt-recommendations/) |
| debug something (“seems broken, is it?”) | [§4 FAQ & troubleshooting](https://fractalsynapse.github.io/dsh-chapters/start/faq/) |
| prompt-cache / llama.cpp behavior | [§21 Cache behavior on llama.cpp](https://fractalsynapse.github.io/dsh-chapters/evidence/llamacpp-cache/) |
| see measured results (production run + benchmarks) | [§19 Benchmarks](https://fractalsynapse.github.io/dsh-chapters/evidence/benchmarks/) · [§20 Field study](https://fractalsynapse.github.io/dsh-chapters/evidence/field-study/) |
| compare with other memory approaches | [§22 The alternatives, compared](https://fractalsynapse.github.io/dsh-chapters/evidence/comparison/) |
| check security/privacy boundaries | [§27 Security & privacy](https://fractalsynapse.github.io/dsh-chapters/operations/security/) |
| release history & known-fixed incidents | [§26 Changelog](https://fractalsynapse.github.io/dsh-chapters/operations/changelog/) |
| **develop the plugin itself** | [§24 Developing](https://fractalsynapse.github.io/dsh-chapters/operations/development/) → the engineering specs below |

## Developing / contributing

Three ways to set up a development environment — pick whichever fits your workflow:

| Mode | Best for | Command |
|------|----------|---------|
| **Centralized** (your live profile) | Day-to-day development on your main machine | `./dev/install/install.sh && dsh web` |
| **Compartmentalized** (isolated DSH_HOME) | Testing changes without touching your live sessions | `DSH_HOME=/tmp/dsh-dev ./dev/install/install.sh` |
| **Containerized** (full stack) | Isolated platform with vLLM + Playwright + Chromium | `cd dev/install && docker compose up -d` |

All three install the same plugin set: dsh-chapters, [dsh-codegraph](https://github.com/jiangzhenguo/dsh-codegraph)
(structural code search via pre-indexed AST graph), and dsh-tinyfish-search. Full details in
[`dev/install/README.md`](dev/install/README.md). The containerized stack additionally ships its own
vLLM model server (Qwen3-4B-AWQ with inference + systemone endpoints), a DSH Web UI service, and a
CI-capable test runner — everything runs locally with no external API keys required.

The site's Part VI covers the daily loop; the repository itself holds the engineering truth for agents:

- **[`AGENTS.md`](AGENTS.md)** — working spec for AI agents developing this repo (invariants, budget, hard rules)
- **[`docs/`](docs/)** — deep specs: `contract.md` (host API facts), `architecture.md` (mechanics), `development.md` (build/test loop + tape system), `verify.md` (every claim's procedure), `knowledge-repo.md` (design record), `host-compaction-seam.md`, `provider.md`
- **[`dev/install/`](dev/install/)** — installer, containerized platform, and local-llm skill
- **benchmarks**: `npm run bench` — three arms, local model, never CI ([protocol](benchmarks/README.md))

Feature requests and bugs: [open an issue](https://github.com/fractalsynapse/dsh-chapters/issues) —
measured reports get measured answers.

## License

Apache-2.0 — see [LICENSE](LICENSE). Your conversations, chapters, and knowledge pools stay yours.
