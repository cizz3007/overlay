const { app, BrowserWindow, screen, ipcMain } = require('electron');
const path = require('path');

const envPath = path.join(__dirname, '..', '.env');
require('dotenv').config({ path: envPath });

const stratumOverlay = require('./stratum-overlay-compat');

let overlayWindow;
let controlWindow;
let overlayReady = false;
let pendingBounds = null;
let inputMode = false;
let trackingStarted = false;
let overlayMouseIgnored = true;
let interactionGraceUntil = 0;

const DEV_SERVER_URL = 'http://localhost:3000';
const RENDERER_INDEX_PATH = path.join(__dirname, '..', 'dist', 'index.html');
const INTERACTION_GRACE_MS = 400;

function armInteractionGrace() {
  interactionGraceUntil = Date.now() + INTERACTION_GRACE_MS;
}

function loadRendererRoute(window, route) {
  if (app.isPackaged) {
    return window.loadFile(RENDERER_INDEX_PATH, { hash: `/${route}` });
  }

  return window.loadURL(`${DEV_SERVER_URL}/#/${route}`);
}

function syncOverlayPid() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return false;
  const pid = overlayWindow.webContents.getOSProcessId();
  if (!pid || pid <= 0) return false;
  stratumOverlay.setOverlayPid(pid);
  return true;
}

function createOverlayWindow() {
  overlayWindow = new BrowserWindow({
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
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.setFocusable(false);
  if (typeof stratumOverlay.setOverlayHwnd === 'function') {
    try {
      const hwndBuf = overlayWindow.getNativeWindowHandle();
      const hwnd = process.arch === 'x64'
        ? Number(hwndBuf.readBigInt64LE(0))
        : hwndBuf.readInt32LE(0);
      stratumOverlay.setOverlayHwnd(hwnd);
    } catch (e) {
      console.warn('[STRATUM-RS] Failed to set overlay HWND:', e);
    }
  }
  overlayWindow.webContents.on('did-finish-load', () => {
    overlayReady = true;
    syncOverlayPid();
    if (pendingBounds) {
      overlayWindow.setBounds(pendingBounds, false);
      overlayWindow.showInactive();
      overlayWindow.moveTop();
      pendingBounds = null;
    }
  });
  loadRendererRoute(overlayWindow, 'overlay');
  overlayWindow.hide();
}

function createWindows() {
  controlWindow = new BrowserWindow({
    width: 600, height: 400,
    title: "Stratum Dashboard",
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  loadRendererRoute(controlWindow, 'main');
  createOverlayWindow();
}

ipcMain.handle('overlay:set-ignore', (_event, ignore) => {
  if (!overlayWindow) return false;
  overlayMouseIgnored = !!ignore;
  if (!overlayMouseIgnored) {
    armInteractionGrace();
    overlayWindow.showInactive();
    overlayWindow.moveTop();
  }
  overlayWindow.setIgnoreMouseEvents(overlayMouseIgnored, { forward: true });
  return true;
});

ipcMain.handle('overlay:set-input-mode', (_event, enabled) => {
  if (!overlayWindow) return false;
  inputMode = !!enabled;
  if (inputMode) {
    armInteractionGrace();
  }
  overlayWindow.setFocusable(inputMode);
  if (inputMode) {
    overlayWindow.focus();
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

function toDIPRect(e) {
  // Native tracking reports physical screen coordinates. Electron window bounds expect DIP.
  const p1 = screen.screenToDipPoint({ x: e.x, y: e.y });
  const p2 = screen.screenToDipPoint({ x: e.x + e.width, y: e.y + e.height });
  const width = Math.round(p2.x - p1.x);
  const height = Math.round(p2.y - p1.y);

  if (width > 0 && height > 0) {
    return { x: Math.round(p1.x), y: Math.round(p1.y), width, height };
  }

  // Fallback: use raw values if DIP conversion results look invalid
  return {
    x: Math.round(e.x),
    y: Math.round(e.y),
    width: Math.round(e.width),
    height: Math.round(e.height),
  };
}

function applyOverlayBounds(bounds) {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }

  if (!overlayReady) {
    pendingBounds = bounds;
    return;
  }

  overlayWindow.setBounds(bounds, false);
  overlayWindow.showInactive();
  overlayWindow.moveTop();
}

function forwardOverlayEvent(event) {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }

  overlayWindow.webContents.send('stratum:event', event);
}

function handleTrackingEvent(event) {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }

  if (event.eventType === 'focus' || event.eventType === 'move') {
    const bounds = toDIPRect(event);
    if (bounds.width > 0 && bounds.height > 0) {
      applyOverlayBounds(bounds);
    }
  } else if (
    event.eventType === 'blur' &&
    !inputMode &&
    overlayMouseIgnored &&
    Date.now() >= interactionGraceUntil
  ) {
    overlayWindow.hide();
  }

  forwardOverlayEvent(event);
}

app.whenReady().then(() => {
  const isLicensed = stratumOverlay.init("64617461227465737440746573742e636f6d7c323032362d30332d333122d27a793b9159631012e330f5440083c34ac009ef511010b517c99116b9708f8f018240d2f82515d40338d60526986c53781ade9fbaebf64ac883b1a260bf6a07");
  console.log(`[STRATUM-RS] License verified: ${isLicensed ? "✅" : "❌"}`);
  createWindows();

  const targets = [
    { name: "메모장", mode: "contains" },
    { name: "마비노기 모바일", mode: "exact" },
    { name: "MapleStory", mode: "exact" },
    { name: "Brood War", mode: "exact" },
  ];

  const startTrackingOnce = () => {
    if (trackingStarted) return true;
    if (!syncOverlayPid()) return false;
    trackingStarted = true;

    stratumOverlay.startTracking(targets, handleTrackingEvent);
    return true;
  };

  if (!startTrackingOnce()) {
    const timer = setInterval(() => {
      if (startTrackingOnce()) clearInterval(timer);
    }, 200);
  }
});

app.on('window-all-closed', () => app.quit());

