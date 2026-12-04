# Tasks: Splinter

Checked tasks are implemented and covered by `npm test` or recorded evidence. Unchecked tasks are open.
See `requirements.md` for the provenance note.

- [x] 1. Case format, validation, digests and predicate hash (`engine/case.mjs`)
  - _Requirements: 2.5, 6.3_
- [x] 2. Probe server that logs every JSON-RPC request with client attribution, legacy and stateless protocols
  - _Requirements: 1.1, 1.2, 1.3_
- [x] 3. Reference client on the official MCP TypeScript SDK, pinned to the modern protocol
  - _Requirements: 2.1_
- [x] 4. Kiro CLI adapter: temporary workspace, probe agent, sentinel server, outcome classification
  - _Requirements: 1.4, 2.1, 2.2, 2.3_
- [x] 5. Tri-state predicate and pair combination; mixed results are unresolved
  - _Requirements: 2.3, 2.4_
- [x] 6. Units, removals and delta debugging with single-removal neighbour checks
  - _Requirements: 4.1, 4.2, 4.3_
- [x] 7. Crew task, tool-free reducer agent with explicit `fs_read` deny, untrusted proposal parsing
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_
- [x] 8. Export, secret scan and clean-room verification; verified-only download
  - _Requirements: 5.1, 5.2, 5.3, 5.4_
- [x] 9. HTTP API, single-writer store, SSE, rate limits, public/local modes
  - _Requirements: 6.2, 6.4_
- [x] 10. Workspace UI with live progress and recorded evidence view
  - _Requirements: 6.5, 7.3_
- [x] 11. Record real evidence for three cases (two from reported Kiro issues) and one real Crew proposal
  - _Requirements: 7.1, 7.2_
- [x] 12. Host the evidenced cases on the public deployment
  - [x] 12.1 Mark the three evidenced cases `hosted: true`; test that only evidenced cases are hosted
  - [x] 12.2 Device-flow sign-in helper (`splinter-kiro-login`) and session persistence on `/data`
  - [x] 12.3 Readiness retries once and caches only a passing preflight; workspace re-checks every 15 s
  - [x] 12.4 Copy across README, docs, landing page and workspace matches what the public site does
  - [x] 12.5 Account refusals seen in real runs pause runs, notify visitors and the operator (`SPLINTER_ALERT_WEBHOOK`)
  - [x] 12.6 Session test: a second sign-in on the same account leaves the hosted session working, even in parallel use
  - On 4 Dec 2026 ~18:20 the hosted session stopped passing whoami during a Kiro service error (ModelRegistryUnavailable
    locally at the same time). Recovered at 18:29 by seeding a fresh device-flow session through KIRO_AUTH_SEED.
  - _Requirements: 6.1, 6.3, 6.5, 6.6, 7.3_
- [x] 13. Development agent with hooks: repo state on spawn, evidence guard on write/shell, checks and tests on stop
  - Verified against real kiro-cli 3.8.1: both guards blocked an attempted evidence overwrite.
  - _Requirements: 7.4_
- [ ] 14. A hosted case whose failure reproduces in the current kiro-cli, so public visitors see reduction, Crew and
  export end to end. (`nested-schema` was tried on 4 Dec 2026: Kiro timed out in every pair, `inconclusive`.)
  - Tool names screened on 4 Dec 2026 with single real probes on kiro-cli 3.8.1: dots, slashes, spaces, colons, `$`,
    `@`, a leading digit, unicode, emoji, realistic names of 64–128 characters, and hex, UUID and base64 suffixes were
    all called. Names of 100+ repeated characters (`yyyy…`) were missed in some runs, because kiro-cli loads schemas on
    demand and the model must retype the exact ID, but called in others: flaky, so not a reproducible divergence.
  - Schema and metadata shapes screened on 4 Dec 2026 with paired probes (reference + kiro-cli 3.8.1): top-level
    anyOf/oneOf/allOf in inputSchema, $ref/$defs, draft 2020-12 `$schema`, property keys with spaces or 78 characters,
    union types, lookahead patterns, a required key with no property, destructiveHint, differing titles, a 24 KB
    description, a 1,500-value enum, and 150 or 195 tools. Kiro called the target in every one. (A $ref hang during a
    Kiro service outage did not reproduce in three reruns.)
  - _Requirements: 3, 4, 5, 6_
- [ ] 15. Kiro Crew gateway on the hosted deployment (today Crew takes part only in local runs)
  - Not planned for this deployment (operator decision, 4 Dec 2026: stay on the current Railway plan).
  - Blocked by the host size: the Railway container has 1 GB of memory and 2 vCPUs; the Crew gateway plus a sub-agent
    needs at least 1 GB beyond a running investigation. Three investigations at once also timed out inside Kiro there.
  - _Requirements: 3.1_
- [ ] 16. Hosted-proof scope of the release gate (`SPLINTER_RELEASE_HOSTED=1`: verified export per hosted case)
  - _Requirements: 5.3, 7.2_
- [x] 17. Kiro IDE observation path (a real IDE run, never CLI relabelled as IDE)
  - 4 Dec 2026: Kiro IDE 1.4.154 on Windows 11 called target_probe in 3/3 runs of kiro-10830-output-oneof, with the
    same probe and sentinel servers; reference 3/3. The IDE has no headless mode, so the prompt is pasted by hand into a
    new chat per run; `scripts/record-ide-evidence.mjs` reads the calls from the server log and refuses non-Kiro clients
    or a changed spec. Record: `evidence/kiro-ide-kiro-10830-output-oneof.json` plus its raw log.
  - _Requirements: 1_
- [ ] 18. Independent review of browser/screen-reader accessibility and native Crew app installation
  - Automated part done on 4 Dec 2026: axe-core 4.14 (WCAG 2.0/2.1/2.2 A and AA plus best practice) found 0 violations on
    the home, workspace, evidence, docs and run pages, dark and light, at 1440 px and 390 px; a real-keyboard pass reached
    every control in order with a visible focus style. Still open: a person testing with a screen reader.
  - _Requirements: 6.5_
