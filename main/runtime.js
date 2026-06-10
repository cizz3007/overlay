const { app, BrowserWindow, screen, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const stratumOverlay = require('./ch-overlay-bridge');
const screenColor = require('./screen-color-bridge');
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

function resolveVisibilityOptions(visibility = {}) {
  const mode = visibility.mode === 'controlled' ? 'controlled' : 'auto';
  const inactiveWindowBehavior =
    visibility.inactiveWindowBehavior === 'keep-window-visible'
      ? 'keep-window-visible'
      : 'hide-window';

  return {
    mode,
    initialUserIntent: visibility.initialUserIntent === true,
    inactiveWindowBehavior,
    canShow: typeof visibility.canShow === 'function' ? visibility.canShow : null,
    canHide: typeof visibility.canHide === 'function' ? visibility.canHide : null,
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
    visibility: resolveVisibilityOptions(userOptions.visibility),
  };

  const preloadPath = resolvePreloadPath();
  const state = {
    overlayWindow: null,
    controlWindow: null,
    overlayReady: false,
    pendingBounds: null,
    pendingShow: false,
    pendingWindowShow: false,
    lastBounds: null,
    inputMode: false,
    trackingStarted: false,
    overlayMouseIgnored: true,
    interactionGraceUntil: 0,
    startPromise: null,
    trackingEnabled: false,
    dxgiColorEnabled: false,
    userIntent: options.visibility.initialUserIntent,
    contentVisible: false,
    targetActive: false,
    runtimeWindowActive: false,
    focusedRuntimeWindowIds: new Set(),
    deferredVisibilitySyncTimer: null,
  };

  function armInteractionGrace() {
    state.interactionGraceUntil = Date.now() + options.interactionGraceMs;
  }

  function isOverlayAvailable() {
    return !!state.overlayWindow && !state.overlayWindow.isDestroyed();
  }

  function defaultCanShow() {
    if (options.visibility.mode === 'controlled') {
      return state.userIntent && (state.targetActive || state.runtimeWindowActive);
    }

    return true;
  }

  function shouldKeepWindowVisibleWhileInactive() {
    return (
      options.visibility.mode === 'controlled' &&
      options.visibility.inactiveWindowBehavior === 'keep-window-visible' &&
      state.userIntent &&
      !state.targetActive &&
      !state.runtimeWindowActive
    );
  }

  function getOverlayState() {
    const overlayAvailable = isOverlayAvailable();
    const actualVisible = overlayAvailable ? state.overlayWindow.isVisible() : false;

    return {
      mode: options.visibility.mode,
      inactiveWindowBehavior: options.visibility.inactiveWindowBehavior,
      visible: actualVisible,
      windowVisible: actualVisible,
      contentVisible: state.contentVisible,
      userIntent: state.userIntent,
      targetActive: state.targetActive,
      gameActive: state.targetActive,
      runtimeWindowActive: state.runtimeWindowActive,
      effectiveVisible: actualVisible,
      exists: overlayAvailable,
      overlayReady: state.overlayReady,
      inputMode: state.inputMode,
      overlayMouseIgnored: state.overlayMouseIgnored,
    };
  }

  function getCompatOverlayState() {
    return {
      ...getOverlayState(),
      visible: state.userIntent,
      effectiveVisible: isOverlayAvailable() ? state.overlayWindow.isVisible() : false,
    };
  }

  function callVisibilityCallback(callback, fallback, reason, event) {
    if (!callback) {
      return fallback;
    }

    try {
      return callback(getOverlayState(), reason, event) !== false && fallback;
    } catch (error) {
      console.warn('[CH-OVERLAY] visibility callback failed:', error);
      return fallback;
    }
  }

  function canShowOverlay(reason, event) {
    const canShow = callVisibilityCallback(options.visibility.canShow, defaultCanShow(), reason, event);
    state.contentVisible = canShow;
    return canShow;
  }

  function canHideOverlay(reason, event) {
    const fallback = options.visibility.mode === 'controlled' ? !canShowOverlay(reason, event) : true;
    return callVisibilityCallback(options.visibility.canHide, fallback, reason, event);
  }

  function sendRuntimeEvent(payload) {
    for (const window of [state.controlWindow, state.overlayWindow]) {
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
        continue;
      }

      window.webContents.send('stratum:event', payload);
    }
  }

  function broadcastVisibilityState(reason) {
    const overlayState = getOverlayState();
    sendRuntimeEvent({
      type: 'overlay:visibility-state',
      reason,
      state: overlayState,
    });
    sendRuntimeEvent({ type: 'iride:overlay-visibility', visible: state.userIntent });
    sendRuntimeEvent({ type: 'iride:game-active', active: state.targetActive });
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

  function rectsEqual(left, right) {
    return (
      !!left &&
      !!right &&
      left.x === right.x &&
      left.y === right.y &&
      left.width === right.width &&
      left.height === right.height
    );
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

  function applyLastBounds() {
    if (!isOverlayAvailable() || !state.overlayReady || !state.lastBounds) {
      return false;
    }

    state.overlayWindow.setBounds(state.lastBounds, false);
    return true;
  }

  function applyFallbackBounds() {
    if (!isOverlayAvailable()) {
      return false;
    }

    const currentBounds = state.overlayWindow.getBounds();
    if (currentBounds.width > 32 && currentBounds.height > 32) {
      return false;
    }

    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint);
    state.overlayWindow.setBounds(display.bounds, false);
    return true;
  }

  function showOverlay(reason, event, showOptions = {}) {
    if (!isOverlayAvailable()) {
      return false;
    }

    if (!canShowOverlay(reason, event)) {
      return false;
    }

    if (!state.overlayReady) {
      state.pendingShow = true;
      return false;
    }

    state.pendingWindowShow = false;
    const shouldApplyBounds = showOptions.applyBounds !== false;
    if (shouldApplyBounds && !applyLastBounds()) {
      applyFallbackBounds();
    }
    state.overlayWindow.showInactive();
    state.overlayWindow.moveTop();
    return true;
  }

  function showOverlayWindow() {
    if (!isOverlayAvailable()) {
      return false;
    }

    if (!state.overlayReady) {
      state.pendingWindowShow = true;
      return false;
    }

    if (!applyLastBounds()) {
      applyFallbackBounds();
    }
    state.overlayWindow.showInactive();
    state.overlayWindow.moveTop();
    return true;
  }

  function hideOverlay(reason, event) {
    if (!isOverlayAvailable() || !canHideOverlay(reason, event)) {
      return false;
    }

    state.pendingShow = false;
    state.contentVisible = false;
    if (shouldKeepWindowVisibleWhileInactive()) {
      return showOverlayWindow();
    }

    state.pendingWindowShow = false;
    state.overlayWindow.hide();
    return true;
  }

  function syncOverlayVisibility(reason, event) {
    if (canShowOverlay(reason, event)) {
      showOverlay(reason, event);
      return;
    }

    hideOverlay(reason, event);
  }

  function clearDeferredVisibilitySync() {
    if (!state.deferredVisibilitySyncTimer) {
      return;
    }

    clearTimeout(state.deferredVisibilitySyncTimer);
    state.deferredVisibilitySyncTimer = null;
  }

  function scheduleDeferredVisibilitySync(reason, event) {
    if (options.visibility.mode !== 'controlled') {
      return;
    }

    clearDeferredVisibilitySync();
    const delay = Math.max(0, state.interactionGraceUntil - Date.now());
    state.deferredVisibilitySyncTimer = setTimeout(() => {
      state.deferredVisibilitySyncTimer = null;
      if (!isOverlayAvailable() || state.targetActive) {
        return;
      }
      const deferredReason = `${reason}:deferred`;
      syncOverlayVisibility(deferredReason, event);
      broadcastVisibilityState(deferredReason);
    }, delay);

    if (typeof state.deferredVisibilitySyncTimer.unref === 'function') {
      state.deferredVisibilitySyncTimer.unref();
    }
  }

  function applyOverlayBounds(bounds, reason, event) {
    if (!isOverlayAvailable()) {
      return;
    }

    const boundsChanged = !rectsEqual(state.lastBounds, bounds);
    state.lastBounds = bounds;

    if (!state.overlayReady) {
      state.pendingBounds = bounds;
      const pendingShow = canShowOverlay(reason, event);
      state.pendingShow = pendingShow;
      state.pendingWindowShow = !pendingShow && shouldKeepWindowVisibleWhileInactive();
      return;
    }

    if (!canShowOverlay(reason, event)) {
      hideOverlay(reason, event);
      return;
    }

    if (boundsChanged) {
      state.overlayWindow.setBounds(bounds, false);
    }
    showOverlay(reason, event, { applyBounds: false });
  }

  function forwardOverlayEvent(event) {
    if (!isOverlayAvailable()) {
      return;
    }

    state.overlayWindow.webContents.send('stratum:event', event);
  }

  function setOverlayVisibilityIntent(visible, reason = 'set-user-intent') {
    const next = !!visible;
    const changed = state.userIntent !== next;
    state.userIntent = next;
    if (options.visibility.mode === 'controlled') {
      syncOverlayVisibility(reason);
    } else if (next) {
      showOverlay(reason);
    } else {
      hideOverlay(reason);
    }
    if (changed) {
      broadcastVisibilityState(reason);
    }

    return getOverlayState();
  }

  function toggleOverlayVisibility(reason = 'toggle-user-intent') {
    return setOverlayVisibilityIntent(!state.userIntent, reason);
  }

  function setTargetActive(active, reason, event, sync = true, shouldBroadcast = true) {
    const next = !!active;
    const changed = state.targetActive !== next;
    state.targetActive = next;
    if (next) {
      clearDeferredVisibilitySync();
    }
    if (sync && options.visibility.mode === 'controlled') {
      syncOverlayVisibility(reason, event);
    }
    if (changed && shouldBroadcast) {
      broadcastVisibilityState(reason);
    }
    return changed;
  }

  function updateRuntimeWindowActive(reason) {
    const next = state.focusedRuntimeWindowIds.size > 0;
    const changed = state.runtimeWindowActive !== next;
    state.runtimeWindowActive = next;
    if (changed) {
      if (options.visibility.mode === 'controlled') {
        syncOverlayVisibility(reason);
      }
      broadcastVisibilityState(reason);
    }
  }

  function forceFocusOverlay(reason = 'force-focus-overlay') {
    if (!isOverlayAvailable() || !showOverlay(reason)) {
      return false;
    }

    state.overlayWindow.focus();
    if (typeof app.focus === 'function') {
      app.focus({ steal: true });
    }
    return true;
  }

  function handleTrackingEvent(event) {
    if (!isOverlayAvailable()) {
      return;
    }

    if (event.eventType === 'cursor' && !state.targetActive) {
      return;
    }

    if (event.eventType === 'focus' || event.eventType === 'move') {
      let targetActiveChanged = false;
      if (event.eventType === 'focus') {
        targetActiveChanged = setTargetActive(true, 'tracking-focus', event, false, false);
      }
      const bounds = toDIPRect(event);
      if (bounds.width > 0 && bounds.height > 0) {
        applyOverlayBounds(bounds, `tracking-${event.eventType}`, event);
      }
      if (targetActiveChanged) {
        broadcastVisibilityState('tracking-focus');
      }
    } else if (event.eventType === 'blur') {
      const targetActiveChanged = setTargetActive(false, 'tracking-blur', event, false, false);
      if (
        !state.inputMode &&
        state.overlayMouseIgnored &&
        Date.now() >= state.interactionGraceUntil
      ) {
        if (options.visibility.mode === 'controlled') {
          syncOverlayVisibility('tracking-blur', event);
        } else {
          hideOverlay('tracking-blur', event);
        }
      } else {
        scheduleDeferredVisibilitySync('tracking-blur', event);
      }
      if (targetActiveChanged) {
        broadcastVisibilityState('tracking-blur');
      }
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
        showOverlay('set-ignore=false');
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
      if (state.inputMode && canShowOverlay('set-input-mode=true')) {
        state.overlayWindow.focus();
      }
      return true;
    });

    ipcMain.handle('overlay:focus-last-target', () => {
      return stratumOverlay.focusLastTarget();
    });

    ipcMain.handle('overlay:visibility:get-state', () => {
      return getOverlayState();
    });

    ipcMain.handle('overlay:visibility:get-compat-state', () => {
      return getCompatOverlayState();
    });

    ipcMain.handle('overlay:visibility:set-user-intent', (_event, visible) => {
      return setOverlayVisibilityIntent(visible, 'renderer-set-user-intent');
    });

    ipcMain.handle('overlay:visibility:toggle-user-intent', () => {
      return toggleOverlayVisibility('renderer-toggle-user-intent');
    });

    ipcMain.handle('overlay:visibility:force-focus-overlay', () => {
      return forceFocusOverlay('renderer-force-focus-overlay');
    });

    ipcMain.on('overlay:visibility:notify-target-active', (_event, active) => {
      setTargetActive(active, `renderer-target-active=${!!active}`);
    });

    ipcMain.handle('dxgi-color:is-ready', () => {
      return state.dxgiColorEnabled;
    });

    ipcMain.handle('dxgi-color:list-displays', () => {
      return screenColor.listDisplays();
    });

    ipcMain.handle('dxgi-color:sample-client-point', (event, point) => {
      const screenPoint = resolveClientPointToScreen(event.sender, point);
      return {
        screenPoint,
        color: screenColor.samplePoint(screenPoint),
      };
    });

    ipcMain.handle('dxgi-color:sample-point', (_event, point) => {
      return screenColor.samplePoint(point);
    });

    ipcMain.handle('dxgi-color:sample-client-average-color', (event, region) => {
      const screenRegion = resolveClientRegionToScreen(event.sender, region);
      return {
        screenRegion,
        color: screenColor.sampleAverageColor(screenRegion),
      };
    });

    ipcMain.handle('dxgi-color:sample-average-color', (_event, region) => {
      return screenColor.sampleAverageColor(region);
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
        capture: screenColor.captureRegionRaw(screenRegion),
      };
    });

    ipcMain.handle('dxgi-color:capture-region-raw', (_event, region) => {
      return screenColor.captureRegionRaw(region);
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

  function bindRuntimeWindowFocus(window, role) {
    const id = window.id;
    const focusReason = `${role}-window-focus`;
    const blurReason = `${role}-window-blur`;
    const hideReason = `${role}-window-hide`;
    const minimizeReason = `${role}-window-minimize`;
    const closedReason = `${role}-window-closed`;

    const canTrackFocus = () => {
      if (window.isDestroyed()) {
        return false;
      }
      if (typeof window.isMinimized === 'function' && window.isMinimized()) {
        return false;
      }
      return typeof window.isVisible !== 'function' || window.isVisible();
    };

    window.on('focus', () => {
      if (canTrackFocus()) {
        state.focusedRuntimeWindowIds.add(id);
      } else {
        state.focusedRuntimeWindowIds.delete(id);
      }
      updateRuntimeWindowActive(focusReason);
    });

    window.on('blur', () => {
      state.focusedRuntimeWindowIds.delete(id);
      updateRuntimeWindowActive(blurReason);
    });

    window.on('hide', () => {
      state.focusedRuntimeWindowIds.delete(id);
      updateRuntimeWindowActive(hideReason);
    });

    window.on('minimize', () => {
      state.focusedRuntimeWindowIds.delete(id);
      updateRuntimeWindowActive(minimizeReason);
    });

    window.on('closed', () => {
      state.focusedRuntimeWindowIds.delete(id);
      updateRuntimeWindowActive(closedReason);
    });

    if (window.isFocused() && canTrackFocus()) {
      state.focusedRuntimeWindowIds.add(id);
      updateRuntimeWindowActive(focusReason);
    }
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

    bindRuntimeWindowFocus(state.controlWindow, 'control');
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

    bindRuntimeWindowFocus(state.overlayWindow, 'overlay');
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
        state.lastBounds = state.pendingBounds;
        state.pendingBounds = null;
      }
      if (state.pendingWindowShow) {
        showOverlayWindow();
      } else if (state.pendingShow) {
        showOverlay('overlay-ready');
      }
      state.pendingShow = false;
      state.pendingWindowShow = false;
    });

    loadRendererRoute(state.overlayWindow, options.renderer.overlayRoute);
    state.overlayWindow.hide();
    if (shouldKeepWindowVisibleWhileInactive()) {
      state.pendingWindowShow = true;
    }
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
        '[CH-OVERLAY] Tracking skipped: need a supported tracking backend for this OS.',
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
      const dxgiColorReady = screenColor.init();
      state.trackingEnabled = trackingReady;
      state.dxgiColorEnabled = dxgiColorReady;

      if (options.logNativeStatus) {
        if (options.license) {
          const licenseStatus = licenseResult.verified ? 'verified' : licenseResult.source || 'none';
          console.log(`[CH-OVERLAY] license: ${licenseStatus}`);
        }
        const status = trackingReady ? '✅' : '❌';
        const trackingBackend =
          process.platform === 'darwin'
            ? 'macOS Accessibility'
            : process.platform === 'win32'
              ? 'ch-overlay-node'
              : `unsupported:${process.platform}`;
        console.log(`[CH-OVERLAY] ${trackingBackend}: ${status}`);
        const dxgiStatus = dxgiColorReady ? '✅' : '❌';
        const colorBackend =
          process.platform === 'darwin'
            ? 'ScreenCaptureKit'
            : process.platform === 'win32'
              ? 'dxgi-color-node'
              : `unsupported:${process.platform}`;
        console.log(`[SCREEN-COLOR] ${colorBackend}: ${dxgiStatus}`);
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
        getOverlayState,
        setOverlayVisibilityIntent,
        toggleOverlayVisibility,
        forceFocusOverlay,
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
    getOverlayState,
    setOverlayVisibilityIntent,
    toggleOverlayVisibility,
    forceFocusOverlay,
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
