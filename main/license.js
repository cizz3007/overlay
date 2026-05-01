const { createHash, createPublicKey, verify: verifySignature } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_LICENSE_PUBLIC_KEY_ENV = 'STRATUM_LICENSE_PUBLIC_KEY_PEM';
const DEFAULT_LICENSE_PUBLIC_KEY_NAME = 'LICENSE.pub.pem';
const DEFAULT_TIMEOUT_MS = 5000;

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }

  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
}

function readBundledPublicKey(baseDir) {
  const publicKeyPath = path.join(path.resolve(baseDir, '..'), DEFAULT_LICENSE_PUBLIC_KEY_NAME);
  if (!fs.existsSync(publicKeyPath)) {
    return null;
  }

  return fs.readFileSync(publicKeyPath, 'utf8');
}

function getLicensePublicKey(baseDir, options = {}) {
  return (
    options.publicKey ||
    process.env[DEFAULT_LICENSE_PUBLIC_KEY_ENV] ||
    readBundledPublicKey(baseDir) ||
    null
  );
}

function createDefaultMachineId() {
  const fingerprint = stableStringify({
    host: os.hostname(),
    arch: process.arch,
    platform: process.platform,
    user: os.userInfo().username,
  });

  return createHash('sha256').update(fingerprint).digest('hex');
}

function isExpired(expiresAt) {
  if (!expiresAt) {
    return false;
  }

  const expiresAtMillis = Date.parse(expiresAt);
  return Number.isFinite(expiresAtMillis) && expiresAtMillis <= Date.now();
}

function verifyLicenseEnvelope(envelope, publicKeyPem) {
  if (!envelope || typeof envelope !== 'object') {
    throw new TypeError('license envelope must be an object');
  }

  if (!envelope.signature || !envelope.payload || typeof envelope.payload !== 'object') {
    throw new Error('license envelope must contain payload and signature');
  }

  const publicKey = createPublicKey(publicKeyPem);
  const payloadBuffer = Buffer.from(stableStringify(envelope.payload));
  const signatureBuffer = Buffer.from(String(envelope.signature), 'base64');
  const verified = verifySignature(null, payloadBuffer, publicKey, signatureBuffer);
  if (!verified) {
    throw new Error('License signature verification failed.');
  }

  if (isExpired(envelope.payload.expiresAt)) {
    throw new Error('License token expired.');
  }

  return envelope.payload;
}

async function fetchLicenseEnvelope(options, requestBody) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = {
      'content-type': 'application/json',
      ...(options.headers || {}),
    };

    if (options.apiKey) {
      headers.authorization = `Bearer ${options.apiKey}`;
    }

    const response = await fetch(options.endpoint, {
      method: options.method || 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`License server responded with ${response.status}`);
    }

    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function resolveLicense(baseDir, options = {}) {
  if (!options || options.enabled === false) {
    return {
      verified: false,
      source: 'disabled',
      licenseKey: null,
    };
  }

  const publicKeyPem = getLicensePublicKey(baseDir, options);
  let payload = null;

  if (options.token) {
    if (!publicKeyPem) {
      throw new Error('A license public key is required to verify a provided license token.');
    }

    const envelope = typeof options.token === 'string' ? JSON.parse(options.token) : options.token;
    payload = verifyLicenseEnvelope(envelope, publicKeyPem);
    return {
      verified: true,
      source: 'token',
      payload,
      licenseKey: payload.licenseKey || null,
    };
  }

  if (!options.endpoint) {
    if (options.required) {
      throw new Error('License validation is required but no token or endpoint was provided.');
    }

    return {
      verified: false,
      source: 'none',
      licenseKey: null,
    };
  }

  if (!publicKeyPem) {
    throw new Error('A license public key is required for remote license verification.');
  }

  const requestBody = {
    appId: options.appId || null,
    appVersion: options.appVersion || null,
    machineId: options.machineId || createDefaultMachineId(),
    issuedAt: new Date().toISOString(),
    metadata: options.metadata || {},
  };

  const envelope = await fetchLicenseEnvelope(options, requestBody);
  payload = verifyLicenseEnvelope(envelope, publicKeyPem);

  return {
    verified: true,
    source: 'server',
    payload,
    licenseKey: payload.licenseKey || null,
  };
}

module.exports = {
  resolveLicense,
};
