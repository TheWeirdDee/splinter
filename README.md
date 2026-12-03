# Splinter

Compare MCP tool calls under the official MCP SDK client and Kiro CLI, test smaller tool-definition cases, and export a dependency-bound reproduction after a clean install and rerun. An observed non-call does not prove a tool was hidden or establish vendor fault.

Live: https://splinter-production-79c2f415.up.railway.app (public mode on Railway; pages, docs and workspace. It has no Kiro API key, so it cannot run investigations and reports Kiro as not authenticated.)

Status: `npm run check:release` passes in the verified-absence scope. Three cases carry recorded real-run evidence from kiro-cli 3.8.1, two of them from publicly reported Kiro issues that did not reproduce, and one real Kiro Crew proposal is recorded. Fixture tests do not prove actual Kiro/Crew compatibility.

## Local setup

Use Linux, macOS or WSL, Node 22+, npm, and an authenticated Kiro CLI with MCP access. Native Windows can serve pages and run unit tests; target runs require POSIX process groups. Investigations consume your Kiro credits.

On WSL, keep the checkout on the Linux filesystem (for example `~/splinter`), not under `/mnt/c`. Loading `node_modules` across `/mnt/c` can take over 20 seconds, which exceeds Kiro's MCP startup timeout and is reported as `startup_failed`.

```bash
npm ci --ignore-scripts
cp .env.example .env
# Review .env; use loopback and a writable data directory.
node --env-file=.env server/index.mjs
```

Open `http://localhost:8080/investigate`, choose a case, review target/control, and start. Readiness checks platform, CLI, authentication and harness flags. Governance, model availability and credits can still fail during actual execution. `npm run check:runtime` performs a bounded real two-tool probe.

The Crew app registers the tool-free `splinter-reducer` agent. Set gateway configuration in host secret storage. An unavailable Crew contribution is recorded; the reducer continues, without claiming Crew participation.

## Import a private integration

Public mode never accepts configurations. Prepare Kiro-compatible JSON with the selected server. Environment values must be references such as `${SERVICE_TOKEN}`; credential literals are refused.

```bash
node scripts/import-case.mjs --config ./mcp.json --server my-server \
  --id my-local-case --target target_tool --control safe_control
```

This prints a review without starting anything. Review executable/argv or URL, working directory, and arguments. Repeat with `--approve-startup --approve-calls` only if authorized. The spec defaults to the modern reference era that current Kiro negotiates; add `--legacy-reference` for older servers. Optional JSON argument files use `--target-args` and `--control-args`. Import performs live discovery, not calls. Investigations repeatedly call the two selected tools; choose safe, repeatable operations.

```bash
SPLINTER_CASES_DIR=.data/cases node --env-file=.env server/index.mjs
```

Both clients see a stdio bridge to the upstream server. Streamable HTTP is supported upstream, but this is not direct HTTP Kiro-client equivalence. The bridge can change behavior; compare direct versus bridged behavior before attributing a defect. Export retains declared dependencies and environment references; unsafe values or paths block it.

## Lifecycle and evidence

The web workspace provides case selection, local history, deleting finished runs, cancellation, pause at paired-probe boundaries, and linked reruns of unchanged cases. Pause finishes the current pair. Restart marks unfinished jobs failed; it does not replay external side effects. Linked reruns retain the original record and new environment; an arbitrary-version regression matrix is not implemented.

Candidate digests/removal sets and observations are recorded. Discovery follows pagination. The owned probe captures incoming/outgoing JSON-RPC, with redaction before persistence. Bounded target stderr and protocol revision are retained when observed. Target exposure remains unknown; the predicate measures a repeated non-call with a positive control. Minimality covers eligible units with target/control protected. Unresolved neighbours or budget exhaustion prevent certification.

Candidate reproduction and artifact verification have different states. Downloads require `artifact.status=verified`. Packages preserve the model and environment, and require the declared runtime/account dependencies. No global minimality is claimed.

The owned stdio probe uses official `@modelcontextprotocol/server@2.4.0` dual-era serving. The reference defaults to the legacy SDK; a spec with `"referenceEra":"modern"` uses official `@modelcontextprotocol/client@2.4.0`, pinned to revision `2026-07-28`. Tests exercise legacy initialization and modern stateless discovery separately. Different observed protocol revisions remain unresolved rather than being certified as a differential failure. This does not establish modern Kiro compatibility or full protocol conformance.

## Security and hosting

Default: `SPLINTER_MODE=local`, `HOST=127.0.0.1`. A non-loopback local bind requires `SPLINTER_ADMIN_TOKEN` of at least 24 characters. Enter it in the workspace authentication form; it stays in memory. This is one operator boundary, not multi-user accounts.

Public mode exposes explicitly hosted source-free cases only; history, deletion and job controls are disabled. Do not expose private cases through a public proxy. Use TLS, isolation, persistent storage, external spending limits and monitoring. See [SECURITY.md](SECURITY.md).

The Dockerfile is public-mode packaging. It installs a pinned `kiro-cli` (build arg `KIRO_VERSION`, default `3.8.1`; `none` skips it) and runs as the unprivileged `node` user with a health check on `/api/health`. It does not authenticate Kiro: a container has no browser login, so supply `KIRO_API_KEY` from the host's secret store at run time (API keys require a paid Kiro plan, and runs consume that account's credits). Data lives in `/data`; mount a volume there to keep it across restarts.

```bash
docker build -t splinter .
docker run -p 8080:8080 -e KIRO_API_KEY -v splinter-data:/data splinter
```

## Native Crew package

The root `app.json`, `ui/index.mjs`, `server/native.mjs` and `.kiro/agents/` use the official [manifest](https://kiro.dev/docs/crew/apps/manifest/) and [SDK](https://kiro.dev/docs/crew/apps/sdk/) contracts. The UI uses host-provided React/App SDK; Crew manages the Node backend. It exposes curated public cases; private intake uses the local workspace.

```bash
kirocrew app install /absolute/path/to/splinter
kirocrew doctor
```

Enable through the Crew dashboard. Verify actual installation, host imports, permissions, health, dispatch and disable/uninstall. Source presence does not establish native acceptance. App data is retained by default in `data/`, with `runs` declared read-only to agents. Gateway permission limitations still apply.

## Validation

```bash
npm test                  # Windows skips POSIX integration
npm run check             # syntax, cases, pins, secret scan
npm audit --omit=dev
npm run check:runtime     # real Kiro; credits may be used
npm run check:release     # needs recorded real-run evidence and a Crew proposal
```

`node scripts/probe-case.mjs <caseId>` runs one real Kiro probe of a case (set `SPLINTER_KIRO_MODEL` to pin a model). `node scripts/crew-check.mjs [caseId]` sends one real proposal task to a running Crew gateway through Splinter's adapter and validates the reply; it checks the integration only and claims nothing about a case.

### Verified against real Kiro (kiro-cli 3.8.1, client `kiro 0.66.145`, 2026-12-03)

| Case | Source | Result |
|---|---|---|
| `basic-stdio` | Splinter lab input | Full investigation `completed_no_divergence`: in 3/3 baseline pairs both the SDK reference and Kiro called the target on protocol `2026-07-28`. |
| `kiro-10830-output-oneof` | [kirodotdev/Kiro#10830](https://github.com/kirodotdev/Kiro/issues/10830) (reported on the IDE) | Not reproduced in the CLI: full investigation `completed_no_divergence`; in 3/3 pairs both clients called the tool whose `outputSchema` is a root-level `oneOf`. |
| `kiro-12581-string-args` | [kirodotdev/Kiro#12581](https://github.com/kirodotdev/Kiro/issues/12581) | Not reproduced: full investigation on `qwen3-coder-next` `completed_no_divergence` (3/3 pairs), plus 3/3 single probes on `qwen3-coder-next` and 2/2 on `minimax-m2.1` that called the target with the long `code` argument. |

An earlier run of `basic-stdio` ended `inconclusive` because the reference used protocol `2025-11-25` while Kiro negotiated `2026-07-28`; Splinter refuses to compare different revisions. Cases now set `"referenceEra": "modern"`, and `import-case` writes it by default (`--legacy-reference` opts out). A tool that declares an `outputSchema` needs a `structuredResults` entry in the spec, because the SDK refuses structured tools that return only text.

Neither reported issue currently reproduces, so Splinter's claim for them is a **verified absence** in the recorded client build, not a reproduction. `node scripts/record-evidence.mjs --data <SPLINTER_DATA_DIR> --run <runId>` writes `cases/<id>/evidence.json` from a finished real investigation; it refuses fixture clients, unresolved outcomes and runs whose case changed since. `npm run check:release` requires evidence for at least 3 cases (at least 1 independently sourced) and `evidence/crew-check.json` from a real Crew proposal; `SPLINTER_RELEASE_HOSTED=1` adds the hosted-deployment proofs. A real Crew dispatch (task `76edf38479732366`, agent `splinter-reducer`, 0.03 credits) returned a proposal that Splinter's parser validated; it is recorded in `evidence/crew-check.json`. Crew spawns from a headless adapter need a human approval in the Crew dashboard (or Trust enabled for the session); Splinter does not approve its own spawns.

Pipeline tests use labelled `test/fixtures/fake-kiro.mjs` and mocked Crew proposals. Added regression checks cover blocked-export status, cancellation, storage recovery, model fidelity, redaction and repeat-run UI state. CI runs tests/checks/audit on Linux. Browser/screen-reader and actual gateway acceptance remain separate checks.

## Architecture and limitations

- `engine/`: protocol runners, typed cases, deterministic reducer, Crew proposals and exports.
- `server/`: single-writer persistence, streaming API, local controls and native entry.
- `web/`: workspace/docs and labelled illustrative landing examples.
- `cases/`: local compatibility inputs, with exploratory catalogs ignored.
- `export-template/`: pinned standalone runner.

The predicate needs Kiro to call the control tool. A client that rejects a server's whole `tools/list` (the failure #10830 originally described) also hides the control, so such a run is recorded as unresolved rather than as the failure; detecting it would need the control on a second server. Kiro is attributed from the probe's own log (legacy `initialize` or modern per-request `clientInfo`); a clean run with no attributable traffic is `unattributed`, never a non-call.

Protocol-era conformance, direct HTTP Kiro probing, shared user authorization, real-source defect reduction, hosting and full browser accessibility remain acceptance gates. Secret scanning is defense in depth, not a complete detection guarantee. No public deployment or successful real-source reproduction is claimed.

MIT; third-party notices remain in `web/assets/`. Not affiliated with or endorsed by Kiro or AWS.
