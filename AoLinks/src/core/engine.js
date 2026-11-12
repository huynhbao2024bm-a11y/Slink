'use strict';

const path = require('node:path');
const { existsSync } = require('node:fs');

const target = path.resolve(__dirname, '../../rust/target');
const profile = process.env.AOLINKS_NATIVE_PROFILE === 'release' ? 'release' : 'debug';
const nativeCandidates = [path.join(target, profile, 'aolinks_napi.node')];
const nativePath = nativeCandidates.find(existsSync);
if (!nativePath) {
  throw new Error('AoLinks Rust engine is not built. Run scripts/build-native.ps1 before starting Slink.');
}

const native = require(nativePath);

function dispatch(message) {
  try {
    return JSON.parse(native.dispatch(JSON.stringify(message)));
  } catch (error) {
    if (error.code === 'InvalidArg' && String(error.message).startsWith('invalid_message:')) {
      error.statusCode = 400;
      error.code = 'workflow_validation_error';
    }
    throw error;
  }
}

module.exports = { dispatch };
