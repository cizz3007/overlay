const COLOR_BLOB_BUCKET_SIZE = 6;
const MAX_MARKERS = 18;
const MAX_ANALYSIS_PIXELS = 320000;
const MAX_MATCHED_SAMPLES = 50000;
const MAX_BUCKET_GROUPS = 2400;

const byteToHex = (channel) => channel.toString(16).padStart(2, '0').toUpperCase();

const toHex = ({ r, g, b }) => `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;

const toHexChannels = (r, g, b) => `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;

const srgbByteToLinear = (channel) => {
  const normalized = channel / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
};

const rgbToLabChannels = (r, g, b) => {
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

const rgbToLab = ({ r, g, b }) => rgbToLabChannels(r, g, b);

const getDeltaE76 = (sample, targetLab) => {
  const sampleLab = rgbToLab(sample);
  const deltaL = sampleLab.l - targetLab.l;
  const deltaA = sampleLab.a - targetLab.a;
  const deltaB = sampleLab.b - targetLab.b;
  return Math.sqrt((deltaL ** 2) + (deltaA ** 2) + (deltaB ** 2));
};

const getDeltaE76Channels = (r, g, b, targetLab) => {
  const sampleLab = rgbToLabChannels(r, g, b);
  const deltaL = sampleLab.l - targetLab.l;
  const deltaA = sampleLab.a - targetLab.a;
  const deltaB = sampleLab.b - targetLab.b;
  return Math.sqrt((deltaL ** 2) + (deltaA ** 2) + (deltaB ** 2));
};

const colorsMatchByDeltas = (
  r,
  g,
  b,
  deltaR,
  deltaG,
  deltaB,
  maxChannelDelta,
  meanChannelDelta,
  rgbDistanceSquared,
  tolerance,
  targetLab,
) => {
  if (tolerance <= 0) {
    return maxChannelDelta === 0;
  }

  if (maxChannelDelta <= tolerance) {
    return true;
  }

  if (meanChannelDelta > Math.max(1, tolerance * 1.2)) {
    return false;
  }

  const rgbDistance = Math.sqrt(rgbDistanceSquared);
  if (rgbDistance > Math.max(1, tolerance * 1.8)) {
    return false;
  }

  return getDeltaE76Channels(r, g, b, targetLab) <= Math.max(2.5, tolerance * 1.65);
};

const getAnalysisStep = (capture, maxAnalysisPixels = MAX_ANALYSIS_PIXELS) => {
  const totalPixels = Math.max(1, capture.width * capture.height);
  return Math.max(1, Math.ceil(Math.sqrt(totalPixels / maxAnalysisPixels)));
};

const makeBucketKey = (x, y) => `${x}:${y}`;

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

const analyzeColorCapture = ({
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
  const hasExcludeRects = Array.isArray(excludeRects) && excludeRects.length > 0;
  const targetR = targetColor.r;
  const targetG = targetColor.g;
  const targetB = targetColor.b;
  let totalMatches = 0;
  let nearestSample = null;
  let truncatedReason = '';

  scanRows:
  for (let y = 0; y < capture.height; y += scanStep) {
    const rowOffset = y * capture.stride;
    for (let x = 0; x < capture.width; x += scanStep) {
      let isExcluded = false;
      if (hasExcludeRects) {
        for (let rectIndex = 0; rectIndex < excludeRects.length; rectIndex += 1) {
          const rect = excludeRects[rectIndex];
          if (
            x >= rect.left &&
            x < rect.right &&
            y >= rect.top &&
            y < rect.bottom
          ) {
            isExcluded = true;
            break;
          }
        }
      }
      if (isExcluded) {
        continue;
      }

      const offset = rowOffset + (x * 4);
      const sampleR = bytes[offset];
      const sampleG = bytes[offset + 1];
      const sampleB = bytes[offset + 2];
      const deltaR = Math.abs(sampleR - targetR);
      const deltaG = Math.abs(sampleG - targetG);
      const deltaB = Math.abs(sampleB - targetB);
      const maxChannelDelta = Math.max(deltaR, deltaG, deltaB);
      const meanChannelDelta = (deltaR + deltaG + deltaB) / 3;
      const rgbDistanceSquared = (deltaR ** 2) + (deltaG ** 2) + (deltaB ** 2);

      if (
        !nearestSample ||
        rgbDistanceSquared < nearestSample.rgbDistanceSquared
      ) {
        nearestSample = {
          deltaR,
          deltaG,
          deltaB,
          maxChannelDelta,
          meanChannelDelta,
          rgbDistanceSquared,
          clientX: Math.round(clientRegion.x + (x * ratioX)),
          clientY: Math.round(clientRegion.y + (y * ratioY)),
          screenX: screenRegion.x + x,
          screenY: screenRegion.y + y,
          colorHex: toHexChannels(sampleR, sampleG, sampleB),
          sample: { r: sampleR, g: sampleG, b: sampleB },
        };
      }

      if (!colorsMatchByDeltas(
        sampleR,
        sampleG,
        sampleB,
        deltaR,
        deltaG,
        deltaB,
        maxChannelDelta,
        meanChannelDelta,
        rgbDistanceSquared,
        tolerance,
        targetLab,
      )) {
        continue;
      }

      totalMatches += 1;

      const bucketX = Math.floor(x / bucketSize);
      const bucketY = Math.floor(y / bucketSize);
      const bucketKey = makeBucketKey(bucketX, bucketY);
      let bucket = bucketMap.get(bucketKey);
      if (!bucket) {
        bucket = {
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
        bucketMap.set(bucketKey, bucket);
      }

      bucket.minX = Math.min(bucket.minX, x);
      bucket.minY = Math.min(bucket.minY, y);
      bucket.maxX = Math.max(bucket.maxX, x);
      bucket.maxY = Math.max(bucket.maxY, y);
      bucket.sampleCount += 1;
      bucket.sumX += x;
      bucket.sumY += y;
      bucket.sumR += sampleR;
      bucket.sumG += sampleG;
      bucket.sumB += sampleB;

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

  for (const [bucketKey, bucket] of bucketMap.entries()) {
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

    if (component.sampleCount < 24) {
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

self.onmessage = (event) => {
  const { id, payload } = event.data || {};
  try {
    const bytes = new Uint8Array(payload.buffer);
    const result = analyzeColorCapture({
      bytes,
      capture: payload.capture,
      clientRegion: payload.clientRegion,
      screenRegion: payload.screenRegion,
      excludeRects: payload.excludeRects,
      targetColor: payload.targetColor,
      targetLab: payload.targetLab,
      tolerance: payload.tolerance,
      markerLimit: payload.markerLimit,
      maxAnalysisPixels: payload.maxAnalysisPixels,
    });
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
