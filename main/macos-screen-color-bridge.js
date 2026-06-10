const { createHash } = require('crypto');
const { execFileSync } = require('child_process');
const { existsSync, mkdirSync, readFileSync, statSync } = require('fs');
const os = require('os');
const path = require('path');

const HELPER_SOURCE_PATH = path.join(__dirname, 'macos-screen-color-helper.swift');
const MAX_CAPTURE_DIMENSION = 16384;
const MAX_CAPTURE_BYTES = 256 * 1024 * 1024;
const HELPER_MAX_BUFFER = 384 * 1024 * 1024;
const DISPLAY_CACHE_TTL_MS = 1000;

let helperPath = null;
let helperReady = false;
let displayCache = [];
let displayCacheAt = 0;

function isDebugEnabled() {
  return /^(1|true)$/i.test(String(process.env.STRATUM_COMPAT_DEBUG || ''));
}

function debugLog(message, error) {
  if (!isDebugEnabled()) {
    return;
  }

  if (error) {
    console.warn(`[SCREEN-COLOR:MACOS] ${message}`, error);
    return;
  }

  console.warn(`[SCREEN-COLOR:MACOS] ${message}`);
}

function normalizeInteger(value, name) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  return Math.trunc(numericValue);
}

function normalizeUnsigned(value, name) {
  const numericValue = normalizeInteger(value, name);
  if (numericValue <= 0) {
    throw new RangeError(`${name} must be > 0`);
  }
  return numericValue;
}

function normalizePoint(point) {
  if (!point || typeof point !== 'object') {
    throw new TypeError('point must be an object');
  }

  return {
    x: normalizeInteger(point.x, 'point.x'),
    y: normalizeInteger(point.y, 'point.y'),
  };
}

function normalizeRegion(region) {
  if (!region || typeof region !== 'object') {
    throw new TypeError('region must be an object');
  }

  const width = normalizeUnsigned(region.width, 'region.width');
  const height = normalizeUnsigned(region.height, 'region.height');
  if (width > MAX_CAPTURE_DIMENSION || height > MAX_CAPTURE_DIMENSION) {
    throw new RangeError(
      `region ${width}x${height} exceeds max capture dimension ${MAX_CAPTURE_DIMENSION}`,
    );
  }

  const bytes = width * height * 4;
  if (bytes > MAX_CAPTURE_BYTES) {
    throw new RangeError(`region requires ${bytes} bytes, exceeds cap ${MAX_CAPTURE_BYTES}`);
  }

  return {
    x: normalizeInteger(region.x, 'region.x'),
    y: normalizeInteger(region.y, 'region.y'),
    width,
    height,
  };
}

function colorToHex(r, g, b) {
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b
    .toString(16)
    .padStart(2, '0')}`.toUpperCase();
}

function resolveSwiftcPath() {
  try {
    return execFileSync('/usr/bin/xcrun', ['-find', 'swiftc'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '/usr/bin/swiftc';
  }
}

function resolveMacosSdkPath() {
  try {
    return execFileSync('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function helperSourceHash() {
  const content = readFileSync(HELPER_SOURCE_PATH);
  return createHash('sha256')
    .update(content)
    .update(process.arch)
    .digest('hex')
    .slice(0, 16);
}

function resolveHelperPath() {
  const buildDir = path.join(os.tmpdir(), 'the-overlay-screen-color');
  mkdirSync(buildDir, { recursive: true });
  return path.join(buildDir, `macos-screen-color-helper-${helperSourceHash()}`);
}

function ensureHelperBinary() {
  if (process.platform !== 'darwin') {
    throw new Error('ScreenCaptureKit backend requires macOS');
  }

  if (!existsSync(HELPER_SOURCE_PATH)) {
    throw new Error(`ScreenCaptureKit helper source is missing: ${HELPER_SOURCE_PATH}`);
  }

  const nextHelperPath = resolveHelperPath();
  const sourceMtime = statSync(HELPER_SOURCE_PATH).mtimeMs;
  const helperCurrent = existsSync(nextHelperPath) && statSync(nextHelperPath).mtimeMs >= sourceMtime;

  if (!helperCurrent) {
    const swiftcPath = resolveSwiftcPath();
    const sdkPath = resolveMacosSdkPath();
    const compileArgs = [
      HELPER_SOURCE_PATH,
      '-O',
      '-o',
      nextHelperPath,
    ];
    if (sdkPath) {
      compileArgs.unshift('-sdk', sdkPath);
    }

    execFileSync(swiftcPath, compileArgs, {
      stdio: isDebugEnabled() ? 'inherit' : 'ignore',
    });
  }

  helperPath = nextHelperPath;
  return helperPath;
}

function parseHelperOutput(output) {
  const text = String(output || '').trim();
  if (!text) {
    throw new Error('ScreenCaptureKit helper returned empty output');
  }

  const payload = JSON.parse(text);
  if (payload && payload.ok === false) {
    throw new Error(payload.error || 'ScreenCaptureKit helper failed');
  }

  return payload;
}

function runHelper(command, payload = {}) {
  const binaryPath = helperPath || ensureHelperBinary();
  const output = execFileSync(binaryPath, [command, JSON.stringify(payload)], {
    encoding: 'utf8',
    maxBuffer: HELPER_MAX_BUFFER,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  return parseHelperOutput(output);
}

function init() {
  helperPath = null;
  helperReady = false;
  displayCache = [];
  displayCacheAt = 0;

  if (process.platform !== 'darwin') {
    return false;
  }

  try {
    ensureHelperBinary();
    const result = runHelper('check');
    helperReady = result.ok === true;
    return helperReady;
  } catch (error) {
    debugLog('ScreenCaptureKit backend is not ready', error);
    return false;
  }
}

function ensureReady() {
  if (!helperReady) {
    throw new Error(
      'ScreenCaptureKit is not ready. Grant Screen Recording permission to the host app and restart it.',
    );
  }
}

function isReady() {
  return helperReady;
}

function listDisplays() {
  ensureReady();
  const now = Date.now();
  if (displayCacheAt > 0 && now - displayCacheAt <= DISPLAY_CACHE_TTL_MS) {
    return displayCache.map((display) => ({ ...display }));
  }

  const result = runHelper('list-displays');
  displayCache = Array.isArray(result.displays) ? result.displays : [];
  displayCacheAt = now;
  return displayCache.map((display) => ({ ...display }));
}

function captureRegionRaw(region) {
  ensureReady();
  const normalizedRegion = normalizeRegion(region);
  const result = runHelper('capture-region', normalizedRegion);
  const data = Buffer.from(String(result.data || ''), 'base64');
  const stride = normalizeUnsigned(result.stride, 'capture.stride');
  const width = normalizeUnsigned(result.width, 'capture.width');
  const height = normalizeUnsigned(result.height, 'capture.height');

  if (data.length < stride * height) {
    throw new Error('ScreenCaptureKit raw capture returned insufficient data');
  }

  return {
    width,
    height,
    stride,
    pixelFormat: 'rgba',
    data,
  };
}

function samplePoint(point) {
  const normalizedPoint = normalizePoint(point);
  const capture = captureRegionRaw({
    x: normalizedPoint.x,
    y: normalizedPoint.y,
    width: 1,
    height: 1,
  });
  return {
    r: capture.data[0],
    g: capture.data[1],
    b: capture.data[2],
    a: capture.data[3],
    hex: colorToHex(capture.data[0], capture.data[1], capture.data[2]),
  };
}

function sampleAverageColor(region) {
  const capture = captureRegionRaw(region);
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let aSum = 0;
  let count = 0;

  for (let y = 0; y < capture.height; y += 1) {
    const rowStart = y * capture.stride;
    for (let x = 0; x < capture.width; x += 1) {
      const offset = rowStart + x * 4;
      const alpha = capture.data[offset + 3];
      if (alpha === 0) {
        continue;
      }

      rSum += capture.data[offset];
      gSum += capture.data[offset + 1];
      bSum += capture.data[offset + 2];
      aSum += alpha;
      count += 1;
    }
  }

  if (count === 0) {
    return { r: 0, g: 0, b: 0, a: 0, hex: '#000000' };
  }

  const r = Math.round(rSum / count);
  const g = Math.round(gSum / count);
  const b = Math.round(bSum / count);
  const a = Math.round(aSum / count);
  return { r, g, b, a, hex: colorToHex(r, g, b) };
}

function releaseSessions() {
  displayCache = [];
  displayCacheAt = 0;
}

module.exports = {
  init,
  isReady,
  listDisplays,
  samplePoint,
  sampleAverageColor,
  captureRegionRaw,
  releaseSessions,
};
