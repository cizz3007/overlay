const windowsColor = require('./dxgi-color-bridge');
const macosColor = require('./macos-screen-color-bridge');

const BACKENDS = {
  win32: {
    name: 'dxgi-color-node',
    module: windowsColor,
    hint: 'Ensure Windows and run: npm run build:dxgi-color',
  },
  darwin: {
    name: 'ScreenCaptureKit',
    module: macosColor,
    hint: 'Grant Screen Recording permission to the host app and restart it',
  },
};

let activeBackend = null;
let activeBackendName = '';

function getBackendConfig() {
  return BACKENDS[process.platform] || null;
}

function init() {
  activeBackend = null;
  activeBackendName = '';

  const backendConfig = getBackendConfig();
  if (!backendConfig) {
    return false;
  }

  try {
    const ready = backendConfig.module.init();
    if (!ready) {
      return false;
    }

    activeBackend = backendConfig.module;
    activeBackendName = backendConfig.name;
    return true;
  } catch (error) {
    if (/^(1|true)$/i.test(String(process.env.STRATUM_COMPAT_DEBUG || ''))) {
      console.warn(`[SCREEN-COLOR] ${backendConfig.name} init failed:`, error);
    }
    return false;
  }
}

function ensureReady() {
  if (activeBackend && typeof activeBackend.samplePoint === 'function') {
    return activeBackend;
  }

  const backendConfig = getBackendConfig();
  const backendName = activeBackendName || backendConfig?.name || 'screen color backend';
  const hint = backendConfig?.hint || `Unsupported platform: ${process.platform}`;
  throw new Error(`${backendName} is not loaded. ${hint}`);
}

function isReady() {
  return !!activeBackend && activeBackend.isReady();
}

function listDisplays() {
  return ensureReady().listDisplays();
}

function samplePoint(point) {
  return ensureReady().samplePoint(point);
}

function sampleAverageColor(region) {
  return ensureReady().sampleAverageColor(region);
}

function captureRegionRaw(region) {
  return ensureReady().captureRegionRaw(region);
}

function releaseSessions() {
  if (activeBackend && typeof activeBackend.releaseSessions === 'function') {
    activeBackend.releaseSessions();
  }
}

module.exports = {
  init,
  isReady,
  listDisplays,
  samplePoint,
  sampleAverageColor,
  captureRegionRaw,
  releaseSessions,
};
