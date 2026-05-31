import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRuntimePath = path.join(projectRoot, 'main', 'runtime.js');
const generatedRuntimePath = path.join(
  projectRoot,
  'release',
  'npm',
  'library-package',
  'main',
  'runtime.js',
);

function wait(ms = 0) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

class FakeWebContents extends EventEmitter {
  constructor(ownerWindow) {
    super();
    this.ownerWindow = ownerWindow;
    this.sent = [];
  }

  send(channel, payload) {
    this.sent.push({ channel, payload });
  }

  isDestroyed() {
    return false;
  }

  getOSProcessId() {
    return 7000 + this.ownerWindow.id;
  }
}

class FakeIpcMain extends EventEmitter {
  constructor() {
    super();
    this.handlers = new Map();
  }

  handle(channel, handler) {
    this.handlers.set(channel, handler);
  }

  invoke(channel, ...args) {
    const handler = this.handlers.get(channel);
    assert.ok(handler, `missing IPC handler: ${channel}`);
    return handler({ sender: null }, ...args);
  }
}

function createHarness(runtimePath) {
  const app = new EventEmitter();
  app.isPackaged = false;
  app.whenReady = async () => {};
  app.focus = () => {};
  app.quit = () => {};

  const ipcMain = new FakeIpcMain();
  const windows = [];
  let nextWindowId = 0;
  let trackingCallback = null;

  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      this.id = ++nextWindowId;
      this.options = options;
      this.bounds = {
        x: options.x ?? 0,
        y: options.y ?? 0,
        width: options.width ?? 100,
        height: options.height ?? 100,
      };
      this.visible = true;
      this.minimized = false;
      this.focused = false;
      this.destroyed = false;
      this.webContents = new FakeWebContents(this);
      windows.push(this);
    }

    static fromWebContents(webContents) {
      return webContents?.ownerWindow ?? null;
    }

    loadURL(url) {
      this.loadedUrl = url;
      queueMicrotask(() => this.webContents.emit('did-finish-load'));
      return Promise.resolve();
    }

    loadFile(file, options) {
      this.loadedFile = { file, options };
      queueMicrotask(() => this.webContents.emit('did-finish-load'));
      return Promise.resolve();
    }

    isDestroyed() {
      return this.destroyed;
    }

    getNativeWindowHandle() {
      const buffer = Buffer.alloc(8);
      buffer.writeBigInt64LE(BigInt(1000 + this.id));
      return buffer;
    }

    setBounds(bounds) {
      this.bounds = { ...this.bounds, ...bounds };
    }

    getBounds() {
      return { ...this.bounds };
    }

    getContentBounds() {
      return { ...this.bounds };
    }

    setContentSize(width, height) {
      this.bounds.width = width;
      this.bounds.height = height;
    }

    showInactive() {
      this.visible = true;
      this.minimized = false;
    }

    hide() {
      this.visible = false;
      this.emit('hide');
    }

    isVisible() {
      return this.visible;
    }

    minimize() {
      this.minimized = true;
      this.visible = false;
      this.emit('minimize');
    }

    isMinimized() {
      return this.minimized;
    }

    focus() {
      this.focused = true;
      this.emit('focus');
    }

    blur() {
      this.focused = false;
      this.emit('blur');
    }

    isFocused() {
      return this.focused;
    }

    moveTop() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    setFocusable() {}
  }

  const fakeElectron = {
    app,
    BrowserWindow: FakeBrowserWindow,
    ipcMain,
    screen: {
      screenToDipRect: (_display, rect) => ({ ...rect }),
      screenToDipPoint: (point) => ({ ...point }),
      dipToScreenPoint: (point) => ({ ...point }),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }),
    },
  };

  const stratumOverlay = {
    init: () => true,
    setOverlayPid: () => true,
    setOverlayHwnd: () => true,
    focusLastTarget: () => true,
    startTracking: (_targets, callback) => {
      trackingCallback = callback;
    },
  };

  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') {
      return fakeElectron;
    }
    if (parent?.filename === runtimePath && request === './ch-overlay-bridge') {
      return stratumOverlay;
    }
    if (parent?.filename === runtimePath && request === './dxgi-color-bridge') {
      return { init: () => false };
    }
    if (parent?.filename === runtimePath && request === './integrity') {
      return { verifyPackagedArtifacts: () => ({ verified: false, fileCount: 0 }) };
    }
    if (parent?.filename === runtimePath && request === './license') {
      return { resolveLicense: async () => ({ licenseKey: null, verified: false }) };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[require.resolve(runtimePath)];
    const runtimeModule = require(runtimePath);

    return {
      ipcMain,
      runtimeModule,
      windows,
      get controlWindow() {
        return windows[0];
      },
      get overlayWindow() {
        return windows[1];
      },
      emitTracking(event) {
        assert.equal(typeof trackingCallback, 'function', 'tracking callback was not registered');
        trackingCallback(event);
      },
    };
  } finally {
    Module._load = originalLoad;
  }
}

async function startRuntime(harness, options = {}) {
  const runtime = harness.runtimeModule.createOverlayRuntime({
    targets: [{ name: 'Game', mode: 'contains' }],
    renderer: {
      devServerUrl: 'http://localhost:3000',
      controlRoute: 'main',
      overlayRoute: 'overlay',
    },
    interactionGraceMs: 20,
    logNativeStatus: false,
    verifyIntegrity: false,
    visibility: {
      mode: 'controlled',
      initialUserIntent: false,
    },
    ...options,
  });

  await runtime.start();
  await wait();
  return runtime;
}

function focusEvent() {
  return { eventType: 'focus', targetName: 'Game', x: 10, y: 20, width: 800, height: 600 };
}

function blurEvent() {
  return { eventType: 'blur', targetName: '', x: 0, y: 0, width: 0, height: 0 };
}

function cursorEvent() {
  return { eventType: 'cursor', targetName: 'Game', x: 12, y: 24, width: 0, height: 0 };
}

function lastVisibilityState(harness) {
  const visibilityEvents = harness.overlayWindow.webContents.sent.filter(
    (message) => message.payload?.type === 'overlay:visibility-state',
  );
  assert.ok(visibilityEvents.length > 0, 'expected at least one visibility-state event');
  return visibilityEvents[visibilityEvents.length - 1].payload.state;
}

async function assertImmediateTrackingBlurHidesControlledOverlay(runtimePath) {
  const harness = createHarness(runtimePath);
  const runtime = await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);

  harness.emitTracking(blurEvent());
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(lastVisibilityState(harness).contentVisible, false);
}

async function assertCursorAfterBlurDoesNotForwardOrResurrect(runtimePath) {
  const harness = createHarness(runtimePath);
  const runtime = await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  harness.emitTracking(blurEvent());
  const sentBeforeCursor = harness.overlayWindow.webContents.sent.length;

  harness.emitTracking(cursorEvent());

  assert.equal(harness.overlayWindow.webContents.sent.length, sentBeforeCursor);
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().targetActive, false);
}

async function assertBlurDuringGraceEventuallyHides(runtimePath) {
  const harness = createHarness(runtimePath);
  await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  await harness.ipcMain.invoke('overlay:set-ignore', false);
  harness.emitTracking(blurEvent());

  assert.equal(harness.overlayWindow.isVisible(), true);
  await wait(35);
  assert.equal(harness.overlayWindow.isVisible(), false);
}

async function assertRuntimeWindowFocusKeepsOverlayVisibleUntilBlurred(runtimePath) {
  const harness = createHarness(runtimePath);
  const runtime = await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  harness.controlWindow.focus();
  harness.emitTracking(blurEvent());

  assert.equal(harness.overlayWindow.isVisible(), true);
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(runtime.getOverlayState().runtimeWindowActive, true);

  harness.controlWindow.blur();
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().runtimeWindowActive, false);
}

async function assertRuntimeWindowMinimizeClearsStaleFocus(runtimePath) {
  const harness = createHarness(runtimePath);
  const runtime = await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  harness.controlWindow.focus();
  harness.controlWindow.minimize();
  harness.emitTracking(blurEvent());

  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(runtime.getOverlayState().runtimeWindowActive, false);
  assert.equal(lastVisibilityState(harness).contentVisible, false);
}

async function assertPersistentWindowStaysVisibleAfterTrackingBlur(runtimePath) {
  const harness = createHarness(runtimePath);
  const runtime = await startRuntime(harness, {
    visibility: {
      mode: 'controlled',
      initialUserIntent: false,
      inactiveWindowBehavior: 'keep-window-visible',
    },
  });

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);
  assert.equal(runtime.getOverlayState().contentVisible, true);

  harness.emitTracking(blurEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);
  assert.equal(runtime.getOverlayState().windowVisible, true);
  assert.equal(runtime.getOverlayState().contentVisible, false);
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(lastVisibilityState(harness).contentVisible, false);
}

async function assertPersistentWindowStillHonorsUserIntentOff(runtimePath) {
  const harness = createHarness(runtimePath);
  const runtime = await startRuntime(harness, {
    visibility: {
      mode: 'controlled',
      initialUserIntent: false,
      inactiveWindowBehavior: 'keep-window-visible',
    },
  });

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  harness.emitTracking(blurEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', false);
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().contentVisible, false);
}

async function assertPersistentWindowCanOpenBeforeTargetFocus(runtimePath) {
  const harness = createHarness(runtimePath);
  const runtime = await startRuntime(harness, {
    visibility: {
      mode: 'controlled',
      initialUserIntent: true,
      inactiveWindowBehavior: 'keep-window-visible',
    },
  });

  assert.equal(harness.overlayWindow.isVisible(), true);
  assert.equal(runtime.getOverlayState().windowVisible, true);
  assert.equal(runtime.getOverlayState().contentVisible, false);
  assert.equal(runtime.getOverlayState().targetActive, false);
}

const tests = [
  assertImmediateTrackingBlurHidesControlledOverlay,
  assertCursorAfterBlurDoesNotForwardOrResurrect,
  assertBlurDuringGraceEventuallyHides,
  assertRuntimeWindowFocusKeepsOverlayVisibleUntilBlurred,
  assertRuntimeWindowMinimizeClearsStaleFocus,
  assertPersistentWindowStaysVisibleAfterTrackingBlur,
  assertPersistentWindowStillHonorsUserIntentOff,
  assertPersistentWindowCanOpenBeforeTargetFocus,
];

const runtimeTargets = [{ name: 'source', path: sourceRuntimePath }];
if (process.argv.includes('--include-generated')) {
  assert.ok(
    existsSync(generatedRuntimePath),
    `generated runtime does not exist: ${generatedRuntimePath}`,
  );
  runtimeTargets.push({ name: 'generated', path: generatedRuntimePath });
}

for (const runtimeTarget of runtimeTargets) {
  for (const test of tests) {
    await test(runtimeTarget.path);
  }
  console.log(
    `Validated ${tests.length} controlled visibility regression scenarios (${runtimeTarget.name}).`,
  );
}
