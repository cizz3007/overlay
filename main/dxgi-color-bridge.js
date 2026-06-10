const path = require('path');

const DXGI_COLOR_NODE_PATH = path.join(__dirname, '..', 'native', 'dxgi-color-node', 'index.js');

// Mirror of the native dxgi-color-node cap. Guards the multi-display stitch path,
// which allocates Buffer.alloc(stride * height) in JS before calling native.
const MAX_CAPTURE_DIMENSION = 16384;
const DISPLAY_CACHE_TTL_MS = 1000;

let nativeModule = null;
let nativeReady = false;
let normalizedDisplayCache = [];
let normalizedDisplayCacheAt = 0;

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

  return {
    x: normalizeInteger(region.x, 'region.x'),
    y: normalizeInteger(region.y, 'region.y'),
    width,
    height,
  };
}

function normalizeDisplay(display) {
  if (!display || typeof display !== 'object') {
    return null;
  }

  const left = Number(display.left);
  const top = Number(display.top);
  const width = Number(display.width);
  const height = Number(display.height);
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }

  return {
    left: Math.trunc(left),
    top: Math.trunc(top),
    width: Math.trunc(width),
    height: Math.trunc(height),
    right: Math.trunc(left) + Math.trunc(width),
    bottom: Math.trunc(top) + Math.trunc(height),
  };
}

function normalizeDisplayList(displays) {
  return displays.map(normalizeDisplay).filter(Boolean);
}

function listNormalizedDisplays() {
  const now = Date.now();
  if (
    normalizedDisplayCacheAt > 0 &&
    now - normalizedDisplayCacheAt <= DISPLAY_CACHE_TTL_MS
  ) {
    return normalizedDisplayCache;
  }

  normalizedDisplayCache = normalizeDisplayList(nativeModule.listDisplays());
  normalizedDisplayCacheAt = now;
  return normalizedDisplayCache;
}

function regionFitsDisplay(region, display) {
  return (
    region.x >= display.left &&
    region.y >= display.top &&
    region.x + region.width <= display.right &&
    region.y + region.height <= display.bottom
  );
}

function intersectRegionWithDisplay(region, display) {
  const left = Math.max(region.x, display.left);
  const top = Math.max(region.y, display.top);
  const right = Math.min(region.x + region.width, display.right);
  const bottom = Math.min(region.y + region.height, display.bottom);
  if (right <= left || bottom <= top) {
    return null;
  }

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  };
}

function stitchRawCaptures(region, segments) {
  const stride = region.width * 4;
  const data = Buffer.alloc(stride * region.height);

  for (const segment of segments) {
    const segmentCapture = nativeModule.captureRegionRaw(segment);
    const segmentStride = Number(segmentCapture?.stride);
    const segmentData = segmentCapture?.data;
    if (!Buffer.isBuffer(segmentData) || !Number.isFinite(segmentStride) || segmentStride <= 0) {
      throw new Error('DXGI raw capture returned an unsupported segment payload.');
    }

    const destX = segment.x - region.x;
    const destY = segment.y - region.y;
    const rowBytes = segment.width * 4;
    for (let row = 0; row < segment.height; row += 1) {
      const srcStart = row * segmentStride;
      const srcEnd = srcStart + rowBytes;
      const destStart = (destY + row) * stride + (destX * 4);
      segmentData.copy(data, destStart, srcStart, srcEnd);
    }
  }

  return {
    width: region.width,
    height: region.height,
    stride,
    pixelFormat: 'rgba',
    data,
  };
}

function colorToHex(r, g, b) {
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b
    .toString(16)
    .padStart(2, '0')}`.toUpperCase();
}

function init() {
  nativeModule = null;
  nativeReady = false;
  normalizedDisplayCache = [];
  normalizedDisplayCacheAt = 0;

  if (process.platform !== 'win32') {
    return false;
  }

  try {
    const mod = require(DXGI_COLOR_NODE_PATH);
    if (!mod || typeof mod.samplePoint !== 'function') {
      return false;
    }

    nativeModule = mod;
    nativeReady = typeof mod.init === 'function' ? !!mod.init() : true;
    return nativeReady;
  } catch (error) {
    if (/^(1|true)$/i.test(String(process.env.STRATUM_COMPAT_DEBUG || ''))) {
      console.warn('[DXGI-COLOR] Native module load failed:', error);
    }
    return false;
  }
}

function ensureReady() {
  if (!nativeReady || !nativeModule) {
    throw new Error(
      'dxgi-color-node is not loaded. Ensure Windows and run: npm run build:dxgi-color',
    );
  }
}

function isReady() {
  return nativeReady;
}

function listDisplays() {
  ensureReady();
  const displays = nativeModule.listDisplays();
  normalizedDisplayCache = normalizeDisplayList(displays);
  normalizedDisplayCacheAt = Date.now();
  return displays;
}

function samplePoint(point) {
  ensureReady();
  return nativeModule.samplePoint(normalizePoint(point));
}

function sampleAverageColor(region) {
  ensureReady();
  const normalizedRegion = normalizeRegion(region);
  const displays = listNormalizedDisplays();
  if (displays.some((display) => regionFitsDisplay(normalizedRegion, display))) {
    return nativeModule.sampleAverageColor(normalizedRegion);
  }

  const capture = captureRegionRaw(normalizedRegion);
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let aSum = 0;
  let count = 0;

  for (let offset = 0; offset < capture.data.length; offset += 4) {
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

  if (count === 0) {
    return nativeModule.sampleAverageColor(normalizedRegion);
  }

  const r = Math.round(rSum / count);
  const g = Math.round(gSum / count);
  const b = Math.round(bSum / count);
  const a = Math.round(aSum / count);
  return {
    r,
    g,
    b,
    a,
    hex: colorToHex(r, g, b),
  };
}

function captureRegionRaw(region) {
  ensureReady();
  const normalizedRegion = normalizeRegion(region);
  const displays = listNormalizedDisplays();
  if (displays.some((display) => regionFitsDisplay(normalizedRegion, display))) {
    return nativeModule.captureRegionRaw(normalizedRegion);
  }

  const segments = displays
    .map((display) => intersectRegionWithDisplay(normalizedRegion, display))
    .filter(Boolean);
  if (segments.length === 0) {
    return nativeModule.captureRegionRaw(normalizedRegion);
  }

  return stitchRawCaptures(normalizedRegion, segments);
}

function releaseSessions() {
  if (!nativeModule || typeof nativeModule.releaseSessions !== 'function') {
    normalizedDisplayCache = [];
    normalizedDisplayCacheAt = 0;
    return;
  }

  nativeModule.releaseSessions();
  normalizedDisplayCache = [];
  normalizedDisplayCacheAt = 0;
}

process.once('exit', () => {
  releaseSessions();
});

module.exports = {
  init,
  isReady,
  listDisplays,
  samplePoint,
  sampleAverageColor,
  captureRegionRaw,
  releaseSessions,
};
