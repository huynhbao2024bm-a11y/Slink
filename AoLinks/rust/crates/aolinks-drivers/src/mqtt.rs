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
pub enum MqttTransportMode {
    #[default]
    Simulated,
    TcpLive,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MqttDriverConfig {
    pub broker_host: String,
    pub broker_port: u16,
    pub client_id: String,
    pub telemetry_topic_prefix: String,
    pub command_topic_prefix: String,
    pub qos: u8,
    pub keep_alive_sec: u16,
    #[serde(default)]
    pub transport_mode: MqttTransportMode,
    #[serde(skip)]
    pub allow_loopback: bool,
}

impl Default for MqttDriverConfig {
    fn default() -> Self {
        Self {
            broker_host: "127.0.0.1".to_string(),
            broker_port: 1883,
            client_id: "aolinks-edge-gateway".to_string(),
            telemetry_topic_prefix: "aolinks/telemetry".to_string(),
            command_topic_prefix: "aolinks/commands".to_string(),
            qos: 1,
            keep_alive_sec: 60,
            transport_mode: MqttTransportMode::Simulated,
            allow_loopback: false,
        }
    }
}

pub fn encode_mqtt_remaining_length(mut len: usize) -> Result<Vec<u8>, DriverError> {
    if len > 268_435_455 {
        return Err(DriverError::invalid_parameter(
            "MQTT payload exceeds protocol 256 MiB maximum",
        ));
    }
    let mut out = Vec::with_capacity(4);
    loop {
        let mut encoded = (len % 128) as u8;
        len /= 128;
        if len > 0 {
            encoded |= 0x80;
        }
        out.push(encoded);
        if len == 0 {
            break;
        }
    }
    Ok(out)
}

pub fn build_mqtt_connect_packet(
    client_id: &str,
    keep_alive_sec: u16,
) -> Result<Vec<u8>, DriverError> {
    let cid_bytes = client_id.as_bytes();
    let cid_len = u16::try_from(cid_bytes.len())
        .map_err(|_| DriverError::invalid_parameter("MQTT clientId exceeds u16"))?;
    let mut body = Vec::with_capacity(12 + cid_bytes.len());
    body.extend_from_slice(&[0x00, 0x04, b'M', b'Q', b'T', b'T', 0x04, 0x02]);
    body.extend_from_slice(&keep_alive_sec.to_be_bytes());
    body.extend_from_slice(&cid_len.to_be_bytes());
    body.extend_from_slice(cid_bytes);

    let rem_len = encode_mqtt_remaining_length(body.len())?;
    let mut packet = Vec::with_capacity(1 + rem_len.len() + body.len());
    packet.push(0x10);
    packet.extend_from_slice(&rem_len);
    packet.extend_from_slice(&body);
    Ok(packet)
}

pub fn build_mqtt_publish_packet(
    topic: &str,
    payload: &[u8],
    qos: u8,
    packet_id: u16,
) -> Result<Vec<u8>, DriverError> {
    if qos > 1 {
        return Err(DriverError::invalid_parameter(
            "MQTT driver supports QoS 0 or 1",
        ));
    }
    let topic_bytes = topic.as_bytes();
    let topic_len = u16::try_from(topic_bytes.len())
        .map_err(|_| DriverError::invalid_parameter("MQTT topic exceeds u16"))?;
    let mut body = Vec::with_capacity(2 + topic_bytes.len() + 2 + payload.len());
    body.extend_from_slice(&topic_len.to_be_bytes());
    body.extend_from_slice(topic_bytes);
    if qos > 0 {
        body.extend_from_slice(&packet_id.max(1).to_be_bytes());
    }
    body.extend_from_slice(payload);

    let rem_len = encode_mqtt_remaining_length(body.len())?;
    let mut packet = Vec::with_capacity(1 + rem_len.len() + body.len());
    packet.push(0x30 | ((qos & 0x03) << 1));
    packet.extend_from_slice(&rem_len);
    packet.extend_from_slice(&body);
    Ok(packet)
}

pub fn parse_mqtt_connack(packet: &[u8]) -> Result<(), DriverError> {
    if packet.len() < 4 || packet[0] != 0x20 || packet[1] != 0x02 || (packet[2] & 0xFE) != 0 {
        return Err(DriverError::connection_failed(
            "Malformed MQTT CONNACK packet",
        ));
    }
    if packet[3] != 0x00 {
        return Err(DriverError::connection_failed(format!(
            "MQTT broker rejected connection (CONNACK rc={})",
            packet[3]
        )));
    }
    Ok(())
}

pub fn valid_mqtt_topic_prefix(prefix: &str) -> bool {
    let trimmed = prefix.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 128
        && !trimmed.starts_with('/')
        && !trimmed.ends_with('/')
        && !trimmed.contains("//")
        && trimmed
            .split('/')
            .all(|seg| !seg.is_empty() && seg != "." && seg != "..")
        && trimmed
            .chars()
            .all(|c| !c.is_control() && !c.is_whitespace() && c != '#' && c != '+')
}

pub struct MqttDriver {
    id: String,
    config: MqttDriverConfig,
    safety: DriverSafetyState,
    tag_cache: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
    event_seq: u64,
    offline_replay: bool,
}

impl MqttDriver {
    pub fn new(id: impl Into<String>, config: MqttDriverConfig) -> Self {
        let mut tag_cache = BTreeMap::new();
        tag_cache.insert("safety.estop_active".to_string(), TagValue::Bool(false));
        tag_cache.insert("safety.door_open".to_string(), TagValue::Bool(false));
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

    pub fn handle_incoming_telemetry(&mut self, topic: &str, payload_json: &serde_json::Value) {
        let tag = topic
            .strip_prefix(&format!("{}/", self.config.telemetry_topic_prefix))
            .unwrap_or(topic)
            .to_string();

        if !valid_tag_key(&tag) {
            return;
        }
        // External telemetry may latch safety alarms to true, never clear active E-Stop / door interlock
        if is_safety_tag(&tag) {
            if payload_json.as_bool() == Some(true) && tag == "safety.estop_active" {
                self.safety.trip_estop(
                    &self.id,
                    &mut self.tag_cache,
                    &mut self.pending_events,
                    &mut self.event_seq,
                );
            } else if payload_json.as_bool() == Some(true) && tag == "safety.door_open" {
                self.tag_cache.insert(tag, TagValue::Bool(true));
            }
            return;
        }
        if !self.tag_cache.contains_key(&tag) && self.tag_cache.len() >= MAX_DYNAMIC_TAGS {
            return;
        }

        let val = if let Some(b) = payload_json.as_bool() {
            TagValue::Bool(b)
        } else if let Some(i) = payload_json.as_i64() {
            TagValue::Int(i)
        } else if let Some(f) = payload_json.as_f64() {
            TagValue::Float(f)
        } else if let Some(s) = payload_json.as_str() {
            TagValue::String(s.to_string())
        } else {
            TagValue::String(payload_json.to_string())
        };

        self.tag_cache.insert(tag.clone(), val.clone());
        push_bounded_event(
            &mut self.pending_events,
            &mut self.event_seq,
            &self.id,
            "mqtt.telemetry_received",
            Some(tag),
            Some(val),
            payload_json.clone(),
        );
    }
    fn connect_and_handshake(&self) -> Result<TcpStream, DriverError> {
        let timeout = Duration::from_secs(3);
        let addr_str = format!("{}:{}", self.config.broker_host, self.config.broker_port);
        let sock_addr = addr_str
            .to_socket_addrs()
            .map_err(|e| {
                DriverError::connection_failed(format!("MQTT broker resolve failed: {e}"))
            })?
            .next()
            .ok_or_else(|| DriverError::connection_failed("No resolved MQTT broker socket"))?;
        if !self.config.allow_loopback && !crate::manager::is_allowed_resolved_ip(sock_addr.ip()) {
            return Err(DriverError::invalid_parameter(format!(
                "MQTT resolved broker address {} violates SSRF network policy",
                sock_addr.ip()
            )));
        }
        let mut stream = TcpStream::connect_timeout(&sock_addr, timeout)
            .map_err(|e| DriverError::connection_failed(format!("MQTT connect failed: {e}")))?;
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(timeout));

        let conn_pkt =
            build_mqtt_connect_packet(&self.config.client_id, self.config.keep_alive_sec)?;
        stream.write_all(&conn_pkt).map_err(|e| {
            DriverError::connection_failed(format!("MQTT CONNECT write failed: {e}"))
        })?;
        let mut connack = [0_u8; 4];
        stream
            .read_exact(&mut connack)
            .map_err(|e| DriverError::timeout(format!("MQTT CONNACK read failed: {e}")))?;
        parse_mqtt_connack(&connack)?;
        Ok(stream)
    }

    fn publish_live_mqtt(&self, topic: &str, payload: &[u8]) -> Result<(), DriverError> {
        if self.config.transport_mode == MqttTransportMode::Simulated || self.offline_replay {
            return Ok(());
        }
        let mut stream = self.connect_and_handshake()?;
        let qos = self.config.qos.min(1);
        let packet_id: u16 = 1;
        let pub_pkt = build_mqtt_publish_packet(topic, payload, qos, packet_id)?;
        stream.write_all(&pub_pkt).map_err(|e| {
            DriverError::connection_failed(format!("MQTT PUBLISH write failed: {e}"))
        })?;
        if qos == 1 {
            let mut puback = [0_u8; 4];
            stream
                .read_exact(&mut puback)
                .map_err(|e| DriverError::timeout(format!("MQTT PUBACK read failed: {e}")))?;
            if puback[0] != 0x40
                || puback[1] != 0x02
                || u16::from_be_bytes([puback[2], puback[3]]) != packet_id
            {
                return Err(DriverError::connection_failed(
                    "Invalid MQTT PUBACK acknowledgement from broker",
                ));
            }
        }
        let _ = stream.write_all(&[0xE0, 0x00]); // DISCONNECT
        Ok(())
    }
}

impl DeviceDriver for MqttDriver {
    fn id(&self) -> &str {
        &self.id
    }

    fn protocol(&self) -> &str {
        "iiot/mqtt-v311"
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
        if self.config.transport_mode == MqttTransportMode::TcpLive && !self.offline_replay {
            let mut stream = self.connect_and_handshake()?;
            let _ = stream.write_all(&[0xE0, 0x00]);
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
                "Safety interlock tags are read-only; use trip_estop / reset_estop commands.",
            ));
        }
        self.safety
            .check_operational(&self.id, &self.tag_cache, true)?;
        if !valid_tag_key(tag) {
            return Err(DriverError::invalid_parameter("Invalid MQTT tag key"));
        }
        if !self.tag_cache.contains_key(tag) && self.tag_cache.len() >= MAX_DYNAMIC_TAGS {
            return Err(DriverError::invalid_parameter(
                "Tag limit exceeded for MQTT driver",
            ));
        }
        self.tag_cache.insert(tag.to_string(), value.clone());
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
                "Hardware E-Stop on MQTT field device must be reset physically.",
            )),
            "open_safety_door" => {
                self.tag_cache
                    .insert("safety.door_open".to_string(), TagValue::Bool(true));
                Ok(serde_json::json!({ "door_open": true }))
            }
            "close_safety_door" => Err(DriverError::interlock_open(
                "Physical safety door interlock cannot be cleared via MQTT software command.",
            )),
            "ingest_telemetry" => {
                self.safety
                    .check_operational(&self.id, &self.tag_cache, true)?;
                let topic = params
                    .get("topic")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing telemetry topic"))?;
                let value = params
                    .get("value")
                    .ok_or_else(|| DriverError::invalid_parameter("Missing telemetry value"))?;
                self.handle_incoming_telemetry(topic, value);
                Ok(serde_json::json!({ "ingested": true, "topic": topic }))
            }
            _ => {
                self.safety
                    .check_operational(&self.id, &self.tag_cache, true)?;
                let clean_cmd = command.trim();
                if clean_cmd.is_empty()
                    || clean_cmd.len() > 80
                    || !clean_cmd
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
                {
                    return Err(DriverError::invalid_parameter(format!(
                        "Invalid MQTT command topic segment: '{command}'"
                    )));
                }
                let topic = format!("{}/{}", self.config.command_topic_prefix, clean_cmd);
                let payload_bytes = serde_json::to_vec(params).map_err(|e| {
                    DriverError::invalid_parameter(format!("Invalid MQTT JSON payload: {e}"))
                })?;
                self.publish_live_mqtt(&topic, &payload_bytes)?;
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "mqtt.command_published",
                    Some(topic.clone()),
                    None,
                    serde_json::json!({ "topic": topic, "qos": self.config.qos, "payload": params }),
                );
                Ok(serde_json::json!({
                    "published_topic": topic,
                    "qos": self.config.qos,
                    "transportMode": self.config.transport_mode,
                    "payload": params
                }))
            }
        }
    }

    fn poll_events(&mut self) -> Vec<DeviceEvent> {
        self.pending_events.drain(..).collect()
    }

    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!(self.tag_cache)
    }
}
