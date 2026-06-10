const {
  execFile: defaultExecFile,
  execFileSync: defaultExecFileSync,
} = require('child_process');

const DEFAULT_POLL_INTERVAL_MS = 250;
const OSASCRIPT_PATH = '/usr/bin/osascript';

const SNAPSHOT_SCRIPT = `
function main() {
  const systemEvents = Application('System Events');
  const frontProcesses = systemEvents.applicationProcesses.whose({ frontmost: true })();
  if (!frontProcesses.length) {
    return JSON.stringify({ active: false });
  }

  const process = frontProcesses[0];
  const processName = String(process.name());
  let pid = 0;
  try {
    pid = Number(process.unixId());
  } catch (_) {}

  const windows = process.windows();
  if (!windows.length) {
    return JSON.stringify({ active: true, hasWindow: false, processName, pid });
  }

  const window = windows[0];
  let windowName = '';
  try {
    windowName = String(window.name());
  } catch (_) {}

  const position = window.position();
  const size = window.size();

  return JSON.stringify({
    active: true,
    hasWindow: true,
    processName,
    pid,
    windowName,
    x: Math.round(Number(position[0]) || 0),
    y: Math.round(Number(position[1]) || 0),
    width: Math.max(1, Math.round(Number(size[0]) || 0)),
    height: Math.max(1, Math.round(Number(size[1]) || 0)),
  });
}
`;

function createFocusScript(processName) {
  return `
function main() {
  const systemEvents = Application('System Events');
  const process = systemEvents.applicationProcesses.byName(${JSON.stringify(processName)});
  process.frontmost = true;
  return 'true';
}
`;
}

function isDebugEnabled() {
  return /^(1|true)$/i.test(String(process.env.STRATUM_COMPAT_DEBUG || ''));
}

function debugLog(message, error) {
  if (!isDebugEnabled()) {
    return;
  }

  if (error) {
    console.warn(`[CH-OVERLAY-MACOS] ${message}`, error);
    return;
  }

  console.warn(`[CH-OVERLAY-MACOS] ${message}`);
}

function normalizeInteger(value, fallback = 0) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    return fallback;
  }

  return Math.trunc(numericValue);
}

function normalizePollInterval(value) {
  const numericValue = normalizeInteger(value, DEFAULT_POLL_INTERVAL_MS);
  return Math.max(50, numericValue);
}

function normalizeMode(mode) {
  return String(mode || '').toLowerCase() === 'exact' ? 'exact' : 'contains';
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

function matchesTarget(rule, title) {
  if (!title) {
    return false;
  }

  return rule.mode === 'exact' ? title === rule.name : title.includes(rule.name);
}

function resolveMatch(snapshot, targets) {
  const candidates = [snapshot.windowName, snapshot.processName].filter(Boolean);
  for (const target of targets) {
    if (candidates.some((candidate) => matchesTarget(target, candidate))) {
      return target;
    }
  }

  return null;
}

function normalizeSnapshot(rawSnapshot) {
  if (!rawSnapshot || typeof rawSnapshot !== 'object' || rawSnapshot.active !== true) {
    return null;
  }

  if (rawSnapshot.hasWindow === false) {
    return {
      active: true,
      hasWindow: false,
      processName: typeof rawSnapshot.processName === 'string' ? rawSnapshot.processName : '',
      pid: normalizeInteger(rawSnapshot.pid),
    };
  }

  const width = normalizeInteger(rawSnapshot.width);
  const height = normalizeInteger(rawSnapshot.height);
  if (width <= 0 || height <= 0) {
    return null;
  }

  return {
    active: true,
    hasWindow: true,
    processName: typeof rawSnapshot.processName === 'string' ? rawSnapshot.processName : '',
    windowName: typeof rawSnapshot.windowName === 'string' ? rawSnapshot.windowName : '',
    pid: normalizeInteger(rawSnapshot.pid),
    x: normalizeInteger(rawSnapshot.x),
    y: normalizeInteger(rawSnapshot.y),
    width,
    height,
  };
}

function sameBounds(left, right) {
  return (
    !!left &&
    !!right &&
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function createMacosWindowTracker(dependencies = {}) {
  const execFile = dependencies.execFile || defaultExecFile;
  const execFileSync = dependencies.execFileSync || defaultExecFileSync;
  const setIntervalImpl = dependencies.setInterval || setInterval;
  const clearIntervalImpl = dependencies.clearInterval || clearInterval;
  const pollIntervalMs = normalizePollInterval(
    dependencies.pollIntervalMs || process.env.STRATUM_MACOS_TRACKER_INTERVAL_MS,
  );

  let targets = [];
  let callback = null;
  let timer = null;
  let inFlight = false;
  let generation = 0;
  let activeChild = null;
  let activeWindowKey = null;
  let activeBounds = null;
  let lastTargetProcessName = '';

  function clearActiveTarget(emitBlur = true) {
    if (activeWindowKey && emitBlur && typeof callback === 'function') {
      callback({
        eventType: 'blur',
        targetName: '',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      });
    }

    activeWindowKey = null;
    activeBounds = null;
  }

  function emitWindowEvent(eventType, snapshot) {
    const event = {
      eventType,
      targetName: snapshot.windowName || snapshot.processName,
      x: snapshot.x,
      y: snapshot.y,
      width: snapshot.width,
      height: snapshot.height,
    };
    callback(event);
  }

  function handleSnapshot(rawSnapshot) {
    const snapshot = normalizeSnapshot(rawSnapshot);
    if (!snapshot || snapshot.hasWindow === false) {
      clearActiveTarget();
      return;
    }

    const matchedTarget = resolveMatch(snapshot, targets);
    if (!matchedTarget) {
      clearActiveTarget();
      return;
    }

    lastTargetProcessName = snapshot.processName;
    const nextBounds = {
      x: snapshot.x,
      y: snapshot.y,
      width: snapshot.width,
      height: snapshot.height,
    };
    const nextWindowKey = `${snapshot.pid}:${snapshot.processName}:${snapshot.windowName}`;

    if (activeWindowKey !== nextWindowKey) {
      activeWindowKey = nextWindowKey;
      activeBounds = nextBounds;
      emitWindowEvent('focus', snapshot);
      return;
    }

    if (!sameBounds(activeBounds, nextBounds)) {
      activeBounds = nextBounds;
      emitWindowEvent('move', snapshot);
    }
  }

  function queryFrontmostWindow() {
    return new Promise((resolve) => {
      try {
        activeChild = execFile(
          OSASCRIPT_PATH,
          ['-l', 'JavaScript', '-e', SNAPSHOT_SCRIPT],
          { timeout: 2000, windowsHide: true },
          (error, stdout, stderr) => {
            activeChild = null;
            if (error) {
              resolve({ error, stderr });
              return;
            }

            try {
              resolve({ snapshot: JSON.parse(String(stdout || '').trim()) });
            } catch (parseError) {
              resolve({ error: parseError, stderr, stdout });
            }
          },
        );
      } catch (error) {
        activeChild = null;
        resolve({ error });
      }
    });
  }

  async function pollOnce() {
    if (!timer || inFlight) {
      return;
    }

    const pollGeneration = generation;
    inFlight = true;
    const result = await queryFrontmostWindow();
    inFlight = false;

    if (pollGeneration !== generation || !timer) {
      return;
    }

    if (result.error) {
      debugLog('frontmost window query failed', result.error);
      clearActiveTarget();
      return;
    }

    handleSnapshot(result.snapshot);
  }

  function init() {
    return process.platform === 'darwin';
  }

  function stopTracking() {
    generation += 1;

    if (timer) {
      clearIntervalImpl(timer);
      timer = null;
    }

    if (activeChild && typeof activeChild.kill === 'function') {
      activeChild.kill();
    }
    activeChild = null;
    inFlight = false;
    clearActiveTarget(false);
  }

  function startTracking(nextTargets, nextCallback) {
    if (!Array.isArray(nextTargets)) {
      throw new TypeError('targets must be an array');
    }

    if (typeof nextCallback !== 'function') {
      throw new TypeError('callback must be a function');
    }

    const normalizedTargets = normalizeTargets(nextTargets);
    if (!normalizedTargets.length) {
      throw new Error('macos-window-tracker: targets must not be empty');
    }

    stopTracking();
    generation += 1;
    targets = normalizedTargets;
    callback = nextCallback;
    timer = setIntervalImpl(() => {
      void pollOnce();
    }, pollIntervalMs);

    if (timer && typeof timer.unref === 'function') {
      timer.unref();
    }

    void pollOnce();
  }

  function focusLastTarget() {
    if (!lastTargetProcessName) {
      return false;
    }

    try {
      execFileSync(
        OSASCRIPT_PATH,
        ['-l', 'JavaScript', '-e', createFocusScript(lastTargetProcessName)],
        { timeout: 2000, windowsHide: true, stdio: 'ignore' },
      );
      return true;
    } catch (error) {
      debugLog('focusLastTarget failed', error);
      return false;
    }
  }

  return {
    init,
    startTracking,
    stopTracking,
    focusLastTarget,
    setOverlayPid: () => {},
    setOverlayHwnd: () => {},
    _pollOnce: pollOnce,
  };
}

const defaultTracker = createMacosWindowTracker();

module.exports = {
  ...defaultTracker,
  createMacosWindowTracker,
};
