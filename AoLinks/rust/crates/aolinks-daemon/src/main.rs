use aolinks_drivers::{TenantDriverRegistry, dispatch_registry_envelope, sha256_hex};
use serde_json::json;
use std::env;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_HEADER_LINES: usize = 64;
const MAX_LINE_BYTES: usize = 16 * 1024;
const MAX_ACTIVE_CONNECTIONS: usize = 64;
const MAX_WORKERS: usize = 16;
const MIN_PRODUCTION_TOKEN_LEN: usize = 32;
const REQUEST_DEADLINE: Duration = Duration::from_secs(15);
const KEEP_ALIVE_IDLE_TIMEOUT: Duration = Duration::from_secs(30);

struct DaemonState {
    registry: TenantDriverRegistry,
    auth_token_sha256: Option<[u8; 32]>,
    allow_insecure_ndjson: bool,
    active_connections: AtomicUsize,
}

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let hex_str = sha256_hex(input);
    let mut out = [0_u8; 32];
    let (chunks, _) = hex_str.as_bytes().as_chunks::<2>();
    for (idx, chunk) in chunks.iter().enumerate() {
        let hi = hex_nibble(chunk[0]);
        let lo = hex_nibble(chunk[1]);
        out[idx] = (hi << 4) | lo;
    }
    out
}

fn hex_nibble(b: u8) -> u8 {
    match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => b - b'a' + 10,
        b'A'..=b'F' => b - b'A' + 10,
        _ => 0,
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0_u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn verify_bearer_auth(expected_sha256: Option<&[u8; 32]>, auth_header: Option<&str>) -> bool {
    let Some(expected) = expected_sha256 else {
        return true;
    };
    let provided = auth_header
        .and_then(|h| {
            h.strip_prefix("Bearer ")
                .or_else(|| h.strip_prefix("bearer "))
        })
        .unwrap_or("");
    if provided.is_empty() {
        return false;
    }
    let provided_digest = sha256_bytes(provided.as_bytes());
    constant_time_eq(&provided_digest, expected)
}

fn handle_envelope(state: &DaemonState, envelope_json: &str) -> Result<String, String> {
    dispatch_registry_envelope(&state.registry, envelope_json)
}

fn http_status_for_error(err: &str) -> (u16, &'static str) {
    if err.starts_with("emergency_stop_active:")
        || err.starts_with("interlock_open:")
        || err.starts_with("idempotency_conflict:")
        || err.starts_with("driver_disconnected:")
    {
        (409, "Conflict")
    } else if err.starts_with("driver_not_found:") || err.starts_with("tag_not_found:") {
        (404, "Not Found")
    } else if err.starts_with("tenant_limit_exceeded:") {
        (503, "Service Unavailable")
    } else if err.starts_with("internal_error:")
        || err.starts_with("wal_io_error:")
        || err.starts_with("wal_serialize_error:")
        || err.starts_with("wal_corrupt:")
    {
        (500, "Internal Server Error")
    } else {
        (400, "Bad Request")
    }
}

fn write_json_response(
    writer: &mut impl Write,
    code: u16,
    reason: &str,
    body: &str,
    keep_alive: bool,
) {
    let conn_hdr = if keep_alive {
        "keep-alive\r\nKeep-Alive: timeout=30"
    } else {
        "close"
    };
    let resp = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: {conn_hdr}\r\n\r\n{body}",
        body.len()
    );
    let _ = writer.write_all(resp.as_bytes());
    let _ = writer.flush();
}

fn valid_loopback_host(host_header: &str) -> bool {
    let raw = host_header.trim().to_ascii_lowercase();
    let host_only = if raw.starts_with('[') {
        match raw.split_once(']') {
            Some((bracketed, rest)) => {
                if !rest.is_empty() && !rest.starts_with(':') {
                    return false;
                }
                &bracketed[1..]
            }
            None => return false,
        }
    } else {
        raw.split(':').next().unwrap_or("")
    };
    matches!(host_only, "localhost" | "127.0.0.1" | "::1")
}

/// Reads a single `\n`-terminated line from `BufRead` scanning buffer slices without single-byte syscalls.
fn read_bounded_line(
    reader: &mut impl BufRead,
    max_bytes: usize,
    deadline: Instant,
) -> Result<String, &'static str> {
    let mut buf = Vec::new();
    loop {
        if Instant::now() > deadline {
            return Err("timeout");
        }
        let available = match reader.fill_buf() {
            Ok(slice) => slice,
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err("io_error"),
        };
        if available.is_empty() {
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take_len = pos + 1;
            if buf.len() + take_len > max_bytes {
                return Err("line_too_large");
            }
            buf.extend_from_slice(&available[..take_len]);
            reader.consume(take_len);
            break;
        }
        let chunk_len = available.len();
        if buf.len() + chunk_len > max_bytes {
            return Err("line_too_large");
        }
        buf.extend_from_slice(available);
        reader.consume(chunk_len);
    }
    String::from_utf8(buf).map_err(|_| "invalid_utf8")
}

fn read_exact_bounded(
    reader: &mut impl Read,
    len: usize,
    deadline: Instant,
) -> Result<Vec<u8>, &'static str> {
    let mut buf = vec![0u8; len];
    let mut offset = 0;
    while offset < len {
        if Instant::now() > deadline {
            return Err("timeout");
        }
        match reader.read(&mut buf[offset..]) {
            Ok(0) => return Err("incomplete"),
            Ok(n) => offset += n,
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err("io_error"),
        }
    }
    Ok(buf)
}

fn looks_like_http_request_line(first_line: &str) -> bool {
    first_line.contains(" HTTP/")
        || matches!(
            first_line.split_whitespace().next(),
            Some(
                "GET"
                    | "POST"
                    | "PUT"
                    | "DELETE"
                    | "PATCH"
                    | "HEAD"
                    | "OPTIONS"
                    | "CONNECT"
                    | "TRACE"
            )
        )
}

fn process_stream(reader: &mut impl BufRead, writer: &mut impl Write, state: &DaemonState) {
    loop {
        let idle_deadline = Instant::now() + KEEP_ALIVE_IDLE_TIMEOUT;
        let first_line = match read_bounded_line(reader, MAX_BODY_BYTES + 1024, idle_deadline) {
            Ok(line) if !line.is_empty() => line,
            Ok(_) => return,
            Err("line_too_large") => {
                let err_body =
                    json!({ "error": "payload_too_large: Input line exceeds 256 KB limit" })
                        .to_string();
                write_json_response(writer, 413, "Payload Too Large", &err_body, false);
                return;
            }
            Err(_) => return,
        };

        let request_deadline = Instant::now() + REQUEST_DEADLINE;

        if !looks_like_http_request_line(&first_line) {
            if state.auth_token_sha256.is_some() || !state.allow_insecure_ndjson {
                let err_body = json!({
                    "error": "unauthorized: Raw TCP NDJSON disabled without --allow-insecure-dev and unset token"
                })
                .to_string();
                let _ = writeln!(writer, "{err_body}");
                let _ = writer.flush();
                return;
            }
            let trimmed = first_line.trim();
            let resp = match handle_envelope(state, trimmed) {
                Ok(json_str) => json_str,
                Err(e) => json!({ "error": e }).to_string(),
            };
            let _ = writeln!(writer, "{resp}");
            let _ = writer.flush();
            return;
        }

        if first_line.len() > MAX_LINE_BYTES {
            let err_body =
                json!({ "error": "invalid_message: Request line exceeds 16 KB" }).to_string();
            write_json_response(writer, 414, "URI Too Long", &err_body, false);
            return;
        }
        let parts: Vec<&str> = first_line.split_whitespace().collect();
        let method = parts.first().copied().unwrap_or("");
        let path = parts.get(1).copied().unwrap_or("");
        let http_version = parts.get(2).copied().unwrap_or("HTTP/1.1");

        let mut content_length: Option<usize> = None;
        let mut saw_chunked = false;
        let mut content_type: Option<String> = None;
        let mut auth_header: Option<String> = None;
        let mut host_seen = false;
        let mut host_valid = false;
        let mut close_requested = http_version == "HTTP/1.0";

        for header_idx in 0..=MAX_HEADER_LINES {
            if header_idx == MAX_HEADER_LINES {
                let err_body =
                    json!({ "error": "invalid_message: Too many HTTP headers" }).to_string();
                write_json_response(writer, 400, "Bad Request", &err_body, false);
                return;
            }
            let line = match read_bounded_line(reader, MAX_LINE_BYTES, request_deadline) {
                Ok(l) => l,
                Err(_) => {
                    let err_body =
                        json!({ "error": "invalid_message: Malformed or oversized header" })
                            .to_string();
                    write_json_response(writer, 400, "Bad Request", &err_body, false);
                    return;
                }
            };
            if line.is_empty() || line == "\r\n" || line == "\n" {
                break;
            }
            let Some((raw_name, raw_val)) = line.split_once(':') else {
                let err_body =
                    json!({ "error": "invalid_message: Malformed HTTP header" }).to_string();
                write_json_response(writer, 400, "Bad Request", &err_body, false);
                return;
            };
            let h_name = raw_name.trim().to_ascii_lowercase();
            let h_val = raw_val.trim();

            match h_name.as_str() {
                "content-length" => {
                    let parsed_len = match h_val.parse::<usize>() {
                        Ok(n) => n,
                        Err(_) => {
                            let err_body = json!({
                                "error": "invalid_message: Invalid Content-Length header"
                            })
                            .to_string();
                            write_json_response(writer, 400, "Bad Request", &err_body, false);
                            return;
                        }
                    };
                    if let Some(prev) = content_length
                        && prev != parsed_len
                    {
                        let err_body = json!({
                            "error": "invalid_message: Conflicting Content-Length headers"
                        })
                        .to_string();
                        write_json_response(writer, 400, "Bad Request", &err_body, false);
                        return;
                    }
                    if content_length.is_some() {
                        let err_body = json!({
                            "error": "invalid_message: Duplicate Content-Length header"
                        })
                        .to_string();
                        write_json_response(writer, 400, "Bad Request", &err_body, false);
                        return;
                    }
                    if parsed_len > MAX_BODY_BYTES {
                        let err_body = json!({
                            "error": "payload_too_large: Request body exceeds 256 KB limit"
                        })
                        .to_string();
                        write_json_response(writer, 413, "Payload Too Large", &err_body, false);
                        return;
                    }
                    content_length = Some(parsed_len);
                }
                "transfer-encoding" => {
                    saw_chunked = true;
                }
                "content-type" => {
                    content_type = Some(h_val.to_ascii_lowercase());
                }
                "authorization" => {
                    auth_header = Some(h_val.to_string());
                }
                "host" => {
                    if host_seen {
                        let err_body = json!({
                            "error": "invalid_message: Duplicate Host header"
                        })
                        .to_string();
                        write_json_response(writer, 400, "Bad Request", &err_body, false);
                        return;
                    }
                    host_seen = true;
                    host_valid = valid_loopback_host(h_val);
                }
                "connection" => {
                    for token in h_val.split(',').map(|s| s.trim().to_ascii_lowercase()) {
                        if token == "close" {
                            close_requested = true;
                        } else if token == "keep-alive" && http_version == "HTTP/1.0" {
                            close_requested = false;
                        }
                    }
                }
                _ => {}
            }
        }

        if !host_seen {
            let err_body =
                json!({ "error": "invalid_message: Missing required Host header" }).to_string();
            write_json_response(writer, 400, "Bad Request", &err_body, false);
            return;
        }

        if !host_valid {
            let err_body =
                json!({ "error": "forbidden: Non-loopback Host header rejected" }).to_string();
            write_json_response(writer, 403, "Forbidden", &err_body, false);
            return;
        }

        if saw_chunked {
            let err_body =
                json!({ "error": "not_implemented: Transfer-Encoding is not supported" })
                    .to_string();
            write_json_response(writer, 501, "Not Implemented", &err_body, false);
            return;
        }

        let keep_alive = !close_requested;

        if !matches!(method, "GET" | "POST") {
            let err_body =
                json!({ "error": "method_not_allowed: Only GET and POST are supported" })
                    .to_string();
            write_json_response(writer, 405, "Method Not Allowed", &err_body, false);
            return;
        }

        if method == "GET" && path == "/health" {
            if !verify_bearer_auth(state.auth_token_sha256.as_ref(), auth_header.as_deref()) {
                let err_body =
                    json!({ "error": "unauthorized: Missing or invalid daemon bearer token" })
                        .to_string();
                write_json_response(writer, 401, "Unauthorized", &err_body, false);
                return;
            }
            let body = json!({
                "status": "ready",
                "service": "aolinks-daemon",
                "mode": "standalone",
                "store_count": state.registry.store_count(),
                "driver_count": state.registry.total_driver_count(),
                "wal_enabled": state.registry.wal_enabled(),
                "wal_seq": state.registry.wal_seq(),
                "latest_event_seq": state.registry.latest_event_seq(),
                "idempotency_entries": state.registry.total_idempotency_count(),
            })
            .to_string();
            write_json_response(writer, 200, "OK", &body, keep_alive);
            if !keep_alive {
                return;
            }
            continue;
        }

        if method == "POST" && (path == "/api/dispatch" || path == "/") {
            if !verify_bearer_auth(state.auth_token_sha256.as_ref(), auth_header.as_deref()) {
                let err_body =
                    json!({ "error": "unauthorized: Missing or invalid daemon bearer token" })
                        .to_string();
                write_json_response(writer, 401, "Unauthorized", &err_body, false);
                return;
            }

            let is_json_ct = content_type
                .as_deref()
                .map(|ct| ct == "application/json" || ct.starts_with("application/json;"))
                .unwrap_or(false);
            if !is_json_ct {
                let err_body = json!({
                    "error": "unsupported_media_type: Content-Type must be application/json"
                })
                .to_string();
                write_json_response(writer, 415, "Unsupported Media Type", &err_body, false);
                return;
            }

            let len = content_length.unwrap_or(0);
            if len == 0 {
                let err_body =
                    json!({ "error": "invalid_message: Missing JSON request body" }).to_string();
                write_json_response(writer, 400, "Bad Request", &err_body, false);
                return;
            }
            let body_buf = match read_exact_bounded(reader, len, request_deadline) {
                Ok(b) => b,
                Err("timeout") => {
                    let err_body =
                        json!({ "error": "timeout: Request body deadline exceeded" }).to_string();
                    write_json_response(writer, 408, "Request Timeout", &err_body, false);
                    return;
                }
                Err(_) => {
                    let err_body =
                        json!({ "error": "invalid_message: Incomplete HTTP request body" })
                            .to_string();
                    write_json_response(writer, 400, "Bad Request", &err_body, false);
                    return;
                }
            };
            let body_str = match String::from_utf8(body_buf) {
                Ok(s) => s,
                Err(_) => {
                    let err_body =
                        json!({ "error": "invalid_message: Request body must be valid UTF-8" })
                            .to_string();
                    write_json_response(writer, 400, "Bad Request", &err_body, false);
                    return;
                }
            };
            match handle_envelope(state, &body_str) {
                Ok(resp_json) => write_json_response(writer, 200, "OK", &resp_json, keep_alive),
                Err(err) => {
                    let (code, reason) = http_status_for_error(&err);
                    let err_body = json!({ "error": err }).to_string();
                    write_json_response(writer, code, reason, &err_body, keep_alive);
                }
            }
            if !keep_alive {
                return;
            }
            continue;
        }

        let err_body = json!({ "error": "not_found: Unsupported endpoint" }).to_string();
        write_json_response(writer, 404, "Not Found", &err_body, false);
        return;
    }
}

struct ActiveConnectionGuard<'a> {
    counter: &'a AtomicUsize,
}

impl Drop for ActiveConnectionGuard<'_> {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
    }
}

fn handle_connection(mut stream: TcpStream, state: &DaemonState) {
    let _guard = ActiveConnectionGuard {
        counter: &state.active_connections,
    };
    let _ = stream.set_read_timeout(Some(KEEP_ALIVE_IDLE_TIMEOUT));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let Ok(cloned) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(cloned);
    process_stream(&mut reader, &mut stream, state);
}

fn parse_cli_or_env_nonempty(args: &[String], flag: &str, env_key: &str) -> Option<String> {
    env::var(env_key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .or_else(|| {
            args.windows(2)
                .find(|w| w[0] == flag)
                .map(|w| w[1].trim().to_string())
                .filter(|v| !v.is_empty())
        })
}

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a == flag)
}

fn is_production_env() -> bool {
    matches!(
        env::var("AOLINKS_ENV").ok().as_deref(),
        Some("production" | "prod")
    ) || matches!(
        env::var("NODE_ENV").ok().as_deref(),
        Some("production" | "prod")
    )
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let port: u16 = parse_cli_or_env_nonempty(&args, "--port", "AOLINKS_DAEMON_PORT")
        .and_then(|p| p.parse().ok())
        .unwrap_or(7100);

    let wal_path =
        parse_cli_or_env_nonempty(&args, "--wal-path", "AOLINKS_WAL_PATH").map(PathBuf::from);
    let auth_token = parse_cli_or_env_nonempty(&args, "--auth-token", "AOLINKS_DAEMON_TOKEN");
    let require_auth = has_flag(&args, "--require-auth") || is_production_env();
    let allow_insecure_ndjson = has_flag(&args, "--allow-insecure-dev") && auth_token.is_none();

    if require_auth {
        let valid_len = auth_token
            .as_deref()
            .map(|t| t.len() >= MIN_PRODUCTION_TOKEN_LEN)
            .unwrap_or(false);
        if !valid_len {
            eprintln!(
                "Refusing to start in production/require-auth mode without AOLINKS_DAEMON_TOKEN (>= {MIN_PRODUCTION_TOKEN_LEN} chars)."
            );
            std::process::exit(1);
        }
    }

    let auth_token_sha256 = auth_token.as_deref().map(|t| sha256_bytes(t.as_bytes()));

    let bind_addr = format!("127.0.0.1:{port}");
    println!("AoLinks Daemon v0.3.0 (Multi-Tenant Sharded Standalone Engine)");
    println!("Architecture: Transport-neutral core + Sharded TenantDriverRegistry + CRC32 WAL");

    let mut registry = TenantDriverRegistry::new();
    let _ = registry.get_or_init_store("__default__");

    if let Some(ref path) = wal_path {
        match registry.enable_wal(path.clone()) {
            Ok(replayed) => {
                println!(
                    "WAL initialized at {} ({} records replayed)",
                    path.display(),
                    replayed
                );
            }
            Err(err) => {
                eprintln!("Failed to initialize WAL at {}: {err}", path.display());
                std::process::exit(1);
            }
        }
    }

    if auth_token_sha256.is_none() {
        eprintln!("Warning: AOLINKS_DAEMON_TOKEN is unset; development loopback mode enabled.");
    }

    let state = Arc::new(DaemonState {
        registry,
        auth_token_sha256,
        allow_insecure_ndjson,
        active_connections: AtomicUsize::new(0),
    });

    let (tx, rx) = mpsc::sync_channel::<TcpStream>(MAX_ACTIVE_CONNECTIONS);
    let rx = Arc::new(Mutex::new(rx));
    for worker_idx in 0..MAX_WORKERS {
        let rx_clone = Arc::clone(&rx);
        let state_clone = Arc::clone(&state);
        let _ = thread::Builder::new()
            .name(format!("aolinks-worker-{worker_idx}"))
            .spawn(move || {
                loop {
                    let stream = {
                        let Ok(guard) = rx_clone.lock() else {
                            break;
                        };
                        guard.recv()
                    };
                    match stream {
                        Ok(s) => handle_connection(s, &state_clone),
                        Err(_) => break,
                    }
                }
            });
    }

    let listener = match TcpListener::bind(&bind_addr) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("Failed to bind to {bind_addr}: {e}");
            std::process::exit(1);
        }
    };

    println!(
        "Listening on http://{bind_addr} (workers: {MAX_WORKERS}, max queued/active: {MAX_ACTIVE_CONNECTIONS})"
    );
    println!("Endpoints: GET /health | POST /api/dispatch");

    for stream in listener.incoming() {
        match stream {
            Ok(mut s) => {
                let prev = state.active_connections.fetch_add(1, Ordering::AcqRel);
                if prev >= MAX_ACTIVE_CONNECTIONS {
                    state.active_connections.fetch_sub(1, Ordering::AcqRel);
                    let err_body =
                        json!({ "error": "daemon_busy: Connection limit reached" }).to_string();
                    write_json_response(&mut s, 503, "Service Unavailable", &err_body, false);
                    continue;
                }
                if let Err(
                    mpsc::TrySendError::Full(mut rejected)
                    | mpsc::TrySendError::Disconnected(mut rejected),
                ) = tx.try_send(s)
                {
                    state.active_connections.fetch_sub(1, Ordering::AcqRel);
                    let err_body = json!({ "error": "daemon_busy: Worker queue full" }).to_string();
                    write_json_response(
                        &mut rejected,
                        503,
                        "Service Unavailable",
                        &err_body,
                        false,
                    );
                }
            }
            Err(e) => {
                eprintln!("Connection failed: {e}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn make_state(auth_token: Option<&str>, allow_insecure_ndjson: bool) -> DaemonState {
        let registry = TenantDriverRegistry::new();
        let _ = registry.get_or_init_store("__default__");
        DaemonState {
            registry,
            auth_token_sha256: auth_token.map(|t| sha256_bytes(t.as_bytes())),
            allow_insecure_ndjson,
            active_connections: AtomicUsize::new(0),
        }
    }

    fn http_post(body: &str, extra_headers: &str) -> Vec<u8> {
        format!(
            "POST /api/dispatch HTTP/1.1\r\nHost: 127.0.0.1:7100\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra_headers}\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    #[test]
    fn daemon_http_security_status_mapping_and_tenant_isolation() {
        let state = make_state(Some("secret-daemon-token"), false);

        // 1. Oversized Content-Length -> 413
        let huge_req =
            b"POST /api/dispatch HTTP/1.1\r\nHost: localhost\r\nContent-Length: 999999999\r\n\r\n";
        let mut out = Vec::new();
        process_stream(&mut Cursor::new(&huge_req[..]), &mut out, &state);
        assert!(
            String::from_utf8(out)
                .unwrap()
                .starts_with("HTTP/1.1 413 Payload Too Large")
        );

        // 2. Missing Host -> 400; Non-loopback Host -> 403
        let no_host = b"GET /health HTTP/1.1\r\nAuthorization: Bearer secret-daemon-token\r\n\r\n";
        let mut out_no_host = Vec::new();
        process_stream(&mut Cursor::new(&no_host[..]), &mut out_no_host, &state);
        assert!(
            String::from_utf8(out_no_host)
                .unwrap()
                .starts_with("HTTP/1.1 400 Bad Request")
        );

        let bad_host = b"GET /health HTTP/1.1\r\nHost: evil.attacker.com\r\n\r\n";
        let mut out_host = Vec::new();
        process_stream(&mut Cursor::new(&bad_host[..]), &mut out_host, &state);
        assert!(
            String::from_utf8(out_host)
                .unwrap()
                .starts_with("HTTP/1.1 403 Forbidden")
        );

        // 2b. Unauthenticated /health -> 401 when token configured; authenticated /health -> 200
        let health_no_auth = b"GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n";
        let mut out_health_401 = Vec::new();
        process_stream(
            &mut Cursor::new(&health_no_auth[..]),
            &mut out_health_401,
            &state,
        );
        assert!(
            String::from_utf8(out_health_401)
                .unwrap()
                .starts_with("HTTP/1.1 401 Unauthorized")
        );

        // 3. Unsupported method PUT -> 405
        let put_req =
            b"PUT /api/dispatch HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}";
        let mut out_put = Vec::new();
        process_stream(&mut Cursor::new(&put_req[..]), &mut out_put, &state);
        assert!(
            String::from_utf8(out_put)
                .unwrap()
                .starts_with("HTTP/1.1 405 Method Not Allowed")
        );

        // 4. Duplicate Content-Length -> 400; Transfer-Encoding -> 501
        let dup_cl = b"POST /api/dispatch HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}";
        let mut out_dup = Vec::new();
        process_stream(&mut Cursor::new(&dup_cl[..]), &mut out_dup, &state);
        assert!(
            String::from_utf8(out_dup)
                .unwrap()
                .starts_with("HTTP/1.1 400 Bad Request")
        );

        let te_req = b"POST /api/dispatch HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n";
        let mut out_te = Vec::new();
        process_stream(&mut Cursor::new(&te_req[..]), &mut out_te, &state);
        assert!(
            String::from_utf8(out_te)
                .unwrap()
                .starts_with("HTTP/1.1 501 Not Implemented")
        );

        // 5. Missing/wrong bearer token -> 401; wrong Content-Type -> 415
        let body = json!({
            "version": 1,
            "id": "d-404",
            "storeId": "store-1",
            "kind": "command",
            "name": "device.command",
            "payload": { "driverId": "missing-dev", "command": "start_conveyor" }
        })
        .to_string();
        let req_no_auth = http_post(&body, "");
        let mut out_401 = Vec::new();
        process_stream(&mut Cursor::new(&req_no_auth), &mut out_401, &state);
        assert!(
            String::from_utf8(out_401)
                .unwrap()
                .starts_with("HTTP/1.1 401 Unauthorized")
        );

        let req_bad_ct = format!(
            "POST /api/dispatch HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret-daemon-token\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let mut out_415 = Vec::new();
        process_stream(
            &mut Cursor::new(req_bad_ct.as_bytes()),
            &mut out_415,
            &state,
        );
        assert!(
            String::from_utf8(out_415)
                .unwrap()
                .starts_with("HTTP/1.1 415 Unsupported Media Type")
        );

        // 6. Authenticated 404 Not Found
        let req_404 = http_post(&body, "Authorization: Bearer secret-daemon-token\r\n");
        let mut out_404 = Vec::new();
        process_stream(&mut Cursor::new(&req_404), &mut out_404, &state);
        assert!(
            String::from_utf8(out_404)
                .unwrap()
                .starts_with("HTTP/1.1 404 Not Found")
        );

        // 7. Keep-Alive two sequential HTTP/1.1 requests over one connection (POST + GET /health)
        let list_body = json!({
            "version": 1,
            "id": "ka-list-1",
            "storeId": "store-ka",
            "kind": "query",
            "name": "device.list",
            "payload": {}
        })
        .to_string();
        let mut pipelined = http_post(&list_body, "Authorization: Bearer secret-daemon-token\r\n");
        pipelined.extend_from_slice(
            b"GET /health HTTP/1.1\r\nHost: 127.0.0.1:7100\r\nAuthorization: Bearer secret-daemon-token\r\nConnection: close\r\n\r\n",
        );
        let mut out_ka = Vec::new();
        process_stream(&mut Cursor::new(&pipelined), &mut out_ka, &state);
        let ka_text = String::from_utf8(out_ka).unwrap();
        assert!(ka_text.contains("Connection: keep-alive"));
        assert!(ka_text.contains("\"device.list.result\""));
        assert!(ka_text.contains("\"service\":\"aolinks-daemon\""));

        // 8. Raw TCP NDJSON rejected when allow_insecure_ndjson is false (even without token)
        let state_no_tok = make_state(None, false);
        let ndjson_req =
            b"{\"version\":1,\"id\":\"q\",\"kind\":\"query\",\"name\":\"device.list\"}\n";
        let mut out_ndjson = Vec::new();
        process_stream(
            &mut Cursor::new(&ndjson_req[..]),
            &mut out_ndjson,
            &state_no_tok,
        );
        assert!(
            String::from_utf8(out_ndjson)
                .unwrap()
                .contains("unauthorized: Raw TCP NDJSON disabled")
        );

        // 9. WAL/internal error mapping -> 500
        assert_eq!(
            http_status_for_error("wal_io_error: disk full"),
            (500, "Internal Server Error")
        );
        assert_eq!(
            http_status_for_error("wal_corrupt: bad line"),
            (500, "Internal Server Error")
        );
        assert_eq!(
            http_status_for_error("idempotency_conflict: mismatch"),
            (409, "Conflict")
        );
    }
}
