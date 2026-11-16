use aolinks_drivers::{TenantDriverRegistry, dispatch_registry_envelope};
use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::sync::{Mutex, OnceLock};

static DRIVER_REGISTRY: OnceLock<std::result::Result<Mutex<TenantDriverRegistry>, String>> =
    OnceLock::new();

fn get_driver_registry() -> &'static std::result::Result<Mutex<TenantDriverRegistry>, String> {
    DRIVER_REGISTRY.get_or_init(|| {
        let mut registry = TenantDriverRegistry::new();
        if let Ok(wal_path) = std::env::var("AOLINKS_WAL_PATH") {
            let trimmed = wal_path.trim();
            if !trimmed.is_empty() {
                registry.enable_wal(std::path::PathBuf::from(trimmed))?;
            }
        }
        Ok(Mutex::new(registry))
    })
}

#[napi(js_name = "dispatch")]
pub fn dispatch(message_json: String) -> Result<String> {
    let lock = get_driver_registry().as_ref().map_err(|err| {
        Error::new(
            Status::GenericFailure,
            format!("internal_error: WAL initialization failed: {err}"),
        )
    })?;
    let mut registry = lock.lock().map_err(|_| {
        Error::new(
            Status::GenericFailure,
            "internal_error: Registry lock poisoned",
        )
    })?;
    dispatch_registry_envelope(&mut registry, &message_json)
        .map_err(|error| Error::new(Status::InvalidArg, error))
}
