# Security

Report a vulnerability privately through the repository's GitHub Security Advisories feature. Do not put credentials or private traces in an issue. If private reporting is unavailable, open an issue containing only a request for a private contact route.

Local mode binds to loopback. A non-loopback local bind requires an operator bearer token; this is one operator boundary, not multi-user authorization. Browser requests with a different Origin are rejected. Public mode exposes curated cases only; it cannot import server configurations, list local history, delete runs or control jobs. Public runs and artifacts must contain public sanitized data.

Local import executes the selected server only after explicit startup and call approval flags. Review executable, argv, working directory, network destination and approved tool arguments. Use environment references instead of credential values. The upstream bridge changes the observation boundary; it is not proof of direct-client equivalence. Imported cases cannot be hosted.

The reducer agent is configured with no tools. Its output is still untrusted and validated. Gateway permissions beyond API allowlists may be advisory; verify actual deployed agent isolation. Export scanning and redaction are defense in depth, not a guarantee that every unknown secret can be recognized. Unsafe archives remain blocked.

The storage backend supports one host and one writer. Checksummed event chains detect accidental edits; they are not independently signed audit evidence. Back up the entire data directory and restrict OS access. TLS, trusted reverse proxy configuration, resource isolation, credit budgets and monitoring are deployment responsibilities.
