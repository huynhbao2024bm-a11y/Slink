# AoLinks working rules

AoLinks is a separate Rust automation system coordinated by Slink, not a
replacement for Slink's business backend. Its core is transport-neutral and
must remain separable from Slink, Fastify, and Node-API. Slink owns the
management UI.

- Work only inside `AoLinks/` unless the user explicitly changes that boundary.
- Keep Slink as the source of truth for identity, store membership, permissions,
  and retail transactions. AoLinks may own only its `automation_*` tables.
- Never update Slink order, inventory, payment, cashbook, or customer-ledger
  tables directly. Future business actions must call approved Slink services.
- Keep execution in dry-run mode until an action type, authorization policy,
  idempotency behavior, and real acceptance tests are approved.
- Keep core workflow logic in `rust/crates/aolinks-core`. Put each runtime
  binding/transport in a separate adapter crate. N-API is one option, not the
  architecture boundary.
- Use versioned command/query/event envelopes across every adapter. Do not
  place Fastify, PostgreSQL, or Node types in the core crate.
- Do not select or implement physical-device protocols until the owner
  identifies equipment, protocol, latency, security, and a test environment.
- Emergency stops and safety interlocks must be implemented in certified
  PLC/hardware circuits, never in Slink, a PWA, or AoLinks.
- Tests must use synthetic data, emit a readable report under `Logs/`, and
  distinguish unit evidence from Slink integration evidence.
- Do not write secrets, session tokens, customer payloads, or credentials to
  test or runtime logs.
- Do not claim Slink integration is active until the host mounts this module,
  applies its migration with the production migration process, and verifies it.
- Before adding an action or changing data ownership, ask the project owner.

Use the conventions and current scope in `README.md` and `docs/ARCHITECTURE.md`.
