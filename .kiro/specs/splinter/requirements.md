# Requirements: Splinter

> **Provenance.** Splinter was built from a private product requirements document (kept out of the repository by its
> own release rules). This spec restates the requirements that the shipped code implements, in Kiro's spec format, so
> agents working in this repository (`.kiro/agents/splinter-dev.json`) can follow them. It was written on
> 4 December 2026, after most of the implementation; it is a working spec for continued development, not a record of
> how the first commits were produced. Open items are listed as unchecked tasks in `tasks.md`.

## Introduction

When an MCP tool works under the official MCP SDK client but Kiro never calls it, the developer has a whole server, a
model in the loop and no minimal reproduction. Splinter compares the two clients against the same probe server, decides
from the server's own log whether Kiro called the tool, reduces the tool list while the same failure holds, and exports
a package that is re-run from a clean install before it is offered.

## Glossary

- **Case**: `cases/<id>/case.json` + `spec.json`: a tool list, a target tool, a control tool and a budget.
- **Predicate**: the reference lists and calls the target; in the same comparable run Kiro requests the tool list,
  proves it is working (calls the control, or the sentinel when the whole list was dropped) and never calls the target.
- **Unit**: a removable piece of the spec (a tool, a field of the target, an input property, a schema node).
- **Hosted case**: a case with `"hosted": true`, runnable by anyone on the public deployment.

## Requirements

### 1. Observation from the server, not the model

**User story:** As an MCP server author, I want "Kiro called the tool" decided from what my server received, so that a
model's narration can never become evidence.

1. WHEN a probe runs THE SYSTEM SHALL record every JSON-RPC request the probe server receives, tagged with process and
   client identity.
2. THE SYSTEM SHALL identify Kiro traffic from per-request `clientInfo` (stateless protocol `2026-07-28`) as well as from
   the `initialize` handshake (legacy protocol).
3. IF traffic cannot be attributed to Kiro THEN THE SYSTEM SHALL classify the run as `unattributed`, never as a non-call.
4. THE SYSTEM SHALL keep model output only as narration and SHALL NOT use it in any verdict.

### 2. Differential comparison with a fixed predicate

**User story:** As a developer, I want a yes/no answer that only counts comparable runs, so that auth errors and
timeouts are not mistaken for the bug.

1. WHEN an investigation starts THE SYSTEM SHALL run the official MCP TypeScript SDK client and real `kiro-cli` against
   fresh probe processes, in paired runs, `verifyRepetitions` (≥ 3) times.
2. THE SYSTEM SHALL give Kiro a separate sentinel server with one fixed tool, so a dropped whole tool list is detected
   (scope `whole_list`) instead of looking like a single skipped tool.
3. IF any pair is not comparable (auth, quota, timeout, startup failure, mixed protocol versions, unattributed traffic)
   THEN THE SYSTEM SHALL report the investigation `inconclusive` with the reason, and SHALL NOT reduce.
4. WHEN all pairs show Kiro calling the target THE SYSTEM SHALL finish `completed_no_divergence`.
5. THE SYSTEM SHALL bind each investigation to a predicate hash and spec digest that never change during the run.

### 3. Kiro Crew proposes, the engine decides

**User story:** As a developer, I want Kiro Crew to suggest a first cut without being trusted, so that agent advice
speeds reduction but never becomes proof.

1. WHEN a failure reproduces THE SYSTEM SHALL send one Crew task to the tool-free `splinter-reducer` agent with
   sanitised evidence and the exact list of allowed unit IDs.
2. THE SYSTEM SHALL parse the reply as untrusted JSON and reject any unit outside the allowed list.
3. THE SYSTEM SHALL keep a valid proposal only if the experiment still shows the same failure.
4. IF Crew is unavailable or the reply is invalid THEN THE SYSTEM SHALL record that and continue reducing without it.
5. THE `splinter-reducer` agent SHALL have no tools and SHALL deny `fs_read` explicitly, so `kiro-cli agent upgrade`
   cannot widen it.

### 4. Failure-preserving reduction

1. THE SYSTEM SHALL reduce units with delta debugging, accepting a removal only when the oracle returns `SAME_FAILURE`.
2. THE SYSTEM SHALL always protect the target and the control.
3. THE SYSTEM SHALL call the result 1-minimal only if every remaining eligible single removal was tested within budget
   and returned `DIFFERENT_OR_PASS`; otherwise it SHALL say 1-minimality was not established.
4. WHEN reduction ends THE SYSTEM SHALL re-verify the reduced case in fresh paired runs.

### 5. Verified export

1. WHEN a reduced case re-verifies THE SYSTEM SHALL build a ZIP with the case, the pinned runner, a lockfile, checksums
   and redacted evidence.
2. THE SYSTEM SHALL scan every file for secrets, install the package in an empty directory and run it.
3. THE SYSTEM SHALL offer the download only if that clean-room run exits 0 with verdict `SAME_FAILURE`
   (`completed_reproduced`); otherwise the run ends `completed_candidate` with no download.
4. THE package SHALL be marked `dependency_bound`, because it needs a signed-in Kiro CLI.

### 6. Public hosted use

**User story:** As a judge or a curious developer, I want to open the public site and run a real investigation by
pressing a button, so that I can see Splinter work without installing anything or owning a Kiro account.

1. THE public deployment SHALL run real `kiro-cli` signed in with the operator's account; visitors SHALL NOT need an
   account, credentials or an install.
2. THE public API SHALL accept only `{"caseId": "<hosted case>"}` to start a run; no commands, configs, URLs or
   credentials from visitors.
3. THE SYSTEM SHALL host only cases that carry recorded real-run evidence (`cases/<id>/evidence.json`).
4. THE SYSTEM SHALL run at most `SPLINTER_MAX_ACTIVE` investigations at once; a second visitor starting the same case
   SHALL be attached to the running one; each address SHALL be limited to `SPLINTER_STARTS_PER_HOUR` starts.
5. IF the server's Kiro preflight fails THEN the workspace SHALL say so in plain language, keep showing recorded
   evidence, and re-check automatically so a transient failure does not need a reload.
6. A headless host SHALL be able to sign in without a browser (device flow, `splinter-kiro-login`) and SHALL keep that
   session on the persistent data volume across restarts.

### 7. Recorded evidence and honest copy

1. THE SYSTEM SHALL write `evidence.json` only from a finished real (non-fixture) run, with matching spec digest and
   predicate hash (`scripts/record-evidence.mjs`).
2. THE release gate (`npm run check:release`) SHALL fail on stale, fixture or incomplete evidence.
3. Product copy (README, docs, landing page, workspace) SHALL describe only behaviour the deployed build has.
4. Development agents SHALL be blocked from hand-editing recorded evidence (`preToolUse` hook).
