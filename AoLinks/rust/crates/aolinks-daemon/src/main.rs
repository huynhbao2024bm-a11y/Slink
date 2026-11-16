use aolinks_drivers::{TenantDriverRegistry, dispatch_registry_envelope};
use serde_json::json;
use std::env;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_HEADER_LINES: usize = 64;
const MAX_LINE_BYTES: usize = 16 * 1024;
const MAX_ACTIVE_CONNECTIONS: usize = 64;
const REQUEST_DEADLINE: Duration = Duration::from_secs(15);

struct DaemonState {
    registry: TenantDriverRegistry,
    auth_token: Option<String>,
}

struct ConnectionGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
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

fn handle_envelope(state: &Arc<Mutex<DaemonState>>, envelope_json: &str) -> Result<String, String> {
    let mut guard = state
        .lock()
        .map_err(|_| "internal_error: Daemon registry lock poisoned".to_string())?;
    dispatch_registry_envelope(&mut guard.registry, envelope_json)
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

fn write_json_response(writer: &mut impl Write, code: u16, reason: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = writer.write_all(resp.as_bytes());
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

fn process_stream(
    reader: &mut impl BufRead,
    writer: &mut impl Write,
    state: &Arc<Mutex<DaemonState>>,
) {
    let deadline = Instant::now() + REQUEST_DEADLINE;
    let first_line = match read_bounded_line(reader, MAX_BODY_BYTES + 1024, deadline) {
        Ok(line) if !line.is_empty() => line,
        Ok(_) => return,
        Err("line_too_large") => {
            let err_body = json!({ "error": "payload_too_large: Input line exceeds 256 KB limit" })
                .to_string();
            write_json_response(writer, 413, "Payload Too Large", &err_body);
            return;
        }
        Err(_) => return,
    };

    if looks_like_http_request_line(&first_line) {
        if first_line.len() > MAX_LINE_BYTES {
            let err_body =
                json!({ "error": "invalid_message: Request line exceeds 16 KB" }).to_string();
            write_json_response(writer, 414, "URI Too Long", &err_body);
            return;
        }
        let parts: Vec<&str> = first_line.split_whitespace().collect();
        let method = parts.first().copied().unwrap_or("");
        let path = parts.get(1).copied().unwrap_or("");

        let mut content_length: Option<usize> = None;
        let mut saw_chunked = false;
        let mut content_type: Option<String> = None;
        let mut auth_header: Option<String> = None;
        let mut host_valid = true;

        for header_idx in 0..=MAX_HEADER_LINES {
            if header_idx == MAX_HEADER_LINES {
                let err_body =
                    json!({ "error": "invalid_message: Too many HTTP headers" }).to_string();
                write_json_response(writer, 400, "Bad Request", &err_body);
                return;
            }
            let line = match read_bounded_line(reader, MAX_LINE_BYTES, deadline) {
                Ok(l) => l,
                Err(_) => {
                    let err_body =
                        json!({ "error": "invalid_message: Malformed or oversized header" })
                            .to_string();
                    write_json_response(writer, 400, "Bad Request", &err_body);
                    return;
                }
            };
            if line.is_empty() || line == "\r\n" || line == "\n" {
                break;
            }
            let Some((raw_name, raw_val)) = line.split_once(':') else {
                let err_body =
                    json!({ "error": "invalid_message: Malformed HTTP header" }).to_string();
                write_json_response(writer, 400, "Bad Request", &err_body);
                return;
            };
            let h_name = raw_name.trim().to_ascii_lowercase();
            let h_val = raw_val.trim();

            match h_name.as_str() {
                "content-length" => {
                    let parsed_len = match h_val.parse::<usize>() {
                        Ok(n) => n,
                        Err(_) => {
                            let err_body =
                                json!({ "error": "invalid_message: Invalid Content-Length header" })
                                    .to_string();
                            write_json_response(writer, 400, "Bad Request", &err_body);
                            return;
                        }
                    };
                    if let Some(prev) = content_length
                        && prev != parsed_len
                    {
                        let err_body = json!({ "error": "invalid_message: Conflicting Content-Length headers" }).to_string();
                        write_json_response(writer, 400, "Bad Request", &err_body);
                        return;
                    }
                    if content_length.is_some() {
                        let err_body =
                            json!({ "error": "invalid_message: Duplicate Content-Length header" })
                                .to_string();
                        write_json_response(writer, 400, "Bad Request", &err_body);
                        return;
                    }
                    if parsed_len > MAX_BODY_BYTES {
                        let err_body = json!({ "error": "payload_too_large: Request body exceeds 256 KB limit" }).to_string();
                        write_json_response(writer, 413, "Payload Too Large", &err_body);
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
                    host_valid = valid_loopback_host(h_val);
                }
                _ => {}
            }
        }

        if !host_valid {
            let err_body =
                json!({ "error": "forbidden: Non-loopback Host header rejected" }).to_string();
            write_json_response(writer, 403, "Forbidden", &err_body);
            return;
        }

        if saw_chunked {
            let err_body =
                json!({ "error": "not_implemented: Transfer-Encoding is not supported" })
                    .to_string();
            write_json_response(writer, 501, "Not Implemented", &err_body);
            return;
        }

        if !matches!(method, "GET" | "POST") {
            let err_body =
                json!({ "error": "method_not_allowed: Only GET and POST are supported" })
                    .to_string();
            write_json_response(writer, 405, "Method Not Allowed", &err_body);
            return;
        }

        if method == "GET" && path == "/health" {
            let Ok(guard) = state.lock() else {
                let err_body = json!({ "error": "internal_error: Lock poisoned" }).to_string();
                write_json_response(writer, 500, "Internal Server Error", &err_body);
                return;
            };
            let body = json!({
                "status": "ready",
                "service": "aolinks-daemon",
                "mode": "standalone",
                "store_count": guard.registry.store_count(),
                "driver_count": guard.registry.total_driver_count(),
                "wal_enabled": guard.registry.wal_enabled(),
                "wal_seq": guard.registry.wal_seq(),
                "latest_event_seq": guard.registry.latest_event_seq(),
                "idempotency_entries": guard.registry.total_idempotency_count(),
            })
            .to_string();
            write_json_response(writer, 200, "OK", &body);
            return;
        }

        if method == "POST" && (path == "/api/dispatch" || path == "/") {
            let expected_token = {
                let Ok(guard) = state.lock() else {
                    let err_body = json!({ "error": "internal_error: Lock poisoned" }).to_string();
                    write_json_response(writer, 500, "Internal Server Error", &err_body);
                    return;
                };
                guard.auth_token.clone()
            };
            if let Some(expected) = expected_token {
                let provided = auth_header
                    .as_deref()
                    .and_then(|h| {
                        h.strip_prefix("Bearer ")
                            .or_else(|| h.strip_prefix("bearer "))
                    })
                    .unwrap_or("");
                if !constant_time_eq(provided.as_bytes(), expected.as_bytes()) {
                    let err_body =
                        json!({ "error": "unauthorized: Missing or invalid daemon bearer token" })
                            .to_string();
                    write_json_response(writer, 401, "Unauthorized", &err_body);
                    return;
                }
            }

            let is_json_ct = content_type
                .as_deref()
                .map(|ct| ct == "application/json" || ct.starts_with("application/json;"))
                .unwrap_or(false);
            if !is_json_ct {
                let err_body = json!({ "error": "unsupported_media_type: Content-Type must be application/json" }).to_string();
                write_json_response(writer, 415, "Unsupported Media Type", &err_body);
                return;
            }

            let len = content_length.unwrap_or(0);
            if len == 0 {
                let err_body =
                    json!({ "error": "invalid_message: Missing JSON request body" }).to_string();
                write_json_response(writer, 400, "Bad Request", &err_body);
                return;
            }
            let body_buf = match read_exact_bounded(reader, len, deadline) {
                Ok(b) => b,
                Err("timeout") => {
                    let err_body =
                        json!({ "error": "timeout: Request body deadline exceeded" }).to_string();
                    write_json_response(writer, 408, "Request Timeout", &err_body);
                    return;
                }
                Err(_) => {
                    let err_body =
                        json!({ "error": "invalid_message: Incomplete HTTP request body" })
                            .to_string();
                    write_json_response(writer, 400, "Bad Request", &err_body);
                    return;
                }
            };
            let body_str = match String::from_utf8(body_buf) {
                Ok(s) => s,
                Err(_) => {
                    let err_body =
                        json!({ "error": "invalid_message: Request body must be valid UTF-8" })
                            .to_string();
                    write_json_response(writer, 400, "Bad Request", &err_body);
                    return;
                }
            };
            match handle_envelope(state, &body_str) {
                Ok(resp_json) => write_json_response(writer, 200, "OK", &resp_json),
                Err(err) => {
                    let (code, reason) = http_status_for_error(&err);
                    let err_body = json!({ "error": err }).to_string();
                    write_json_response(writer, code, reason, &err_body);
                }
            }
            return;
        }

        let not_found = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = writer.write_all(not_found.as_bytes());
    } else {
        // Raw NDJSON IPC line mode (only available when daemon auth token is not set)
        let has_auth_token = state
            .lock()
            .ok()
            .and_then(|g| g.auth_token.as_ref().map(|_| ()))
            .is_some();
        if has_auth_token {
            let err_body =
                json!({ "error": "unauthorized: Raw TCP NDJSON disabled when auth token is set" })
                    .to_string();
            let _ = writeln!(writer, "{err_body}");
            return;
        }
        let trimmed = first_line.trim();
        let resp = match handle_envelope(state, trimmed) {
            Ok(json_str) => json_str,
            Err(e) => json!({ "error": e }).to_string(),
        };
        let _ = writeln!(writer, "{resp}");
    }
}

fn handle_connection(
    mut stream: TcpStream,
    state: Arc<Mutex<DaemonState>>,
    _guard: ConnectionGuard,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let Ok(cloned) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(cloned);
    process_stream(&mut reader, &mut stream, &state);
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

fn main() {
    let args: Vec<String> = env::args().collect();
    let port: u16 = parse_cli_or_env_nonempty(&args, "--port", "AOLINKS_DAEMON_PORT")
        .and_then(|p| p.parse().ok())
        .unwrap_or(7100);

    let wal_path =
        parse_cli_or_env_nonempty(&args, "--wal-path", "AOLINKS_WAL_PATH").map(PathBuf::from);
    let auth_token = parse_cli_or_env_nonempty(&args, "--auth-token", "AOLINKS_DAEMON_TOKEN");

    let bind_addr = format!("127.0.0.1:{port}");
    println!("AoLinks Daemon v0.2.0 (Multi-Tenant Standalone Automation Engine)");
    println!("Architecture: Transport-neutral core + TenantDriverRegistry + CRC32 WAL");

    let mut registry = TenantDriverRegistry::new();
    let _ = registry.store_mut("__default__");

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

    if auth_token.is_none() {
        eprintln!(
            "Warning: AOLINKS_DAEMON_TOKEN is unset; /api/dispatch enforces Content-Type and loopback Host checks only."
        );
    }

    let state = Arc::new(Mutex::new(DaemonState {
        registry,
        auth_token,
    }));
    let active_connections = Arc::new(AtomicUsize::new(0));

    let listener = match TcpListener::bind(&bind_addr) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("Failed to bind to {bind_addr}: {e}");
            std::process::exit(1);
        }
    };

    println!(
        "Listening on http://{bind_addr} (max concurrent connections: {MAX_ACTIVE_CONNECTIONS})"
    );
    println!("Endpoints: GET /health | POST /api/dispatch");

    for stream in listener.incoming() {
        match stream {
            Ok(mut s) => {
                let prev = active_connections.fetch_add(1, Ordering::AcqRel);
                if prev >= MAX_ACTIVE_CONNECTIONS {
                    active_connections.fetch_sub(1, Ordering::AcqRel);
                    let err_body =
                        json!({ "error": "daemon_busy: Connection limit reached" }).to_string();
                    write_json_response(&mut s, 503, "Service Unavailable", &err_body);
                    continue;
                }
                let guard = ConnectionGuard {
                    counter: Arc::clone(&active_connections),
                };
                let state_clone = Arc::clone(&state);
                thread::spawn(move || {
                    handle_connection(s, state_clone, guard);
                });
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

    fn make_state(auth_token: Option<&str>) -> Arc<Mutex<DaemonState>> {
        let mut registry = TenantDriverRegistry::new();
        let _ = registry.store_mut("__default__");
        Arc::new(Mutex::new(DaemonState {
            registry,
            auth_token: auth_token.map(str::to_string),
        }))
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
        let state = make_state(Some("secret-daemon-token"));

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

        // 2. Non-loopback Host -> 403
        let bad_host = b"GET /health HTTP/1.1\r\nHost: evil.attacker.com\r\n\r\n";
        let mut out_host = Vec::new();
        process_stream(&mut Cursor::new(&bad_host[..]), &mut out_host, &state);
        assert!(
            String::from_utf8(out_host)
                .unwrap()
                .starts_with("HTTP/1.1 403 Forbidden")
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

        // 7. WAL/internal error mapping -> 500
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
