import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceMainDir = path.join(projectRoot, 'main');
const generatedMainDir = path.join(projectRoot, 'release', 'npm', 'library-package', 'main');

function getBridgeTargets() {
  const targets = [{ name: 'source', mainDir: sourceMainDir }];
  if (process.argv.includes('--include-generated')) {
    assert.ok(existsSync(generatedMainDir), `generated main dir does not exist: ${generatedMainDir}`);
    targets.push({ name: 'generated', mainDir: generatedMainDir });
  }
  return targets;
}

function withFreshBridge(bridgePath, mockedModules, action) {
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mockedModules, request)) {
      return mockedModules[request];
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[require.resolve(bridgePath)];
    const bridge = require(bridgePath);
    return action(bridge);
  } finally {
    delete require.cache[require.resolve(bridgePath)];
    Module._load = originalLoad;
  }
}

function createChNative() {
  const calls = {
    init: [],
    setOverlayPid: [],
    setOverlayHwnd: [],
    focusLastTarget: 0,
    stopTracking: 0,
    startTracking: [],
  };
  let trackingCallback = null;

  return {
    calls,
    get trackingCallback() {
      return trackingCallback;
    },
    init: (...args) => {
      calls.init.push(args);
    },
    setOverlayPid: (pid) => {
      calls.setOverlayPid.push(pid);
    },
    setOverlayHwnd: (hwnd) => {
      calls.setOverlayHwnd.push(hwnd);
    },
    focusLastTarget: () => {
      calls.focusLastTarget += 1;
      return true;
    },
    stopTracking: () => {
      calls.stopTracking += 1;
    },
    startTracking: (targets, callback) => {
      calls.startTracking.push(targets);
      trackingCallback = callback;
    },
  };
}

function createMacosTrackerNative() {
  const calls = {
    init: [],
    setOverlayPid: [],
    setOverlayHwnd: [],
    focusLastTarget: 0,
    stopTracking: 0,
    startTracking: [],
  };
  let trackingCallback = null;

  return {
    calls,
    get trackingCallback() {
      return trackingCallback;
    },
    init: (...args) => {
      calls.init.push(args);
      return true;
    },
    setOverlayPid: (pid) => {
      calls.setOverlayPid.push(pid);
    },
    setOverlayHwnd: (hwnd) => {
      calls.setOverlayHwnd.push(hwnd);
    },
    focusLastTarget: () => {
      calls.focusLastTarget += 1;
      return true;
    },
    stopTracking: () => {
      calls.stopTracking += 1;
    },
    startTracking: (targets, callback) => {
      calls.startTracking.push(targets);
      trackingCallback = callback;
    },
  };
}

function assertChOverlayBridge(mainDir) {
  const bridgePath = path.join(mainDir, 'ch-overlay-bridge.js');
  const nativePath = path.join(path.resolve(mainDir, '..'), 'native', 'ch-overlay-node', 'index.js');
  const macosTrackerPath = path.join(mainDir, 'macos-window-tracker.js');
  const native = createChNative();
  const macosTracker = createMacosTrackerNative();

  withFreshBridge(bridgePath, {
    [nativePath]: native,
    [macosTrackerPath]: macosTracker,
  }, (bridge) => {
    if (process.platform !== 'win32' && process.platform !== 'darwin') {
      assert.equal(bridge.init('license-key'), false);
      assert.throws(() => bridge.startTracking([], () => {}), /tracking backend is not loaded/);
      return;
    }

    assert.equal(bridge.init('license-key'), true);
    const activeNative = process.platform === 'win32' ? native : macosTracker;
    assert.deepEqual(activeNative.calls.init, [['license-key']]);

    bridge.setOverlayPid('123.9');
    bridge.setOverlayHwnd(456.9);
    assert.deepEqual(activeNative.calls.setOverlayPid, [123]);
    assert.deepEqual(activeNative.calls.setOverlayHwnd, [456]);
    assert.equal(bridge.focusLastTarget(), true);
    assert.equal(activeNative.calls.focusLastTarget, 1);

    assert.throws(() => bridge.startTracking(null, () => {}), /targets must be an array/);
    assert.throws(() => bridge.startTracking([], null), /callback must be a function/);

    const events = [];
    bridge.startTracking(
      [
        { name: ' Game ', mode: 'EXACT' },
        { name: '', mode: 'exact' },
        { name: 'Other', mode: 'invalid' },
        null,
      ],
      (event) => {
        events.push(event);
      },
    );
    assert.deepEqual(activeNative.calls.startTracking.at(-1), [
      { name: 'Game', mode: 'exact' },
      { name: 'Other', mode: 'contains' },
    ]);
    assert.equal(activeNative.calls.stopTracking, 1);

    activeNative.trackingCallback(null, {
      eventType: 'focus',
      targetName: 1,
      x: '1.9',
      y: Number.NaN,
      width: 2.8,
      height: null,
    });
    activeNative.trackingCallback({
      eventType: 'blur',
      targetName: 'Game',
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
    activeNative.trackingCallback(new Error('native error'));
    activeNative.trackingCallback(null, { targetName: 'Game' });

    assert.deepEqual(events, [
      { eventType: 'focus', targetName: '', x: 1, y: 0, width: 2, height: 0 },
      { eventType: 'blur', targetName: 'Game', x: 0, y: 0, width: 0, height: 0 },
    ]);
  });
}

function makeRawCapture(region) {
  const stride = region.width * 4;
  const data = Buffer.alloc(stride * region.height);
  for (let row = 0; row < region.height; row += 1) {
    for (let col = 0; col < region.width; col += 1) {
      const offset = row * stride + col * 4;
      data[offset] = region.x + col;
      data[offset + 1] = region.y + row;
      data[offset + 2] = 0;
      data[offset + 3] = 255;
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

function createDxgiNative() {
  const calls = {
    init: 0,
    listDisplays: 0,
    samplePoint: [],
    sampleAverageColor: [],
    captureRegionRaw: [],
    releaseSessions: 0,
  };

  return {
    calls,
    init: () => {
      calls.init += 1;
      return true;
    },
    listDisplays: () => {
      calls.listDisplays += 1;
      return [
        { left: 0, top: 0, width: 10, height: 10 },
        { left: 10, top: 0, width: 10, height: 10 },
        { left: 'bad', top: 0, width: 10, height: 10 },
      ];
    },
    samplePoint: (point) => {
      calls.samplePoint.push(point);
      return { r: point.x, g: point.y, b: 0, a: 255, hex: '#000000' };
    },
    sampleAverageColor: (region) => {
      calls.sampleAverageColor.push(region);
      return { r: 9, g: 8, b: 7, a: 255, hex: '#090807' };
    },
    captureRegionRaw: (region) => {
      calls.captureRegionRaw.push(region);
      return makeRawCapture(region);
    },
    releaseSessions: () => {
      calls.releaseSessions += 1;
    },
  };
}

function assertDxgiColorBridge(mainDir) {
  const bridgePath = path.join(mainDir, 'dxgi-color-bridge.js');
  const nativePath = path.join(path.resolve(mainDir, '..'), 'native', 'dxgi-color-node', 'index.js');
  const native = createDxgiNative();

  withFreshBridge(bridgePath, { [nativePath]: native }, (bridge) => {
    if (process.platform !== 'win32') {
      assert.equal(bridge.init(), false);
      assert.equal(bridge.isReady(), false);
      assert.throws(() => bridge.samplePoint({ x: 1, y: 1 }), /dxgi-color-node is not loaded/);
      return;
    }

    assert.equal(bridge.init(), true);
    assert.equal(bridge.isReady(), true);
    assert.equal(native.calls.init, 1);

    assert.equal(bridge.listDisplays().length, 3);
    assert.deepEqual(bridge.samplePoint({ x: '1.9', y: 2.8 }), {
      r: 1,
      g: 2,
      b: 0,
      a: 255,
      hex: '#000000',
    });
    assert.deepEqual(native.calls.samplePoint.at(-1), { x: 1, y: 2 });
    assert.throws(() => bridge.samplePoint({ x: Number.NaN, y: 1 }), /point.x must be a finite number/);

    assert.deepEqual(bridge.sampleAverageColor({ x: 1, y: 1, width: 2, height: 2 }), {
      r: 9,
      g: 8,
      b: 7,
      a: 255,
      hex: '#090807',
    });
    assert.deepEqual(native.calls.sampleAverageColor.at(-1), { x: 1, y: 1, width: 2, height: 2 });

    const stitched = bridge.captureRegionRaw({ x: 8, y: 0, width: 4, height: 1 });
    assert.equal(stitched.width, 4);
    assert.equal(stitched.height, 1);
    assert.equal(stitched.stride, 16);
    assert.deepEqual([...stitched.data], [
      8, 0, 0, 255,
      9, 0, 0, 255,
      10, 0, 0, 255,
      11, 0, 0, 255,
    ]);
    assert.deepEqual(native.calls.captureRegionRaw.slice(-2), [
      { x: 8, y: 0, width: 2, height: 1 },
      { x: 10, y: 0, width: 2, height: 1 },
    ]);

    const average = bridge.sampleAverageColor({ x: 8, y: 0, width: 4, height: 1 });
    assert.deepEqual(average, { r: 10, g: 0, b: 0, a: 255, hex: '#0A0000' });

    const offscreen = bridge.captureRegionRaw({ x: 100, y: 100, width: 2, height: 2 });
    assert.equal(offscreen.width, 2);
    assert.deepEqual(native.calls.captureRegionRaw.at(-1), { x: 100, y: 100, width: 2, height: 2 });

    assert.throws(
      () => bridge.captureRegionRaw({ x: 0, y: 0, width: 16385, height: 1 }),
      /exceeds max capture dimension/,
    );
    assert.throws(
      () => bridge.captureRegionRaw({ x: 0, y: 0, width: 0, height: 1 }),
      /region.width must be > 0/,
    );

    bridge.releaseSessions();
    assert.equal(native.calls.releaseSessions, 1);
  });
}

function createScreenColorBackend(name) {
  const calls = {
    init: 0,
    isReady: 0,
    listDisplays: 0,
    samplePoint: [],
    sampleAverageColor: [],
    captureRegionRaw: [],
    releaseSessions: 0,
  };

  return {
    name,
    calls,
    init: () => {
      calls.init += 1;
      return true;
    },
    isReady: () => {
      calls.isReady += 1;
      return true;
    },
    listDisplays: () => {
      calls.listDisplays += 1;
      return [{ id: name, left: 0, top: 0, width: 10, height: 10 }];
    },
    samplePoint: (point) => {
      calls.samplePoint.push(point);
      return { r: 1, g: 2, b: 3, a: 255, hex: '#010203' };
    },
    sampleAverageColor: (region) => {
      calls.sampleAverageColor.push(region);
      return { r: 4, g: 5, b: 6, a: 255, hex: '#040506' };
    },
    captureRegionRaw: (region) => {
      calls.captureRegionRaw.push(region);
      return makeRawCapture(region);
    },
    releaseSessions: () => {
      calls.releaseSessions += 1;
    },
  };
}

function assertScreenColorBridge(mainDir) {
  const bridgePath = path.join(mainDir, 'screen-color-bridge.js');
  const windowsColor = createScreenColorBackend('windows');
  const macosColor = createScreenColorBackend('macos');

  withFreshBridge(bridgePath, {
    './dxgi-color-bridge': windowsColor,
    './macos-screen-color-bridge': macosColor,
  }, (bridge) => {
    if (process.platform !== 'win32' && process.platform !== 'darwin') {
      assert.equal(bridge.init(), false);
      assert.equal(bridge.isReady(), false);
      assert.throws(() => bridge.samplePoint({ x: 1, y: 2 }), /Unsupported platform/);
      return;
    }

    const activeBackend = process.platform === 'win32' ? windowsColor : macosColor;
    const inactiveBackend = process.platform === 'win32' ? macosColor : windowsColor;

    assert.equal(bridge.init(), true);
    assert.equal(activeBackend.calls.init, 1);
    assert.equal(inactiveBackend.calls.init, 0);
    assert.equal(bridge.isReady(), true);
    assert.deepEqual(bridge.listDisplays(), [
      { id: activeBackend.name, left: 0, top: 0, width: 10, height: 10 },
    ]);

    assert.deepEqual(bridge.samplePoint({ x: 1, y: 2 }), {
      r: 1,
      g: 2,
      b: 3,
      a: 255,
      hex: '#010203',
    });
    assert.deepEqual(activeBackend.calls.samplePoint.at(-1), { x: 1, y: 2 });

    assert.deepEqual(bridge.sampleAverageColor({ x: 1, y: 2, width: 3, height: 4 }), {
      r: 4,
      g: 5,
      b: 6,
      a: 255,
      hex: '#040506',
    });
    assert.deepEqual(activeBackend.calls.sampleAverageColor.at(-1), {
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });

    const capture = bridge.captureRegionRaw({ x: 1, y: 2, width: 3, height: 4 });
    assert.equal(capture.width, 3);
    assert.equal(capture.height, 4);
    assert.deepEqual(activeBackend.calls.captureRegionRaw.at(-1), {
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });

    bridge.releaseSessions();
    assert.equal(activeBackend.calls.releaseSessions, 1);
    assert.equal(inactiveBackend.calls.releaseSessions, 0);
  });
}

function wait() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function assertMacosWindowTracker(mainDir) {
  const trackerPath = path.join(mainDir, 'macos-window-tracker.js');
  assert.ok(existsSync(trackerPath), `macOS tracker is missing: ${trackerPath}`);

  delete require.cache[require.resolve(trackerPath)];
  const { createMacosWindowTracker } = require(trackerPath);
  assert.equal(typeof createMacosWindowTracker, 'function');

  const snapshots = [
    {
      active: true,
      hasWindow: true,
      processName: 'Game Client',
      pid: 123,
      windowName: 'Lobby',
      x: 10,
      y: 20,
      width: 300,
      height: 200,
    },
    {
      active: true,
      hasWindow: true,
      processName: 'Game Client',
      pid: 123,
      windowName: 'Lobby',
      x: 14,
      y: 20,
      width: 300,
      height: 200,
    },
    {
      active: true,
      hasWindow: true,
      processName: 'Finder',
      pid: 456,
      windowName: 'Finder',
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    },
  ];

  let intervalCallback = null;
  let clearIntervalCalled = false;
  let syncFocusScript = '';
  const tracker = createMacosWindowTracker({
    pollIntervalMs: 50,
    setInterval: (callback, intervalMs) => {
      assert.equal(intervalMs, 50);
      intervalCallback = callback;
      return { unref: () => {} };
    },
    clearInterval: () => {
      clearIntervalCalled = true;
    },
    execFile: (_command, args, options, callback) => {
      assert.deepEqual(args.slice(0, 2), ['-l', 'JavaScript']);
      assert.equal(options.timeout, 2000);
      const snapshot = snapshots.shift();
      queueMicrotask(() => {
        callback(null, `${JSON.stringify(snapshot)}\n`, '');
      });
      return { kill: () => {} };
    },
    execFileSync: (_command, args) => {
      syncFocusScript = args.at(-1);
      return Buffer.from('true');
    },
  });

  const events = [];
  tracker.startTracking([{ name: 'Game', mode: 'contains' }], (event) => {
    events.push(event);
  });
  await wait();

  intervalCallback();
  await wait();
  intervalCallback();
  await wait();

  assert.deepEqual(events, [
    { eventType: 'focus', targetName: 'Lobby', x: 10, y: 20, width: 300, height: 200 },
    { eventType: 'move', targetName: 'Lobby', x: 14, y: 20, width: 300, height: 200 },
    { eventType: 'blur', targetName: '', x: 0, y: 0, width: 0, height: 0 },
  ]);
  assert.equal(tracker.focusLastTarget(), true);
  assert.match(syncFocusScript, /Game Client/);

  tracker.stopTracking();
  assert.equal(clearIntervalCalled, true);
}

for (const target of getBridgeTargets()) {
  assertChOverlayBridge(target.mainDir);
  assertDxgiColorBridge(target.mainDir);
  assertScreenColorBridge(target.mainDir);
  await assertMacosWindowTracker(target.mainDir);
  console.log(`Validated native bridge scenarios (${target.name}).`);
}
