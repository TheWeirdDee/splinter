<div align="center">

<img src="web/assets/og.png" alt="Splinter: find the case inside the MCP failure" width="720">

# Splinter

**When an MCP tool works in one client and Kiro never calls it, Splinter proves it, shrinks it, and hands you a reproduction that was re-run from a clean install.**

**Try it now:** [splinter-production-79c2f415.up.railway.app](https://splinter-production-79c2f415.up.railway.app/) · **Watch:** [3-minute demo on YouTube](https://youtu.be/gi5jqE3SZPA)

run one of three live Kiro compatibility checks on the [public site](https://splinter-production-79c2f415.up.railway.app/investigate), no sign-up. None of these cases reproduces a failure on kiro-cli 3.8.1, so they end at a verdict and produce no reduced case or ZIP. Reduction, Kiro Crew and the verified ZIP run only when a failure reproduces; Crew takes part only in local runs with a Crew gateway.

[![Checks](https://github.com/TheWeirdDee/splinter/actions/workflows/ci.yml/badge.svg)](https://github.com/TheWeirdDee/splinter/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-c8f560.svg)](LICENSE)
[![Node 22+](https://img.shields.io/badge/node-22%2B-ff8a1f.svg)](package.json)
[![Verified on kiro-cli 3.8.1](https://img.shields.io/badge/verified%20on-kiro--cli%203.8.1-7c5cff.svg)](#what-splinter-verified)

[**Live app**](https://splinter-production-79c2f415.up.railway.app/) · [**Demo video**](https://youtu.be/gi5jqE3SZPA) · [Evidence](https://splinter-production-79c2f415.up.railway.app/evidence) · [Docs](https://splinter-production-79c2f415.up.railway.app/docs) · [Run it locally](#run-it-locally) · [How it works](#how-it-works)

</div>

---

## The problem

You build an MCP server. The official MCP SDK client lists your tool and calls it. Kiro connects to the same server and calls *other* tools from it, but never yours. Is it your schema? A description field? Kiro? You can't tell, because the evidence is a chat transcript and the failing tool definition is 400 lines long.

## What Splinter does

1. **Compares** the official MCP TypeScript SDK client and real `kiro-cli` against the same probe server, in fresh paired runs.
2. **Reads the truth from the server's own log.** Whether Kiro called a tool is decided by the JSON-RPC the probe server received, never by what the model says it did. A control tool proves Kiro was working; a non-call only counts when the control was called.
3. **Asks Kiro Crew** (local runs with a Crew gateway) for a first cut: a tool-free sub-agent proposes which parts of the tool list to remove, and Splinter validates the proposal before trying it.
4. **Reduces** the tool list with delta debugging while the same failure holds, then re-verifies the smallest case in fresh runs.
5. **Exports** a ZIP, scans it for secrets, installs it in an empty directory and runs it again. Only a package that passes that clean-room run is offered for download.

When a run is not comparable (an auth error, a timeout, different protocol versions, traffic it can't attribute to Kiro), Splinter says **unresolved** instead of guessing.

## What Splinter verified

The CLI runs below used real `kiro-cli 3.8.1` (client `kiro 0.66.145`, MCP protocol `2026-07-28`) against the official MCP TypeScript SDK `2.4.0`, three paired runs each. #10830 was also run in the Kiro IDE, the surface it was reported against. Each row links to the committed evidence file written from the finished runs.

| Case | Source | Result | Evidence |
|---|---|---|---|
| Basic stdio compatibility | Splinter lab case | **No divergence.** Both clients called the target in 3/3 pairs. | [`evidence.json`](cases/basic-stdio/evidence.json) |
| Root-level `oneOf` in `outputSchema` | [kirodotdev/Kiro#10830](https://github.com/kirodotdev/Kiro/issues/10830) | **Not reproduced in kiro-cli 3.8.1 or Kiro IDE 1.4.154.** The report was against IDE 1.0.309 on Windows 11. kiro-cli called the tool in 3/3 pairs; Kiro IDE 1.4.154 on Windows 11 called it in 3/3 runs (prompt pasted by hand into new IDE chats, calls read from the server log). | [`evidence.json`](cases/kiro-10830-output-oneof/evidence.json), [IDE](evidence/kiro-ide-kiro-10830-output-oneof.json) |
| Long argument sent as a JSON string | [kirodotdev/Kiro#12581](https://github.com/kirodotdev/Kiro/issues/12581) | **Not reproduced in kiro-cli 3.8.1** on `qwen3-coder-next` (3/3 pairs) or in 5 extra probes on `qwen3-coder-next` and `minimax-m2.1` (the report was against kiro-cli 3.5.0). | [`evidence.json`](cases/kiro-12581-string-args/evidence.json) |
| Kiro Crew proposal (separate check) | Real Crew task `76edf38479732366` | **Validated.** The `splinter-reducer` sub-agent returned a proposal that Splinter's parser accepted (0.03 credits). | [`crew-check.json`](evidence/crew-check.json) |

No Kiro defect is claimed. For the two reported issues, the result is a **verified absence in the recorded client builds**, which is itself useful: it tells the reporter and the Kiro team which builds no longer show the behaviour, with a re-runnable case attached.

### What else was tried

To find a failure that reproduces in current Kiro (so the public site could show reduction and export live), these were screened against kiro-cli 3.8.1 with paired probes on 4 December 2026. Kiro called the target in every one:

- **Tool names:** dots, slashes, spaces, colons, `$`, `@`, a leading digit, unicode, emoji, realistic names of 64–128 characters, hex, UUID and base64 suffixes. Names of 100+ repeated characters were missed in some runs and called in others (kiro-cli loads tool schemas on demand and the model must retype the exact name), which is flaky, not reproducible.
- **Schemas and metadata:** top-level `anyOf`/`oneOf`/`allOf` in `inputSchema`, `$ref`/`$defs`, draft 2020-12 `$schema`, property keys with spaces or 78 characters, union types, lookahead patterns, a `required` key with no property, `destructiveHint`, differing titles, a 24 KB description, a 1,500-value enum, and 150 or 195 tools on one server.

The full list is in [the spec tasks](.kiro/specs/splinter/tasks.md). The public cases therefore end at **No divergence**; reduction and the verified ZIP are shown with a labelled test fixture in the docs and demo.

### Found along the way

Running against real Kiro surfaced problems that fixture tests could not:

- **A false "never called" verdict.** kiro-cli 3.8.1 speaks the stateless MCP `2026-07-28` protocol, which has no `initialize` handshake. Splinter originally identified Kiro only from that handshake, so a run where Kiro *did* call the tool looked like a clean non-call. Kiro is now identified from per-request `clientInfo`, and a run with no attributable traffic is `unattributed`, never a failure.
- **Mixed protocol versions are refused.** With the reference on `2025-11-25` and Kiro on `2026-07-28`, Splinter reported *inconclusive* instead of comparing unlike things. Cases now pin the modern reference.
- **Kiro's agent upgrade widens permissions.** `kiro-cli agent upgrade` adds `fs_read ./** allow` to an agent declared with no tools, even when it already has an empty rule list. Splinter's reducer agent now carries an explicit deny, which the upgrade leaves untouched, and a test guards it. ([agent file](.kiro/agents/splinter-reducer.json))

## Try it

### On the live site

The [public workspace](https://splinter-production-79c2f415.up.railway.app/investigate) runs the three evidenced cases live against real `kiro-cli 3.8.1` on the server. Pick a case and press **Run investigation**; no account or install is needed, because the operator's Kiro account pays for the runs. One investigation runs at a time (a second visitor watches the same run) and each address can start a few per hour: the host has 1 GB of memory, and three investigations at once timed out inside Kiro. If Kiro ever refuses the server's account in a run, the workspace says so, pauses new runs for five minutes and then retries. The [evidence page](https://splinter-production-79c2f415.up.railway.app/evidence) shows the recorded results.

### Run it locally

You need Linux, macOS or WSL, Node.js 22+, and Kiro CLI signed in. Each paired run uses one Kiro model turn from your account.

```bash
curl -fsSL https://cli.kiro.dev/install | bash && kiro-cli login

git clone https://github.com/TheWeirdDee/splinter ~/splinter
cd ~/splinter
npm ci --ignore-scripts
cp .env.example .env              # local-only defaults; never commit .env
node --env-file=.env server/index.mjs
```

Open <http://localhost:8080/investigate>, choose **Basic stdio compatibility** and press **Run investigation**. Expect **No divergence reproduced** after three paired runs: Kiro calls the tool just like the reference, so there is nothing to reduce and no ZIP is produced. That is the correct outcome for this case.

> **On WSL**, clone into the Linux filesystem (`~/splinter`), not `/mnt/c`. Loading `node_modules` across `/mnt/c` can take over 20 seconds, longer than Kiro's MCP startup timeout, and shows up as `startup_failed`.

Set `SPLINTER_KIRO_MODEL=qwen3-coder-next` in `.env` to use the cheapest model.

### Investigate your own MCP server

```bash
node scripts/import-case.mjs --config ./mcp.json --server my-server \
  --id my-case --target the_tool_kiro_skips --control a_safe_tool
```

The first run only prints a review: executable, arguments, working directory, and the two tools that will be called. Nothing starts. Repeat with `--approve-startup --approve-calls` once you've reviewed it, then start the server with `SPLINTER_CASES_DIR=.data/cases`. Credentials must be environment references such as `${SERVICE_TOKEN}`; literal secrets are refused. Both clients reach your server through a stdio bridge, so compare bridged and direct behaviour before attributing a defect.

## How it works

```mermaid
flowchart LR
  C[Case: tool list + target + control] --> P[Probe server<br/>logs every JSON-RPC]
  P --> R[Official MCP SDK client]
  P --> K[kiro-cli headless]
  S0[Sentinel server<br/>one liveness tool] --> K
  R & K --> V{Predicate<br/>reference calls target,<br/>Kiro is live,<br/>Kiro never calls target}
  V -- same failure x3 --> W[Kiro Crew proposal] --> D[Delta debugging<br/>+ single-unit checks]
  D --> F[Re-verify in fresh runs] --> E[Export ZIP<br/>clean-room install + rerun]
  V -- no divergence / unresolved --> X[Stop and report]
```

- **Predicate.** The reference lists and calls the target; in the same comparable run Kiro requests the tool list, proves it is working, and never calls the target. All repetitions must agree; anything mixed is unresolved.
- **Two kinds of failure.** Kiro gets the server under test *and* a separate sentinel server with one fixed tool. If Kiro calls the control but not the target, one tool is being skipped. If Kiro calls the sentinel but neither the control nor the target, it dropped the **whole tool list** of the server under test (the failure [#10830](https://github.com/kirodotdev/Kiro/issues/10830) describes), and the verdict is recorded with scope `whole_list`. If Kiro calls nothing at all, the run is unresolved.
- **Units.** Removable pieces are whole tools, fields of the target (`description`, `title`, `annotations`, `outputSchema`), input properties and schema nodes. The target and control are always protected.
- **Crew.** The sub-agent sees sanitised evidence and the exact list of allowed unit IDs, has no tools, and its answer is parsed as untrusted JSON. An unavailable Crew is recorded and the reducer continues alone.
- **Outcomes.** `completed_reproduced` (verified package), `completed_candidate` (reduced, package not verified), `completed_no_divergence`, `inconclusive`, `cancelled`, `failed`.

## Deploy

The Dockerfile installs a pinned `kiro-cli` (build arg `KIRO_VERSION`, default `3.8.1`), runs as the unprivileged `node` user, keeps data in `/data` and exposes a health check on `/api/health`.

```bash
docker build -t splinter .
docker run -p 8080:8080 -v splinter-data:/data splinter
docker exec -it <container> splinter-kiro-login   # once: device-flow sign-in, kept on the volume
```

The public deployment runs this image on Railway in `SPLINTER_MODE=public`: only cases marked `"hosted": true` can run, and history, deletion and run controls are disabled. A container can't open a browser, so sign Kiro in once with `railway ssh` → `splinter-kiro-login` (device flow: approve a code from any device). The session is kept on the `/data` volume; runs spend that account's credits. Without SSH, sign in once on any machine with a dedicated `HOME`, then set `KIRO_AUTH_SEED` to `gzip -c ~/.local/share/kiro-cli/data.sqlite3 | base64 -w0` from that login; the entrypoint applies it once and Splinter never sees the variable. Remove it after the first start. A run that sees Kiro refuse the account logs `kiro account refused` and posts to `SPLINTER_ALERT_WEBHOOK` if set. To check that the hosted session still has model access, and to recover it, follow the [hosted session runbook](https://splinter-production-79c2f415.up.railway.app/docs#hosted-session). `KIRO_API_KEY` from the host's secret store also works on plans that issue one. Full configuration is in the [docs](https://splinter-production-79c2f415.up.railway.app/docs#configuration) and [`.env.example`](.env.example).

## Verify it yourself

```bash
npm test                    # unit, server and fixture-pipeline tests (integration needs POSIX)
npm run check               # syntax, case definitions, lockfile pins, secret scan
npm run check:runtime       # one real two-tool Kiro probe (uses credits)
npm run check:release       # evidence for 3 cases (1 independently sourced) + a real Crew proposal
```

| Script | What it does |
|---|---|
| `scripts/probe-case.mjs <case>` | One real Kiro probe of a case, no reference or reduction. |
| `scripts/record-evidence.mjs --data <dir> --run <id>` | Writes `cases/<id>/evidence.json` from a finished real run. Refuses fixture clients, unresolved outcomes and cases changed since the run. |
| `scripts/crew-check.mjs [case]` | Sends one real proposal task to a running Crew gateway and records the validated reply in `evidence/crew-check.json`. |
| `scripts/record-ide-evidence.mjs --case <id> --workspace <dir> --ide-version <x.y.z>` | Records real Kiro IDE runs (prompt pasted into new IDE chats) from the probe server log, each paired with a fresh reference run, as `evidence/kiro-ide-<case>.json`. |

CI runs the tests, checks and `npm audit` on every push. Integration tests replace Kiro with a labelled fixture (`test/fixtures/fake-kiro.mjs`); they prove the machinery, not Kiro's behaviour. Real-Kiro claims come only from the evidence files.

## Project layout

```
engine/            probe server, reference client, Kiro and Crew adapters, predicate, reducer, export
server/            HTTP API with streamed events, single-writer run store, Crew native entry
web/               landing page, docs, investigation workspace and evidence view
cases/             case definitions (case.json, spec.json) and recorded evidence.json
evidence/          recorded Kiro Crew check and Kiro IDE observation (with its raw server log)
export-template/   pinned standalone runner shipped inside reproduction ZIPs
scripts/           import, probes, evidence recording and release gate
.kiro/             spec, Crew reducer agent, development agent with hooks, steering rules
app.json, ui/      Kiro Crew app manifest and UI
```

## Where Kiro is required

Splinter is a tool *for* Kiro and cannot do its job without it:

- **Kiro CLI is the client under test.** Every investigation runs real `kiro-cli` headless. Without a signed-in Kiro CLI the readiness check fails and nothing runs; there is no substitute client.
- **Kiro IDE observations are recorded separately.** The IDE has no headless mode, so the probe prompt is pasted into new IDE chats and `scripts/record-ide-evidence.mjs` reads the calls from the same server log. An IDE record is never CLI output relabelled.
- **Kiro Crew proposes the first cut (local runs).** During reduction a tool-free Crew sub-agent (`splinter-reducer`) proposes what to remove first, and Splinter validates it. The hosted site has no Crew gateway. In the local workspace, **Open Kiro Crew to approve** takes you to the dashboard: approve the task, or turn on **Trust** for that session once so later tasks start on their own.
- **Kiro configuration ships in the repo.**
  - **Spec:** `.kiro/specs/splinter/` (requirements in EARS form, design mapped to the code, tasks with open items left unchecked). It was written on 4 December 2026 from the private PRD that drove the build, as the working spec for further development; the PRD itself stays out of the repo.
  - **Agents:** `splinter-reducer.json` is the tool-free Crew agent used at run time. `splinter-dev.json` is the development agent: `kiro-cli chat --v3 --agent splinter-dev`.
  - **Hooks** (on `splinter-dev`): `agentSpawn` puts the case/check summary and `git status` into context; two `preToolUse` hooks (`write`, `shell`) run [`scripts/hooks/guard-evidence.mjs`](scripts/hooks/guard-evidence.mjs) and block any hand edit of recorded evidence; `stop` runs the checks and tests after each turn. Both guards were exercised against real kiro-cli 3.8.1, which reported the write as blocked by the hook.
  - **Steering:** `.kiro/steering/evidence.md` (always included).
  - `app.json` and `ui/` package Splinter as a Kiro Crew app.

Without a signed-in Kiro CLI, Splinter can only show pages and the evidence Kiro already produced.

## Scope

- **stdio servers, compared against the official TypeScript SDK.** Imported Streamable HTTP servers are reached through a stdio bridge, so compare bridged and direct behaviour before attributing a defect.
- **What a result means.** Splinter proves *that* Kiro did not call a tool under recorded conditions (client build, model, protocol), from the server's own log. Why is for the Kiro team; the verified reproduction is what you hand them.
- **Live runs on a server need a signed-in Kiro CLI.** `splinter-kiro-login` signs it in once with Kiro's device flow; `KIRO_API_KEY` also works on plans that issue one. Runs spend that account's credits.
- One host and one writer for the run store; secret scanning in exports is defence in depth.

See [SECURITY.md](SECURITY.md) for the security model and how to report a vulnerability.

## License

MIT. Third-party notices are in `web/assets/`. Splinter is not affiliated with or endorsed by Kiro or AWS.
