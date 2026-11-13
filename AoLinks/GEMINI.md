# Instructions for Gemini (Antigravity) on AoLinks

This document specifies the operational guidelines, boundary constraints, and architectural standards for Gemini / Antigravity when working inside **AoLinks** (`d:\Slink\AoLinks`), Slink's dedicated automation subsystem.

---

## 1. Designated Workspace Boundary

- **Primary Working Directory:** `AoLinks/`
- **Scope Restriction:** All code modifications, tests, migrations, and documentation authored by Gemini must strictly reside inside `AoLinks/`. Never modify files outside this directory (such as Slink's root server, frontend, or database migrations) unless explicitly authorized by the user.

---

## 2. Three-Tier Synchronization Hierarchy

AoLinks functions as the middle-tier coordinator between the retail management master (Slink) and the industrial physical layer:

```text
┌────────────────────────────────────────────────────────┐
│             TIER 1: SLINK (Master / Business)          │
│  • Authority over stores, users, roles, and sessions   │
│  • Retail transactions: POS, orders, stock, cashbook   │
│  • Issues business intents and automation triggers     │
│  • Isolated from fieldbus, PLC addresses, and wiring   │
└───────────────────────────┬────────────────────────────┘
                            │ Two-way Sync Contract
                            │ Command / Query / Event Envelopes
                            ▼
┌────────────────────────────────────────────────────────┐
│       TIER 2: AOLINKS (Automation Engine / Subsystem)  │
│  • Positioned under Slink: executes commands & queries │
│  • Positioned above Hardware: coordinates drivers      │
│  • Completely isolated from Slink retail/money tables  │
│  • Owns automation logic, state machines, and dry-run  │
│  • Emits completed events & telemetry back to Slink    │
└───────────────────────────┬────────────────────────────┘
                            │ Fieldbus Protocols (Modbus, MQTT, Serial)
                            │ Tag reads/writes & sensor event polling
                            ▼
┌────────────────────────────────────────────────────────┐
│         TIER 3: PHYSICAL HARDWARE (Field Devices)      │
│  • PLCs (Siemens, Delta, Schneider via Modbus TCP)     │
│  • Scales, Barcode scanners, Relays (RS-232/485)       │
│  • Conveyors, diverters, sensors, MQTT gateways        │
│  • Certified hardware E-Stop and safety circuits       │
└────────────────────────────────────────────────────────┘
```

### Complete Domain Separation:
- **Retail Domain (Slink):** Slink maintains exclusive ownership of all customer, order, inventory, cash, and VND accounting records. AoLinks must never mutate Slink retail tables directly.
- **Automation Domain (AoLinks):** AoLinks handles protocol encoding/decoding, driver connection pooling, and cycle evaluation. Slink communicates with AoLinks strictly via versioned Command/Query/Event envelopes without needing to know physical register addresses.

---

## 3. Core Architecture & Separation of Concerns

AoLinks is a reusable, transport-neutral automation engine built in Rust, coordinated by Slink:

1. **Pure Core (`rust/crates/aolinks-core`)**:
   - Implements workflow validation, command/query dispatch, dry-run evaluation, and event envelope construction.
   - **Zero external framework dependencies:** Strictly no dependencies on Fastify, Node.js, Node-API, PostgreSQL, network stacks, or hardware protocols.
2. **N-API Adapter (`rust/crates/aolinks-napi`)**:
   - Lightweight Node-API native addon binding used for local development and small installations. Shares the host process lifecycle.
3. **Daemon / Transport Adapters (Future)**:
   - Reserved for out-of-process daemon hosting (e.g., gRPC, Unix domain socket, NATS) when process isolation is required.
4. **Slink HTTP Adapter (`src/http/register.js`)**:
   - Interacts with Slink via explicit dependency injection (`pool`, `authenticate`, `requireCsrf`, `withStore`).
   - Imports zero Slink server modules directly.
5. **Drivers (`drivers/`)**:
   - Hardware abstraction interface. No physical protocols (OPC UA, Modbus, MQTT) are connected until hardware, network boundaries, and simulated testing targets are formally designated.

---

## 3. Non-Negotiable Operating Rules

1. **Authority & Data Boundaries:**
   - Slink is the sole authority for users, authentication, store tenancy, role permissions, and retail business data.
   - AoLinks may only own tables matching `automation_*` (e.g., `automation_runs`).
   - **Never write directly** to Slink's retail tables (`orders`, `products`, `stock`, `cashbook`, `customer_debts`). Any future business effect must execute through approved Slink domain service adapters.
2. **Execution Mode (`dry_run` only):**
   - The current engine operates exclusively in `dry_run` mode. Evaluating a workflow produces planned action IDs/types and completion facts, never real-world or business side effects.
3. **Safety & Hardware Interlocks:**
   - Emergency stops and safety-critical interlocks must remain in certified hardware / PLC circuits. Never implement life-safety or machine-safety controls in software, cloud, PWAs, or AoLinks.
4. **Data Privacy & Redaction:**
   - Never log secrets, session tokens, passwords, customer personal information, or raw business payloads to test logs or runtime logs.
   - Run summaries only store sanitized metadata (workflow ID, trigger type, condition results, action IDs/types, actor, store, timestamp).

---

## 4. Development & Testing Workflow

All commands must be executed within the `AoLinks/` directory:

```powershell
# Build the native Rust core and N-API binary
.\scripts\build-native.ps1

# Run the test suite and automatically capture sanitized reports in Logs/test-runs/
.\scripts\run-tests.ps1

# Run Rust unit tests directly
cargo test --manifest-path rust/Cargo.toml

# Run Node.js test runner directly
node --test
```

- **Verification Standard:** Tests must always run through `scripts/run-tests.ps1` (or equivalent test runners) with an exit code of `0`. Output logs in `Logs/test-runs/` serve as durable verification evidence.

---

## 5. Gemini Behavioral Directives

- Keep all commit changes and test logs strictly scoped to `AoLinks/`.
- Do not claim Slink integration is active until the Slink host formally mounts the module, applies the migration, and passes end-to-end integration tests.
- Always consult the user before introducing new action types, modifying data schemas, or defining external communication transports.
