# Design: Splinter

See `requirements.md` for the provenance note. This document maps the requirements onto the code as it exists.

## Overview

```mermaid
flowchart LR
  C[Case: tool list + target + control] --> P[Probe server<br/>logs every JSON-RPC]
  P --> R[Official MCP SDK client]
  P --> K[kiro-cli headless]
  S0[Sentinel server] --> K
  R & K --> V{Predicate}
  V -- same failure x N --> W[Kiro Crew proposal] --> D[Delta debugging + single-unit checks]
  D --> F[Re-verify in fresh runs] --> E[Export ZIP, clean-room install + rerun]
  V -- no divergence / unresolved --> X[Stop and report]
```

## Components

| Component | File | Requirements |
|---|---|---|
| Case loading, schema, digests, hosted flag | `engine/case.mjs` | 2.5, 6.3 |
| Probe server (logs JSON-RPC, attributes clients) | `engine/probe-server.mjs` | 1.1–1.3 |
| Reference client (official MCP TypeScript SDK) | `engine/reference.mjs`, `engine/reference-client.mjs` | 2.1 |
| Kiro adapter: argv, temporary workspace, probe agent, classification | `engine/kiro.mjs` | 1.2–1.4, 2.1–2.3 |
| Predicate and pair evaluation (tri-state) | `engine/lib/predicate.mjs` | 2.3–2.5 |
| Units and removal | `engine/lib/units.mjs` | 4.2 |
| Delta debugging and neighbour checks | `engine/lib/ddmin.mjs` | 4.1, 4.3 |
| Crew task, untrusted proposal parsing, gateway dispatch | `engine/crew.mjs`, `.kiro/agents/splinter-reducer.json` | 3.1–3.5 |
| Orchestration and state machine | `engine/investigation.mjs` | 2–5 |
| Export, secret scan, clean-room verification | `engine/export.mjs`, `export-template/` | 5.1–5.4 |
| HTTP API, rate limits, readiness, SSE, static pages | `server/index.mjs` | 6.1–6.5 |
| Single-writer run store | `server/store.mjs` | 6.4 |
| Workspace UI | `web/investigate.html`, `web/assets/investigate.js` | 6.5 |
| Container, volume ownership, Kiro session persistence | `Dockerfile`, `docker-entrypoint.sh`, `scripts/kiro-login.sh` | 6.6 |
| Evidence recording and release gate | `scripts/record-evidence.mjs`, `scripts/release-check.mjs` | 7.1–7.2 |
| Evidence guard hook | `scripts/hooks/guard-evidence.mjs`, `.kiro/agents/splinter-dev.json` | 7.4 |

## Run states

`queued → baseline → (crew → reducing → verifying → exporting)` and one terminal state:
`completed_reproduced`, `completed_candidate`, `completed_no_divergence`, `inconclusive`, `cancelled`, `failed`.
Reduction states are entered only when the baseline reproduces the failure in every pair.

## Key decisions

- **Server-side truth.** Verdicts read the probe log; the Kiro transcript is narration only (Req 1).
- **Sentinel server.** Distinguishes "one tool skipped" from "whole list dropped" (#10830's shape) (Req 2.2).
- **Tri-state everywhere.** `SAME_FAILURE`, `DIFFERENT_OR_PASS`, `UNRESOLVED`; unresolved never counts as either (Req 2.3).
- **Crew as a proposer.** One task, tool-free agent, vocabulary-checked JSON, kept only if the failure survives (Req 3).
- **Verified-only downloads.** A package that does not pass its own clean-room run is never offered (Req 5.3).
- **Hosted sign-in without a browser.** `kiro-cli login --use-device-flow`; the entrypoint symlinks
  `~/.local/share/kiro-cli/data.sqlite3` to `/data/kiro-auth/` so the session survives redeploys (Req 6.6).
- **Readiness caching.** Only a passing preflight is cached (15 s); `whoami` retries once, so a slow token refresh
  right after a run does not lock visitors out (Req 6.5).

## Kiro configuration in this repository

- `.kiro/agents/splinter-reducer.json`: the tool-free Crew agent used at run time.
- `.kiro/agents/splinter-dev.json`: the development agent, with hooks:
  - `agentSpawn` `show-repo-state`: case/check summary and `git status` into context;
  - `preToolUse` `guard-evidence-writes` (matcher `write`) and `guard-evidence-shell` (matcher `shell`): block edits to
    recorded evidence (exit code 2, message returned to the agent);
  - `stop` `check-and-test`: `node scripts/check.mjs` and `npm test` after each turn.
- `.kiro/steering/evidence.md`: always-included evidence rules.
- `app.json` + `ui/`: the Kiro Crew app manifest and page.

## Testing

`npm test` (unit, server, fixture pipeline and hook tests), `npm run check`, `npm run check:runtime` (one real Kiro
probe) and `npm run check:release` (evidence gate). Integration tests use a labelled fake Kiro; real-Kiro claims come
only from the evidence files.
