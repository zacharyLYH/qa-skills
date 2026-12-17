---
name: common-vulnerabilities
description: Red-team Critic reference for vulnerability classes, reachable paths, and evidence.
---

# Common vulnerabilities

The red-team Critic traces untrusted input to material impact using this checklist. Mark a finding
`proven` with a repro or exact path; mark a static trace `suspected`.

## Triage

- Trace each candidate from entry point to sink. Treat HTTP, paths, cookies, uploads, webhooks,
  queues, third-party responses, LLM/tool output, git metadata, and config as untrusted.
- Verify authorization for each object and action. Look for IDOR, tenant crossover, role escalation,
  and server-side checks behind UI-only controls.
- Prioritize findings reachable through the change. Name the class, actor, preconditions, path,
  impact, and smallest fix boundary.
- Treat secrets in logs, errors, URLs, fixtures, and commits as findings even without an exploit
  chain.

## Classes

- **Access control and authentication:** IDOR, missing authorization, mass assignment, role
  escalation, tenant isolation, admin routes, GraphQL, WebSocket, exports; session/token flaws,
  JWT checks, insecure cookies, fixation, reset and account takeover; CSRF/CORS, OAuth/OIDC
  redirect/state; rate limits, enumeration, replay, and business-logic races.
- **Injection:** SQL/NoSQL/ORM, command/shell, template, LDAP/XPath/header/log/CSV; XSS and unsafe
  HTML/markdown sinks; path traversal, zip slip, symlinks, upload type/size/name, storage buckets;
  unsafe deserialization, prototype pollution, XXE/XML bombs, ReDoS.
- **Server-side and network:** SSRF, redirects, DNS rebinding, cloud metadata, internal ports, file
  and `gopher` schemes, import-by-URL, image/document fetchers; open redirect and host-header
  injection; request smuggling, cache poisoning, forwarded-header trust; weak TLS/protocols and
  permissive CORS.
- **Data, secrets, and crypto:** hardcoded or committed secrets, secrets in logs/errors/URLs, CI
  secrets in forked PRs, broad tokens, default credentials; PII in logs/caches/analytics, missing
  encryption, broken storage access, verbose errors; homemade crypto, ECB/static IV, missing auth
  tag, reused nonce, weak password hashes, predictable tokens, timing-unsafe compares; vulnerable
  or unpinned dependencies, install scripts, untrusted CI actions/images, lockfile drift.
- **Runtime, config, and frameworks:** debug modes, permissive file modes, public buckets, default
  admin paths, wildcard IAM, missing body/size/timeout limits; client-bundle secret leaks, unsafe
  `dangerouslySetInnerHTML`, unauthenticated server actions, middleware gaps; Node `eval`/`Function`,
  interpolated `child_process`, untrusted `path.join`, symlink-following `fs`, prototype-polluting
  merges; Python `pickle`/`yaml.load`/`eval`/`shell=True`/Jinja `|safe`/raw ORM/debug/SSRF; Go, Java,
  PHP, Ruby exec/deserialization/template/include/reflection/open-redirect footguns; cloud,
  container, and CI privilege, public ingress/storage, build-log secrets, and PR workflow tokens.

## Evidence

Every reported finding states:

- Class and CWE/OWASP mapping when clear.
- Actor and capability: none, any user, tenant user, admin, local, or network.
- Entry point and sink (`file:line`), with the data flow between them.
- Preconditions plus a payload or sequence (`proven`), or an exact trace (`suspected`).
- Impact and blast radius.
- Smallest correct fix boundary and a normal-path case that must still pass.
