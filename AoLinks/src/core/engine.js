'use strict';

const path = require('node:path');
const { existsSync } = require('node:fs');

const MAX_DAEMON_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_DAEMON_TIMEOUT_MS = 10_000;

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

const ENGINE_ERROR_RULES = [
  ['emergency_stop_active:', 409, 'emergency_stop_active', false],
  ['interlock_open:', 409, 'interlock_open', false],
  ['idempotency_conflict:', 409, 'idempotency_conflict', false],
  ['driver_disconnected:', 409, 'driver_disconnected', false],
  ['driver_not_found:', 404, 'driver_not_found', false],
  ['tag_not_found:', 404, 'tag_not_found', false],
  ['invalid_dag_cycle:', 400, 'invalid_dag_cycle', false],
  ['invalid_parameter:', 400, 'invalid_parameter', false],
  ['invalid_message:', 400, 'workflow_validation_error', false],
  ['tenant_limit_exceeded:', 503, 'tenant_limit_exceeded', false],
  ['connection_failed:', 503, 'connection_failed', false],
  ['timeout:', 504, 'timeout', false],
  ['wal_io_error:', 500, 'wal_io_error', true],
  ['wal_corrupt:', 500, 'wal_corrupt', true],
  ['wal_serialize_error:', 500, 'wal_serialize_error', true],
  ['internal_error:', 500, 'internal_error', true],
];

function normalizeEngineError(error) {
  const msg = String(error?.message || '');
  const matched = ENGINE_ERROR_RULES.find(([prefix]) => msg.startsWith(prefix));
  if (matched) {
    error.code = matched[2];
    if (!error.statusCode || error.statusCode >= 400) {
      error.statusCode = matched[1];
    }
    if (matched[3]) {
      error.message = 'AoLinks engine encountered an internal persistence error.';
    }
  } else if (!error.statusCode && error.code === 'InvalidArg') {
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

function parseDaemonTimeoutMs(env = process.env) {
  const raw = env?.AOLINKS_DAEMON_TIMEOUT_MS ?? process.env.AOLINKS_DAEMON_TIMEOUT_MS;
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_DAEMON_TIMEOUT_MS;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 50 || parsed > 120_000) {
    return DEFAULT_DAEMON_TIMEOUT_MS;
  }
  return parsed;
}

async function dispatchDaemon(message, env = process.env) {
  const daemonUrl = env?.AOLINKS_DAEMON_URL || process.env.AOLINKS_DAEMON_URL || 'http://127.0.0.1:7100';
  const daemonToken = env?.AOLINKS_DAEMON_TOKEN || process.env.AOLINKS_DAEMON_TOKEN;
  const timeoutMs = parseDaemonTimeoutMs(env);
  const url = new URL('/api/dispatch', daemonUrl).toString();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(daemonToken ? { Authorization: `Bearer ${daemonToken}` } : {}),
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      const timeoutError = new Error(`AoLinks daemon timed out after ${timeoutMs}ms.`);
      timeoutError.code = 'daemon_timeout';
      timeoutError.statusCode = 504;
      throw timeoutError;
    }
    const transportError = new Error(`AoLinks daemon is unreachable at ${daemonUrl}: ${err.message}`);
    transportError.code = 'daemon_unreachable';
    transportError.statusCode = 503;
    throw transportError;
  }

  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_DAEMON_RESPONSE_BYTES) {
    const sizeError = new Error('AoLinks daemon response exceeded safety size limit.');
    sizeError.code = 'daemon_response_too_large';
    sizeError.statusCode = 502;
    throw sizeError;
  }

  if (!res.ok) {
    let errJson;
    try { errJson = JSON.parse(text); } catch {}
    const errMsg = errJson?.error || text || res.statusText;
    const error = new Error(errMsg);
    error.code = 'engine_error';
    error.statusCode = res.status;
    throw normalizeEngineError(error);
  }

  return JSON.parse(text);
}

function resolveTransport(env = process.env) {
  const explicit = env?.AOLINKS_TRANSPORT ?? process.env.AOLINKS_TRANSPORT;
  if (explicit) {
    return explicit === 'daemon' ? 'daemon' : 'napi';
  }
  const daemonUrl = env?.AOLINKS_DAEMON_URL ?? process.env.AOLINKS_DAEMON_URL;
  return daemonUrl ? 'daemon' : 'napi';
}

function dispatch(message, env = process.env) {
  if (resolveTransport(env) === 'daemon') {
    return dispatchDaemon(message, env);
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
