const path = require('path');

const Mode = Object.freeze({
  Exact: 'exact',
  Contains: 'contains',
});

const VALID_MODES = new Set(Object.values(Mode));

let overlayHwnd = 0;
let overlayPid = 0;

/** Platform tracking backend loaded successfully. */
let useNativeTracking = false;
let nativeModule = null;
let nativeModuleName = '';

const CH_OVERLAY_NODE_PATH = path.join(__dirname, '..', 'native', 'ch-overlay-node', 'index.js');
const MACOS_WINDOW_TRACKER_PATH = path.join(__dirname, 'macos-window-tracker.js');

const PLATFORM_BACKENDS = {
  win32: {
    name: 'ch-overlay-node',
    path: CH_OVERLAY_NODE_PATH,
    hint: 'Ensure Windows and run: npm run build:ch-overlay',
  },
  darwin: {
    name: 'macos-window-tracker',
    path: MACOS_WINDOW_TRACKER_PATH,
    hint: 'Ensure macOS Accessibility permission is granted for the host app',
  },
};

function stopNativeTracking() {
  const native = nativeModule;
  if (!native || typeof native.stopTracking !== 'function') {
    return;
  }

  try {
    native.stopTracking();
  } catch (error) {
    debugLog('Native stopTracking failed', error);
  }
}

function getBackendConfig() {
  return PLATFORM_BACKENDS[process.platform] || null;
}

function isDebugEnabled() {
  return /^(1|true)$/i.test(String(process.env.STRATUM_COMPAT_DEBUG || ''));
}

function debugLog(message, error) {
  if (!isDebugEnabled()) {
    return;
  }

  if (error) {
    console.warn(`[CH-OVERLAY-COMPAT] ${message}`, error);
    return;
  }

  console.warn(`[CH-OVERLAY-COMPAT] ${message}`);
}

function normalizeInteger(value) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    return 0;
  }

  return Math.trunc(numericValue);
}

function normalizeMode(mode) {
  const normalizedMode = typeof mode === 'string' ? mode.toLowerCase() : '';
  return VALID_MODES.has(normalizedMode) ? normalizedMode : Mode.Contains;
}

function normalizeTargets(targets) {
  return targets.reduce((normalizedTargets, target) => {
    if (!target || typeof target !== 'object') {
      return normalizedTargets;
    }

    const name = typeof target.name === 'string' ? target.name.trim() : '';
    if (!name) {
      return normalizedTargets;
    }

    normalizedTargets.push({
      name,
      mode: normalizeMode(target.mode),
    });

    return normalizedTargets;
  }, []);
}

/**
 * Load the platform tracking backend. Returns false when the OS is unsupported or the backend is missing / broken.
 */
function init(licenseKey) {
  stopNativeTracking();

  useNativeTracking = false;
  nativeModule = null;
  nativeModuleName = '';

  const backendConfig = getBackendConfig();
  if (!backendConfig) {
    debugLog(`No tracking backend for platform ${process.platform}`);
    return false;
  }

  try {
    const ch = require(backendConfig.path);
    if (ch && typeof ch.startTracking === 'function') {
      nativeModule = ch;
      nativeModuleName = backendConfig.name;
      useNativeTracking = true;
      if (typeof ch.init === 'function') {
        ch.init(typeof licenseKey === 'string' ? licenseKey : undefined);
      }
      debugLog(`Using ${backendConfig.name}`);
      return true;
    }
  } catch (error) {
    debugLog(`${backendConfig.name} missing or failed to load. ${backendConfig.hint}`, error);
  }

  return false;
}

function setOverlayPid(pid) {
  overlayPid = normalizeInteger(pid);
  if (useNativeTracking && nativeModule && typeof nativeModule.setOverlayPid === 'function') {
    try {
      nativeModule.setOverlayPid(overlayPid);
    } catch (error) {
      debugLog('Native setOverlayPid failed', error);
    }
  }
}

function setOverlayHwnd(hwnd) {
  overlayHwnd = normalizeInteger(hwnd);
  if (useNativeTracking && nativeModule && typeof nativeModule.setOverlayHwnd === 'function') {
    try {
      nativeModule.setOverlayHwnd(overlayHwnd);
    } catch (error) {
      debugLog('Native setOverlayHwnd failed', error);
    }
  }
}

function focusLastTarget() {
  if (useNativeTracking && nativeModule && typeof nativeModule.focusLastTarget === 'function') {
    try {
      return nativeModule.focusLastTarget();
    } catch (error) {
      debugLog('Native focusLastTarget failed', error);
      return false;
    }
  }

  return false;
}

function normalizeOverlayEvent(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  if (typeof payload.eventType !== 'string' || !payload.eventType) {
    return null;
  }

  const targetName = typeof payload.targetName === 'string' ? payload.targetName : '';
  const x = normalizeInteger(payload.x);
  const y = normalizeInteger(payload.y);
  const width = normalizeInteger(payload.width);
  const height = normalizeInteger(payload.height);

  if (
    payload.targetName === targetName &&
    payload.x === x &&
    payload.y === y &&
    payload.width === width &&
    payload.height === height
  ) {
    return payload;
  }

  return {
    eventType: payload.eventType,
    targetName,
    x,
    y,
    width,
    height,
  };
}

function startTracking(targets, callback) {
  if (!Array.isArray(targets)) {
    throw new TypeError('targets must be an array');
  }

  if (typeof callback !== 'function') {
    throw new TypeError('callback must be a function');
  }

  if (!useNativeTracking || !nativeModule || typeof nativeModule.startTracking !== 'function') {
    const backendConfig = getBackendConfig();
    const moduleName = nativeModuleName || backendConfig?.name || 'tracking backend';
    const hint = backendConfig?.hint || `Unsupported platform: ${process.platform}`;
    throw new Error(
      `${moduleName} is not loaded. ${hint}`,
    );
  }

  const normalizedTargets = normalizeTargets(targets);

  stopNativeTracking();

  nativeModule.startTracking(normalizedTargets, (first, second) => {
    let payload = second;
    if (payload === undefined || payload === null) {
      if (first && typeof first === 'object' && typeof first.eventType === 'string') {
        payload = first;
      } else if (first) {
        debugLog('Native tracking callback error', first);
        return;
      }
    }

    if (!payload || typeof payload !== 'object') {
      return;
    }

    const event = normalizeOverlayEvent(payload);
    if (!event) {
      return;
    }

    try {
      callback(event);
    } catch (error) {
      debugLog('Native tracking user callback failed', error);
    }
  });
}

process.once('exit', () => {
  stopNativeTracking();
});

module.exports = {
  Mode,
  init,
  setOverlayPid,
  setOverlayHwnd,
  focusLastTarget,
  startTracking,
};
