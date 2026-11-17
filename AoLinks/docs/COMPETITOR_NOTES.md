# Automation system design references

Research was limited to public official documentation. These references inform
concepts only; AoLinks does not copy their code, branding, or product text.

## n8n

The official execution documentation distinguishes manual runs from
production runs, keeps workflow-level and instance-wide execution history, and
describes redacting execution input/output while retaining status and timing.

Source: [Understand executions](https://docs.n8n.io/build/understand-workflows/understand-executions/)

**AoLinks implication:** keep test/dry-run distinct from active execution,
provide a searchable run history, and redact payloads by default.

## Temporal

The official workflow guide describes workflow definitions and individual
executions, ordered event history, replay, and isolating external effects in
activities rather than replaying them as part of deterministic workflow logic.

Source: [Temporal Workflows](https://docs.temporal.io/workflows)

**AoLinks implication:** keep the rule evaluator deterministic and pure; route
future side effects through explicit host/provider adapters and persist
execution outcomes. Temporal's durable replay model is substantially more
capable than this initial module and must not be implied by the current code.

## Scope decisions

- Start with a pure evaluator, explicit dry-run mode, role/store checks, and
  redacted execution records.
- Keep Slink adapters as the authority for session and authorization. Keep the
  Rust engine transport-neutral so N-API is optional for development and a
  daemon can be selected later without changing Slink's command/query/event
  contract.
- Do not add queue infrastructure or promise durable background workflows
  before a real workload and reliability target are known.
- Do not enable auto-run, arbitrary code, or unrestricted HTTP actions by
  default.
- Validate product needs with the owner before selecting the first real
  workflow or provider integration.

---

## Industrial SCADA / IIoT & Edge Benchmark (2026-11-16)

Compared AoLinks against leading industrial automation, SCADA, and edge-AI platforms to close functional gaps cleanly in Rust + Node:

| Reference Platform | Core Capabilities Studied | What AoLinks Implemented to Reach Parity |
| :--- | :--- | :--- |
| **Inductive Automation Ignition + Sparkplug B / EMQX** | ISA-95 Unified Namespace (`Enterprise/Site/Area/Line/Cell`), `NBIRTH`/`DBIRTH` lifecycle, Report-by-Exception (RBE) deadband filtering, Store-and-Forward (SnF) disk/ring buffering, Tag Historian | Added `uns_historian.rs` (`uns.bind_tag` ISA-95 path + `DBIRTH`, `deadbandMilli` integer RBE suppression, 4,096-sample ring Historian, and 2,048-entry Store-and-Forward outbox with `snf.peek` / `snf.ack`). |
| **PTC Kepware / EdgeX Foundry / Apache PLC4X** | Multi-protocol PLC & Edge translation (Modbus TCP, MQTT v3.1.1, RS-232/485, **OPC UA `opc.tcp`** binary HEL/ACK & `ns=..;s=..` NodeIds), SSRF/VLAN allowlists | Added `opcua.rs` (`OpcUaDriver` binary HEL/ACK codec + NodeId read/write allowlists), live MBAP TCP ADU framing in `modbus.rs`, live MQTT v3.1.1 CONNECT/PUBLISH/PUBACK framing in `mqtt.rs`, and Serial `ingest_frame` in `serial.rs` — all keeping hardware safety tags read-only and DNS resolution SSRF-checked. |
| **QMS / SPC & Edge Predictive ML (`ml-adoption-playbook`)** | Six Sigma $C_p$/$C_{pk}$ process capability, EWMA drift monitoring, Z-Score outlier anomaly alerts, linear slope failure-horizon prediction, deterministic heuristic fallback for small sample sizes | Added `aolinks-core::analytics` (`analytics.evaluate_spc` + auto-pull from Historian `unsPath`) using strictly deterministic integer fixed-point math (`u128::isqrt()` — zero floating-point variance across CPUs), `heuristic_fallback` for `< 5` samples, and `ewma_zscore_spc` for `>= 5` samples, plus `analytics.reliability` (MTBF/MTTR/alarm Pareto/analytical downtime VND). |
| **ISA-18.2 Industrial Alarm Management & Watchdogs** | Alarm state machine (`ActiveUnacked -> ActiveAcked -> ClearedAcked` + `Shelved`), priority tiers (`Critical`/`High`/`Medium`/`Low`), operator ACK & time-bounded Shelve, Heartbeat `DDEATH`/comm-loss detection | Added `AlarmManager` inside `uns_historian.rs` wired to automatic `Critical` alarm generation on E-Stop / safety door interlocks, `watchdogTimeoutMs` heartbeat sweep (`uns.check_watchdogs` -> `DDEATH` + `bad_comm_loss` alarm + auto `DBIRTH` recovery), and deterministic WAL persistence across restarts. |
| **ISA-88 Batch Recipe & Lot Traceability (Sepasoft / Tulip MES)** | Versioned production recipes/formulas, SHA-256 parameter integrity, setpoint min/max guardrails, atomic pre-flight checks, Batch/Lot genealogy | Added `recipes.rs` (`recipe.upsert` with auto-versioning & SHA-256 checksum, `recipe.list`, `recipe.execute` with atomic pre-flight & `dryRunOnly`, `lot.list` genealogy traceability) persisted in WAL. |
