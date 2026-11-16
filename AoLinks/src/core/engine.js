'use strict';

const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { existsSync } = require('node:fs');

const MAX_DAEMON_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_DAEMON_TIMEOUT_MS = 10_000;
const MIN_PRODUCTION_TOKEN_LEN = 32;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const daemonHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 25_000 });
const daemonHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 25_000 });

let nativeModule = null;

function getNative() {
  if (!nativeModule) {
    const target = path.resolve(__dirname, '../../rust/target');
    const rawProfile = process.env.AOLINKS_NATIVE_PROFILE;
    const profile = rawProfile
      ? (rawProfile === 'release' ? 'release' : 'debug')
      : (process.env.NODE_ENV === 'production' ? 'release' : 'debug');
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

async function dispatchNapi(message) {
  try {
    const native = getNative();
    const encoded = JSON.stringify(message);
    const rawResult = typeof native.dispatchAsync === 'function'
      ? await native.dispatchAsync(encoded)
      : native.dispatch(encoded);
    return JSON.parse(rawResult);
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

function isProductionMode(env = process.env) {
  const nodeEnv = env?.NODE_ENV ?? process.env.NODE_ENV;
  const aoEnv = env?.AOLINKS_ENV ?? process.env.AOLINKS_ENV;
  return nodeEnv === 'production' || aoEnv === 'production';
}

function requestDaemonJson(parsedUrl, payloadJson, headers, timeoutMs, maxBytes) {
  return new Promise((resolve, reject) => {
    const isHttps = parsedUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const agent = isHttps ? daemonHttpsAgent : daemonHttpAgent;
    const bodyBuf = Buffer.from(payloadJson, 'utf8');
    let settled = false;

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.request(
      parsedUrl,
      {
        method: 'POST',
        agent,
        headers: {
          ...headers,
          'Content-Length': bodyBuf.byteLength,
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;

        res.on('data', (chunk) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) {
            res.destroy();
            req.destroy();
            const sizeError = new Error('AoLinks daemon response exceeded safety size limit.');
            sizeError.code = 'daemon_response_too_large';
            sizeError.statusCode = 502;
            finishError(sizeError);
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            statusCode: res.statusCode || 500,
            statusMessage: res.statusMessage || '',
            text: Buffer.concat(chunks, totalBytes).toString('utf8'),
          });
        });

        res.on('error', (err) => {
          if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
            const timeoutError = new Error(`AoLinks daemon timed out after ${timeoutMs}ms.`);
            timeoutError.code = 'daemon_timeout';
            timeoutError.statusCode = 504;
            finishError(timeoutError);
            return;
          }
          const transportError = new Error('AoLinks daemon service is temporarily unavailable.');
          transportError.code = 'daemon_unreachable';
          transportError.statusCode = 503;
          finishError(transportError);
        });
      },
    );

    req.on('error', (err) => {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        const timeoutError = new Error(`AoLinks daemon timed out after ${timeoutMs}ms.`);
        timeoutError.code = 'daemon_timeout';
        timeoutError.statusCode = 504;
        finishError(timeoutError);
        return;
      }
      const transportError = new Error('AoLinks daemon service is temporarily unavailable.');
      transportError.code = 'daemon_unreachable';
      transportError.statusCode = 503;
      finishError(transportError);
    });

    req.end(bodyBuf);
  });
}

async function dispatchDaemonWithTransport(message, env = process.env, transportFn = requestDaemonJson) {
  const daemonUrl = env?.AOLINKS_DAEMON_URL || process.env.AOLINKS_DAEMON_URL || 'http://127.0.0.1:7100';
  const daemonToken = env?.AOLINKS_DAEMON_TOKEN ?? process.env.AOLINKS_DAEMON_TOKEN;
  const timeoutMs = parseDaemonTimeoutMs(env);

  let parsedUrl;
  try {
    parsedUrl = new URL('/api/dispatch', daemonUrl);
  } catch {
    const cfgError = new Error('AoLinks daemon endpoint configuration is invalid.');
    cfgError.code = 'daemon_misconfigured';
    cfgError.statusCode = 500;
    throw cfgError;
  }

  if (isProductionMode(env)) {
    const isLoopback = LOOPBACK_HOSTS.has(parsedUrl.hostname.toLowerCase());
    if (parsedUrl.protocol !== 'https:' && !isLoopback) {
      const tlsError = new Error('AoLinks production daemon URL must use HTTPS or loopback.');
      tlsError.code = 'daemon_misconfigured';
      tlsError.statusCode = 500;
      throw tlsError;
    }
    if (!daemonToken || String(daemonToken).length < MIN_PRODUCTION_TOKEN_LEN) {
      const tokenError = new Error('AoLinks production daemon requires a configured bearer token (>= 32 chars).');
      tokenError.code = 'daemon_misconfigured';
      tokenError.statusCode = 500;
      throw tokenError;
    }
  }

  const response = await transportFn(
    parsedUrl,
    JSON.stringify(message),
    {
      'Content-Type': 'application/json',
      ...(daemonToken ? { Authorization: `Bearer ${daemonToken}` } : {}),
    },
    timeoutMs,
    MAX_DAEMON_RESPONSE_BYTES,
  );

  if (response.statusCode < 200 || response.statusCode >= 300) {
    let errJson;
    try { errJson = JSON.parse(response.text); } catch {}
    const errMsg = errJson?.error || response.text || response.statusMessage;
    const error = new Error(errMsg);
    error.code = 'engine_error';
    error.statusCode = response.statusCode;
    throw normalizeEngineError(error);
  }

  return JSON.parse(response.text);
}

function dispatchDaemon(message, env = process.env) {
  return dispatchDaemonWithTransport(message, env, requestDaemonJson);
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
  dispatchDaemonWithTransport,
  normalizeEngineError,
  resolveTransport,
};
