import React, { useEffect, useMemo, useRef, useState } from 'react';
import Draggable from 'react-draggable';

const INTERACTION_GRACE_MS = 400;
const DEBUG_LOG_THROTTLE_MS = 120;
const BLUR_INTENT_TTL_MS = 250;
const DEFAULT_TARGET_COLOR = '#FF6B57';
const DEFAULT_MATCH_TOLERANCE = 10;
const MANAGED_INPUT_SELECTOR = '[data-overlay-input="true"]';
const COLOR_SCAN_EXCLUDE_SELECTOR = '[data-color-scan-exclude="true"]';
const MAX_MARKERS = 18;
const COLOR_BLOB_BUCKET_SIZE = 6;
const MIN_BLOB_PIXELS = 24;
const TRACK_INTERVAL_MS = 120;
const TRACK_MAX_MISSES = 6;
const TRACK_FULL_RESCAN_AFTER_MISSES = 2;
const TRACK_BASE_PADDING = 28;
const TRACK_PADDING_SCALE = 0.9;
const MAX_ANALYSIS_PIXELS = 320000;
const ANALYSIS_YIELD_ROWS = 48;
const MAX_MATCHED_SAMPLES = 50000;
const MAX_BUCKET_GROUPS = 2400;
const BLOB_PROCESS_YIELD_INTERVAL = 96;
const TILE_CAPTURE_MAX_DIMENSION = 768;
const TILE_CAPTURE_OVERLAP = 24;

const FONT_STACK = '"Segoe UI", "Noto Sans KR", sans-serif';
const MONO_STACK = '"Consolas", "SFMono-Regular", monospace';

const initialDebugState = {
  nativeEventType: '-',
  nativeX: 0,
  nativeY: 0,
  nativeHitId: '-',
  nativeHitMode: '-',
  domX: '-',
  domY: '-',
  domHitId: '-',
  dpr: typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1,
  ignore: true,
  inputMode: false,
  dragging: false,
  focused: false,
  transient: false,
  hot: false,
  zones: '-',
};

const hitZoneStyle = {
  position: 'absolute',
  inset: 0,
  pointerEvents: 'none',
};

const dragHandleStyle = {
  cursor: 'move',
  height: 14,
  marginBottom: 12,
  borderRadius: 999,
  background: 'linear-gradient(90deg, rgba(255,255,255,0.09), rgba(255,255,255,0.18), rgba(255,255,255,0.09))',
  userSelect: 'none',
};

const fieldLabelStyle = {
  display: 'block',
  marginBottom: 6,
  fontSize: 11,
  letterSpacing: '0.12em',
  textTransform: 'uppercase',
  color: 'rgba(255,255,255,0.62)',
};

const fieldStyle = (emphasis = false) => ({
  width: '100%',
  minWidth: 0,
  padding: '10px 12px',
  borderRadius: 10,
  border: `1px solid ${emphasis ? 'rgba(255,155,133,0.95)' : 'rgba(255,255,255,0.14)'}`,
  background: emphasis ? 'rgba(40,16,12,0.92)' : 'rgba(16,18,24,0.92)',
  color: '#f5f6fa',
  outline: 'none',
  fontFamily: FONT_STACK,
  fontSize: 14,
});

const actionButtonStyle = ({ tone = 'accent', disabled = false } = {}) => {
  const tones = {
    accent: {
      background: 'linear-gradient(135deg, #ff9f6e, #ff6b57)',
      color: '#1f130d',
    },
    neutral: {
      background: 'rgba(255,255,255,0.08)',
      color: '#f1f3f7',
    },
    ghost: {
      background: 'rgba(255,255,255,0.04)',
      color: 'rgba(241,243,247,0.78)',
    },
  };

  const palette = tones[tone] || tones.neutral;
  return {
    border: 0,
    borderRadius: 10,
    padding: '10px 12px',
    fontSize: 13,
    fontWeight: 700,
    fontFamily: FONT_STACK,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.55 : 1,
    transition: 'opacity 120ms ease',
    ...palette,
  };
};

const swatchStyle = (color) => ({
  width: 18,
  height: 18,
  borderRadius: 6,
  flex: '0 0 auto',
  border: '1px solid rgba(255,255,255,0.18)',
  background: color ? `rgba(${color.r}, ${color.g}, ${color.b}, ${Math.max(color.a ?? 255, 32) / 255})` : 'transparent',
  boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.18)',
});

const statRowStyle = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  fontSize: 13,
};

const badgeStyle = (active) => ({
  padding: '4px 8px',
  borderRadius: 999,
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  background: active ? 'rgba(122,229,130,0.18)' : 'rgba(255,126,126,0.16)',
  color: active ? '#8af09f' : '#ff9c9c',
});

const clampNumber = (value, min, max, fallback) => {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, numericValue));
};

const clampByte = (value, fallback = 0) => Math.round(clampNumber(value, 0, 255, fallback));

const normalizeHexInput = (value) => {
  const trimmed = String(value || '').trim().toUpperCase();
  const sanitized = trimmed.replace(/[^0-9A-F#]/g, '');
  if (!sanitized) {
    return '#';
  }
  return sanitized.startsWith('#') ? sanitized : `#${sanitized}`;
};

const toHex = ({ r, g, b }) => `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

const parseHexColor = (value) => {
  const normalized = normalizeHexInput(value);
  const body = normalized.slice(1);

  if (body.length === 3) {
    const expanded = body.split('').map((char) => `${char}${char}`).join('');
    const r = Number.parseInt(expanded.slice(0, 2), 16);
    const g = Number.parseInt(expanded.slice(2, 4), 16);
    const b = Number.parseInt(expanded.slice(4, 6), 16);
    return { r, g, b, a: 255, hex: toHex({ r, g, b }) };
  }

  if (body.length !== 6) {
    return null;
  }

  const r = Number.parseInt(body.slice(0, 2), 16);
  const g = Number.parseInt(body.slice(2, 4), 16);
  const b = Number.parseInt(body.slice(4, 6), 16);
  return { r, g, b, a: 255, hex: toHex({ r, g, b }) };
};

const toRgbString = ({ r, g, b }) => `rgb(${r}, ${g}, ${b})`;

const srgbByteToLinear = (channel) => {
  const normalized = channel / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
};

const rgbToLab = ({ r, g, b }) => {
  const linearR = srgbByteToLinear(r);
  const linearG = srgbByteToLinear(g);
  const linearB = srgbByteToLinear(b);

  const x = (
    linearR * 0.4124564 +
    linearG * 0.3575761 +
    linearB * 0.1804375
  ) / 0.95047;
  const y = linearR * 0.2126729 + linearG * 0.7151522 + linearB * 0.072175;
  const z = (
    linearR * 0.0193339 +
    linearG * 0.119192 +
    linearB * 0.9503041
  ) / 1.08883;

  const transform = (value) => (
    value > 0.008856451679035631
      ? Math.cbrt(value)
      : ((903.2962962962963 * value) + 16) / 116
  );

  const fx = transform(x);
  const fy = transform(y);
  const fz = transform(z);

  return {
    l: (116 * fy) - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
};

const getFastColorDifference = (sample, target) => {
  const deltaR = Math.abs(sample.r - target.r);
  const deltaG = Math.abs(sample.g - target.g);
  const deltaB = Math.abs(sample.b - target.b);

  return {
    deltaR,
    deltaG,
    deltaB,
    maxChannelDelta: Math.max(deltaR, deltaG, deltaB),
    meanChannelDelta: (deltaR + deltaG + deltaB) / 3,
    rgbDistanceSquared: (deltaR ** 2) + (deltaG ** 2) + (deltaB ** 2),
  };
};

const getDeltaE76 = (sample, targetLab) => {
  const sampleLab = rgbToLab(sample);
  const deltaL = sampleLab.l - targetLab.l;
  const deltaA = sampleLab.a - targetLab.a;
  const deltaB = sampleLab.b - targetLab.b;
  return Math.sqrt((deltaL ** 2) + (deltaA ** 2) + (deltaB ** 2));
};

const describeColorDifference = (sample, target, targetLab = rgbToLab(target)) => {
  const fastDifference = getFastColorDifference(sample, target);
  return {
    ...fastDifference,
    rgbDistance: Math.sqrt(fastDifference.rgbDistanceSquared),
    deltaE76: getDeltaE76(sample, targetLab),
  };
};

const colorsMatch = (
  sample,
  target,
  tolerance,
  targetLab = rgbToLab(target),
  fastDifference = getFastColorDifference(sample, target),
) => {
  if (tolerance <= 0) {
    return fastDifference.maxChannelDelta === 0;
  }

  if (fastDifference.maxChannelDelta <= tolerance) {
    return true;
  }

  if (fastDifference.meanChannelDelta > Math.max(1, tolerance * 1.2)) {
    return false;
  }

  const rgbDistance = Math.sqrt(fastDifference.rgbDistanceSquared);
  if (rgbDistance > Math.max(1, tolerance * 1.8)) {
    return false;
  }

  return getDeltaE76(sample, targetLab) <= Math.max(2.5, tolerance * 1.65);
};

const asByteArray = (value) => {
  if (value instanceof Uint8Array) {
    return value;
  }

  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }

  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }

  if (value && typeof value === 'object' && value.type === 'Buffer' && Array.isArray(value.data)) {
    return Uint8Array.from(value.data);
  }

  return null;
};

const makeBucketKey = (x, y) => `${x}:${y}`;

const parseBucketKey = (key) => {
  const [x, y] = String(key).split(':').map((value) => Number.parseInt(value, 10));
  return { x, y };
};

const clampClientRegion = (region, viewport) => {
  const left = clampNumber(region.x, 0, Math.max(0, viewport.width - 1), 0);
  const top = clampNumber(region.y, 0, Math.max(0, viewport.height - 1), 0);
  const right = clampNumber(region.x + region.width, left + 1, viewport.width, viewport.width);
  const bottom = clampNumber(region.y + region.height, top + 1, viewport.height, viewport.height);

  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.max(1, Math.round(right - left)),
    height: Math.max(1, Math.round(bottom - top)),
  };
};

const createViewportRegion = (width, height) => ({
  x: 0,
  y: 0,
  width: Math.max(1, Math.round(width)),
  height: Math.max(1, Math.round(height)),
});

const createTrackingRegion = (track, viewport, fullFrame = false) => {
  if (fullFrame) {
    return viewport;
  }

  const velocityX = Number(track.velocityX || 0);
  const velocityY = Number(track.velocityY || 0);
  const predictedX = Number(track.x || 0) + velocityX;
  const predictedY = Number(track.y || 0) + velocityY;
  const targetWidth = Math.max(18, Number(track.width || 0));
  const targetHeight = Math.max(18, Number(track.height || 0));
  const padding = Math.round(
    TRACK_BASE_PADDING +
    (Math.max(targetWidth, targetHeight) * TRACK_PADDING_SCALE) +
    Math.hypot(velocityX, velocityY),
  );

  return clampClientRegion({
    x: Math.round(predictedX - (targetWidth / 2) - padding),
    y: Math.round(predictedY - (targetHeight / 2) - padding),
    width: Math.round(targetWidth + (padding * 2)),
    height: Math.round(targetHeight + (padding * 2)),
  }, viewport);
};

const yieldToMainThread = () => new Promise((resolve) => {
  setTimeout(resolve, 0);
});

const getAnalysisStep = (capture, maxAnalysisPixels = MAX_ANALYSIS_PIXELS) => {
  const totalPixels = Math.max(1, capture.width * capture.height);
  return Math.max(1, Math.ceil(Math.sqrt(totalPixels / maxAnalysisPixels)));
};

const compareBlobsByPriority = (left, right) => (
  right.sampleCount - left.sampleCount ||
  right.area - left.area ||
  left.meanDeltaE - right.meanDeltaE
);

const createMarkersFromBlobs = (blobs, markerLimit = MAX_MARKERS) => {
  const sortedBlobs = [...blobs].sort(compareBlobsByPriority);
  const nextMarkers = [];

  for (const blob of sortedBlobs) {
    const overlapsExisting = nextMarkers.some((existingMarker) => (
      Math.hypot(existingMarker.x - blob.x, existingMarker.y - blob.y) <= Math.max(
        18,
        Math.max(existingMarker.width, existingMarker.height, blob.width, blob.height) * 0.6,
      )
    ));
    if (overlapsExisting) {
      continue;
    }

    nextMarkers.push({
      ...blob,
      label: `Marker ${nextMarkers.length + 1}`,
    });

    if (nextMarkers.length >= markerLimit) {
      break;
    }
  }

  return nextMarkers;
};

const createRectOutlinePath = (width, height) => {
  const maxX = Math.max(1, Math.round(width) - 1);
  const maxY = Math.max(1, Math.round(height) - 1);
  return `M 1 1 L ${maxX} 1 L ${maxX} ${maxY} L 1 ${maxY} Z`;
};

const pushAxisInterval = (intervalMap, axis, start, end) => {
  const nextInterval = [start, end];
  const existingIntervals = intervalMap.get(axis);
  if (existingIntervals) {
    existingIntervals.push(nextInterval);
  } else {
    intervalMap.set(axis, [nextInterval]);
  }
};

const mergeAxisIntervals = (intervalMap) => {
  const mergedSegments = [];

  for (const [axis, intervals] of intervalMap.entries()) {
    if (!Array.isArray(intervals) || intervals.length === 0) {
      continue;
    }

    const sortedIntervals = [...intervals].sort((left, right) => (
      left[0] - right[0] || left[1] - right[1]
    ));

    let [currentStart, currentEnd] = sortedIntervals[0];
    for (let index = 1; index < sortedIntervals.length; index += 1) {
      const [nextStart, nextEnd] = sortedIntervals[index];
      if (nextStart <= currentEnd + 0.001) {
        currentEnd = Math.max(currentEnd, nextEnd);
      } else {
        mergedSegments.push({ axis, start: currentStart, end: currentEnd });
        currentStart = nextStart;
        currentEnd = nextEnd;
      }
    }

    mergedSegments.push({ axis, start: currentStart, end: currentEnd });
  }

  return mergedSegments;
};

const buildOutlinePath = ({
  bucketCells,
  bucketSize,
  clientRegion,
  ratioX,
  ratioY,
  left,
  top,
  width,
  height,
}) => {
  if (!Array.isArray(bucketCells) || bucketCells.length === 0) {
    return createRectOutlinePath(width, height);
  }

  const occupiedCells = new Set(bucketCells.map((cell) => makeBucketKey(cell.x, cell.y)));
  const horizontalEdges = new Map();
  const verticalEdges = new Map();

  for (const cell of bucketCells) {
    const bucketX = cell.x;
    const bucketY = cell.y;
    const pixelLeft = bucketX * bucketSize;
    const pixelRight = (bucketX + 1) * bucketSize;
    const pixelTop = bucketY * bucketSize;
    const pixelBottom = (bucketY + 1) * bucketSize;

    if (!occupiedCells.has(makeBucketKey(bucketX, bucketY - 1))) {
      pushAxisInterval(horizontalEdges, pixelTop, pixelLeft, pixelRight);
    }
    if (!occupiedCells.has(makeBucketKey(bucketX, bucketY + 1))) {
      pushAxisInterval(horizontalEdges, pixelBottom, pixelLeft, pixelRight);
    }
    if (!occupiedCells.has(makeBucketKey(bucketX - 1, bucketY))) {
      pushAxisInterval(verticalEdges, pixelLeft, pixelTop, pixelBottom);
    }
    if (!occupiedCells.has(makeBucketKey(bucketX + 1, bucketY))) {
      pushAxisInterval(verticalEdges, pixelRight, pixelTop, pixelBottom);
    }
  }

  const toLocalX = (pixelX) => Math.max(
    0,
    Math.min(width, Math.round(clientRegion.x + (pixelX * ratioX)) - left),
  );
  const toLocalY = (pixelY) => Math.max(
    0,
    Math.min(height, Math.round(clientRegion.y + (pixelY * ratioY)) - top),
  );

  const pathSegments = [];
  for (const segment of mergeAxisIntervals(horizontalEdges)) {
    const x1 = toLocalX(segment.start);
    const x2 = toLocalX(segment.end);
    const y = toLocalY(segment.axis);
    if (x1 === x2) {
      continue;
    }
    pathSegments.push(`M ${x1} ${y} L ${x2} ${y}`);
  }

  for (const segment of mergeAxisIntervals(verticalEdges)) {
    const x = toLocalX(segment.axis);
    const y1 = toLocalY(segment.start);
    const y2 = toLocalY(segment.end);
    if (y1 === y2) {
      continue;
    }
    pathSegments.push(`M ${x} ${y1} L ${x} ${y2}`);
  }

  return pathSegments.length > 0
    ? pathSegments.join(' ')
    : createRectOutlinePath(width, height);
};

const createCaptureTiles = (clientRegion) => {
  if (
    clientRegion.width <= TILE_CAPTURE_MAX_DIMENSION &&
    clientRegion.height <= TILE_CAPTURE_MAX_DIMENSION
  ) {
    return [clientRegion];
  }

  const tiles = [];
  const stepX = Math.max(1, TILE_CAPTURE_MAX_DIMENSION - TILE_CAPTURE_OVERLAP);
  const stepY = Math.max(1, TILE_CAPTURE_MAX_DIMENSION - TILE_CAPTURE_OVERLAP);
  const regionRight = clientRegion.x + clientRegion.width;
  const regionBottom = clientRegion.y + clientRegion.height;

  for (let top = clientRegion.y; top < regionBottom; top += stepY) {
    for (let left = clientRegion.x; left < regionRight; left += stepX) {
      tiles.push({
        x: left,
        y: top,
        width: Math.min(TILE_CAPTURE_MAX_DIMENSION, regionRight - left),
        height: Math.min(TILE_CAPTURE_MAX_DIMENSION, regionBottom - top),
      });
    }
  }

  return tiles;
};

const analyzeColorCapture = async ({
  bytes,
  capture,
  clientRegion,
  screenRegion,
  excludeRects,
  targetColor,
  targetLab,
  tolerance,
  markerLimit = MAX_MARKERS,
  maxAnalysisPixels = MAX_ANALYSIS_PIXELS,
}) => {
  const ratioX = clientRegion.width / capture.width;
  const ratioY = clientRegion.height / capture.height;
  const scanStep = getAnalysisStep(capture, maxAnalysisPixels);
  const bucketSize = COLOR_BLOB_BUCKET_SIZE * scanStep;
  const bucketMap = new Map();
  let totalMatches = 0;
  let nearestSample = null;
  let truncatedReason = '';

  scanRows:
  for (let y = 0; y < capture.height; y += scanStep) {
    if (y > 0 && Math.floor(y / scanStep) % ANALYSIS_YIELD_ROWS === 0) {
      // Keep the renderer responsive during large scans.
      await yieldToMainThread();
    }

    const rowOffset = y * capture.stride;
    for (let x = 0; x < capture.width; x += scanStep) {
      const isExcluded = excludeRects.some((rect) => (
        x >= rect.left &&
        x < rect.right &&
        y >= rect.top &&
        y < rect.bottom
      ));
      if (isExcluded) {
        continue;
      }

      const offset = rowOffset + (x * 4);
      const sample = {
        r: bytes[offset],
        g: bytes[offset + 1],
        b: bytes[offset + 2],
      };
      const fastDifference = getFastColorDifference(sample, targetColor);

      if (
        !nearestSample ||
        fastDifference.rgbDistanceSquared < nearestSample.rgbDistanceSquared
      ) {
        nearestSample = {
          ...fastDifference,
          clientX: Math.round(clientRegion.x + (x * ratioX)),
          clientY: Math.round(clientRegion.y + (y * ratioY)),
          screenX: screenRegion.x + x,
          screenY: screenRegion.y + y,
          colorHex: toHex(sample),
          sample,
        };
      }

      if (!colorsMatch(sample, targetColor, tolerance, targetLab, fastDifference)) {
        continue;
      }

      totalMatches += 1;

      const bucketX = Math.floor(x / bucketSize);
      const bucketY = Math.floor(y / bucketSize);
      const bucketKey = makeBucketKey(bucketX, bucketY);
      const bucket = bucketMap.get(bucketKey) || {
        bucketX,
        bucketY,
        minX: x,
        minY: y,
        maxX: x,
        maxY: y,
        sampleCount: 0,
        sumX: 0,
        sumY: 0,
        sumR: 0,
        sumG: 0,
        sumB: 0,
      };

      bucket.minX = Math.min(bucket.minX, x);
      bucket.minY = Math.min(bucket.minY, y);
      bucket.maxX = Math.max(bucket.maxX, x);
      bucket.maxY = Math.max(bucket.maxY, y);
      bucket.sampleCount += 1;
      bucket.sumX += x;
      bucket.sumY += y;
      bucket.sumR += sample.r;
      bucket.sumG += sample.g;
      bucket.sumB += sample.b;
      bucketMap.set(bucketKey, bucket);

      if (totalMatches >= MAX_MATCHED_SAMPLES) {
        truncatedReason = 'too-many-matches';
        break scanRows;
      }

      if (bucketMap.size >= MAX_BUCKET_GROUPS) {
        truncatedReason = 'too-many-buckets';
        break scanRows;
      }
    }
  }

  const blobs = [];
  const visited = new Set();
  const neighborOffsets = [
    [-1, -1], [0, -1], [1, -1],
    [-1, 0], [1, 0],
    [-1, 1], [0, 1], [1, 1],
  ];

  let processedBucketGroups = 0;
  for (const [bucketKey, bucket] of bucketMap.entries()) {
    processedBucketGroups += 1;
    if (processedBucketGroups % BLOB_PROCESS_YIELD_INTERVAL === 0) {
      await yieldToMainThread();
    }

    if (visited.has(bucketKey)) {
      continue;
    }

    const stack = [bucketKey];
    visited.add(bucketKey);
    const component = {
      minX: bucket.minX,
      minY: bucket.minY,
      maxX: bucket.maxX,
      maxY: bucket.maxY,
      sampleCount: 0,
      bucketCount: 0,
      sumX: 0,
      sumY: 0,
      sumR: 0,
      sumG: 0,
      sumB: 0,
      bucketCells: [],
    };

    while (stack.length > 0) {
      const currentKey = stack.pop();
      const currentBucket = bucketMap.get(currentKey);
      if (!currentBucket) {
        continue;
      }

      component.bucketCount += 1;
      component.sampleCount += currentBucket.sampleCount;
      component.sumX += currentBucket.sumX;
      component.sumY += currentBucket.sumY;
      component.sumR += currentBucket.sumR;
      component.sumG += currentBucket.sumG;
      component.sumB += currentBucket.sumB;
      component.minX = Math.min(component.minX, currentBucket.minX);
      component.minY = Math.min(component.minY, currentBucket.minY);
      component.maxX = Math.max(component.maxX, currentBucket.maxX);
      component.maxY = Math.max(component.maxY, currentBucket.maxY);
      component.bucketCells.push({
        x: currentBucket.bucketX,
        y: currentBucket.bucketY,
      });

      for (const [offsetX, offsetY] of neighborOffsets) {
        const nextKey = makeBucketKey(currentBucket.bucketX + offsetX, currentBucket.bucketY + offsetY);
        if (visited.has(nextKey) || !bucketMap.has(nextKey)) {
          continue;
        }
        visited.add(nextKey);
        stack.push(nextKey);
      }
    }

    if (component.sampleCount < MIN_BLOB_PIXELS) {
      continue;
    }

    const meanPixelX = component.sumX / component.sampleCount;
    const meanPixelY = component.sumY / component.sampleCount;
    const meanColor = {
      r: Math.round(component.sumR / component.sampleCount),
      g: Math.round(component.sumG / component.sampleCount),
      b: Math.round(component.sumB / component.sampleCount),
    };
    const left = Math.round(clientRegion.x + (component.minX * ratioX));
    const top = Math.round(clientRegion.y + (component.minY * ratioY));
    const right = Math.round(clientRegion.x + ((component.maxX + scanStep) * ratioX));
    const bottom = Math.round(clientRegion.y + ((component.maxY + scanStep) * ratioY));
    const width = Math.max(8, right - left);
    const height = Math.max(8, bottom - top);
    const x = Math.round(clientRegion.x + (meanPixelX * ratioX));
    const y = Math.round(clientRegion.y + (meanPixelY * ratioY));
    const outlinePath = buildOutlinePath({
      bucketCells: component.bucketCells,
      bucketSize,
      clientRegion,
      ratioX,
      ratioY,
      left,
      top,
      width,
      height,
    });

    blobs.push({
      id: `blob-${Math.round(meanPixelX)}-${Math.round(meanPixelY)}-${component.sampleCount}`,
      x,
      y,
      left,
      top,
      width,
      height,
      screenX: Math.round(screenRegion.x + meanPixelX),
      screenY: Math.round(screenRegion.y + meanPixelY),
      sampleCount: component.sampleCount,
      bucketCount: component.bucketCount,
      area: width * height,
      density: component.sampleCount / Math.max(1, width * height),
      colorHex: toHex(meanColor),
      meanColor,
      meanDeltaE: getDeltaE76(meanColor, targetLab),
      outlinePath,
      label: '',
    });
  }

  blobs.sort(compareBlobsByPriority);
  const markers = createMarkersFromBlobs(blobs, markerLimit);

  const nearestMatch = nearestSample
    ? {
        colorHex: nearestSample.colorHex,
        rgbDistance: Math.sqrt(nearestSample.rgbDistanceSquared),
        maxChannelDelta: nearestSample.maxChannelDelta,
        deltaE76: getDeltaE76(nearestSample.sample, targetLab),
        clientPoint: `${nearestSample.clientX}, ${nearestSample.clientY}`,
        screenPoint: `${nearestSample.screenX}, ${nearestSample.screenY}`,
      }
    : null;

  return {
    totalMatches,
    nearestMatch,
    blobs,
    markers,
    scanStep,
    truncatedReason,
  };
};

const getTrackCandidateScore = (candidate, track) => {
  const predictedX = track.x + (track.velocityX || 0);
  const predictedY = track.y + (track.velocityY || 0);
  const distance = Math.hypot(candidate.x - predictedX, candidate.y - predictedY);
  const areaDelta = Math.abs(candidate.area - track.area) / Math.max(1, track.area);
  const sampleDelta = Math.abs(candidate.sampleCount - track.sampleCount) / Math.max(1, track.sampleCount);
  return distance + (areaDelta * 30) + (sampleDelta * 16) + (candidate.meanDeltaE * 1.5);
};

const pickBestTrackCandidate = (blobs, track) => {
  if (!Array.isArray(blobs) || blobs.length === 0) {
    return null;
  }

  const maxDistance = Math.max(
    30,
    (Math.max(track.width, track.height) * 1.75) + (Math.hypot(track.velocityX || 0, track.velocityY || 0) * 2.5),
  );

  let bestCandidate = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const candidate of blobs) {
    const distance = Math.hypot(
      candidate.x - (track.x + (track.velocityX || 0)),
      candidate.y - (track.y + (track.velocityY || 0)),
    );
    if (distance > maxDistance) {
      continue;
    }

    const score = getTrackCandidateScore(candidate, track);
    if (score < bestScore) {
      bestScore = score;
      bestCandidate = candidate;
    }
  }

  return bestCandidate;
};

const waitForPaint = () => new Promise((resolve) => {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(resolve);
  });
});

const getManagedInputElement = (target) => {
  if (!(target instanceof Element)) {
    return null;
  }
  return target.closest(MANAGED_INPUT_SELECTOR);
};

const createPanelStyle = ({ hot, focused, width, accent = false }) => ({
  position: 'absolute',
  padding: 14,
  width,
  borderRadius: 18,
  border: `1px solid ${focused ? 'rgba(255,120,120,0.95)' : hot ? 'rgba(255,132,102,0.82)' : accent ? 'rgba(109,189,255,0.52)' : 'rgba(255,255,255,0.12)'}`,
  background: 'linear-gradient(180deg, rgba(20,22,30,0.92), rgba(10,12,18,0.88))',
  color: '#f3f5f9',
  fontFamily: FONT_STACK,
  pointerEvents: 'auto',
  boxShadow: focused
    ? '0 20px 48px rgba(0,0,0,0.34), 0 0 0 1px rgba(255,120,120,0.18)'
    : '0 16px 42px rgba(0,0,0,0.3)',
  backdropFilter: 'blur(10px)',
});

const DraggablePanel = ({
  dragKey,
  handleClassName,
  panelId,
  panelRef,
  position,
  onStart,
  onDrag,
  onStop,
  style,
  children,
}) => (
  <Draggable
    key={`${panelId}-${dragKey}`}
    bounds="parent"
    grid={[10, 10]}
    handle={`.${handleClassName}`}
    position={position}
    onStart={onStart}
    onDrag={onDrag}
    onStop={onStop}
  >
    <div ref={panelRef} style={style} data-color-scan-exclude="true">
      <div aria-hidden="true" data-stratum-id={panelId} style={hitZoneStyle} />
      <div className={handleClassName} style={dragHandleStyle} />
      {children}
    </div>
  </Draggable>
);

const GameOverlay = () => {
  const rectsRef = useRef([]);
  const isDraggingRef = useRef(false);
  const isFocusedRef = useRef(false);
  const isHotRef = useRef(false);
  const isTransientControlRef = useRef(false);
  const suppressBlurRef = useRef(false);
  const dragNeedsFocusRestoreRef = useRef(false);
  const transientNeedsFocusRestoreRef = useRef(false);
  const pointerInsideOverlayRef = useRef(false);
  const blurIntentRef = useRef({ type: 'none', at: 0 });
  const ignoreStateRef = useRef(true);
  const inputModeRef = useRef(false);
  const interactionGraceUntilRef = useRef(0);
  const debugLogRef = useRef({
    nativeAt: 0,
    nativeKey: '',
    domAt: 0,
    domKey: '',
    zonesAt: 0,
    zonesKey: '',
  });
  const lastCursorClientPointRef = useRef(null);
  const scanRunIdRef = useRef(0);
  const trackRunIdRef = useRef(0);
  const activeTracksRef = useRef([]);
  const analysisWorkerRef = useRef(null);
  const analysisWorkerJobIdRef = useRef(0);
  const analysisWorkerPendingRef = useRef(new Map());

  const rootRef = useRef(null);
  const containerRef = useRef(null);
  const infoPanelRef = useRef(null);
  const colorPanelRef = useRef(null);

  const [isHot, setIsHot] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [infoPanelPos, setInfoPanelPos] = useState({ x: 0, y: 0 });
  const [colorPanelPos, setColorPanelPos] = useState({ x: 0, y: 0 });
  const [dragResetKey, setDragResetKey] = useState(0);
  const [debugState, setDebugState] = useState(initialDebugState);
  const [dxgiReady, setDxgiReady] = useState(false);
  const [displays, setDisplays] = useState([]);
  const [targetColorInput, setTargetColorInput] = useState(DEFAULT_TARGET_COLOR);
  const [matchTolerance, setMatchTolerance] = useState(DEFAULT_MATCH_TOLERANCE);
  const [cursorSample, setCursorSample] = useState(null);
  const [markers, setMarkers] = useState([]);
  const [scanSummary, setScanSummary] = useState(null);
  const [scanError, setScanError] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [activeTracks, setActiveTracks] = useState([]);
  const [trackingStatus, setTrackingStatus] = useState(null);
  const [trackingError, setTrackingError] = useState('');
  const [isTracking, setIsTracking] = useState(false);

  const infoPanelPosRef = useRef(infoPanelPos);
  const colorPanelPosRef = useRef(colorPanelPos);

  const parsedTargetColor = useMemo(() => parseHexColor(targetColorInput), [targetColorInput]);
  const parsedTargetLab = useMemo(
    () => (parsedTargetColor ? rgbToLab(parsedTargetColor) : null),
    [parsedTargetColor],
  );
  const colorPickerValue = (parsedTargetColor?.hex || DEFAULT_TARGET_COLOR).toLowerCase();
  const supportsEyeDropper = typeof window !== 'undefined' && typeof window.EyeDropper === 'function';
  const targetVsCursorMetrics = useMemo(() => {
    if (!cursorSample || !parsedTargetColor || !parsedTargetLab) {
      return null;
    }

    return describeColorDifference(cursorSample, parsedTargetColor, parsedTargetLab);
  }, [cursorSample, parsedTargetColor, parsedTargetLab]);

  const setInfoPanelPosSafe = (pos) => {
    infoPanelPosRef.current = pos;
    setInfoPanelPos(pos);
  };

  const setColorPanelPosSafe = (pos) => {
    colorPanelPosRef.current = pos;
    setColorPanelPos(pos);
  };

  const setActiveTracksSafe = (nextTracks) => {
    const normalizedTracks = Array.isArray(nextTracks) ? nextTracks : [];
    activeTracksRef.current = normalizedTracks;
    setActiveTracks(normalizedTracks);
  };

  const buildTrackFromMarker = (marker, index = 0) => {
    const trackId = marker?.trackId || marker?.id || `track-${index + 1}`;
    return {
      ...marker,
      id: trackId,
      trackId,
      label: marker?.label || `Marker ${index + 1}`,
      velocityX: Number(marker?.velocityX || 0),
      velocityY: Number(marker?.velocityY || 0),
      missCount: Number(marker?.missCount || 0),
      framesTracked: Number(marker?.framesTracked || 0),
      confidence: Number(marker?.confidence || 1),
      mode: marker?.mode || 'roi',
      startedAt: marker?.startedAt || Date.now(),
      updatedAt: Date.now(),
    };
  };

  const summarizeTrackingState = (tracks, snapshot = {}) => {
    const normalizedTracks = Array.isArray(tracks) ? tracks : [];
    const activeCount = normalizedTracks.length;
    const fullRescanCount = normalizedTracks.filter((track) => track.mode === 'full-rescan').length;
    const totalMisses = normalizedTracks.reduce((sum, track) => sum + Number(track.missCount || 0), 0);
    const totalFramesTracked = normalizedTracks.reduce((sum, track) => sum + Number(track.framesTracked || 0), 0);
    const averageConfidence = activeCount > 0
      ? normalizedTracks.reduce((sum, track) => sum + Number(track.confidence || 0), 0) / activeCount
      : 0;

    return {
      activeCount,
      roiCount: Math.max(0, activeCount - fullRescanCount),
      fullRescanCount,
      totalMisses,
      totalFramesTracked,
      averageConfidence,
      captureSize: snapshot.captureSize || '-',
      screenOrigin: snapshot.screenOrigin || '-',
      elapsedMs: snapshot.elapsedMs || 0,
      scanStep: snapshot.scanStep || 1,
      truncatedReason: snapshot.truncatedReason || '',
    };
  };

  useEffect(() => {
    if (typeof Worker !== 'function') {
      return undefined;
    }

    const worker = new Worker(new URL('./colorScan.worker.js', import.meta.url), { type: 'module' });
    analysisWorkerRef.current = worker;

    const handleMessage = (event) => {
      const { id, result, error } = event.data || {};
      const pending = analysisWorkerPendingRef.current.get(id);
      if (!pending) {
        return;
      }

      analysisWorkerPendingRef.current.delete(id);
      if (error) {
        pending.reject(new Error(error));
        return;
      }
      pending.resolve(result);
    };

    const handleError = (event) => {
      const reason = event?.message || 'Color scan worker failed';
      for (const pending of analysisWorkerPendingRef.current.values()) {
        pending.reject(new Error(reason));
      }
      analysisWorkerPendingRef.current.clear();
    };

    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);

    return () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
      worker.terminate();
      analysisWorkerRef.current = null;
      for (const pending of analysisWorkerPendingRef.current.values()) {
        pending.reject(new Error('Color scan worker terminated'));
      }
      analysisWorkerPendingRef.current.clear();
    };
  }, []);

  const applyTargetColor = (nextColor) => {
    const normalizedColor = typeof nextColor === 'string'
      ? parseHexColor(nextColor)
      : parseHexColor(toHex(nextColor));
    if (!normalizedColor) {
      return;
    }

    setTargetColorInput(normalizedColor.hex);
  };

  const runColorAnalysis = async (payload) => {
    const worker = analysisWorkerRef.current;
    if (!worker) {
      return analyzeColorCapture(payload);
    }

    const sourceBytes = payload.bytes;
    const transferableBytes = (
      sourceBytes.byteOffset === 0 &&
      sourceBytes.byteLength === sourceBytes.buffer.byteLength
    )
      ? sourceBytes
      : Uint8Array.from(sourceBytes);

    const id = ++analysisWorkerJobIdRef.current;
    const workerPayload = {
      capture: payload.capture,
      clientRegion: payload.clientRegion,
      screenRegion: payload.screenRegion,
      excludeRects: payload.excludeRects,
      targetColor: payload.targetColor,
      targetLab: payload.targetLab,
      tolerance: payload.tolerance,
      markerLimit: payload.markerLimit,
      maxAnalysisPixels: payload.maxAnalysisPixels,
      buffer: transferableBytes.buffer,
    };

    return new Promise((resolve, reject) => {
      analysisWorkerPendingRef.current.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, payload: workerPayload }, [transferableBytes.buffer]);
      } catch (error) {
        analysisWorkerPendingRef.current.delete(id);
        reject(error);
      }
    });
  };

  const updateTargetColorChannel = (channel, value) => {
    const baseColor = parsedTargetColor || parseHexColor(DEFAULT_TARGET_COLOR);
    if (!baseColor) {
      return;
    }

    applyTargetColor({
      ...baseColor,
      [channel]: clampByte(value, baseColor[channel]),
    });
  };

  const syncDebugFlags = () => {
    setDebugState((prev) => ({
      ...prev,
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
      dragging: isDraggingRef.current,
      focused: isFocusedRef.current,
      transient: isTransientControlRef.current,
      hot: isHotRef.current,
    }));
  };

  const setFocusedState = (nextFocused) => {
    if (isFocusedRef.current === nextFocused) {
      return;
    }

    isFocusedRef.current = nextFocused;
    setIsFocused(nextFocused);
    syncDebugFlags();
  };

  const armInteractionGrace = () => {
    interactionGraceUntilRef.current = Date.now() + INTERACTION_GRACE_MS;
  };

  const setBlurIntent = (type) => {
    blurIntentRef.current = {
      type,
      at: Date.now(),
    };
  };

  const clearBlurIntent = () => {
    blurIntentRef.current = {
      type: 'none',
      at: 0,
    };
  };

  const getBlurIntent = () => {
    const { type, at } = blurIntentRef.current;
    if (!type || type === 'none') {
      return 'none';
    }

    if (Date.now() - at > BLUR_INTENT_TTL_MS) {
      return 'none';
    }

    return type;
  };

  const getActiveManagedInput = () => {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof Element)) {
      return null;
    }
    const managedInput = getManagedInputElement(activeElement);
    if (!managedInput || !rootRef.current?.contains(managedInput)) {
      return null;
    }
    return managedInput;
  };

  const classifyOverlayPointerTarget = (target) => {
    if (!(target instanceof Element)) {
      return 'none';
    }

    if (getManagedInputElement(target)) {
      return 'input';
    }

    if (target.closest('[data-overlay-control="transient"]')) {
      return 'transient';
    }

    if (target.closest('.drag-handle-info') || target.closest('.drag-handle-color')) {
      return 'drag';
    }

    if (rootRef.current?.contains(target)) {
      return 'overlay';
    }

    return 'none';
  };

  const emitDebugLog = (channel, payload) => {
    if (!window.overlayAPI?.debugLog) {
      return;
    }

    const key = JSON.stringify(payload);
    const keyField = `${channel}Key`;
    const atField = `${channel}At`;
    const now = Date.now();
    const previousAt = debugLogRef.current[atField];

    if (now - previousAt < DEBUG_LOG_THROTTLE_MS) {
      return;
    }

    debugLogRef.current[keyField] = key;
    debugLogRef.current[atField] = now;
    window.overlayAPI.debugLog({ channel, ...payload });
  };

  const setHotState = (nextHot) => {
    if (isHotRef.current === nextHot) {
      return;
    }

    isHotRef.current = nextHot;
    setIsHot(nextHot);
    syncDebugFlags();
  };

  const setOverlayIgnore = async (nextIgnore, reason) => {
    const normalizedIgnore = !!nextIgnore;
    if (!window.overlayAPI) {
      ignoreStateRef.current = normalizedIgnore;
      syncDebugFlags();
      return false;
    }

    if (ignoreStateRef.current === normalizedIgnore) {
      return true;
    }

    ignoreStateRef.current = normalizedIgnore;
    if (!normalizedIgnore) {
      armInteractionGrace();
    }

    syncDebugFlags();
    emitDebugLog('dom', {
      reason,
      type: 'ignore-state',
      ignore: normalizedIgnore,
      inputMode: inputModeRef.current,
    });
    return window.overlayAPI.setIgnore(normalizedIgnore);
  };

  const setOverlayInputMode = async (enabled, reason) => {
    const normalizedEnabled = !!enabled;
    if (!window.overlayAPI) {
      inputModeRef.current = normalizedEnabled;
      syncDebugFlags();
      return false;
    }

    if (inputModeRef.current === normalizedEnabled) {
      return true;
    }

    inputModeRef.current = normalizedEnabled;
    if (normalizedEnabled) {
      armInteractionGrace();
    }

    syncDebugFlags();
    emitDebugLog('dom', {
      reason,
      type: 'input-mode',
      ignore: ignoreStateRef.current,
      inputMode: normalizedEnabled,
    });
    return window.overlayAPI.setInputMode(normalizedEnabled);
  };

  const refreshRects = () => {
    const dpr = window.devicePixelRatio || 1;
    const nodes = Array.from(document.querySelectorAll('[data-stratum-id]'));
    const nextRects = nodes.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        id: element.getAttribute('data-stratum-id') || 'unknown',
        cssX: rect.left,
        cssY: rect.top,
        cssW: rect.width,
        cssH: rect.height,
        nativeX: rect.left * dpr,
        nativeY: rect.top * dpr,
        nativeW: rect.width * dpr,
        nativeH: rect.height * dpr,
      };
    });

    rectsRef.current = nextRects;

    const zonesSummary = nextRects.length > 0
      ? nextRects.map((zone) => (
        `${zone.id}:${Math.round(zone.nativeX)},${Math.round(zone.nativeY)},${Math.round(zone.nativeW)}x${Math.round(zone.nativeH)}`
      )).join(' | ')
      : '-';

    setDebugState((prev) => ({
      ...prev,
      dpr,
      zones: zonesSummary,
    }));

    emitDebugLog('zones', {
      dpr: Number(dpr.toFixed(2)),
      zones: nextRects.map((zone) => ({
        id: zone.id,
        css: [
          Math.round(zone.cssX),
          Math.round(zone.cssY),
          Math.round(zone.cssW),
          Math.round(zone.cssH),
        ],
        native: [
          Math.round(zone.nativeX),
          Math.round(zone.nativeY),
          Math.round(zone.nativeW),
          Math.round(zone.nativeH),
        ],
      })),
    });
  };

  const clampPanel = (panelElementRef, positionRef, setPositionSafe) => {
    if (!containerRef.current || !panelElementRef.current) {
      return;
    }

    const containerRect = containerRef.current.getBoundingClientRect();
    const panelRect = panelElementRef.current.getBoundingClientRect();
    let { x, y } = positionRef.current;

    if (panelRect.left < containerRect.left) x += containerRect.left - panelRect.left;
    if (panelRect.top < containerRect.top) y += containerRect.top - panelRect.top;
    if (panelRect.right > containerRect.right) x -= panelRect.right - containerRect.right;
    if (panelRect.bottom > containerRect.bottom) y -= panelRect.bottom - containerRect.bottom;

    if (x !== positionRef.current.x || y !== positionRef.current.y) {
      setPositionSafe({ x, y });
    }
  };

  const clampAll = () => {
    clampPanel(infoPanelRef, infoPanelPosRef, setInfoPanelPosSafe);
    clampPanel(colorPanelRef, colorPanelPosRef, setColorPanelPosSafe);
  };

  const hitTest = (x, y, mode) => rectsRef.current.find((zone) => {
    if (mode === 'native') {
      return (
        x >= zone.nativeX &&
        x <= zone.nativeX + zone.nativeW &&
        y >= zone.nativeY &&
        y <= zone.nativeY + zone.nativeH
      );
    }

    return (
      x >= zone.cssX &&
      x <= zone.cssX + zone.cssW &&
      y >= zone.cssY &&
      y <= zone.cssY + zone.cssH
    );
  }) || null;

  const resolveNativeHit = (x, y) => {
    const nativeHit = hitTest(x, y, 'native');
    if (nativeHit) {
      return { ...nativeHit, mode: 'native' };
    }

    const dpr = window.devicePixelRatio || 1;
    const cssHit = hitTest(dpr > 0 ? x / dpr : x, dpr > 0 ? y / dpr : y, 'css');
    if (cssHit) {
      return { ...cssHit, mode: 'css-fallback' };
    }

    return null;
  };

  const resolveDomHit = (clientX, clientY) => {
    const domHit = hitTest(clientX, clientY, 'css');
    return domHit ? { ...domHit, mode: 'dom-css' } : null;
  };

  const updateNativeDebug = (event, hit) => {
    const dpr = window.devicePixelRatio || 1;
    setDebugState((prev) => ({
      ...prev,
      nativeEventType: event.eventType,
      nativeX: event.x,
      nativeY: event.y,
      nativeHitId: hit?.id || '-',
      nativeHitMode: hit?.mode || '-',
      dpr,
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
      dragging: isDraggingRef.current,
      focused: isFocusedRef.current,
      transient: isTransientControlRef.current,
      hot: isHotRef.current,
    }));

    emitDebugLog('native', {
      eventType: event.eventType,
      x: event.x,
      y: event.y,
      hitId: hit?.id || '',
      hitMode: hit?.mode || '',
      dpr: Number(dpr.toFixed(2)),
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
    });
  };

  const updateDomDebug = (clientX, clientY, hit, eventType = 'pointer-move') => {
    const rootRect = rootRef.current?.getBoundingClientRect();
    const relativeX = rootRect ? Math.round(clientX - rootRect.left) : Math.round(clientX);
    const relativeY = rootRect ? Math.round(clientY - rootRect.top) : Math.round(clientY);

    setDebugState((prev) => ({
      ...prev,
      domX: relativeX,
      domY: relativeY,
      domHitId: hit?.id || '-',
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
      dragging: isDraggingRef.current,
      focused: isFocusedRef.current,
      transient: isTransientControlRef.current,
      hot: isHotRef.current,
    }));

    emitDebugLog('dom', {
      eventType,
      x: relativeX,
      y: relativeY,
      hitId: hit?.id || '',
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
    });
  };

  const recordClientCursorPoint = (clientX, clientY) => {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      return;
    }

    lastCursorClientPointRef.current = {
      x: Math.max(0, Math.round(clientX)),
      y: Math.max(0, Math.round(clientY)),
    };
  };

  const beginTransientControlInteraction = async () => {
    isTransientControlRef.current = true;
    pointerInsideOverlayRef.current = true;
    transientNeedsFocusRestoreRef.current = inputModeRef.current || isFocusedRef.current;

    const activeManagedInput = getActiveManagedInput();
    if (activeManagedInput) {
      activeManagedInput.blur();
    }

    armInteractionGrace();
    syncDebugFlags();
    await setOverlayIgnore(false, 'transient-begin');
  };

  const endTransientControlInteraction = async (forceIgnore = false) => {
    if (!isTransientControlRef.current) {
      return;
    }

    const shouldRestoreFocus = transientNeedsFocusRestoreRef.current;
    transientNeedsFocusRestoreRef.current = false;
    isTransientControlRef.current = false;
    syncDebugFlags();

    if (window.overlayAPI) {
      await setOverlayInputMode(false, 'transient-end');
      await setOverlayIgnore(forceIgnore ? true : !pointerInsideOverlayRef.current, 'transient-end');
      if (shouldRestoreFocus) {
        void window.overlayAPI.focusLastTarget();
      }
    }
  };

  const releaseOverlayForBackgroundWork = async () => {
    await endTransientControlInteraction(true);
    await waitForPaint();
  };

  const handleDragStart = async () => {
    isDraggingRef.current = true;
    pointerInsideOverlayRef.current = true;
    armInteractionGrace();
    dragNeedsFocusRestoreRef.current = !!getActiveManagedInput();
    syncDebugFlags();

    if (window.overlayAPI) {
      const activeManagedInput = getActiveManagedInput();
      if (activeManagedInput) {
        suppressBlurRef.current = true;
        activeManagedInput.blur();
        setFocusedState(false);
        await setOverlayInputMode(false, 'drag-start-blur');
      }
      await setOverlayIgnore(false, 'drag-start');
    }
  };

  const handleDragStop = async () => {
    refreshRects();
    clampAll();
    isDraggingRef.current = false;
    setDragResetKey((key) => key + 1);
    syncDebugFlags();

    if (window.overlayAPI) {
      await setOverlayIgnore(true, 'drag-stop');
      if (dragNeedsFocusRestoreRef.current) {
        dragNeedsFocusRestoreRef.current = false;
        void window.overlayAPI.focusLastTarget();
      }
    }
  };

  const sampleColorAtCursor = async () => {
    if (!window.overlayAPI?.screenColor?.sampleClientPoint) {
      setScanError('screenColor.sampleClientPoint bridge is unavailable.');
      return;
    }

    const clientPoint = lastCursorClientPointRef.current;
    if (!clientPoint) {
      setScanError('커서 좌표가 아직 수집되지 않았습니다.');
      return;
    }

    try {
      setScanError('');
      const sampled = await window.overlayAPI.screenColor.sampleClientPoint(clientPoint);
      const sampledColor = {
        ...sampled.color,
        hex: sampled.color?.hex || toHex(sampled.color),
        clientPoint,
        screenPoint: sampled.screenPoint,
      };
      setCursorSample(sampledColor);
      applyTargetColor(sampledColor);
    } catch (error) {
      setScanError(error?.message || String(error));
    }
  };

  const pickColorWithEyeDropper = async () => {
    const EyeDropperConstructor = typeof window !== 'undefined' ? window.EyeDropper : undefined;
    if (typeof EyeDropperConstructor !== 'function') {
      setScanError('현재 환경에서는 EyeDropper API를 사용할 수 없습니다. `Pick Cursor`를 사용해 주세요.');
      return;
    }

    try {
      setScanError('');
      const eyeDropper = new EyeDropperConstructor();
      const result = await eyeDropper.open();
      if (result?.sRGBHex) {
        applyTargetColor(result.sRGBHex);
      }
    } catch (error) {
      if (error?.name === 'AbortError') {
        return;
      }
      setScanError(error?.message || String(error));
    }
  };

  const getColorScanExcludeRects = (clientRegion, captureWidth, captureHeight) => {
    const scaleX = clientRegion.width > 0 ? captureWidth / clientRegion.width : 1;
    const scaleY = clientRegion.height > 0 ? captureHeight / clientRegion.height : 1;

    return Array.from(document.querySelectorAll(COLOR_SCAN_EXCLUDE_SELECTOR))
      .map((node) => {
        const rect = node.getBoundingClientRect();
        const left = Math.max(0, Math.floor((rect.left - clientRegion.x) * scaleX));
        const top = Math.max(0, Math.floor((rect.top - clientRegion.y) * scaleY));
        const right = Math.min(captureWidth, Math.ceil((rect.right - clientRegion.x) * scaleX));
        const bottom = Math.min(captureHeight, Math.ceil((rect.bottom - clientRegion.y) * scaleY));

        if (right <= left || bottom <= top) {
          return null;
        }

        return { left, top, right, bottom };
      })
      .filter(Boolean);
  };

  const captureDetectedBlobs = async (clientRegion, { markerLimit = MAX_MARKERS } = {}) => {
    const startedAt = performance.now();
    const tiles = createCaptureTiles(clientRegion);
    const mergedBlobs = [];
    let totalMatches = 0;
    let nearestMatch = null;
    let maxScanStep = 1;
    const truncatedReasons = new Set();
    let firstScreenRegion = null;

    for (const tileRegion of tiles) {
      const result = await window.overlayAPI.screenColor.captureClientRegionRaw(tileRegion);
      const capture = result?.capture;
      const bytes = asByteArray(capture?.data);

      if (!capture || !bytes) {
        throw new Error('DXGI raw capture returned an unsupported payload.');
      }

      if (!firstScreenRegion) {
        firstScreenRegion = result.screenRegion;
      }

      const analysis = await runColorAnalysis({
        bytes,
        capture,
        clientRegion: tileRegion,
        screenRegion: result.screenRegion,
        excludeRects: getColorScanExcludeRects(tileRegion, capture.width, capture.height),
        targetColor: parsedTargetColor,
        targetLab: parsedTargetLab,
        tolerance: clampNumber(matchTolerance, 0, 255, DEFAULT_MATCH_TOLERANCE),
        markerLimit,
      });

      totalMatches += analysis.totalMatches;
      maxScanStep = Math.max(maxScanStep, analysis.scanStep);
      mergedBlobs.push(...analysis.blobs);

      if (
        analysis.nearestMatch &&
        (!nearestMatch || analysis.nearestMatch.rgbDistance < nearestMatch.rgbDistance)
      ) {
        nearestMatch = analysis.nearestMatch;
      }

      if (analysis.truncatedReason) {
        truncatedReasons.add(analysis.truncatedReason);
      }

      if (tiles.length > 1) {
        await yieldToMainThread();
      }
    }

    mergedBlobs.sort(compareBlobsByPriority);
    const markers = createMarkersFromBlobs(mergedBlobs, markerLimit);
    const captureLabel = tiles.length > 1
      ? `${clientRegion.width} x ${clientRegion.height} (${tiles.length} tiles)`
      : `${clientRegion.width} x ${clientRegion.height}`;

    return {
      totalMatches,
      nearestMatch,
      blobs: mergedBlobs,
      markers,
      scanStep: maxScanStep,
      truncatedReason: Array.from(truncatedReasons).join(','),
      captureSize: captureLabel,
      screenOrigin: firstScreenRegion ? `${firstScreenRegion.x}, ${firstScreenRegion.y}` : '-',
      elapsedMs: Math.round(performance.now() - startedAt),
      clientRegion,
      screenRegion: firstScreenRegion,
      tileCount: tiles.length,
    };
  };

  const stopTracking = (clearMessage = false) => {
    trackRunIdRef.current += 1;
    setActiveTracksSafe([]);
    setIsTracking(false);
    setTrackingStatus(null);
    if (clearMessage) {
      setTrackingError('');
    }
  };

  const startTrackingMarkers = (nextMarkers) => {
    const nextTracks = Array.isArray(nextMarkers)
      ? nextMarkers.filter(Boolean).slice(0, MAX_MARKERS).map((marker, index) => buildTrackFromMarker(marker, index))
      : [];

    if (nextTracks.length === 0) {
      setActiveTracksSafe([]);
      setTrackingStatus(null);
      setIsTracking(false);
      return;
    }

    setTrackingError('');
    setTrackingStatus(summarizeTrackingState(nextTracks));
    setActiveTracksSafe(nextTracks);
    setIsTracking(true);
  };

  const runColorScan = async () => {
    if (!parsedTargetColor) {
      setScanError('유효한 HEX 색상을 입력해 주세요.');
      return;
    }

    if (!window.overlayAPI?.screenColor?.captureClientRegionRaw) {
      setScanError('screenColor.captureClientRegionRaw bridge is unavailable.');
      return;
    }

    const runId = ++scanRunIdRef.current;
    stopTracking(true);
    setIsScanning(true);
    setScanError('');
    setScanSummary(null);
    setMarkers([]);
    await waitForPaint();

    try {
      const clientRegion = {
        x: 0,
        y: 0,
        width: Math.max(1, Math.round(window.innerWidth)),
        height: Math.max(1, Math.round(window.innerHeight)),
      };
      const analysis = await captureDetectedBlobs(clientRegion);
      if (runId !== scanRunIdRef.current) {
        return;
      }

      setMarkers(analysis.markers);
      setScanSummary({
        elapsedMs: analysis.elapsedMs,
        totalMatches: analysis.totalMatches,
        displayedMarkers: analysis.markers.length,
        captureSize: analysis.captureSize,
        screenOrigin: analysis.screenOrigin,
        nearestMatch: analysis.nearestMatch,
        blobCount: analysis.blobs.length,
        scanStep: analysis.scanStep,
        truncatedReason: analysis.truncatedReason,
      });
      startTrackingMarkers(analysis.markers);
    } catch (error) {
      if (runId === scanRunIdRef.current) {
        setScanError(error?.message || String(error));
      }
    } finally {
      if (runId === scanRunIdRef.current) {
        setIsScanning(false);
      }
    }
  };

  const clearMarkers = () => {
    scanRunIdRef.current += 1;
    stopTracking(true);
    setMarkers([]);
    setScanSummary(null);
    setScanError('');
    setIsScanning(false);
  };

  useEffect(() => {
    if (activeTracks.length === 0 || !dxgiReady || !parsedTargetColor || !parsedTargetLab) {
      return undefined;
    }

    if (!window.overlayAPI?.screenColor?.captureClientRegionRaw) {
      return undefined;
    }

    const runId = ++trackRunIdRef.current;
    let timeoutId = null;
    let cancelled = false;

    setIsTracking(true);
    setTrackingError('');

    const scheduleNextTick = () => {
      if (cancelled || trackRunIdRef.current !== runId || activeTracksRef.current.length === 0) {
        return;
      }
      timeoutId = window.setTimeout(runTrackingTick, TRACK_INTERVAL_MS);
    };

    const runTrackingTick = async () => {
      const currentTracks = activeTracksRef.current;
      if (currentTracks.length === 0 || cancelled || trackRunIdRef.current !== runId) {
        return;
      }

      const viewport = createViewportRegion(window.innerWidth, window.innerHeight);
      const nextTracks = [];
      let lastSnapshot = null;

      for (const currentTrack of currentTracks) {
        const useFullFrame = currentTrack.missCount >= TRACK_FULL_RESCAN_AFTER_MISSES;
        const clientRegion = createTrackingRegion(currentTrack, viewport, useFullFrame);

        try {
          const analysis = await captureDetectedBlobs(clientRegion, { markerLimit: MAX_MARKERS });
          if (cancelled || trackRunIdRef.current !== runId) {
            return;
          }

          lastSnapshot = {
            captureSize: analysis.captureSize,
            screenOrigin: analysis.screenOrigin,
            elapsedMs: analysis.elapsedMs,
            scanStep: analysis.scanStep,
            truncatedReason: analysis.truncatedReason,
          };

          const matchedBlob = pickBestTrackCandidate(analysis.blobs, currentTrack);
          if (!matchedBlob) {
            const missCount = currentTrack.missCount + 1;
            if (missCount <= TRACK_MAX_MISSES) {
              nextTracks.push({
                ...currentTrack,
                id: currentTrack.trackId,
                missCount,
                mode: useFullFrame ? 'full-rescan' : 'roi',
                updatedAt: Date.now(),
                confidence: Math.max(0.1, currentTrack.confidence - 0.12),
              });
            }
          } else {
            nextTracks.push({
              ...matchedBlob,
              id: currentTrack.trackId,
              trackId: currentTrack.trackId,
              label: currentTrack.label,
              velocityX: matchedBlob.x - currentTrack.x,
              velocityY: matchedBlob.y - currentTrack.y,
              missCount: 0,
              framesTracked: currentTrack.framesTracked + 1,
              confidence: Math.max(0.2, 1 - Math.min(0.7, matchedBlob.meanDeltaE / 18)),
              mode: useFullFrame ? 'full-rescan' : 'roi',
              startedAt: currentTrack.startedAt,
              updatedAt: Date.now(),
            });
          }
        } catch (error) {
          if (cancelled || trackRunIdRef.current !== runId) {
            return;
          }
          setTrackingError(error?.message || String(error));
          setTrackingStatus(null);
          setActiveTracksSafe([]);
          setIsTracking(false);
          return;
        }

        if (currentTracks.length > 1) {
          await yieldToMainThread();
        }
      }

      if (cancelled || trackRunIdRef.current !== runId) {
        return;
      }

      if (nextTracks.length === 0) {
        setTrackingError('모든 추적 대상을 잃었습니다. 다시 스캔해 주세요.');
        setTrackingStatus(null);
        setActiveTracksSafe([]);
        setIsTracking(false);
        return;
      }

      setActiveTracksSafe(nextTracks);
      setTrackingStatus(summarizeTrackingState(nextTracks, lastSnapshot || {}));
      scheduleNextTick();
    };

    scheduleNextTick();

    return () => {
      cancelled = true;
      if (timeoutId) {
        window.clearTimeout(timeoutId);
      }
      if (trackRunIdRef.current === runId) {
        setIsTracking(false);
      }
    };
  }, [activeTracks.length, dxgiReady, parsedTargetColor, parsedTargetLab, matchTolerance]);

  useEffect(() => {
    let frameId = 0;
    const scheduleLayoutRefresh = () => {
      if (frameId) {
        return;
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = 0;
        refreshRects();
        clampAll();
      });
    };

    const handleResize = () => {
      refreshRects();
      clampAll();
    };
    const handleScroll = () => {
      refreshRects();
    };

    refreshRects();
    clampAll();

    const resizeObserver = new ResizeObserver(scheduleLayoutRefresh);
    resizeObserver.observe(document.documentElement);
    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }
    if (infoPanelRef.current) {
      resizeObserver.observe(infoPanelRef.current);
    }
    if (colorPanelRef.current) {
      resizeObserver.observe(colorPanelRef.current);
    }

    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll);

    return () => {
      if (frameId) {
        window.cancelAnimationFrame(frameId);
      }
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const bootstrapDxgi = async () => {
      if (!window.overlayAPI?.screenColor?.isReady) {
        return;
      }

      try {
        const ready = await window.overlayAPI.screenColor.isReady();
        if (cancelled) {
          return;
        }

        setDxgiReady(!!ready);

        if (ready && window.overlayAPI.screenColor.listDisplays) {
          const nextDisplays = await window.overlayAPI.screenColor.listDisplays();
          if (!cancelled) {
            setDisplays(Array.isArray(nextDisplays) ? nextDisplays : []);
          }
        }
      } catch (error) {
        if (!cancelled) {
          setScanError(error?.message || String(error));
        }
      }
    };

    bootstrapDxgi();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!window.overlayAPI) return undefined;

    const unsubscribe = window.overlayAPI.onEvent(async (event) => {
      if (!event || typeof event !== 'object') {
        return;
      }

      if (event.eventType === 'focus' || event.eventType === 'move') {
        window.requestAnimationFrame(() => {
          refreshRects();
          clampAll();
        });
      }

      if (event.eventType === 'cursor') {
        const hit = resolveNativeHit(event.x, event.y);
        updateNativeDebug(event, hit);

        const dpr = window.devicePixelRatio || 1;
        recordClientCursorPoint(event.x / dpr, event.y / dpr);

        if (isDraggingRef.current || isFocusedRef.current || isTransientControlRef.current) {
          return;
        }

        if (hit) {
          setHotState(true);
          armInteractionGrace();
          await setOverlayIgnore(false, `native-hit:${hit.id}`);
        } else {
          setHotState(false);
          await setOverlayIgnore(true, 'native-miss');
        }
        return;
      }

      if (event.eventType === 'cursor-leave') {
        updateNativeDebug(event, null);

        if (isDraggingRef.current || isFocusedRef.current || isTransientControlRef.current) {
          return;
        }

        pointerInsideOverlayRef.current = false;
        setHotState(false);
        await setOverlayIgnore(true, 'native-leave');
        return;
      }

      if (event.eventType === 'blur') {
        updateNativeDebug(event, null);

        const withinGrace = Date.now() < interactionGraceUntilRef.current;
        if (
          isDraggingRef.current ||
          isFocusedRef.current ||
          isTransientControlRef.current ||
          pointerInsideOverlayRef.current ||
          withinGrace
        ) {
          return;
        }

        setHotState(false);
        isDraggingRef.current = false;
        setDragResetKey((key) => key + 1);
        syncDebugFlags();
        await setOverlayInputMode(false, 'native-blur');
        await setOverlayIgnore(true, 'native-blur');
      }
    });

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, []);

  const infoPanelStyle = useMemo(() => (
    {
      ...createPanelStyle({
        hot: isHot,
        focused: isFocused,
        width: 320,
      }),
      top: 36,
      left: 36,
    }
  ), [isFocused, isHot]);

  const colorPanelStyle = useMemo(() => (
    {
      ...createPanelStyle({
        hot: isHot,
        focused: false,
        width: 360,
        accent: true,
      }),
      top: 260,
      left: 72,
      maxHeight: 'min(78vh, 860px)',
      overflowY: 'auto',
      overflowX: 'hidden',
      overscrollBehavior: 'contain',
    }
  ), [isHot]);

  const handleOverlayMouseDown = (event) => {
    pointerInsideOverlayRef.current = true;
    armInteractionGrace();

    const activeManagedInput = getActiveManagedInput();
    if (!activeManagedInput) {
      return;
    }

    if (event.target instanceof Element) {
      if (event.target.closest(MANAGED_INPUT_SELECTOR)) {
        return;
      }
      if (event.target.closest('[data-overlay-control="transient"]')) {
        return;
      }
      if (event.target.closest('.drag-handle-info') || event.target.closest('.drag-handle-color')) {
        return;
      }
    }

    activeManagedInput.blur();
  };

  const handleOverlayPointerMove = (event) => {
    pointerInsideOverlayRef.current = true;
    recordClientCursorPoint(event.clientX, event.clientY);
    const hit = resolveDomHit(event.clientX, event.clientY);
    updateDomDebug(event.clientX, event.clientY, hit);

    if (isDraggingRef.current || isFocusedRef.current || isTransientControlRef.current) {
      return;
    }

    if (hit) {
      setHotState(true);
      if (ignoreStateRef.current) {
        void setOverlayIgnore(false, `dom-hit:${hit.id}`);
      }
      return;
    }

    setHotState(false);
    if (!ignoreStateRef.current && !inputModeRef.current) {
      void setOverlayIgnore(true, 'dom-miss');
    }
  };

  const handleOverlayPointerLeave = () => {
    pointerInsideOverlayRef.current = false;
    setDebugState((prev) => ({
      ...prev,
      domX: '-',
      domY: '-',
      domHitId: '-',
    }));
    emitDebugLog('dom', {
      eventType: 'pointer-leave',
      hitId: '',
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
    });

    if (isDraggingRef.current || isFocusedRef.current || isTransientControlRef.current || inputModeRef.current) {
      return;
    }

    setHotState(false);
    void setOverlayIgnore(true, 'dom-leave');
  };

  const handleManagedInputFocusCapture = (event) => {
    if (!getManagedInputElement(event.target)) {
      return;
    }

    clearBlurIntent();
    pointerInsideOverlayRef.current = true;
    setFocusedState(true);
    void setOverlayInputMode(true, 'managed-input-focus');
    void setOverlayIgnore(false, 'managed-input-focus');
  };

  const handleManagedInputBlurCapture = (event) => {
    if (!getManagedInputElement(event.target)) {
      return;
    }

    window.requestAnimationFrame(async () => {
      if (suppressBlurRef.current) {
        suppressBlurRef.current = false;
        clearBlurIntent();
        return;
      }

      if (getActiveManagedInput()) {
        setFocusedState(true);
        return;
      }

      const blurIntent = getBlurIntent();
      clearBlurIntent();
      setFocusedState(false);

      if (blurIntent === 'transient' || isTransientControlRef.current) {
        return;
      }

      if (blurIntent === 'drag' || blurIntent === 'overlay' || blurIntent === 'input') {
        pointerInsideOverlayRef.current = true;
        await setOverlayInputMode(false, `managed-input-blur:${blurIntent}`);
        await setOverlayIgnore(false, `managed-input-blur:${blurIntent}`);
        return;
      }

      pointerInsideOverlayRef.current = false;
      await setOverlayInputMode(false, 'managed-input-blur');
      await setOverlayIgnore(true, 'managed-input-blur');
      if (window.overlayAPI?.focusLastTarget) {
        await window.overlayAPI.focusLastTarget();
      }
    });
  };

  const hasActiveTracks = activeTracks.length > 0;
  const displayedMarkers = hasActiveTracks ? activeTracks : markers;
  const trackedMarkerIds = new Set(activeTracks.map((track) => track.trackId));

  return (
    <div
      ref={rootRef}
      className="overlay-component"
      style={{ position: 'fixed', inset: 0, pointerEvents: 'auto' }}
      onPointerDownCapture={(event) => {
        const blurIntent = classifyOverlayPointerTarget(event.target);
        if (blurIntent !== 'none') {
          setBlurIntent(blurIntent);
        }

        if (blurIntent === 'input') {
          pointerInsideOverlayRef.current = true;
          armInteractionGrace();
          void setOverlayInputMode(true, 'managed-input-pointerdown');
          void setOverlayIgnore(false, 'managed-input-pointerdown');
        }
      }}
      onFocusCapture={handleManagedInputFocusCapture}
      onBlurCapture={handleManagedInputBlurCapture}
      onMouseDown={handleOverlayMouseDown}
      onPointerMove={handleOverlayPointerMove}
      onPointerLeave={handleOverlayPointerLeave}
    >
      <div
        style={{
          position: 'fixed',
          inset: 0,
          border: '1px solid rgba(255, 113, 85, 0.6)',
          boxSizing: 'border-box',
          background: 'transparent',
          pointerEvents: 'none',
          boxShadow: 'inset 0 0 0 1px rgba(255,113,85,0.14)',
        }}
      />

      {displayedMarkers.map((marker) => {
        const isTrackedMarker = trackedMarkerIds.has(marker.trackId || marker.id);
        const strokeColor = marker.missCount > 0 ? '#ffd36a' : isTrackedMarker ? '#7aff93' : '#7ee7ff';
        const glowColor = marker.missCount > 0
          ? 'rgba(255,211,106,0.18)'
          : isTrackedMarker
            ? 'rgba(122,255,147,0.18)'
            : 'rgba(126,231,255,0.16)';
        return (
          <div
            key={marker.trackId || marker.id}
            data-color-scan-exclude="true"
            style={{
              position: 'absolute',
              left: marker.left,
              top: marker.top,
              width: marker.width,
              height: marker.height,
              pointerEvents: 'none',
              zIndex: isTrackedMarker ? 4 : 3,
              overflow: 'visible',
            }}
          >
            <svg
              width={marker.width}
              height={marker.height}
              viewBox={`0 0 ${marker.width} ${marker.height}`}
              style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
            >
              <path
                d={marker.outlinePath || createRectOutlinePath(marker.width, marker.height)}
                fill="none"
                stroke={glowColor}
                strokeWidth="8"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <path
                d={marker.outlinePath || createRectOutlinePath(marker.width, marker.height)}
                fill="none"
                stroke={strokeColor}
                strokeWidth={isTrackedMarker ? 2.5 : 2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
            <div
              style={{
                position: 'absolute',
                left: '50%',
                bottom: '100%',
                transform: 'translate(-50%, -8px)',
                padding: '4px 8px',
                borderRadius: 999,
                background: 'rgba(7, 12, 18, 0.9)',
                color: marker.missCount > 0 ? '#ffe3a3' : isTrackedMarker ? '#d9ffe4' : '#dff8ff',
                fontSize: 11,
                fontWeight: 700,
                fontFamily: FONT_STACK,
                whiteSpace: 'nowrap',
                border: marker.missCount > 0
                  ? '1px solid rgba(255,211,106,0.24)'
                  : isTrackedMarker
                    ? '1px solid rgba(122,255,147,0.24)'
                    : '1px solid rgba(126,231,255,0.24)',
              }}
            >
              {marker.label} {marker.missCount > 0 ? '(reacquire)' : isTrackedMarker ? '(tracking)' : ''}
            </div>
          </div>
        );
      })}

      <div
        data-color-scan-exclude="true"
        style={{
          position: 'fixed',
          right: 16,
          bottom: 16,
          maxWidth: 460,
          padding: '10px 12px',
          borderRadius: 12,
          background: 'rgba(8, 10, 14, 0.88)',
          color: '#f3f3f3',
          fontFamily: MONO_STACK,
          fontSize: 11,
          lineHeight: 1.5,
          pointerEvents: 'none',
          boxShadow: '0 10px 24px rgba(0,0,0,0.3)',
        }}
      >
        <div>native: {debugState.nativeEventType} {debugState.nativeX}, {debugState.nativeY} hit={debugState.nativeHitId} mode={debugState.nativeHitMode}</div>
        <div>dom: {debugState.domX}, {debugState.domY} hit={debugState.domHitId}</div>
        <div>dpr: {Number(debugState.dpr).toFixed(2)} ignore={String(debugState.ignore)} input={String(debugState.inputMode)} hot={String(debugState.hot)}</div>
        <div>drag={String(debugState.dragging)} focus={String(debugState.focused)} transient={String(debugState.transient)} dxgi={String(dxgiReady)}</div>
        <div>zones: {debugState.zones}</div>
      </div>

      <div ref={containerRef} style={{ position: 'relative', width: '100%', height: '100%', pointerEvents: 'auto' }}>
        <DraggablePanel
          dragKey={dragResetKey}
          handleClassName="drag-handle-info"
          panelId="info-panel"
          panelRef={infoPanelRef}
          position={infoPanelPos}
          onStart={handleDragStart}
          onDrag={(_event, data) => {
            setInfoPanelPosSafe({ x: data.x, y: data.y });
            refreshRects();
          }}
          onStop={async (_event, data) => {
            setInfoPanelPosSafe({ x: data.x, y: data.y });
            await handleDragStop();
          }}
          style={infoPanelStyle}
        >
          <div style={{ fontSize: 12, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#87d5ff', marginBottom: 8 }}>
            Overlay Status
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, marginBottom: 8 }}>
            DXGI Color Tracker
          </div>
          <div style={{ fontSize: 13, lineHeight: 1.5, color: 'rgba(243,245,249,0.76)', marginBottom: 16 }}>
            오버레이 상호작용은 유지하면서, 지정한 색상을 DXGI raw capture로 검색하고 발견 좌표에 Marker를 찍습니다.
          </div>

          <div style={{ display: 'grid', gap: 10, marginBottom: 16 }}>
            <div style={statRowStyle}>
              <span>DXGI addon</span>
              <span style={badgeStyle(dxgiReady)}>{dxgiReady ? 'Ready' : 'Not Ready'}</span>
            </div>
            <div style={statRowStyle}>
              <span>Display count</span>
              <strong>{displays.length}</strong>
            </div>
            <div style={statRowStyle}>
              <span>Cursor</span>
              <strong>
                {lastCursorClientPointRef.current
                  ? `${lastCursorClientPointRef.current.x}, ${lastCursorClientPointRef.current.y}`
                  : '-'}
              </strong>
            </div>
            <div style={statRowStyle}>
              <span>Target color</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={swatchStyle(parsedTargetColor)} />
                <div style={{ display: 'grid', gap: 2, justifyItems: 'end' }}>
                  <strong>{parsedTargetColor?.hex || 'Invalid'}</strong>
                  {parsedTargetColor && (
                    <span style={{ fontSize: 11, color: 'rgba(243,245,249,0.68)' }}>
                      {toRgbString(parsedTargetColor)}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div
            style={{
              borderRadius: 14,
              padding: 12,
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.08)',
              display: 'grid',
              gap: 8,
            }}
          >
            <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.58)' }}>
              Cursor Sample
            </div>
            {cursorSample ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={swatchStyle(cursorSample)} />
                  <div style={{ display: 'grid', gap: 2 }}>
                    <strong>{cursorSample.hex}</strong>
                    <span style={{ fontSize: 11, color: 'rgba(243,245,249,0.68)' }}>
                      {toRgbString(cursorSample)}
                    </span>
                  </div>
                </div>
                <div style={{ fontSize: 12, color: 'rgba(243,245,249,0.7)' }}>
                  client({cursorSample.clientPoint.x}, {cursorSample.clientPoint.y}) / screen({cursorSample.screenPoint.x}, {cursorSample.screenPoint.y})
                </div>
                {targetVsCursorMetrics && (
                  <div style={{ fontSize: 12, color: 'rgba(243,245,249,0.68)' }}>
                    target diff: max channel {targetVsCursorMetrics.maxChannelDelta}, deltaE {targetVsCursorMetrics.deltaE76.toFixed(2)}
                  </div>
                )}
              </>
            ) : (
              <div style={{ fontSize: 12, color: 'rgba(243,245,249,0.62)' }}>
                아직 커서 샘플이 없습니다. `Pick Cursor`를 눌러 현재 위치 색상을 가져오세요.
              </div>
            )}
          </div>
        </DraggablePanel>

        <DraggablePanel
          dragKey={dragResetKey}
          handleClassName="drag-handle-color"
          panelId="color-panel"
          panelRef={colorPanelRef}
          position={colorPanelPos}
          onStart={handleDragStart}
          onDrag={(_event, data) => {
            setColorPanelPosSafe({ x: data.x, y: data.y });
            refreshRects();
          }}
          onStop={async (_event, data) => {
            setColorPanelPosSafe({ x: data.x, y: data.y });
            await handleDragStop();
          }}
          style={colorPanelStyle}
        >
          <div style={{ fontSize: 12, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#ffb09a', marginBottom: 8 }}>
            Color Finder
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 14 }}>
            Pick, Scan, Mark
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '88px 1fr', gap: 12, alignItems: 'end', marginBottom: 12 }}>
            <div>
              <label htmlFor="overlay-color-picker" style={fieldLabelStyle}>Picker</label>
              <input
                id="overlay-color-picker"
                data-overlay-input="true"
                type="color"
                value={colorPickerValue}
                onChange={(event) => {
                  applyTargetColor(event.target.value);
                }}
                style={{
                  ...fieldStyle(false),
                  padding: 4,
                  height: 44,
                }}
              />
            </div>

            <div>
              <label htmlFor="overlay-color-hex" style={fieldLabelStyle}>Hex</label>
              <input
                id="overlay-color-hex"
                data-overlay-input="true"
                type="text"
                value={targetColorInput}
                onChange={(event) => {
                  setTargetColorInput(normalizeHexInput(event.target.value));
                }}
                spellCheck="false"
                placeholder="#FF6B57"
                style={fieldStyle(!parsedTargetColor)}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10, marginBottom: 12 }}>
            {['r', 'g', 'b'].map((channel) => (
              <div key={channel}>
                <label htmlFor={`overlay-color-${channel}`} style={fieldLabelStyle}>
                  {channel.toUpperCase()}
                </label>
                <input
                  id={`overlay-color-${channel}`}
                  data-overlay-input="true"
                  type="number"
                  min="0"
                  max="255"
                  step="1"
                  value={parsedTargetColor?.[channel] ?? ''}
                  onChange={(event) => {
                    updateTargetColorChannel(channel, event.target.value);
                  }}
                  style={fieldStyle(false)}
                />
              </div>
            ))}
          </div>

          <div style={{ marginBottom: 16, fontSize: 12, lineHeight: 1.45, color: 'rgba(243,245,249,0.68)' }}>
            브라우저 기본 picker 값은 유지하되, 실제 스캔과 표시는 정확한 8-bit sRGB HEX/RGB 기준으로 맞춥니다.
            게임 화면에서 정확히 가져오려면 `Screen Pick` 또는 `Pick Cursor`를 사용하세요.
          </div>

          <div style={{ marginBottom: 16 }}>
            <label htmlFor="overlay-color-tolerance" style={fieldLabelStyle}>Tolerance</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 84px', gap: 12, alignItems: 'center' }}>
              <input
                id="overlay-color-tolerance"
                data-overlay-input="true"
                type="range"
                min="0"
                max="64"
                step="1"
                value={matchTolerance}
                onChange={(event) => {
                  setMatchTolerance(clampNumber(event.target.value, 0, 64, DEFAULT_MATCH_TOLERANCE));
                }}
              />
              <input
                data-overlay-input="true"
                type="number"
                min="0"
                max="64"
                step="1"
                value={matchTolerance}
                onChange={(event) => {
                  setMatchTolerance(clampNumber(event.target.value, 0, 64, DEFAULT_MATCH_TOLERANCE));
                }}
                style={fieldStyle(false)}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, marginBottom: 16 }}>
            <button
              type="button"
              data-overlay-control="transient"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                void beginTransientControlInteraction();
              }}
              onClick={() => {
                void (async () => {
                  try {
                    await pickColorWithEyeDropper();
                  } finally {
                    await endTransientControlInteraction();
                  }
                })();
              }}
              onPointerCancel={() => {
                void endTransientControlInteraction();
              }}
              style={actionButtonStyle({ tone: 'neutral', disabled: !supportsEyeDropper })}
              disabled={!supportsEyeDropper}
            >
              Screen Pick
            </button>

            <button
              type="button"
              data-overlay-control="transient"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                void beginTransientControlInteraction();
              }}
              onClick={() => {
                void (async () => {
                  try {
                    await sampleColorAtCursor();
                  } finally {
                    await endTransientControlInteraction();
                  }
                })();
              }}
              onPointerCancel={() => {
                void endTransientControlInteraction();
              }}
              style={actionButtonStyle({ tone: 'neutral', disabled: !dxgiReady })}
              disabled={!dxgiReady}
            >
              Pick Cursor
            </button>

            <button
              type="button"
              data-overlay-control="transient"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                void beginTransientControlInteraction();
              }}
              onClick={() => {
                void (async () => {
                  await releaseOverlayForBackgroundWork();
                  await runColorScan();
                })();
              }}
              onPointerCancel={() => {
                void endTransientControlInteraction();
              }}
              style={actionButtonStyle({ tone: 'accent', disabled: !dxgiReady || !parsedTargetColor || isScanning })}
              disabled={!dxgiReady || !parsedTargetColor || isScanning}
            >
              {isScanning ? 'Scanning...' : 'Scan Screen'}
            </button>

            <button
              type="button"
              data-overlay-control="transient"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                void beginTransientControlInteraction();
              }}
              onClick={() => {
                clearMarkers();
                void endTransientControlInteraction();
              }}
              onPointerCancel={() => {
                void endTransientControlInteraction();
              }}
              style={actionButtonStyle({ tone: 'ghost' })}
            >
              Clear
            </button>
          </div>

          <div
            style={{
              borderRadius: 14,
              padding: 12,
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.08)',
              display: 'grid',
              gap: 8,
            }}
          >
            <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.58)' }}>
              Scan Result
            </div>

            {scanSummary ? (
              <>
                <div style={statRowStyle}>
                  <span>Total matches</span>
                  <strong>{scanSummary.totalMatches}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Markers shown</span>
                  <strong>{scanSummary.displayedMarkers}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Blob groups</span>
                  <strong>{scanSummary.blobCount}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Capture</span>
                  <strong>{scanSummary.captureSize}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Scan step</span>
                  <strong>x{scanSummary.scanStep}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Screen origin</span>
                  <strong>{scanSummary.screenOrigin}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Elapsed</span>
                  <strong>{scanSummary.elapsedMs} ms</strong>
                </div>
                {scanSummary.truncatedReason && (
                  <div style={statRowStyle}>
                    <span>Analysis</span>
                    <strong>Limited</strong>
                  </div>
                )}
                {scanSummary.nearestMatch && (
                  <>
                    <div style={statRowStyle}>
                      <span>Nearest color</span>
                      <strong>{scanSummary.nearestMatch.colorHex}</strong>
                    </div>
                    <div style={statRowStyle}>
                      <span>Nearest deltaE</span>
                      <strong>{scanSummary.nearestMatch.deltaE76?.toFixed(2) ?? '-'}</strong>
                    </div>
                    <div style={statRowStyle}>
                      <span>Nearest max channel</span>
                      <strong>{scanSummary.nearestMatch.maxChannelDelta}</strong>
                    </div>
                    <div style={statRowStyle}>
                      <span>Nearest screen</span>
                      <strong>{scanSummary.nearestMatch.screenPoint}</strong>
                    </div>
                  </>
                )}
              </>
            ) : (
              <div style={{ fontSize: 12, color: 'rgba(243,245,249,0.62)' }}>
                아직 검색 결과가 없습니다. 색상을 고른 뒤 `Scan Screen`을 실행하세요.
              </div>
            )}
          </div>

          <div
            style={{
              marginTop: 12,
              borderRadius: 14,
              padding: 12,
              background: hasActiveTracks ? 'rgba(122,255,147,0.08)' : 'rgba(255,255,255,0.04)',
              border: `1px solid ${hasActiveTracks ? 'rgba(122,255,147,0.22)' : 'rgba(255,255,255,0.08)'}`,
              display: 'grid',
              gap: 8,
            }}
          >
            <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: hasActiveTracks ? '#b8ffca' : 'rgba(255,255,255,0.58)' }}>
              Tracking
            </div>

            {hasActiveTracks ? (
              <>
                <div style={statRowStyle}>
                  <span>Targets</span>
                  <strong>{trackingStatus?.activeCount || activeTracks.length}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Status</span>
                  <strong>{isTracking ? 'Running' : 'Paused'}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>ROI / Full Rescan</span>
                  <strong>{trackingStatus?.roiCount || 0} / {trackingStatus?.fullRescanCount || 0}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Total misses</span>
                  <strong>{trackingStatus?.totalMisses || 0}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Total frames</span>
                  <strong>{trackingStatus?.totalFramesTracked || 0}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Confidence</span>
                  <strong>{Math.round((trackingStatus?.averageConfidence || 0) * 100)}%</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Capture</span>
                  <strong>{trackingStatus?.captureSize || '-'}</strong>
                </div>
                <div style={statRowStyle}>
                  <span>Scan step</span>
                  <strong>x{trackingStatus?.scanStep || 1}</strong>
                </div>
                {trackingStatus?.truncatedReason && (
                  <div style={statRowStyle}>
                    <span>Analysis</span>
                    <strong>Limited</strong>
                  </div>
                )}
                <div style={{ fontSize: 12, color: 'rgba(243,245,249,0.66)', lineHeight: 1.45 }}>
                  `Scan Screen` 직후 감지된 마커 전체가 자동으로 ROI 추적을 시작합니다.
                </div>
                <button
                  type="button"
                  data-overlay-control="transient"
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    void beginTransientControlInteraction();
                  }}
                  onClick={() => {
                    void (async () => {
                      await releaseOverlayForBackgroundWork();
                      stopTracking(true);
                    })();
                  }}
                  onPointerCancel={() => {
                    void endTransientControlInteraction();
                  }}
                  style={actionButtonStyle({ tone: 'ghost' })}
                >
                  Stop Tracking
                </button>
              </>
            ) : (
              <div style={{ fontSize: 12, color: 'rgba(243,245,249,0.62)' }}>
                `Scan Screen`으로 마커가 생성되면 전체 추적이 자동으로 시작됩니다.
              </div>
            )}
          </div>

          {displayedMarkers.length > 0 && (
            <div
              style={{
                marginTop: 12,
                borderRadius: 14,
                padding: 12,
                background: 'rgba(126,231,255,0.08)',
                border: '1px solid rgba(126,231,255,0.18)',
                display: 'grid',
                gap: 8,
              }}
            >
              <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#9eeeff' }}>
                Marker Positions
              </div>
              <div
                style={{
                  maxHeight: 232,
                  overflowY: 'auto',
                  overflowX: 'hidden',
                  display: 'grid',
                  gap: 8,
                  paddingRight: 4,
                }}
              >
                {displayedMarkers.slice(0, 5).map((marker) => {
                  const isTrackedMarker = trackedMarkerIds.has(marker.trackId || marker.id);
                  return (
                    <div
                      key={marker.trackId || marker.id}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(0, 1fr) 78px',
                        gap: 10,
                        alignItems: 'center',
                        fontSize: 12,
                        color: '#e9fbff',
                        padding: '8px 10px',
                        borderRadius: 10,
                        background: isTrackedMarker ? 'rgba(122,255,147,0.08)' : 'rgba(255,255,255,0.03)',
                        border: `1px solid ${isTrackedMarker ? 'rgba(122,255,147,0.2)' : 'rgba(255,255,255,0.06)'}`,
                      }}
                    >
                      <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
                        <div
                          style={{
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                          title={`${marker.label}: client(${marker.x}, ${marker.y}) / screen(${marker.screenX}, ${marker.screenY})`}
                        >
                          {marker.label}: client({marker.x}, {marker.y}) / screen({marker.screenX}, {marker.screenY})
                        </div>
                        <div style={{ color: 'rgba(233,251,255,0.72)' }}>
                          size {marker.width}x{marker.height} / samples {marker.sampleCount}
                        </div>
                      </div>
                      <div
                        style={{
                          width: 78,
                          padding: '8px 0',
                          fontSize: 11,
                          textAlign: 'center',
                          borderRadius: 10,
                          fontWeight: 700,
                          letterSpacing: '0.04em',
                          background: marker.missCount > 0 ? 'rgba(255,211,106,0.18)' : isTrackedMarker ? 'rgba(122,255,147,0.18)' : 'rgba(255,255,255,0.08)',
                          color: marker.missCount > 0 ? '#ffe3a3' : isTrackedMarker ? '#d9ffe4' : '#eef3f6',
                        }}
                      >
                        {marker.missCount > 0 ? 'Reacquire' : isTrackedMarker ? 'Tracking' : 'Detected'}
                      </div>
                    </div>
                  );
                })}
              </div>
              {displayedMarkers.length > 5 && (
                <div style={{ fontSize: 12, color: 'rgba(233,251,255,0.72)' }}>
                  +{displayedMarkers.length - 5} more markers hidden from the list
                </div>
              )}
            </div>
          )}

          {scanError && (
            <div
              style={{
                marginTop: 12,
                borderRadius: 14,
                padding: 12,
                background: 'rgba(255,99,99,0.14)',
                border: '1px solid rgba(255,99,99,0.24)',
                color: '#ffd1d1',
                fontSize: 12,
                lineHeight: 1.45,
                whiteSpace: 'pre-wrap',
              }}
            >
              {scanError}
            </div>
          )}

          {trackingError && (
            <div
              style={{
                marginTop: 12,
                borderRadius: 14,
                padding: 12,
                background: 'rgba(255,211,106,0.12)',
                border: '1px solid rgba(255,211,106,0.24)',
                color: '#ffe7b0',
                fontSize: 12,
                lineHeight: 1.45,
                whiteSpace: 'pre-wrap',
              }}
            >
              {trackingError}
            </div>
          )}
        </DraggablePanel>
      </div>
    </div>
  );
};

export default GameOverlay;
