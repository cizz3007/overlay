import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Module from 'node:module';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export function wait(ms = 0) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class FakeWebContents extends EventEmitter {
  constructor(ownerWindow) {
    super();
    this.ownerWindow = ownerWindow;
    this.sent = [];
    this.destroyed = false;
  }

  send(channel, payload) {
    this.sent.push({ channel, payload });
  }

  isDestroyed() {
    return this.destroyed;
  }

  getOSProcessId() {
    return 7000 + this.ownerWindow.id;
  }
}

export class FakeIpcMain extends EventEmitter {
  constructor() {
    super();
    this.handlers = new Map();
  }

  handle(channel, handler) {
    this.handlers.set(channel, handler);
  }

  invoke(channel, ...args) {
    return this.invokeFrom(null, channel, ...args);
  }

  invokeFrom(sender, channel, ...args) {
    const handler = this.handlers.get(channel);
    assert.ok(handler, `missing IPC handler: ${channel}`);
    return handler({ sender }, ...args);
  }

  sendFrom(sender, channel, ...args) {
    this.emit(channel, { sender }, ...args);
  }
}

export function createRuntimeHarness(runtimePath, options = {}) {
  const resolvedRuntimePath = path.resolve(runtimePath);
  const app = new EventEmitter();
  app.isPackaged = options.isPackaged === true;
  app.focusCalls = [];
  app.quitCalls = 0;
  app.whenReady = async () => {};
  app.focus = (...args) => {
    app.focusCalls.push(args);
  };
  app.quit = () => {
    app.quitCalls += 1;
  };

  const ipcMain = new FakeIpcMain();
  const windows = [];
  let nextWindowId = 0;
  let trackingCallback = null;

  class FakeBrowserWindow extends EventEmitter {
    constructor(windowOptions = {}) {
      super();
      this.id = ++nextWindowId;
      this.options = windowOptions;
      this.bounds = {
        x: windowOptions.x ?? 0,
        y: windowOptions.y ?? 0,
        width: windowOptions.width ?? 100,
        height: windowOptions.height ?? 100,
      };
      this.visible = true;
      this.minimized = false;
      this.focused = false;
      this.destroyed = false;
      this.boundsHistory = [];
      this.ignoreMouseEventsHistory = [];
      this.focusableHistory = [];
      this.alwaysOnTopHistory = [];
      this.visibleOnAllWorkspacesHistory = [];
      this.showInactiveCalls = 0;
      this.hideCalls = 0;
      this.moveTopCalls = 0;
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

    loadFile(file, loadOptions) {
      this.loadedFile = { file, options: loadOptions };
      queueMicrotask(() => this.webContents.emit('did-finish-load'));
      return Promise.resolve();
    }

    isDestroyed() {
      return this.destroyed;
    }

    destroy() {
      this.destroyed = true;
      this.webContents.destroyed = true;
      this.emit('closed');
    }

    getNativeWindowHandle() {
      const buffer = Buffer.alloc(8);
      buffer.writeBigInt64LE(BigInt(1000 + this.id));
      return buffer;
    }

    setBounds(bounds) {
      this.bounds = { ...this.bounds, ...bounds };
      this.boundsHistory.push({ ...this.bounds });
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
      this.showInactiveCalls += 1;
    }

    hide() {
      this.visible = false;
      this.hideCalls += 1;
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

    moveTop() {
      this.moveTopCalls += 1;
    }

    setAlwaysOnTop(...args) {
      this.alwaysOnTopHistory.push(args);
    }

    setVisibleOnAllWorkspaces(...args) {
      this.visibleOnAllWorkspacesHistory.push(args);
    }

    setIgnoreMouseEvents(...args) {
      this.ignoreMouseEventsHistory.push(args);
    }

    setFocusable(...args) {
      this.focusableHistory.push(args);
    }
  }

  const screenScale = options.screenScale ?? 1;
  const fakeElectron = {
    app,
    BrowserWindow: FakeBrowserWindow,
    ipcMain,
    screen: {
      screenToDipRect: (_display, rect) => ({
        x: rect.x / screenScale,
        y: rect.y / screenScale,
        width: rect.width / screenScale,
        height: rect.height / screenScale,
      }),
      screenToDipPoint: (point) => ({
        x: point.x / screenScale,
        y: point.y / screenScale,
      }),
      dipToScreenPoint: (point) => ({
        x: point.x * screenScale,
        y: point.y * screenScale,
      }),
      getCursorScreenPoint: () => options.cursorPoint ?? { x: 0, y: 0 },
      getDisplayNearestPoint: () =>
        options.nearestDisplay ?? { bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      ...(options.screen ?? {}),
    },
  };

  const stratumCalls = {
    init: [],
    setOverlayPid: [],
    setOverlayHwnd: [],
    focusLastTarget: 0,
    startTracking: [],
  };
  const stratumOverlay = {
    init: (...args) => {
      stratumCalls.init.push(args);
      return options.trackingReady ?? true;
    },
    setOverlayPid: (pid) => {
      stratumCalls.setOverlayPid.push(pid);
      return true;
    },
    setOverlayHwnd: (hwnd) => {
      stratumCalls.setOverlayHwnd.push(hwnd);
      return true;
    },
    focusLastTarget: () => {
      stratumCalls.focusLastTarget += 1;
      return options.focusLastTargetResult ?? true;
    },
    startTracking: (targets, callback) => {
      stratumCalls.startTracking.push(targets);
      trackingCallback = callback;
    },
    ...(options.chOverlay ?? {}),
  };

  const dxgiCalls = {
    init: 0,
    listDisplays: 0,
    samplePoint: [],
    sampleAverageColor: [],
    captureRegionRaw: [],
  };
  const dxgiColor = {
    init: () => {
      dxgiCalls.init += 1;
      return options.dxgiColorReady ?? false;
    },
    listDisplays: () => {
      dxgiCalls.listDisplays += 1;
      return options.displays ?? [];
    },
    samplePoint: (point) => {
      dxgiCalls.samplePoint.push(point);
      return options.samplePointResult ?? { r: 0, g: 0, b: 0, a: 255, hex: '#000000' };
    },
    sampleAverageColor: (region) => {
      dxgiCalls.sampleAverageColor.push(region);
      return options.sampleAverageColorResult ?? { r: 0, g: 0, b: 0, a: 255, hex: '#000000' };
    },
    captureRegionRaw: (region) => {
      dxgiCalls.captureRegionRaw.push(region);
      return (
        options.captureRegionRawResult ?? {
          width: region.width,
          height: region.height,
          stride: region.width * 4,
          pixelFormat: 'rgba',
          data: Buffer.alloc(region.width * region.height * 4),
        }
      );
    },
    ...(options.dxgiColor ?? {}),
  };

  const integrity = {
    verifyPackagedArtifacts:
      options.verifyPackagedArtifacts ?? (() => ({ verified: false, fileCount: 0 })),
  };
  const license = {
    resolveLicense:
      options.resolveLicense ?? (async () => ({ licenseKey: null, verified: false })),
  };

  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') {
      return fakeElectron;
    }
    if (parent?.filename === resolvedRuntimePath && request === './ch-overlay-bridge') {
      return stratumOverlay;
    }
    if (
      parent?.filename === resolvedRuntimePath &&
      (request === './screen-color-bridge' || request === './dxgi-color-bridge')
    ) {
      return dxgiColor;
    }
    if (parent?.filename === resolvedRuntimePath && request === './integrity') {
      return integrity;
    }
    if (parent?.filename === resolvedRuntimePath && request === './license') {
      return license;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[require.resolve(resolvedRuntimePath)];
    const runtimeModule = require(resolvedRuntimePath);

    return {
      app,
      fakeElectron,
      ipcMain,
      runtimeModule,
      windows,
      stratumCalls,
      dxgiCalls,
      stratumOverlay,
      dxgiColor,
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
      get trackingCallback() {
        return trackingCallback;
      },
    };
  } finally {
    Module._load = originalLoad;
  }
}

export async function startRuntime(harness, options = {}) {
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

  const startResult = await runtime.start();
  await wait();
  return { runtime, startResult };
}

export function focusEvent(overrides = {}) {
  return {
    eventType: 'focus',
    targetName: 'Game',
    x: 10,
    y: 20,
    width: 800,
    height: 600,
    ...overrides,
  };
}

export function moveEvent(overrides = {}) {
  return {
    eventType: 'move',
    targetName: 'Game',
    x: 12,
    y: 24,
    width: 800,
    height: 600,
    ...overrides,
  };
}

export function blurEvent(overrides = {}) {
  return {
    eventType: 'blur',
    targetName: '',
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    ...overrides,
  };
}

export function cursorEvent(overrides = {}) {
  return {
    eventType: 'cursor',
    targetName: 'Game',
    x: 12,
    y: 24,
    width: 0,
    height: 0,
    ...overrides,
  };
}

export function lastVisibilityState(harness) {
  const visibilityEvents = harness.overlayWindow.webContents.sent.filter(
    (message) => message.payload?.type === 'overlay:visibility-state',
  );
  assert.ok(visibilityEvents.length > 0, 'expected at least one visibility-state event');
  return visibilityEvents[visibilityEvents.length - 1].payload.state;
}
