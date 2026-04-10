const { app, BrowserWindow, screen, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const stratumOverlay = require('./stratum-overlay-compat');

const DEFAULT_DEV_SERVER_URL = 'http://localhost:3000';
const DEFAULT_CONTROL_ROUTE = 'main';
const DEFAULT_OVERLAY_ROUTE = 'overlay';
const DEFAULT_INTERACTION_GRACE_MS = 400;
const DEFAULT_CONTROL_WINDOW_TITLE = 'Stratum Dashboard';

let activeRuntime = null;
let runtimeCounter = 0;

function loadEnvFile(envPath) {
  if (!envPath || !fs.existsSync(envPath)) {
    return;
  }

  require('dotenv').config({ path: envPath });
}

function resolvePreloadPath() {
  const candidates = ['preload.cjs', 'preload.js'];

  for (const candidate of candidates) {
    const candidatePath = path.join(__dirname, candidate);
    if (fs.existsSync(candidatePath)) {
      return candidatePath;
    }
  }

  return path.join(__dirname, 'preload.js');
}

function resolveRendererOptions(renderer = {}) {
  return {
    devServerUrl: renderer.devServerUrl ?? DEFAULT_DEV_SERVER_URL,
    distIndexPath: renderer.distIndexPath ?? path.join(process.cwd(), 'dist', 'index.html'),
    controlRoute: renderer.controlRoute ?? DEFAULT_CONTROL_ROUTE,
    overlayRoute: renderer.overlayRoute ?? DEFAULT_OVERLAY_ROUTE,
  };
}

function getWindowHandleNumber(window) {
  const hwndBuffer = window.getNativeWindowHandle();
  return process.arch === 'x64'
    ? Number(hwndBuffer.readBigInt64LE(0))
    : hwndBuffer.readInt32LE(0);
}

function createOverlayRuntime(userOptions = {}) {
  const runtimeId = `overlay-runtime-${++runtimeCounter}`;
  const options = {
    envPath: userOptions.envPath,
    targets: Array.isArray(userOptions.targets) ? userOptions.targets : [],
    renderer: resolveRendererOptions(userOptions.renderer),
    interactionGraceMs: userOptions.interactionGraceMs ?? DEFAULT_INTERACTION_GRACE_MS,
    controlWindowTitle: userOptions.controlWindowTitle ?? DEFAULT_CONTROL_WINDOW_TITLE,
    controlWindowOptions: userOptions.controlWindowOptions ?? {},
    overlayWindowOptions: userOptions.overlayWindowOptions ?? {},
    quitOnAllWindowsClosed: userOptions.quitOnAllWindowsClosed !== false,
    logNativeStatus:
      userOptions.logNativeStatus !== false && userOptions.logLicenseStatus !== false,
  };

  const preloadPath = resolvePreloadPath();
  const state = {
    overlayWindow: null,
    controlWindow: null,
    overlayReady: false,
    pendingBounds: null,
    inputMode: false,
    trackingStarted: false,
    overlayMouseIgnored: true,
    interactionGraceUntil: 0,
    startPromise: null,
    trackingEnabled: false,
  };

  function armInteractionGrace() {
    state.interactionGraceUntil = Date.now() + options.interactionGraceMs;
  }

  function loadRendererRoute(window, route) {
    if (app.isPackaged || !options.renderer.devServerUrl) {
      return window.loadFile(options.renderer.distIndexPath, { hash: `/${route}` });
    }

    return window.loadURL(`${options.renderer.devServerUrl}/#/${route}`);
  }

  function syncOverlayPid() {
    if (!state.overlayWindow || state.overlayWindow.isDestroyed()) {
      return false;
    }

    const pid = state.overlayWindow.webContents.getOSProcessId();
    if (!pid || pid <= 0) {
      return false;
    }

    stratumOverlay.setOverlayPid(pid);
    return true;
  }

  function toDIPRect(event) {
    const p1 = screen.screenToDipPoint({ x: event.x, y: event.y });
    const p2 = screen.screenToDipPoint({ x: event.x + event.width, y: event.y + event.height });
    const width = Math.round(p2.x - p1.x);
    const height = Math.round(p2.y - p1.y);

    if (width > 0 && height > 0) {
      return { x: Math.round(p1.x), y: Math.round(p1.y), width, height };
    }

    return {
      x: Math.round(event.x),
      y: Math.round(event.y),
      width: Math.round(event.width),
      height: Math.round(event.height),
    };
  }

  function applyOverlayBounds(bounds) {
    if (!state.overlayWindow || state.overlayWindow.isDestroyed()) {
      return;
    }

    if (!state.overlayReady) {
      state.pendingBounds = bounds;
      return;
    }

    state.overlayWindow.setBounds(bounds, false);
    state.overlayWindow.showInactive();
    state.overlayWindow.moveTop();
  }

  function forwardOverlayEvent(event) {
    if (!state.overlayWindow || state.overlayWindow.isDestroyed()) {
      return;
    }

    state.overlayWindow.webContents.send('stratum:event', event);
  }

  function handleTrackingEvent(event) {
    if (!state.overlayWindow || state.overlayWindow.isDestroyed()) {
      return;
    }

    if (event.eventType === 'focus' || event.eventType === 'move') {
      const bounds = toDIPRect(event);
      if (bounds.width > 0 && bounds.height > 0) {
        applyOverlayBounds(bounds);
      }
    } else if (
      event.eventType === 'blur' &&
      !state.inputMode &&
      state.overlayMouseIgnored &&
      Date.now() >= state.interactionGraceUntil
    ) {
      state.overlayWindow.hide();
    }

    forwardOverlayEvent(event);
  }

  function ensureRuntimeOwnership() {
    if (activeRuntime && activeRuntime !== runtimeId) {
      throw new Error('Only one overlay runtime can be active in a process.');
    }

    activeRuntime = runtimeId;
  }

  function registerIpcHandlers() {
    ensureRuntimeOwnership();

    ipcMain.handle('overlay:set-ignore', (_event, ignore) => {
      if (!state.overlayWindow) return false;
      state.overlayMouseIgnored = !!ignore;
      if (!state.overlayMouseIgnored) {
        armInteractionGrace();
        state.overlayWindow.showInactive();
        state.overlayWindow.moveTop();
      }
      state.overlayWindow.setIgnoreMouseEvents(state.overlayMouseIgnored, { forward: true });
      return true;
    });

    ipcMain.handle('overlay:set-input-mode', (_event, enabled) => {
      if (!state.overlayWindow) return false;
      state.inputMode = !!enabled;
      if (state.inputMode) {
        armInteractionGrace();
      }
      state.overlayWindow.setFocusable(state.inputMode);
      if (state.inputMode) {
        state.overlayWindow.focus();
      }
      return true;
    });

    ipcMain.handle('overlay:focus-last-target', () => {
      return stratumOverlay.focusLastTarget();
    });

    ipcMain.on('overlay:debug-log', (_event, payload) => {
      if (!payload || typeof payload !== 'object') {
        return;
      }

      const { channel = 'renderer', ...rest } = payload;
      console.log(`[OVERLAY:${channel}]`, JSON.stringify(rest));
    });
  }

  function createControlWindow() {
    const webPreferences = {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      ...(options.controlWindowOptions.webPreferences ?? {}),
    };

    state.controlWindow = new BrowserWindow({
      width: 600,
      height: 400,
      title: options.controlWindowTitle,
      ...options.controlWindowOptions,
      webPreferences,
    });

    loadRendererRoute(state.controlWindow, options.renderer.controlRoute);
  }

  function createOverlayWindow() {
    const webPreferences = {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      ...(options.overlayWindowOptions.webPreferences ?? {}),
    };

    state.overlayWindow = new BrowserWindow({
      width: 10,
      height: 10,
      x: 0,
      y: 0,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      focusable: true,
      hasShadow: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreenable: false,
      backgroundColor: '#00000000',
      ...options.overlayWindowOptions,
      webPreferences,
    });

    state.overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    state.overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    state.overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    state.overlayWindow.setFocusable(false);

    if (typeof stratumOverlay.setOverlayHwnd === 'function') {
      try {
        stratumOverlay.setOverlayHwnd(getWindowHandleNumber(state.overlayWindow));
      } catch (error) {
        console.warn('[CH-OVERLAY] Failed to set overlay HWND:', error);
      }
    }

    state.overlayWindow.webContents.on('did-finish-load', () => {
      state.overlayReady = true;
      syncOverlayPid();
      if (state.pendingBounds) {
        state.overlayWindow.setBounds(state.pendingBounds, false);
        state.overlayWindow.showInactive();
        state.overlayWindow.moveTop();
        state.pendingBounds = null;
      }
    });

    loadRendererRoute(state.overlayWindow, options.renderer.overlayRoute);
    state.overlayWindow.hide();
  }

  function createWindows() {
    createControlWindow();
    createOverlayWindow();
  }

  function startTracking() {
    if (!options.targets.length) {
      return;
    }

    if (!state.trackingEnabled) {
      console.warn(
        '[CH-OVERLAY] Tracking skipped: need Windows and built native module (npm run build:ch-overlay).',
      );
      return;
    }

    const startTrackingOnce = () => {
      if (state.trackingStarted) return true;
      if (!syncOverlayPid()) return false;
      try {
        stratumOverlay.startTracking(options.targets, handleTrackingEvent);
        state.trackingStarted = true;
        return true;
      } catch (error) {
        console.error('[CH-OVERLAY] startTracking failed:', error);
        return false;
      }
    };

    if (!startTrackingOnce()) {
      const timer = setInterval(() => {
        if (startTrackingOnce()) {
          clearInterval(timer);
        }
      }, 200);
    }
  }

  function start() {
    if (state.startPromise) {
      return state.startPromise;
    }

    state.startPromise = app.whenReady().then(() => {
      loadEnvFile(options.envPath);

      const trackingReady = stratumOverlay.init();
      state.trackingEnabled = trackingReady;

      if (options.logNativeStatus) {
        const status = trackingReady ? '✅' : '❌';
        console.log(`[CH-OVERLAY] ch-overlay-node: ${status}`);
      }

      registerIpcHandlers();
      createWindows();
      startTracking();

      if (options.quitOnAllWindowsClosed) {
        app.once('window-all-closed', () => app.quit());
      }

      return {
        controlWindow: state.controlWindow,
        overlayWindow: state.overlayWindow,
        trackingReady,
        preloadPath,
      };
    });

    return state.startPromise;
  }

  function getWindows() {
    return {
      controlWindow: state.controlWindow,
      overlayWindow: state.overlayWindow,
    };
  }

  return {
    start,
    getWindows,
    getPreloadPath: () => preloadPath,
  };
}

function startOverlayRuntime(options) {
  return createOverlayRuntime(options).start();
}

module.exports = {
  DEFAULT_INTERACTION_GRACE_MS,
  createOverlayRuntime,
  resolvePreloadPath,
  startOverlayRuntime,
};
