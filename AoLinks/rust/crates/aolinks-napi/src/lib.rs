use aolinks_drivers::{TenantDriverRegistry, dispatch_registry_envelope};
use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::sync::OnceLock;

static DRIVER_REGISTRY: OnceLock<std::result::Result<TenantDriverRegistry, String>> =
    OnceLock::new();

fn get_driver_registry() -> &'static std::result::Result<TenantDriverRegistry, String> {
    DRIVER_REGISTRY.get_or_init(|| {
        let mut registry = TenantDriverRegistry::new();
        if let Ok(wal_path) = std::env::var("AOLINKS_WAL_PATH") {
            let trimmed = wal_path.trim();
            if !trimmed.is_empty() {
                registry.enable_wal(std::path::PathBuf::from(trimmed))?;
            }
        }
        Ok(registry)
    })
}

fn dispatch_internal(message_json: &str) -> Result<String> {
    let registry = get_driver_registry().as_ref().map_err(|err| {
        Error::new(
            Status::GenericFailure,
            format!("internal_error: WAL initialization failed: {err}"),
        )
    })?;
    dispatch_registry_envelope(registry, message_json)
        .map_err(|error| Error::new(Status::InvalidArg, error))
}

#[napi(js_name = "dispatch")]
pub fn dispatch(message_json: String) -> Result<String> {
    dispatch_internal(&message_json)
}

pub struct DispatchTask {
    message_json: String,
}

#[napi]
impl Task for DispatchTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<Self::Output> {
        dispatch_internal(&self.message_json)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi(js_name = "dispatchAsync")]
pub fn dispatch_async(message_json: String) -> AsyncTask<DispatchTask> {
    AsyncTask::new(DispatchTask { message_json })
}
