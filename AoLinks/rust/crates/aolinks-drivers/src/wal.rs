use crate::types::DeviceEvent;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};
use std::fs::{File, OpenOptions, create_dir_all, rename};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::PathBuf;
use std::sync::Arc;

const MAX_IDEMPOTENCY_ENTRIES: usize = 4_096;
const MAX_IDEMPOTENCY_BYTES: usize = 16 * 1024 * 1024;
const MAX_WAL_LINE_BYTES: usize = 1024 * 1024;
const MAX_WAL_RECORDS: usize = 50_000;
const WAL_COMPACT_THRESHOLD: usize = 25_000;

/// Precomputed IEEE CRC-32 lookup table (fast O(N) byte scanning).
const fn build_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut crc = i as u32;
        let mut bit = 0;
        while bit < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
}

const CRC32_TABLE: [u32; 256] = build_crc32_table();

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
    pub response_json: Option<String>,
}

fn default_store_id() -> String {
    "__default__".to_string()
}

#[derive(Debug, Clone)]
struct CachedCommandEntry {
    request_digest: [u8; 32],
    replayed_response: Arc<str>,
    approx_bytes: usize,
}

/// Bounded idempotency cache storing SHA-256 request digests and pre-built replayed responses.
#[derive(Debug, Default)]
pub struct IdempotencyLedger {
    entries: BTreeMap<String, CachedCommandEntry>,
    fifo_order: VecDeque<String>,
    total_bytes: usize,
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

    pub fn canonical_request_digest(kind: &str, name: &str, payload: &Value) -> [u8; 32] {
        let mut buf = Vec::with_capacity(256);
        write_str_token(&mut buf, kind);
        write_str_token(&mut buf, name);
        write_canonical_json_bytes(&mut buf, payload);
        sha256_bytes(&buf)
    }

    pub fn digest_hex(digest: &[u8; 32]) -> String {
        encode_hex(digest)
    }

    pub fn parse_digest_hex(hex_str: &str) -> Option<[u8; 32]> {
        if hex_str.len() != 64 {
            return None;
        }
        let mut out = [0u8; 32];
        let (chunks, _) = hex_str.as_bytes().as_chunks::<2>();
        for (idx, chunk) in chunks.iter().enumerate() {
            let s = std::str::from_utf8(chunk).ok()?;
            out[idx] = u8::from_str_radix(s, 16).ok()?;
        }
        Some(out)
    }

    pub fn lookup(&self, key: &str, request_digest: &[u8; 32]) -> Result<Option<String>, String> {
        let Some(entry) = self.entries.get(key) else {
            return Ok(None);
        };
        if &entry.request_digest != request_digest {
            return Err(
                "idempotency_conflict: Idempotency key reused with a different command or payload."
                    .to_string(),
            );
        }
        Ok(Some(entry.replayed_response.as_ref().to_string()))
    }

    pub fn record(
        &mut self,
        key: String,
        request_digest: [u8; 32],
        response_json: &str,
    ) -> Result<(), String> {
        if let Some(existing) = self.entries.get(&key) {
            if existing.request_digest != request_digest {
                return Err(
                    "idempotency_conflict: Idempotency key reused with a different command or payload."
                        .to_string(),
                );
            }
            return Ok(());
        }

        let replayed: Arc<str> = Arc::from(mark_response_replayed(response_json, &key));
        let entry_bytes = key.len() + 32 + replayed.len();

        while !self.entries.is_empty()
            && (self.entries.len() >= MAX_IDEMPOTENCY_ENTRIES
                || (self.total_bytes.saturating_add(entry_bytes) > MAX_IDEMPOTENCY_BYTES))
        {
            if let Some(oldest) = self.fifo_order.pop_front() {
                if let Some(removed) = self.entries.remove(&oldest) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.approx_bytes);
                }
            } else {
                break;
            }
        }

        self.total_bytes = self.total_bytes.saturating_add(entry_bytes);
        self.fifo_order.push_back(key.clone());
        self.entries.insert(
            key,
            CachedCommandEntry {
                request_digest,
                replayed_response: replayed,
                approx_bytes: entry_bytes,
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

/// Persistent CRC-32 framed Write-Ahead Log with buffered writer, bounded lines, and atomic compaction.
pub struct WalStore {
    path: PathBuf,
    writer: Option<BufWriter<File>>,
    record_count: usize,
}

impl WalStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            writer: None,
            record_count: 0,
        }
    }

    pub fn path(&self) -> &PathBuf {
        &self.path
    }

    pub fn read_all(&mut self) -> Result<Vec<WalRecord>, String> {
        if !self.path.exists() {
            self.record_count = 0;
            return Ok(Vec::new());
        }
        let file = File::open(&self.path)
            .map_err(|e| format!("wal_io_error: Failed to open WAL file: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut raw_lines: Vec<String> = Vec::new();
        let mut line_num = 0_usize;

        loop {
            let mut limited = (&mut reader).take((MAX_WAL_LINE_BYTES as u64) + 1);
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
            if bytes_read > MAX_WAL_LINE_BYTES {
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
            match parse_crc_line(trimmed) {
                Ok(rec) => records.push(rec),
                Err(_) if is_last => {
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
            self.atomic_rewrite(&records)?;
        }
        self.record_count = records.len();
        Ok(records)
    }

    pub fn append(&mut self, record: &WalRecord) -> Result<(), String> {
        let rec_json = serde_json::to_string(record)
            .map_err(|e| format!("wal_serialize_error: Failed to serialize WAL record: {e}"))?;
        let frame_crc = crc32_ieee(rec_json.as_bytes());
        let line = format!("{frame_crc:08x}|{rec_json}");
        if line.len() + 1 > MAX_WAL_LINE_BYTES {
            return Err("wal_serialize_error: WAL frame exceeds 1 MiB safety limit".to_string());
        }

        if self.writer.is_none() {
            if let Some(parent) = self.path.parent()
                && !parent.as_os_str().is_empty()
            {
                create_dir_all(parent)
                    .map_err(|e| format!("wal_io_error: Failed to create WAL directory: {e}"))?;
            }
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.path)
                .map_err(|e| format!("wal_io_error: Failed to open WAL for append: {e}"))?;
            set_restrictive_permissions(&self.path);
            self.writer = Some(BufWriter::new(file));
        }

        if let Some(ref mut writer) = self.writer {
            writeln!(writer, "{line}")
                .map_err(|e| format!("wal_io_error: Failed to append WAL record: {e}"))?;
            writer
                .flush()
                .map_err(|e| format!("wal_io_error: Failed to flush WAL record: {e}"))?;
            writer
                .get_ref()
                .sync_data()
                .map_err(|e| format!("wal_io_error: Failed to sync WAL data: {e}"))?;
        }
        self.record_count = self.record_count.saturating_add(1);
        Ok(())
    }

    pub fn needs_compaction(&self) -> bool {
        self.record_count >= WAL_COMPACT_THRESHOLD
    }

    /// Atomically replaces the WAL file with a compact set of active state/safety records.
    pub fn compact_with_records(&mut self, records: &[WalRecord]) -> Result<(), String> {
        self.writer = None;
        self.atomic_rewrite(records)?;
        self.record_count = records.len();
        Ok(())
    }

    fn atomic_rewrite(&mut self, records: &[WalRecord]) -> Result<(), String> {
        if let Some(parent) = self.path.parent()
            && !parent.as_os_str().is_empty()
        {
            create_dir_all(parent)
                .map_err(|e| format!("wal_io_error: Failed to create WAL directory: {e}"))?;
        }
        self.writer = None;
        let tmp_path = self.path.with_extension("jsonl.tmp");
        {
            let file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&tmp_path)
                .map_err(|e| format!("wal_io_error: Failed to create WAL temp file: {e}"))?;
            set_restrictive_permissions(&tmp_path);
            let mut writer = BufWriter::new(file);
            for rec in records {
                let rec_json = serde_json::to_string(rec).map_err(|e| {
                    format!("wal_serialize_error: Failed to encode WAL record: {e}")
                })?;
                let frame_crc = crc32_ieee(rec_json.as_bytes());
                let line = format!("{frame_crc:08x}|{rec_json}");
                if line.len() + 1 > MAX_WAL_LINE_BYTES {
                    return Err("wal_serialize_error: Compacted WAL record too large".to_string());
                }
                writeln!(writer, "{line}")
                    .map_err(|e| format!("wal_io_error: Failed writing WAL temp line: {e}"))?;
            }
            writer
                .flush()
                .map_err(|e| format!("wal_io_error: Failed flushing WAL temp file: {e}"))?;
            writer
                .get_ref()
                .sync_data()
                .map_err(|e| format!("wal_io_error: Failed syncing WAL temp file: {e}"))?;
        }
        rename(&tmp_path, &self.path)
            .map_err(|e| format!("wal_io_error: Failed to swap compacted WAL file: {e}"))?;
        set_restrictive_permissions(&self.path);
        Ok(())
    }
}

fn parse_crc_line(line: &str) -> Result<WalRecord, String> {
    if let Some((hex_crc, rec_json)) = line.split_once('|')
        && hex_crc.len() == 8
    {
        let expected_crc =
            u32::from_str_radix(hex_crc, 16).map_err(|_| "invalid CRC-32 hex".to_string())?;
        if crc32_ieee(rec_json.as_bytes()) != expected_crc {
            return Err("CRC-32 checksum mismatch".to_string());
        }
        return serde_json::from_str(rec_json).map_err(|e| format!("invalid framed WAL JSON: {e}"));
    }

    // Also support structured JSON frame { "crc32": <u32>, "record": { ... } } written by v1 tests
    let val: Value = serde_json::from_str(line).map_err(|e| format!("invalid JSON: {e}"))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "WAL line must be CRC-framed or structured frame".to_string())?;
    let crc = obj
        .get("crc32")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .ok_or_else(|| "Unframed WAL entry rejected (missing crc32)".to_string())?;
    let record_val = obj
        .get("record")
        .ok_or_else(|| "Missing WAL record field".to_string())?;
    let record: WalRecord = serde_json::from_value(record_val.clone())
        .map_err(|e| format!("invalid WAL record: {e}"))?;
    let rec_bytes =
        serde_json::to_vec(&record).map_err(|e| format!("failed to re-encode WAL record: {e}"))?;
    if crc32_ieee(&rec_bytes) != crc {
        return Err("CRC-32 checksum mismatch".to_string());
    }
    Ok(record)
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

/// Fast table-driven IEEE CRC-32 checksum.
pub fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in bytes {
        let idx = ((crc ^ u32::from(b)) & 0xFF) as usize;
        crc = (crc >> 8) ^ CRC32_TABLE[idx];
    }
    !crc
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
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

    let mut out = [0u8; 32];
    for (idx, word) in h.iter().enumerate() {
        out[idx * 4..(idx + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn encode_hex(bytes: &[u8; 32]) -> String {
    let mut s = String::with_capacity(64);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

pub fn sha256_hex(data: &[u8]) -> String {
    encode_hex(&sha256_bytes(data))
}
