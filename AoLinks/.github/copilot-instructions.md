# Copilot instructions for AoLinks

AoLinks is a reusable Rust automation system coordinated by Slink. Its
transport-neutral Rust core must remain independent of Fastify, Node-API,
databases, and device protocols. Slink owns the management UI and may use a
thin local N-API adapter for development/small installations or a separate
daemon adapter for production. Neither adapter defines the core contract.

## Non-negotiable boundaries

- Make changes only under `AoLinks/` unless the user explicitly authorizes
  changes elsewhere.
- Treat Slink as the authority for users, sessions, stores, memberships,
  permissions, and business records.
- Store AoLinks-owned data only in `automation_*` tables. Do not write directly
  to Slink's sales, products, inventory, payment, cash, debt, or customer
  tables. Business effects must call explicitly approved Slink domain services.
- The default and only execution mode for the initial engine is `dry_run`.
  Evaluating a workflow must never invoke an external or business side effect.
- Never claim deep integration is active until Slink mounts the module, applies
  the migration, and passes end-to-end authorization and transaction tests.
- Ask the owner before introducing an action with real effects, changing
  ownership boundaries, adding external providers, or enabling automatic runs.
- Never implement emergency-stop or safety-interlock behavior in software
  outside certified PLC/hardware safety circuits.

## Engineering requirements

- Keep core execution and the command/query/event contract in
  `rust/crates/aolinks-core`.
- Keep N-API, daemon, and future transports as separate adapters translating
  the same versioned envelopes.
- Keep Slink authentication, authorization, store scope, database, and UI in
  Slink adapters. Never import Slink/Fastify/Node types into the Rust core.
- Device drivers belong behind explicit interfaces under `drivers/`; do not
  select OPC UA, Modbus, MQTT, or a vendor until the owner specifies equipment,
  latency, network/security boundaries, and a safe test target.
- Validate workflow and event inputs; use tenant-scoped transactions and
  server-side role checks. Never rely on hidden UI controls as authorization.
- Keep execution records minimal and redact event/action payloads from logs.
  Never log credentials, cookies, tokens, or customer data.
- Every behavior change needs focused tests for success, invalid input,
  authorization, tenant scope, duplicate/retry behavior where applicable, and
  failure handling.
- Run workspace and adapter tests through `scripts/run-tests.ps1` so the result
  is captured under `Logs/`. Do not report a test as passed unless its recorded
  exit code is zero.
- Keep every change and test report inside `AoLinks/`. Commit only AoLinks
  paths; never include unrelated staged work.
- Final reports must briefly list changes, evidence/limitations, and the next
  step. Do not interrupt ongoing work with progress-only reports.

Read `README.md`, `docs/ARCHITECTURE.md`, and `docs/COMPETITOR_NOTES.md`
before changing the module.
