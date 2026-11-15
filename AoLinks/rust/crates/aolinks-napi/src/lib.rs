use aolinks_drivers::{dispatch_envelope, DigitalTwinSimulator, DriverManager};
use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::sync::{Mutex, OnceLock};

static DRIVER_MANAGER: OnceLock<Mutex<DriverManager>> = OnceLock::new();

fn get_driver_manager() -> &'static Mutex<DriverManager> {
    DRIVER_MANAGER.get_or_init(|| {
        let mut manager = DriverManager::new();
        manager.register(Box::new(DigitalTwinSimulator::new("sim-warehouse-01")));
        Mutex::new(manager)
    })
}

#[napi(js_name = "dispatch")]
pub fn dispatch(message_json: String) -> Result<String> {
    let mut manager = get_driver_manager()
        .lock()
        .map_err(|_| Error::new(Status::GenericFailure, "Driver manager lock poisoned"))?;
    dispatch_envelope(&mut manager, &message_json).map_err(|error| {
        Error::new(
            Status::InvalidArg,
            error,
        )
    })
}
