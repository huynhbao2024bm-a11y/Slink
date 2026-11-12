use napi::bindgen_prelude::*;
use napi_derive::napi;

#[napi(js_name = "dispatch")]
pub fn dispatch(message_json: String) -> Result<String> {
    aolinks_core::dispatch_json(&message_json).map_err(|error| {
        Error::new(
            Status::InvalidArg,
            format!("{}: {}", error.code, error.message),
        )
    })
}
