'use strict';

const path = require('node:path');
const { existsSync } = require('node:fs');

let nativeModule = null;

function getNative() {
  if (!nativeModule) {
    const target = path.resolve(__dirname, '../../rust/target');
    const profile = process.env.AOLINKS_NATIVE_PROFILE === 'release' ? 'release' : 'debug';
    const nativeCandidates = [path.join(target, profile, 'aolinks_napi.node')];
    const nativePath = nativeCandidates.find(existsSync);
    if (!nativePath) {
      throw new Error('AoLinks Rust engine is not built. Run scripts/build-native.ps1 before starting Slink.');
    }
    nativeModule = require(nativePath);
  }
  return nativeModule;
}

function normalizeEngineError(error) {
  const msg = String(error.message || '');
  if (msg.startsWith('emergency_stop_active:')) {
    error.statusCode = 409;
    error.code = 'emergency_stop_active';
  } else if (msg.startsWith('interlock_open:')) {
    error.statusCode = 409;
    error.code = 'interlock_open';
  } else if (msg.startsWith('driver_not_found:')) {
    error.statusCode = 404;
    error.code = 'driver_not_found';
  } else if (msg.startsWith('tag_not_found:')) {
    error.statusCode = 404;
    error.code = 'tag_not_found';
  } else if (msg.startsWith('invalid_dag_cycle:')) {
    error.statusCode = 400;
    error.code = 'invalid_dag_cycle';
  } else if (msg.startsWith('invalid_parameter:')) {
    error.statusCode = 400;
    error.code = 'invalid_parameter';
  } else if (error.code === 'InvalidArg' || msg.startsWith('invalid_message:')) {
    error.statusCode = 400;
    error.code = 'workflow_validation_error';
  }
  return error;
}

function dispatchNapi(message) {
  try {
    const native = getNative();
    return JSON.parse(native.dispatch(JSON.stringify(message)));
  } catch (error) {
    throw normalizeEngineError(error);
  }
}

async function dispatchDaemon(message) {
  const daemonUrl = process.env.AOLINKS_DAEMON_URL || 'http://127.0.0.1:7100';
  const url = new URL('/api/dispatch', daemonUrl).toString();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
    });
  } catch (err) {
    const transportError = new Error(`AoLinks daemon is unreachable at ${daemonUrl}: ${err.message}`);
    transportError.code = 'daemon_unreachable';
    transportError.statusCode = 503;
    throw transportError;
  }

  if (!res.ok) {
    const text = await res.text();
    let errJson;
    try { errJson = JSON.parse(text); } catch {}
    const errMsg = errJson?.error || text || res.statusText;
    const error = new Error(errMsg);
    error.code = 'engine_error';
    error.statusCode = res.status;
    throw normalizeEngineError(error);
  }

  return await res.json();
}

function resolveTransport(env = process.env) {
  const explicit = env?.AOLINKS_TRANSPORT || process.env.AOLINKS_TRANSPORT;
  if (explicit) {
    return explicit === 'daemon' ? 'daemon' : 'napi';
  }
  const daemonUrl = env?.AOLINKS_DAEMON_URL || process.env.AOLINKS_DAEMON_URL;
  return daemonUrl ? 'daemon' : 'napi';
}

function dispatch(message) {
  if (resolveTransport() === 'daemon') {
    return dispatchDaemon(message);
  }
  return dispatchNapi(message);
}

module.exports = {
  dispatch,
  dispatchNapi,
  dispatchDaemon,
  normalizeEngineError,
  resolveTransport,
};
