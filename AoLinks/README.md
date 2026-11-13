# AoLinks

AoLinks is Slink's separately owned automation subsystem. Its Rust core uses a
versioned command/query/event contract and has no dependency on Slink, Fastify,
Node-API, a database, or a device protocol. Slink owns the management UI,
identity, authorization, store boundary, and business records.

Two runtime adapters can use the same contract:

- **N-API adapter:** local development, demonstrations, and small installations
  where sharing Slink's process failure/restart boundary is acceptable.
- **Separate daemon (`aolinks-daemon`):** production option for process isolation,
  independent lifecycle, and direct device hardware management.

For full technical specifications, architecture diagrams, and hardware deployment guides, refer to:
- [`docs/TECHNICAL_DESIGN.md`](docs/TECHNICAL_DESIGN.md): Comprehensive technical design document, ISA-95 mapping, and PackML state machines.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): System boundaries, 3-tier sync model, and data decisions.
- [`drivers/README.md`](drivers/README.md): Fieldbus drivers (Modbus TCP, MQTT, Serial RS485) and digital twin simulator.

The initial slice is deliberately limited to a generic workflow evaluator and
a **dry-run** command. It validates a workflow against an input event, returns
the selected action plan and a completion event, and records a redacted summary
through the Slink adapter. It does not execute actions or mutate Slink business
data.

## Current integration state

The module is **not mounted by Slink yet**. Changes in this directory do not
modify Slink's server, migration runner, navigation, or UI. The host adapter is
provided by `src/http/register.js`; it receives `pool`, `authenticate`,
`requireCsrf`, and `withStore` as explicit dependencies and imports no Slink
server modules.

Before enabling it in Slink:

1. Review the adapter and permission policy with the product owner.
2. Apply `migrations/001_aolinks_run_log.sql` through Slink's reviewed
   migration/release process; do not apply it directly to production.
3. Choose and build either a N-API adapter for development/small installations
   or a separate daemon adapter for production isolation.
4. Mount the Slink adapter and link AoLinks from Slink's authenticated
   management UI.
5. Verify session, CSRF, role, tenant isolation, migration, process-failure,
   and runtime behavior in an isolated Slink environment before deployment.

## Development

Requirements: Slink's Node.js version for the optional N-API adapter, Rust
stable toolchain, and Cargo. From this directory:

```powershell
.\scripts\build-native.ps1
node --test
```

Preferred test command captures the full output and exit status in
`Logs/test-runs/`:

```powershell
.\scripts\run-tests.ps1
```

Tests use synthetic data and do not connect to Slink or a production database.

## Command/query/event contract

Every runtime uses a JSON envelope with `version`, stable `id`, `kind`, `name`,
and `payload`. Slink issues a `command` or `query`; AoLinks returns a
correlated `result` and may include versioned `event` envelopes. The current
N-API adapter is only one transport for this contract.

Current command: `workflow.dry_run`. Current query: `engine.health`.
No device command or production workflow action is registered.

### Workflow draft shape

```json
{
  "id": "sample-follow-up",
  "name": "Sample follow-up",
  "trigger": { "type": "order.created" },
  "conditions": [
    { "path": "data.totalVnd", "operator": "greater_than", "value": 0 }
  ],
  "actions": [
    { "id": "notify-owner", "type": "notification.preview" }
  ]
}
```

The workflow event has `type` and a JSON `data` object. Conditions are
evaluated by the Rust core with type-safe comparisons. A matched dry-run
returns action IDs/types only; it never runs the action implementation.

## Logs and data

- `Logs/test-runs/` contains sanitized test reports for review and Git history.
- `Logs/runtime-*.jsonl` contains the sanitized local activity-log mirror.
- Runtime execution summaries are stored in the AoLinks-owned
  `automation_runs` table. The file mirror contains only run ID, workflow ID,
  status, mode, and time.
- Event bodies and action parameters are not persisted in run summaries.
- Do not put credentials, session material, customer payloads, or production
  exports in `Logs/`.

## Project-agnostic design

The core evaluator has no Slink imports. Runtime adapters receive messages and
translate the same contract; Slink's HTTP adapter receives authentication,
CSRF, and tenant-scoped transaction functions from its host. Reuse in another
project requires that project's explicit adapters and its own
tenant/permission model; it is not safe to reuse Slink credentials or database
assumptions.

No PLC or other physical device is connected today, and no protocol or latency
target has been selected. Do not add a device driver before those requirements
and a safe test environment are supplied. Emergency stops and interlocks
remain in certified PLC/hardware safety circuits, outside AoLinks, Slink, and
the PWA.
