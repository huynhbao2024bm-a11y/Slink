# Drivers

This directory is reserved for isolated device/provider adapters. AoLinks is
not currently connected to a PLC, factory, or other physical device, and no
industrial protocol has been selected.

Do not add an OPC UA, Modbus, MQTT, or vendor-specific driver until the owner
identifies the target equipment, vendor/model, network/security constraints,
required latency, and an authorized test environment.

Driver requirements when a target is selected:

- implement an explicit command/query/event boundary; never expose arbitrary
  device writes from workflow JSON;
- validate and authorize commands before dispatch and make retries idempotent;
- report observed device state as events with source and timestamp metadata;
- define timeouts, reconnect/backoff, duplicate and out-of-order behavior;
- redact credentials and sensitive payloads from application and test logs;
- provide a simulator or digital-twin test fixture before connecting hardware;
- never implement emergency stops or safety interlocks in AoLinks, Slink, a PWA,
  or a cloud service. Those protections must remain in certified
  PLC/hardware/safety circuits.
