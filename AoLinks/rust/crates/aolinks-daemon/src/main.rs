use aolinks_drivers::{dispatch_envelope, DigitalTwinSimulator, DriverManager};
use serde_json::json;
use std::env;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;

struct DaemonState {
    driver_manager: DriverManager,
}

fn handle_envelope(state: &Arc<Mutex<DaemonState>>, envelope_json: &str) -> Result<String, String> {
    let mut guard = state.lock().map_err(|_| "Lock poisoned".to_string())?;
    dispatch_envelope(&mut guard.driver_manager, envelope_json)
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
