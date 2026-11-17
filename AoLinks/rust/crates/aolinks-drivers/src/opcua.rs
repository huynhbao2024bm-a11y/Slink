use crate::types::{
    DeviceDriver, DeviceEvent, DriverError, DriverSafetyState, DriverStatus, MAX_DYNAMIC_TAGS,
    TagValue, is_safety_tag, push_bounded_event, valid_tag_key,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum OpcUaTransportMode {
    #[default]
    Simulated,
    TcpLive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum OpcUaSecurityPolicy {
    #[default]
    Basic256Sha256SignAndEncrypt,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpcUaNodeDefinition {
    pub tag: String,
    pub node_id: String,
    #[serde(default)]
    pub writable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpcUaConfig {
    pub host: String,
    pub port: u16,
    pub namespace_uri: String,
    #[serde(default)]
    pub security_policy: OpcUaSecurityPolicy,
    #[serde(default)]
    pub transport_mode: OpcUaTransportMode,
    #[serde(default)]
    pub timeout_ms: u64,
    #[serde(skip)]
    pub allow_loopback: bool,
    #[serde(default)]
    pub nodes: Vec<OpcUaNodeDefinition>,
}

impl Default for OpcUaConfig {
    fn default() -> Self {
        Self {
            host: "10.0.10.30".to_string(),
            port: 4840,
            namespace_uri: "urn:aolinks:plc:line1".to_string(),
            security_policy: OpcUaSecurityPolicy::Basic256Sha256SignAndEncrypt,
            transport_mode: OpcUaTransportMode::Simulated,
            timeout_ms: 2000,
            allow_loopback: false,
            nodes: Vec::new(),
        }
    }
}

/// Validates standard OPC UA NodeId syntax (`ns=<u16>;s=<identifier>` or `ns=<u16>;i=<u32>`).
pub fn valid_opcua_node_id(node_id: &str) -> bool {
    let trimmed = node_id.trim();
    if trimmed.is_empty() || trimmed.len() > 160 || trimmed.chars().any(char::is_control) {
        return false;
    }
    let Some((ns_part, id_part)) = trimmed.split_once(';') else {
        return false;
    };
    let Some(ns_str) = ns_part.strip_prefix("ns=") else {
        return false;
    };
    if ns_str.parse::<u16>().is_err() {
        return false;
    }
    if let Some(int_id) = id_part.strip_prefix("i=") {
        return int_id.parse::<u32>().is_ok();
    }
    if let Some(str_id) = id_part.strip_prefix("s=") {
        return !str_id.is_empty() && str_id.len() <= 128;
    }
    false
}

/// Encodes an OPC UA Connection Protocol `HEL` binary message (`"HELF"`).
pub fn build_opcua_hello_frame(endpoint_url: &str) -> Result<Vec<u8>, DriverError> {
    let url_bytes = endpoint_url.as_bytes();
    if url_bytes.is_empty() || url_bytes.len() > 4096 {
        return Err(DriverError::invalid_parameter(
            "OPC UA endpointUrl must be 1..=4096 bytes",
        ));
    }
    let total_len = 8 + 20 + 4 + url_bytes.len();
    let msg_size = u32::try_from(total_len)
        .map_err(|_| DriverError::invalid_parameter("OPC UA HEL frame overflow"))?;
    let url_len = u32::try_from(url_bytes.len())
        .map_err(|_| DriverError::invalid_parameter("OPC UA endpointUrl overflow"))?;

    let mut frame = Vec::with_capacity(total_len);
    frame.extend_from_slice(b"HELF");
    frame.extend_from_slice(&msg_size.to_le_bytes());
    frame.extend_from_slice(&0_u32.to_le_bytes()); // ProtocolVersion = 0
    frame.extend_from_slice(&65_536_u32.to_le_bytes()); // ReceiveBufferSize
    frame.extend_from_slice(&65_536_u32.to_le_bytes()); // SendBufferSize
    frame.extend_from_slice(&(16_u32 * 1024 * 1024).to_le_bytes()); // MaxMessageSize
    frame.extend_from_slice(&4096_u32.to_le_bytes()); // MaxChunkCount
    frame.extend_from_slice(&url_len.to_le_bytes());
    frame.extend_from_slice(url_bytes);
    Ok(frame)
}

/// Parses and verifies an OPC UA `ACK` (`"ACKF"`) frame, returning negotiated `(recv_buf, send_buf)`.
pub fn parse_opcua_ack_frame(frame: &[u8]) -> Result<(u32, u32), DriverError> {
    if frame.len() < 28 || &frame[0..4] != b"ACKF" {
        return Err(DriverError::connection_failed(
            "Malformed OPC UA ACKF handshake response",
        ));
    }
    let msg_size = u32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]) as usize;
    if msg_size < 28 || frame.len() < msg_size {
        return Err(DriverError::connection_failed(
            "Truncated OPC UA ACKF frame",
        ));
    }
    let recv_buf = u32::from_le_bytes([frame[12], frame[13], frame[14], frame[15]]);
    let send_buf = u32::from_le_bytes([frame[16], frame[17], frame[18], frame[19]]);
    Ok((recv_buf, send_buf))
}

pub struct OpcUaDriver {
    id: String,
    config: OpcUaConfig,
    safety: DriverSafetyState,
    tag_cache: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
    event_seq: u64,
    offline_replay: bool,
}

impl OpcUaDriver {
    pub fn new(id: impl Into<String>, config: OpcUaConfig) -> Self {
        let mut tag_cache = BTreeMap::new();
        tag_cache.insert("safety.estop_active".to_string(), TagValue::Bool(false));
        tag_cache.insert("safety.door_open".to_string(), TagValue::Bool(false));
        for node in &config.nodes {
            if !is_safety_tag(&node.tag) {
                tag_cache
                    .entry(node.tag.clone())
                    .or_insert(TagValue::Int(0));
            }
        }
        Self {
            id: id.into(),
            config,
            safety: DriverSafetyState::new(DriverStatus::Disconnected),
            tag_cache,
            pending_events: VecDeque::new(),
            event_seq: 0,
            offline_replay: false,
        }
    }

    fn perform_live_hello_handshake(&self) -> Result<(), DriverError> {
        let timeout = Duration::from_millis(self.config.timeout_ms.clamp(100, 10_000));
        let addr_str = format!("{}:{}", self.config.host, self.config.port);
        let resolved: Vec<std::net::SocketAddr> = addr_str
            .to_socket_addrs()
            .map_err(|e| DriverError::connection_failed(format!("OPC UA resolve failed: {e}")))?
            .collect();
        if resolved.is_empty() {
            return Err(DriverError::connection_failed(
                "No resolved OPC UA socket address",
            ));
        }
        if !self.config.allow_loopback {
            for addr in &resolved {
                if !crate::manager::is_allowed_resolved_ip(addr.ip()) {
                    return Err(DriverError::invalid_parameter(format!(
                        "OPC UA resolved address {} violates SSRF network policy",
                        addr.ip()
                    )));
                }
            }
        }
        let sock_addr = resolved[0];
        let mut stream = TcpStream::connect_timeout(&sock_addr, timeout)
            .map_err(|e| DriverError::connection_failed(format!("OPC UA connect failed: {e}")))?;
        stream.set_read_timeout(Some(timeout)).map_err(|e| {
            DriverError::connection_failed(format!("OPC UA read timeout config failed: {e}"))
        })?;
        stream.set_write_timeout(Some(timeout)).map_err(|e| {
            DriverError::connection_failed(format!("OPC UA write timeout config failed: {e}"))
        })?;

        let endpoint_url = format!("opc.tcp://{}:{}", self.config.host, self.config.port);
        let hel = build_opcua_hello_frame(&endpoint_url)?;
        stream
            .write_all(&hel)
            .map_err(|e| DriverError::connection_failed(format!("OPC UA HEL write failed: {e}")))?;
        let mut ack = [0_u8; 28];
        stream.read_exact(&mut ack).map_err(|e| {
            if matches!(
                e.kind(),
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
            ) {
                DriverError::timeout(format!("OPC UA ACK timed out: {e}"))
            } else {
                DriverError::connection_failed(format!("OPC UA ACK read failed: {e}"))
            }
        })?;
        let _ = parse_opcua_ack_frame(&ack)?;
        Ok(())
    }
}

impl DeviceDriver for OpcUaDriver {
    fn id(&self) -> &str {
        &self.id
    }

    fn protocol(&self) -> &str {
        "industrial/opcua-tcp"
    }

    fn status(&self) -> DriverStatus {
        self.safety.effective_status(&self.tag_cache)
    }

    fn set_offline_replay(&mut self, replaying: bool) {
        self.offline_replay = replaying;
    }

    fn connect(&mut self) -> Result<(), DriverError> {
        if self.safety.effective_status(&self.tag_cache) == DriverStatus::EmergencyStopped {
            return Err(DriverError::emergency_stop_active());
        }
        if self.config.transport_mode == OpcUaTransportMode::TcpLive && !self.offline_replay {
            self.perform_live_hello_handshake()?;
        }
        self.safety.connect(&self.tag_cache)
    }

    fn disconnect(&mut self) -> Result<(), DriverError> {
        self.safety.disconnect(&self.tag_cache)
    }

    fn read_tag(&self, tag: &str) -> Result<TagValue, DriverError> {
        self.tag_cache
            .get(tag)
            .cloned()
            .ok_or_else(|| DriverError::tag_not_found(tag))
    }

    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError> {
        if is_safety_tag(tag) {
            return Err(DriverError::interlock_open(
                "OPC UA safety interlock tags are read-only.",
            ));
        }
        self.safety
            .check_operational(&self.id, &self.tag_cache, true)?;
        if !valid_tag_key(tag) {
            return Err(DriverError::invalid_parameter("Invalid OPC UA tag key"));
        }
        if let TagValue::String(s) = value
            && s.len() > 1024
        {
            return Err(DriverError::invalid_parameter(
                "OPC UA string value exceeds 1024 bytes",
            ));
        }
        if let Some(def) = self.config.nodes.iter().find(|n| n.tag == tag) {
            if !def.writable {
                return Err(DriverError::invalid_parameter(format!(
                    "OPC UA node '{}' ({}) is configured read-only",
                    tag, def.node_id
                )));
            }
        } else if !self.tag_cache.contains_key(tag) && self.tag_cache.len() >= MAX_DYNAMIC_TAGS {
            return Err(DriverError::invalid_parameter(
                "OPC UA dynamic tag limit exceeded",
            ));
        }
        self.tag_cache.insert(tag.to_string(), value.clone());
        push_bounded_event(
            &mut self.pending_events,
            &mut self.event_seq,
            &self.id,
            "opcua.node_written",
            Some(tag.to_string()),
            Some(value.clone()),
            serde_json::json!({ "tag": tag, "namespaceUri": self.config.namespace_uri }),
        );
        Ok(())
    }

    fn execute_command(
        &mut self,
        command: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, DriverError> {
        match command {
            "trip_estop" => {
                self.safety.trip_estop(
                    &self.id,
                    &mut self.tag_cache,
                    &mut self.pending_events,
                    &mut self.event_seq,
                );
                Ok(serde_json::json!({ "estop_active": true }))
            }
            "reset_estop" => Err(DriverError::interlock_open(
                "Hardware E-Stop on OPC UA controller must be reset physically.",
            )),
            "open_safety_door" => {
                self.tag_cache
                    .insert("safety.door_open".to_string(), TagValue::Bool(true));
                Ok(serde_json::json!({ "door_open": true }))
            }
            "close_safety_door" => Err(DriverError::interlock_open(
                "Physical OPC UA safety door interlock cannot be cleared via software command.",
            )),
            "browse_nodes" => Ok(serde_json::json!({
                "namespaceUri": self.config.namespace_uri,
                "securityPolicy": self.config.security_policy,
                "nodes": self.config.nodes,
            })),
            "write_node" => {
                self.safety
                    .check_operational(&self.id, &self.tag_cache, true)?;
                let node_id = params
                    .get("nodeId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .ok_or_else(|| DriverError::invalid_parameter("Missing OPC UA nodeId"))?;
                let def = self
                    .config
                    .nodes
                    .iter()
                    .find(|n| n.node_id == node_id)
                    .ok_or_else(|| DriverError::tag_not_found(node_id))?
                    .clone();
                if !def.writable || is_safety_tag(&def.tag) {
                    return Err(DriverError::interlock_open(format!(
                        "OPC UA node '{node_id}' is not writable"
                    )));
                }
                let raw_val = params
                    .get("value")
                    .ok_or_else(|| DriverError::invalid_parameter("Missing node value"))?;
                let tag_val = if let Some(b) = raw_val.as_bool() {
                    TagValue::Bool(b)
                } else if let Some(i) = raw_val.as_i64() {
                    TagValue::Int(i)
                } else if let Some(f) = raw_val.as_f64() {
                    if !f.is_finite() {
                        return Err(DriverError::invalid_parameter(
                            "Non-finite floating point value is not supported",
                        ));
                    }
                    TagValue::Float(f)
                } else if let Some(s) = raw_val.as_str() {
                    if s.len() > 1024 {
                        return Err(DriverError::invalid_parameter(
                            "OPC UA string value exceeds 1024 bytes",
                        ));
                    }
                    TagValue::String(s.to_string())
                } else {
                    return Err(DriverError::invalid_parameter(
                        "Unsupported OPC UA node value type",
                    ));
                };
                self.tag_cache.insert(def.tag.clone(), tag_val.clone());
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "opcua.node_written",
                    Some(def.tag.clone()),
                    Some(tag_val),
                    serde_json::json!({ "nodeId": node_id, "tag": def.tag }),
                );
                Ok(serde_json::json!({ "nodeId": node_id, "tag": def.tag, "written": true }))
            }
            _ => Err(DriverError::invalid_parameter(format!(
                "Unsupported OPC UA command: {command}"
            ))),
        }
    }

    fn poll_events(&mut self) -> Vec<DeviceEvent> {
        self.pending_events.drain(..).collect()
    }

    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!(self.tag_cache)
    }
}
