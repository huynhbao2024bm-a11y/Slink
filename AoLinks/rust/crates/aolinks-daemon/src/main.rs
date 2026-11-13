use aolinks_core::dispatch_json;
use aolinks_drivers::{DigitalTwinSimulator, DriverManager, TagValue};
use serde_json::{Value, json};
use std::env;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;

struct DaemonState {
    driver_manager: DriverManager,
}

fn handle_envelope(state: &Arc<Mutex<DaemonState>>, envelope_json: &str) -> Result<String, String> {
    let parsed: Value = serde_json::from_str(envelope_json)
        .map_err(|e| format!("Invalid JSON: {e}"))?;

    let version = parsed.get("version").and_then(Value::as_u64).unwrap_or(0);
    if version != 1 {
        return Err("Unsupported envelope version".to_string());
    }

    let id = parsed
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Missing message id".to_string())?;
    let kind = parsed
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| "Missing message kind".to_string())?;
    let name = parsed
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "Missing message name".to_string())?;
    let payload = parsed.get("payload").cloned().unwrap_or(Value::Null);

    // Check if command/query is targeted at devices or drivers
    match (kind, name) {
        ("query", "device.list") => {
            let guard = state.lock().map_err(|_| "Lock poisoned".to_string())?;
            let list = guard.driver_manager.list_drivers();
            let drivers_json: Vec<Value> = list
                .into_iter()
                .map(|(id, proto, status)| {
                    json!({ "id": id, "protocol": proto, "status": status })
                })
                .collect();
            Ok(json!({
                "version": 1,
                "id": id,
                "kind": "result",
                "name": "device.list.result",
                "payload": { "drivers": drivers_json },
                "events": []
            })
            .to_string())
        }
        ("query", "device.read_tag") => {
            let driver_id = payload
                .get("driverId")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing driverId".to_string())?;
            let tag = payload
                .get("tag")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing tag".to_string())?;
            let guard = state.lock().map_err(|_| "Lock poisoned".to_string())?;
            let val = guard
                .driver_manager
                .read_tag(driver_id, tag)
                .map_err(|e| e.message)?;
            Ok(json!({
                "version": 1,
                "id": id,
                "kind": "result",
                "name": "device.read_tag.result",
                "payload": { "driverId": driver_id, "tag": tag, "value": val },
                "events": []
            })
            .to_string())
        }
        ("command", "device.write_tag") => {
            let driver_id = payload
                .get("driverId")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing driverId".to_string())?;
            let tag = payload
                .get("tag")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing tag".to_string())?;
            let raw_val = payload
                .get("value")
                .ok_or_else(|| "Missing value".to_string())?;

            let tag_val = if let Some(b) = raw_val.as_bool() {
                TagValue::Bool(b)
            } else if let Some(i) = raw_val.as_i64() {
                TagValue::Int(i)
            } else if let Some(f) = raw_val.as_f64() {
                TagValue::Float(f)
            } else if let Some(s) = raw_val.as_str() {
                TagValue::String(s.to_string())
            } else {
                TagValue::String(raw_val.to_string())
            };

            let mut guard = state.lock().map_err(|_| "Lock poisoned".to_string())?;
            guard
                .driver_manager
                .write_tag(driver_id, tag, &tag_val)
                .map_err(|e| e.message)?;
            let events = guard.driver_manager.poll_all_events();

            Ok(json!({
                "version": 1,
                "id": id,
                "kind": "result",
                "name": "device.write_tag.result",
                "payload": { "driverId": driver_id, "tag": tag, "status": "written" },
                "events": events
            })
            .to_string())
        }
        ("command", "device.command") => {
            let driver_id = payload
                .get("driverId")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing driverId".to_string())?;
            let cmd = payload
                .get("command")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing command".to_string())?;
            let params = payload.get("params").cloned().unwrap_or(json!({}));

            let mut guard = state.lock().map_err(|_| "Lock poisoned".to_string())?;
            let res = guard
                .driver_manager
                .execute_command(driver_id, cmd, &params)
                .map_err(|e| e.message)?;
            let events = guard.driver_manager.poll_all_events();

            Ok(json!({
                "version": 1,
                "id": id,
                "kind": "result",
                "name": "device.command.result",
                "payload": res,
                "events": events
            })
            .to_string())
        }
        _ => {
            // Forward all other commands/queries (workflow.dry_run, engine.health) to pure core
            dispatch_json(envelope_json).map_err(|e| e.message)
        }
    }
}

fn handle_connection(mut stream: TcpStream, state: Arc<Mutex<DaemonState>>) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut first_line = String::new();
    if reader.read_line(&mut first_line).is_err() || first_line.is_empty() {
        return;
    }

    if first_line.starts_with("POST ") || first_line.starts_with("GET ") {
        // HTTP Request handling
        let parts: Vec<&str> = first_line.split_whitespace().collect();
        let method = parts.get(0).copied().unwrap_or("");
        let path = parts.get(1).copied().unwrap_or("");

        let mut content_length: usize = 0;
        let mut line = String::new();
        while reader.read_line(&mut line).is_ok() && line != "\r\n" && line != "\n" {
            if line.to_ascii_lowercase().starts_with("content-length:") {
                if let Some(val) = line.split(':').nth(1) {
                    content_length = val.trim().parse().unwrap_or(0);
                }
            }
            line.clear();
        }

        if method == "GET" && path == "/health" {
            let guard = state.lock().unwrap();
            let drivers = guard.driver_manager.list_drivers();
            let body = json!({
                "status": "ready",
                "service": "aolinks-daemon",
                "mode": "standalone",
                "driver_count": drivers.len()
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            return;
        }

        if method == "POST" && (path == "/api/dispatch" || path == "/") {
            let mut body_buf = vec![0u8; content_length];
            if reader.read_exact(&mut body_buf).is_ok() {
                let body_str = String::from_utf8_lossy(&body_buf);
                match handle_envelope(&state, &body_str) {
                    Ok(resp_json) => {
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            resp_json.len(),
                            resp_json
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                    Err(err) => {
                        let err_body = json!({ "error": err }).to_string();
                        let resp = format!(
                            "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            err_body.len(),
                            err_body
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                }
                return;
            }
        }

        let not_found = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(not_found.as_bytes());
    } else {
        // Raw newline-delimited JSON stream
        let trimmed = first_line.trim();
        let resp = match handle_envelope(&state, trimmed) {
            Ok(json_str) => json_str,
            Err(e) => json!({ "error": e }).to_string(),
        };
        let _ = writeln!(stream, "{resp}");
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let port: u16 = env::var("AOLINKS_DAEMON_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .or_else(|| {
            args.windows(2)
                .find(|w| w[0] == "--port")
                .and_then(|w| w[1].parse().ok())
        })
        .unwrap_or(7100);

    let bind_addr = format!("127.0.0.1:{port}");
    println!("AoLinks Daemon v0.1.0 (Standalone Automation Engine)");
    println!("Architecture: Transport-neutral core + Industrial Driver Manager");

    let mut manager = DriverManager::new();
    // Always attach standard Digital Twin Simulator so full system is testable without hardware
    manager.register(Box::new(DigitalTwinSimulator::new("sim-warehouse-01")));
    println!("Driver initialized: sim-warehouse-01 (protocol: simulator/digital-twin)");

    let state = Arc::new(Mutex::new(DaemonState {
        driver_manager: manager,
    }));

    let listener = match TcpListener::bind(&bind_addr) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("Failed to bind to {bind_addr}: {e}");
            std::process::exit(1);
        }
    };

    println!("Listening for IPC / HTTP JSON requests on http://{bind_addr}");
    println!("Endpoints: GET /health | POST /api/dispatch");

    for stream in listener.incoming() {
        match stream {
            Ok(s) => {
                let state_clone = Arc::clone(&state);
                thread::spawn(move || {
                    handle_connection(s, state_clone);
                });
            }
            Err(e) => {
                eprintln!("Connection failed: {e}");
            }
        }
    }
}
