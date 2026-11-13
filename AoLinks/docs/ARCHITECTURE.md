# AoLinks architecture

## Purpose

Provide a reusable Rust automation core that can be hosted in-process or in a
separate daemon without changing Slink's command/query/event contract. Slink
owns the management UI, identity, authorization, store boundary, and business
data. The first deliverable is an observable, read-only dry-run slice.

## Three-Tier Hierarchy & Synchronization Model

AoLinks is strictly positioned as the intermediary automation layer between the
Slink retail orchestrator and the physical field hardware:

1. **Top Tier: Slink (Retail Orchestrator & Master)**
   - Manages retail POS, sales orders, inventory, VND accounting, customer debt.
   - Dispatches business automation intents (commands/queries) down to AoLinks.
   - Completely decoupled from fieldbus protocols, PLC addresses, and electrical wiring.
2. **Middle Tier: AoLinks (Automation Engine & Device Coordinator)**
   - Positioned beneath Slink: Receives intents, evaluates state machines and rules.
   - Positioned above Physical Hardware: Coordinates device drivers, registers, coils, and sensors.
   - Strictly isolated from retail tables (`orders`, `stock`, `cashbook`, `payments`).
   - Emits asynchronous results and hardware events back up to Slink.
3. **Bottom Tier: Physical Hardware (Field Devices & Safety Circuits)**
   - PLCs (Siemens, Delta, Schneider via Modbus TCP), Scales/Scanners (RS-232/485), MQTT sensors.
   - Certified emergency stops and hardware interlocks remain here at the physical circuit level.

## Boundaries

1. **Core (`rust/crates/aolinks-core`)**: pure workflow validation,
   command/query dispatch, dry-run evaluation, and event-envelope creation. It
   has no database, network, Node, Fastify, device-driver, or Slink dependency.
2. **Drivers (`rust/crates/aolinks-drivers`)**: standardized device abstraction layer
   implementing `DeviceDriver` trait with pre-engineered support for Modbus TCP,
   MQTT IIoT, Serial RS-485/232, and an active Digital Twin Simulator.
3. **Daemon (`rust/crates/aolinks-daemon`)**: standalone background process
   running an independent lifecycle with an embedded IPC / HTTP JSON API,
   decoupling automation from Node/Fastify.
4. **N-API binding (`rust/crates/aolinks-napi`)**: thin native binding for
   local development and small installations sharing Slink's host process.
5. **Slink host adapter (`src/http`)**: receives database, authentication,
   CSRF, tenant transaction, and engine-dispatch functions through dependency
   injection. It imports no Slink server modules and owns no business rules.
6. **AoLinks persistence**: only `automation_*` tables. The current migration
   stores sanitized execution summaries, not workflow inputs or business data.
7. **Management UI**: implemented in Slink. It uses the active Slink browser
   session and CSRF cookie; it does not collect or store a second password or
   session.
8. **Logs**: test evidence is written to `Logs/test-runs/`; durable dry-run
   history belongs in `automation_runs`; `Logs/runtime-*.jsonl` mirrors only
   sanitized run metadata.

## Command/query/event contract

Envelope v1 fields are `version`, stable `id`, `kind`, `name`, and `payload`.
`kind` is one of:

- `command`: an intent that may eventually request a state change. Current
  `workflow.dry_run` is explicitly non-mutating and cannot execute actions.
- `query`: a read-only request. Current `engine.health` reports the core's
  dry-run readiness.
- `event`: a fact emitted by AoLinks or an adapter. Device events are not
  currently connected or ingested.

Every request returns a correlated `result` with the same ID. The dry-run
command also returns a deterministic `workflow.dry_run.completed` event
envelope. That event is a result fact, not a notification transport or a
durable event-bus guarantee. Adapters may map the same envelopes to N-API,
gRPC, a Unix socket, NATS, or another transport without changing core logic.
No daemon or transport has been implemented yet.

## Request flow

`Slink UI -> Slink session/CSRF/store authorization -> versioned command
envelope -> selected AoLinks adapter -> pure core -> correlated result and
event envelope -> Slink-owned run log`

No device transport, durable queue, replay, or real action registry is enabled
in this phase. A dry-run action plan contains IDs/types, never executable code
or arbitrary URLs.

## Data and safety decisions

- No direct writes to Slink sales, inventory, orders, payments, cashbook, or
  customer-ledger tables.
- Store scope is checked by Slink's `withStore` and reinforced by RLS on the
  AoLinks run table.
- Only `owner` and `manager` can request a dry-run.
- Request bodies are bounded; workflow paths reject prototype-related
  segments.
- Run summaries contain workflow ID/name, trigger type, condition outcomes,
  action IDs/types, actor, store, mode, and time. Raw event data and action
  parameters are omitted.
- Future business actions require an explicit domain-service adapter,
  permissions, idempotency key, retry policy, timeout, failure semantics, audit
  trail, and end-to-end acceptance tests.
- Real hardware commands additionally require idempotent command IDs,
  persistent state/WAL or event history, replay and out-of-order semantics,
  command authorization/audit, confirmation for dangerous operations, and a
  simulated/digital-twin acceptance environment.
- Emergency stops and safety interlocks must remain in certified PLC/hardware
  safety circuits; AoLinks, Slink, cloud services, and PWAs are not safety
  controllers. A disconnected PWA may inspect cached information but must not
  issue commands to physical equipment.

## Deliberate non-goals in this slice

- Building or editing the management UI.
- Persisting/editing/publishing workflow definitions.
- Schedules, webhook subscriptions, queue workers, retries, or background
  execution.
- Physical device control, OPC UA/Modbus/MQTT/vendor protocols, hard real-time
  guarantees, or safety behavior.
- Production migration, deployment, Slink navigation, or changes outside this
  directory.

## Evidence required for actual Slink integration

For an in-process pilot, the host must build the native addon for its
deployment target, mount the route, apply the migration with its privileged
migration role, and verify login/CSRF, owner/manager authorization, cross-store
isolation, database rollback, and browser behavior against an isolated Slink
database.

For production isolation, add a separate daemon/transport adapter implementing
the same envelope, then verify restart/replay, durable state, retry and
idempotency, backpressure, event delivery, failure isolation, and deployment
lifecycle. Select a transport only after workload, latency, network boundary,
and operations are known. Unit tests in this folder are not evidence that
either hosting mode has been integrated.

## Physical-device scope

AoLinks is not currently connected to a PLC, factory, or other physical
device. No protocol, vendor, device model, latency target, safety
classification, or authorized test environment has been provided. `drivers/`
therefore documents the future boundary only; it does not contain a device
driver.
