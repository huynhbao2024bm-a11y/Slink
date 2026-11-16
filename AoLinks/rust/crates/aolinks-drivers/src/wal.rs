use crate::types::DeviceEvent;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};
use std::fs::{File, OpenOptions, create_dir_all};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;

const MAX_IDEMPOTENCY_ENTRIES: usize = 16_384;
const MAX_WAL_LINE_BYTES: u64 = 1024 * 1024;
const MAX_WAL_RECORDS: usize = 50_000;

/// Recorded driver event paired with its monotonic store-local sequence number.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedEvent {
    pub seq: u64,
    pub event: DeviceEvent,
}

/// Sanitized Write-Ahead Log record scoped to a tenant `store_id`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalRecord {
    pub seq: u64,
    #[serde(default = "default_store_id")]
    pub store_id: String,
    pub kind: String,
    pub name: String,
    pub payload: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canonical_request: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_json: Option<String>,
}

fn default_store_id() -> String {
    "__default__".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WalFrame {
    crc32: u32,
    record: WalRecord,
}

#[derive(Debug, Clone)]
struct CachedCommandEntry {
    request_digest: String,
    canonical_request: String,
    response_json: String,
}

/// Bounded idempotency cache checking both SHA-256 digest and canonical request bytes.
#[derive(Debug, Default)]
pub struct IdempotencyLedger {
    entries: BTreeMap<String, CachedCommandEntry>,
    fifo_order: VecDeque<String>,
}

impl IdempotencyLedger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn canonical_request_signature(
        kind: &str,
        name: &str,
        payload: &Value,
    ) -> (String, String) {
        let mut buf = Vec::new();
        write_str_token(&mut buf, kind);
        write_str_token(&mut buf, name);
        write_canonical_json_bytes(&mut buf, payload);
        let digest = sha256_hex(&buf);
        let canonical = String::from_utf8_lossy(&buf).into_owned();
        (digest, canonical)
    }

    pub fn lookup(
        &self,
        key: &str,
        request_digest: &str,
        canonical_request: &str,
    ) -> Result<Option<String>, String> {
        let Some(entry) = self.entries.get(key) else {
            return Ok(None);
        };
        if entry.request_digest != request_digest || entry.canonical_request != canonical_request {
            return Err(
                "idempotency_conflict: Idempotency key reused with a different command or payload."
                    .to_string(),
            );
        }
        Ok(Some(mark_response_replayed(&entry.response_json, key)))
    }

    pub fn record(
        &mut self,
        key: String,
        request_digest: String,
        canonical_request: String,
        response_json: String,
    ) -> Result<(), String> {
        if let Some(existing) = self.entries.get(&key) {
            if existing.request_digest != request_digest
                || existing.canonical_request != canonical_request
            {
                return Err(
                    "idempotency_conflict: Idempotency key reused with a different command or payload."
                        .to_string(),
                );
            }
            return Ok(());
        }

        while self.entries.len() >= MAX_IDEMPOTENCY_ENTRIES {
            if let Some(oldest) = self.fifo_order.pop_front() {
                self.entries.remove(&oldest);
            } else {
                break;
            }
        }
        self.fifo_order.push_back(key.clone());
        self.entries.insert(
            key,
            CachedCommandEntry {
                request_digest,
                canonical_request,
                response_json,
            },
        );
        Ok(())
    }
}

fn mark_response_replayed(response_json: &str, key: &str) -> String {
    if let Ok(mut parsed) = serde_json::from_str::<Value>(response_json)
        && let Some(obj) = parsed.as_object_mut()
    {
        obj.insert(
            "idempotency".to_string(),
            json!({ "key": key, "replayed": true }),
        );
        return parsed.to_string();
    }
    response_json.to_string()
}

/// CRC-32 framed JSONL Write-Ahead Log with torn-tail recovery and strict permission control.
pub struct WalStore {
    path: PathBuf,
}

impl WalStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &PathBuf {
        &self.path
    }

    pub fn read_all(&self) -> Result<Vec<WalRecord>, String> {
        if !self.path.exists() {
            return Ok(Vec::new());
        }
        let file = File::open(&self.path)
            .map_err(|e| format!("wal_io_error: Failed to open WAL file: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut raw_lines: Vec<String> = Vec::new();
        let mut line_num = 0_usize;

        loop {
            let mut limited = (&mut reader).take(MAX_WAL_LINE_BYTES + 1);
            let mut line = String::new();
            let bytes_read = limited.read_line(&mut line).map_err(|e| {
                format!(
                    "wal_io_error: Failed to read WAL line {}: {e}",
                    line_num + 1
                )
            })?;
            if bytes_read == 0 {
                break;
            }
            if (bytes_read as u64) > MAX_WAL_LINE_BYTES {
                return Err(format!(
                    "wal_corrupt: WAL line {} exceeds {} byte limit",
                    line_num + 1,
                    MAX_WAL_LINE_BYTES
                ));
            }
            line_num += 1;
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                if raw_lines.len() >= MAX_WAL_RECORDS {
                    return Err(format!(
                        "wal_corrupt: WAL exceeds maximum {MAX_WAL_RECORDS} records"
                    ));
                }
                raw_lines.push(trimmed.to_string());
            }
        }

        let total = raw_lines.len();
        let mut records = Vec::with_capacity(total);
        let mut saw_torn_tail = false;

        for (idx, trimmed) in raw_lines.iter().enumerate() {
            let is_last = idx + 1 == total;
            match parse_framed_or_legacy(trimmed) {
                Ok(rec) => records.push(rec),
                Err(_) if is_last => {
                    // Crash mid-write on final record: quarantine/skip truncated EOF tail safely
                    saw_torn_tail = true;
                }
                Err(err) => {
                    return Err(format!(
                        "wal_corrupt: Corrupted WAL record at entry {}: {err}",
                        idx + 1
                    ));
                }
            }
        }

        if saw_torn_tail {
            self.rewrite_clean(&records)?;
        }

        Ok(records)
    }

    pub fn append(&self, record: &WalRecord) -> Result<(), String> {
        if let Some(parent) = self.path.parent()
            && !parent.as_os_str().is_empty()
        {
            create_dir_all(parent)
                .map_err(|e| format!("wal_io_error: Failed to create WAL directory: {e}"))?;
        }
        let rec_bytes = serde_json::to_vec(record)
            .map_err(|e| format!("wal_serialize_error: Failed to serialize WAL record: {e}"))?;
        let frame = WalFrame {
            crc32: crc32_ieee(&rec_bytes),
            record: record.clone(),
        };
        let line = serde_json::to_string(&frame)
            .map_err(|e| format!("wal_serialize_error: Failed to serialize WAL frame: {e}"))?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
            .map_err(|e| format!("wal_io_error: Failed to open WAL for append: {e}"))?;
        set_restrictive_permissions(&self.path);
        writeln!(file, "{line}")
            .map_err(|e| format!("wal_io_error: Failed to append WAL record: {e}"))?;
        file.sync_data()
            .map_err(|e| format!("wal_io_error: Failed to sync WAL data: {e}"))?;
        Ok(())
    }

    fn rewrite_clean(&self, records: &[WalRecord]) -> Result<(), String> {
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&self.path)
            .map_err(|e| format!("wal_io_error: Failed to repair torn WAL tail: {e}"))?;
        set_restrictive_permissions(&self.path);
        for rec in records {
            let rec_bytes = serde_json::to_vec(rec)
                .map_err(|e| format!("wal_serialize_error: Failed to serialize WAL record: {e}"))?;
            let frame = WalFrame {
                crc32: crc32_ieee(&rec_bytes),
                record: rec.clone(),
            };
            let line = serde_json::to_string(&frame)
                .map_err(|e| format!("wal_serialize_error: Failed to serialize WAL frame: {e}"))?;
            writeln!(file, "{line}")
                .map_err(|e| format!("wal_io_error: Failed to rewrite WAL record: {e}"))?;
        }
        file.sync_data()
            .map_err(|e| format!("wal_io_error: Failed to sync repaired WAL: {e}"))?;
        Ok(())
    }
}

fn parse_framed_or_legacy(line: &str) -> Result<WalRecord, String> {
    let val: Value = serde_json::from_str(line).map_err(|e| format!("invalid JSON: {e}"))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "WAL line must be JSON object".to_string())?;
    if obj.contains_key("crc32") && obj.contains_key("record") {
        let frame: WalFrame =
            serde_json::from_value(val).map_err(|e| format!("invalid WAL frame: {e}"))?;
        let rec_bytes = serde_json::to_vec(&frame.record)
            .map_err(|e| format!("failed to re-encode WAL record: {e}"))?;
        if crc32_ieee(&rec_bytes) != frame.crc32 {
            return Err("CRC-32 checksum mismatch".to_string());
        }
        Ok(frame.record)
    } else {
        serde_json::from_value(val).map_err(|e| format!("invalid WAL record: {e}"))
    }
}

#[cfg(unix)]
fn set_restrictive_permissions(path: &PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn set_restrictive_permissions(_path: &PathBuf) {}

fn write_str_token(buf: &mut Vec<u8>, s: &str) {
    buf.extend_from_slice(&(s.len() as u64).to_le_bytes());
    buf.extend_from_slice(s.as_bytes());
}

fn write_canonical_json_bytes(buf: &mut Vec<u8>, val: &Value) {
    match val {
        Value::Null => buf.push(b'N'),
        Value::Bool(b) => buf.push(if *b { b'T' } else { b'F' }),
        Value::Number(n) => {
            buf.push(b'I');
            if let Some(i) = n.as_i64() {
                write_str_token(buf, &i.to_string());
            } else if let Some(u) = n.as_u64() {
                write_str_token(buf, &u.to_string());
            } else {
                write_str_token(buf, &n.to_string());
            }
        }
        Value::String(s) => {
            buf.push(b'S');
            write_str_token(buf, s);
        }
        Value::Array(items) => {
            buf.push(b'A');
            buf.extend_from_slice(&(items.len() as u64).to_le_bytes());
            for item in items {
                write_canonical_json_bytes(buf, item);
            }
        }
        Value::Object(map) => {
            buf.push(b'O');
            let mut sorted: BTreeMap<&str, &Value> = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k.as_str(), v);
            }
            buf.extend_from_slice(&(sorted.len() as u64).to_le_bytes());
            for (k, v) in sorted {
                write_str_token(buf, k);
                write_canonical_json_bytes(buf, v);
            }
        }
    }
}

pub fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (i, slot) in w.iter_mut().enumerate().take(16) {
            let j = i * 4;
            *slot = u32::from_be_bytes([block[j], block[j + 1], block[j + 2], block[j + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    format!(
        "{:08x}{:08x}{:08x}{:08x}{:08x}{:08x}{:08x}{:08x}",
        h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]
    )
}
