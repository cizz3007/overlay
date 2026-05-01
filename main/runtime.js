const { app, BrowserWindow, screen, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const stratumOverlay = require('./ch-overlay-bridge');
const dxgiColor = require('./dxgi-color-bridge');
const { verifyPackagedArtifacts } = require('./integrity');
const { resolveLicense } = require('./license');

const DEFAULT_DEV_SERVER_URL = 'http://localhost:3000';
const DEFAULT_CONTROL_ROUTE = 'main';
const DEFAULT_OVERLAY_ROUTE = 'overlay';
const DEFAULT_INTERACTION_GRACE_MS = 400;
const DEFAULT_CONTROL_WINDOW_TITLE = '마비노기 모바일 오버레이';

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

function normalizeInteger(value, fallback = 0) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    return fallback;
  }

  return Math.trunc(numericValue);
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
    verifyIntegrity: userOptions.verifyIntegrity !== false,
    requireSignedIntegrity: userOptions.requireSignedIntegrity === true,
    integrityPublicKey: userOptions.integrityPublicKey,
    integrityManifestPath: userOptions.integrityManifestPath,
    license: userOptions.license ?? null,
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
    dxgiColorEnabled: false,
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

  function getSenderWindow(sender) {
    return BrowserWindow.fromWebContents(sender) || state.controlWindow || state.overlayWindow;
  }

  function resolveClientPointToScreen(sender, point = {}) {
    const hostWindow = getSenderWindow(sender);
    if (!hostWindow || hostWindow.isDestroyed()) {
      throw new Error('No BrowserWindow available for client point conversion.');
    }

    const contentBounds = hostWindow.getContentBounds();
    const clientX = Number(point.x);
    const clientY = Number(point.y);
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      throw new TypeError('client point must contain finite x/y values');
    }

    return screen.dipToScreenPoint({
      x: contentBounds.x + clientX,
      y: contentBounds.y + clientY,
    });
  }

  function resolveClientRegionToScreen(sender, region = {}) {
    const hostWindow = getSenderWindow(sender);
    if (!hostWindow || hostWindow.isDestroyed()) {
      throw new Error('No BrowserWindow available for client region conversion.');
    }

    const contentBounds = hostWindow.getContentBounds();
    const x = Number(region.x);
    const y = Number(region.y);
    const width = Number(region.width);
    const height = Number(region.height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
      throw new TypeError('client region must contain finite x/y/width/height values');
    }

    const topLeft = screen.dipToScreenPoint({
      x: contentBounds.x + x,
      y: contentBounds.y + y,
    });
    const bottomRight = screen.dipToScreenPoint({
      x: contentBounds.x + x + width,
      y: contentBounds.y + y + height,
    });

    return {
      x: normalizeInteger(topLeft.x),
      y: normalizeInteger(topLeft.y),
      width: Math.max(1, normalizeInteger(bottomRight.x) - normalizeInteger(topLeft.x)),
      height: Math.max(1, normalizeInteger(bottomRight.y) - normalizeInteger(topLeft.y)),
    };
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

  function normalizeDIPRect(rect) {
    const x = Math.round(Number(rect?.x));
    const y = Math.round(Number(rect?.y));
    const width = Math.round(Number(rect?.width));
    const height = Math.round(Number(rect?.height));

    if (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0
    ) {
      return { x, y, width, height };
    }

    return null;
  }

  function fallbackPhysicalRect(rect) {
    return {
      x: normalizeInteger(rect.x),
      y: normalizeInteger(rect.y),
      width: Math.max(1, normalizeInteger(rect.width, 1)),
      height: Math.max(1, normalizeInteger(rect.height, 1)),
    };
  }

  function physicalScreenRectFromEvent(event) {
    return {
      x: normalizeInteger(event.x),
      y: normalizeInteger(event.y),
      width: Math.max(1, normalizeInteger(event.width, 1)),
      height: Math.max(1, normalizeInteger(event.height, 1)),
    };
  }

  function toDIPRect(event) {
    const physicalRect = physicalScreenRectFromEvent(event);

    if (typeof screen.screenToDipRect === 'function') {
      try {
        const dipRect = normalizeDIPRect(screen.screenToDipRect(null, physicalRect));
        if (dipRect) {
          return dipRect;
        }
      } catch {
        // Fall through to point conversion for Electron builds with stricter argument handling.
      }
    }

    const p1 = screen.screenToDipPoint({ x: physicalRect.x, y: physicalRect.y });
    const p2 = screen.screenToDipPoint({
      x: physicalRect.x + physicalRect.width,
      y: physicalRect.y + physicalRect.height,
    });

    const pointConvertedRect = normalizeDIPRect({
      x: p1.x,
      y: p1.y,
      width: p2.x - p1.x,
      height: p2.y - p1.y,
    });

    return pointConvertedRect || fallbackPhysicalRect(physicalRect);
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

    ipcMain.handle('dxgi-color:is-ready', () => {
      return state.dxgiColorEnabled;
    });

    ipcMain.handle('dxgi-color:list-displays', () => {
      return dxgiColor.listDisplays();
    });

    ipcMain.handle('dxgi-color:sample-client-point', (event, point) => {
      const screenPoint = resolveClientPointToScreen(event.sender, point);
      return {
        screenPoint,
        color: dxgiColor.samplePoint(screenPoint),
      };
    });

    ipcMain.handle('dxgi-color:sample-point', (_event, point) => {
      return dxgiColor.samplePoint(point);
    });

    ipcMain.handle('dxgi-color:sample-client-average-color', (event, region) => {
      const screenRegion = resolveClientRegionToScreen(event.sender, region);
      return {
        screenRegion,
        color: dxgiColor.sampleAverageColor(screenRegion),
      };
    });

    ipcMain.handle('dxgi-color:sample-average-color', (_event, region) => {
      return dxgiColor.sampleAverageColor(region);
    });

    ipcMain.handle('dxgi-color:capture-client-region-raw', (event, region = {}) => {
      const screenRegion = resolveClientRegionToScreen(event.sender, region);
      return {
        clientRegion: {
          x: normalizeInteger(region.x),
          y: normalizeInteger(region.y),
          width: Math.max(1, normalizeInteger(region.width)),
          height: Math.max(1, normalizeInteger(region.height)),
        },
        screenRegion,
        capture: dxgiColor.captureRegionRaw(screenRegion),
      };
    });

    ipcMain.handle('dxgi-color:capture-region-raw', (_event, region) => {
      return dxgiColor.captureRegionRaw(region);
    });

    ipcMain.handle('window:set-content-size', (event, size = {}) => {
      const hostWindow = getSenderWindow(event.sender);
      if (!hostWindow || hostWindow.isDestroyed()) {
        throw new Error('No BrowserWindow available to resize.');
      }

      const width = Math.max(100, normalizeInteger(size.width, hostWindow.getContentBounds().width));
      const height = Math.max(100, normalizeInteger(size.height, hostWindow.getContentBounds().height));
      hostWindow.setContentSize(width, height);
      return hostWindow.getContentBounds();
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

    state.startPromise = app.whenReady().then(async () => {
      loadEnvFile(options.envPath);

      if (options.verifyIntegrity) {
        const integrity = verifyPackagedArtifacts(__dirname, {
          integrityManifestPath: options.integrityManifestPath,
          integrityPublicKey: options.integrityPublicKey,
          requireSignedIntegrity: options.requireSignedIntegrity,
        });

        if (integrity.verified) {
          console.log(
            `[CH-OVERLAY] integrity: verified ${integrity.fileCount} files${
              integrity.signatureVerified ? ' (signature)' : ''
            }`,
          );
        }
      }

      const licenseResult = await resolveLicense(__dirname, options.license || {});
      const trackingReady = stratumOverlay.init(licenseResult.licenseKey || undefined);
      const dxgiColorReady = dxgiColor.init();
      state.trackingEnabled = trackingReady;
      state.dxgiColorEnabled = dxgiColorReady;

      if (options.logNativeStatus) {
        if (options.license) {
          const licenseStatus = licenseResult.verified ? 'verified' : licenseResult.source || 'none';
          console.log(`[CH-OVERLAY] license: ${licenseStatus}`);
        }
        const status = trackingReady ? '✅' : '❌';
        console.log(`[CH-OVERLAY] ch-overlay-node: ${status}`);
        const dxgiStatus = dxgiColorReady ? '✅' : '❌';
        console.log(`[DXGI-COLOR] dxgi-color-node: ${dxgiStatus}`);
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
        dxgiColorReady,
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

function processTracking(options) {
  return createOverlayRuntime(options).start();
}

module.exports = {
  DEFAULT_INTERACTION_GRACE_MS,
  createOverlayRuntime,
  resolvePreloadPath,
  processTracking,
};
