const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const Mode = Object.freeze({
  Exact: 'exact',
  Contains: 'contains',
});

const VALID_MODES = new Set(Object.values(Mode));
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const PUBLIC_KEY_HEX = 'f73292958838a428a038ee54af3869ceca4e3d12ad92f5b43ede43636f619683';
const TRACKER_SOURCE_PATH = path.join(__dirname, 'stratum-overlay-tracker.ps1');
const TRACKER_CACHE_PATH = path.join(os.tmpdir(), `stratum-overlay-tracker-${process.pid}.ps1`);
const TRACKER_RESTART_DELAY_MS = 500;
const FOCUS_COMMAND_TIMEOUT_MS = 5000;
const POWERSHELL_EXE = resolvePowerShellExecutable();
const EMBEDDED_TRACKER_SOURCE_GZIP_BASE64 =
  typeof __STRATUM_EMBEDDED_TRACKER_SOURCE_GZIP_BASE64__ === 'string'
    ? __STRATUM_EMBEDDED_TRACKER_SOURCE_GZIP_BASE64__
    : '';

let overlayHwnd = 0;
let overlayPid = 0;
let lastTargetHwnd = 0;
let trackerProcess = null;
let trackerStdoutBuffer = '';
let trackerCallback = null;
let trackerDesiredState = null;
let trackerRestartTimer = null;
let trackerSourceCache = null;

function isDebugEnabled() {
  return /^(1|true)$/i.test(String(process.env.STRATUM_COMPAT_DEBUG || ''));
}

function debugLog(message, error) {
  if (!isDebugEnabled()) {
    return;
  }

  if (error) {
    console.warn(`[STRATUM-COMPAT] ${message}`, error);
    return;
  }

  console.warn(`[STRATUM-COMPAT] ${message}`);
}

function resolvePowerShellExecutable() {
  const candidates = new Set();
  const programRoots = [
    process.env.ProgramW6432,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
  ];

  for (const root of programRoots) {
    if (!root) {
      continue;
    }
    candidates.add(path.join(root, 'PowerShell', '7', 'pwsh.exe'));
  }

  candidates.add(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return 'powershell.exe';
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

function clearTrackerRestartTimer() {
  if (!trackerRestartTimer) {
    return;
  }

  clearTimeout(trackerRestartTimer);
  trackerRestartTimer = null;
}

function ensureTrackerScript() {
  const source = readTrackerSource();
  if (trackerSourceCache !== source || !fs.existsSync(TRACKER_CACHE_PATH)) {
    fs.writeFileSync(TRACKER_CACHE_PATH, source, 'utf8');
    trackerSourceCache = source;
  }

  return TRACKER_CACHE_PATH;
}

function readTrackerSource() {
  if (EMBEDDED_TRACKER_SOURCE_GZIP_BASE64) {
    try {
      return zlib.gunzipSync(Buffer.from(EMBEDDED_TRACKER_SOURCE_GZIP_BASE64, 'base64')).toString('utf8');
    } catch (error) {
      debugLog('Failed to decode embedded tracker source, falling back to file read', error);
    }
  }

  return fs.readFileSync(TRACKER_SOURCE_PATH, 'utf8');
}

function resetTrackerRuntime() {
  trackerProcess = null;
  trackerStdoutBuffer = '';
}

function stopTracker(options = {}) {
  const { clearDesiredState = true } = options;

  clearTrackerRestartTimer();

  if (trackerProcess) {
    trackerProcess.removeAllListeners();

    try {
      trackerProcess.kill();
    } catch (_error) {
      // Ignore shutdown errors.
    }
  }

  resetTrackerRuntime();

  if (clearDesiredState) {
    trackerDesiredState = null;
    trackerCallback = null;
  }
}

function scheduleTrackerRestart(reason) {
  if (!trackerDesiredState || trackerRestartTimer || trackerProcess) {
    return;
  }

  if (reason) {
    debugLog(`Restarting tracker after ${reason}`);
  }

  trackerRestartTimer = setTimeout(() => {
    trackerRestartTimer = null;
    if (!trackerDesiredState || trackerProcess) {
      return;
    }
    spawnTrackerProcess();
  }, TRACKER_RESTART_DELAY_MS);
}

function safeDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getLicenseVerifier() {
  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(PUBLIC_KEY_HEX, 'hex')]),
    format: 'der',
    type: 'spki',
  });

  return (payload, signature) => crypto.verify(null, payload, publicKey, signature);
}

const verifySignature = getLicenseVerifier();

function init(licenseKeyHex) {
  if (typeof licenseKeyHex !== 'string' || !/^[0-9a-fA-F]+$/.test(licenseKeyHex) || licenseKeyHex.length % 2 !== 0) {
    return false;
  }

  let decoded;
  try {
    decoded = Buffer.from(licenseKeyHex, 'hex');
  } catch (_error) {
    return false;
  }

  if (decoded.length <= 64) {
    return false;
  }

  const payload = decoded.subarray(0, decoded.length - 64);
  const signature = decoded.subarray(decoded.length - 64);

  let isVerified = false;
  try {
    isVerified = verifySignature(payload, signature);
  } catch (_error) {
    return false;
  }

  if (!isVerified) {
    return false;
  }

  const payloadText = payload.toString('utf8');
  const dateMatch = payloadText.match(/(\d{4}-\d{2}-\d{2})/);
  if (!dateMatch) {
    return false;
  }

  return safeDateString() <= dateMatch[1];
}

function setOverlayPid(pid) {
  overlayPid = normalizeInteger(pid);
}

function setOverlayHwnd(hwnd) {
  overlayHwnd = normalizeInteger(hwnd);
}

function runBooleanPowerShellScript(script) {
  return new Promise((resolve) => {
    const childProcess = spawn(
      POWERSHELL_EXE,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    let stdout = '';
    let settled = false;

    const finish = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
    };

    const timeout = setTimeout(() => {
      try {
        childProcess.kill();
      } catch (_error) {
        // Ignore shutdown errors after timeout.
      }
      finish(false);
    }, FOCUS_COMMAND_TIMEOUT_MS);

    childProcess.stdout.setEncoding('utf8');
    childProcess.stdout.on('data', (chunk) => {
      stdout += chunk;
    });

    childProcess.stderr.setEncoding('utf8');
    childProcess.stderr.on('data', (chunk) => {
      debugLog(`PowerShell stderr: ${chunk.trim()}`);
    });

    childProcess.on('error', (error) => {
      clearTimeout(timeout);
      debugLog('PowerShell command failed', error);
      finish(false);
    });

    childProcess.on('close', (code) => {
      clearTimeout(timeout);
      finish(code === 0 && stdout.trim() === 'true');
    });
  });
}

function focusLastTarget() {
  if (!lastTargetHwnd) {
    return Promise.resolve(false);
  }

  const script = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class NativeOverlayFocus {
  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
$result = [NativeOverlayFocus]::SetForegroundWindow([IntPtr]::new(${lastTargetHwnd}))
if ($result) { Write-Output 'true' } else { Write-Output 'false' }
`;

  return runBooleanPowerShellScript(script);
}

function normalizeOverlayEvent(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  if (typeof payload.eventType !== 'string' || !payload.eventType) {
    return null;
  }

  return {
    eventType: payload.eventType,
    targetName: typeof payload.targetName === 'string' ? payload.targetName : '',
    x: normalizeInteger(payload.x),
    y: normalizeInteger(payload.y),
    width: normalizeInteger(payload.width),
    height: normalizeInteger(payload.height),
  };
}

function handleTrackerLine(line) {
  const trimmedLine = line.trim();
  if (!trimmedLine) {
    return;
  }

  let payload;
  try {
    payload = JSON.parse(trimmedLine);
  } catch (error) {
    debugLog(`Ignoring non-JSON tracker output: ${trimmedLine}`, error);
    return;
  }

  const hwnd = normalizeInteger(payload.hwnd);
  if (hwnd > 0) {
    lastTargetHwnd = hwnd;
  }

  const event = normalizeOverlayEvent(payload);
  if (!event || typeof trackerCallback !== 'function') {
    return;
  }

  try {
    trackerCallback(event);
  } catch (error) {
    debugLog('Tracker callback failed', error);
  }
}

function attachTrackerStdout(childProcess) {
  childProcess.stdout.setEncoding('utf8');
  childProcess.stdout.on('data', (chunk) => {
    trackerStdoutBuffer += chunk;

    for (;;) {
      const newlineIndex = trackerStdoutBuffer.indexOf('\n');
      if (newlineIndex === -1) {
        break;
      }

      const line = trackerStdoutBuffer.slice(0, newlineIndex);
      trackerStdoutBuffer = trackerStdoutBuffer.slice(newlineIndex + 1);
      handleTrackerLine(line);
    }
  });
}

function attachTrackerStderr(childProcess) {
  childProcess.stderr.setEncoding('utf8');
  childProcess.stderr.on('data', (chunk) => {
    const lines = chunk.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (const line of lines) {
      console.warn(`[STRATUM-COMPAT] ${line}`);
    }
  });
}

function spawnTrackerProcess() {
  if (!trackerDesiredState) {
    return;
  }

  const scriptPath = ensureTrackerScript();
  trackerStdoutBuffer = '';
  trackerCallback = trackerDesiredState.callback;

  const childProcess = spawn(POWERSHELL_EXE, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath,
    '-TargetsBase64',
    trackerDesiredState.targetsBase64,
    '-OverlayHwnd',
    String(overlayHwnd || 0),
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      STRATUM_OVERLAY_PID: String(overlayPid || 0),
    },
  });

  trackerProcess = childProcess;
  attachTrackerStdout(childProcess);
  attachTrackerStderr(childProcess);

  childProcess.on('error', (error) => {
    if (trackerProcess === childProcess) {
      resetTrackerRuntime();
    }

    console.warn('[STRATUM-COMPAT] Failed to start tracker process:', error.message);
    scheduleTrackerRestart('spawn failure');
  });

  childProcess.on('exit', (code, signal) => {
    if (trackerProcess === childProcess) {
      resetTrackerRuntime();
    }

    if (!trackerDesiredState) {
      trackerCallback = null;
      return;
    }

    if (code !== 0 || signal) {
      console.warn(`[STRATUM-COMPAT] Tracker exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
    }

    scheduleTrackerRestart('unexpected exit');
  });
}

function startTracking(targets, callback) {
  if (!Array.isArray(targets)) {
    throw new TypeError('targets must be an array');
  }

  if (typeof callback !== 'function') {
    throw new TypeError('callback must be a function');
  }

  const normalizedTargets = normalizeTargets(targets);
  trackerDesiredState = {
    callback,
    targets: normalizedTargets,
    targetsBase64: Buffer.from(JSON.stringify(normalizedTargets), 'utf8').toString('base64'),
  };

  stopTracker({ clearDesiredState: false });
  spawnTrackerProcess();
}

process.once('exit', () => {
  stopTracker();
});

module.exports = {
  Mode,
  init,
  setOverlayPid,
  setOverlayHwnd,
  focusLastTarget,
  startTracking,
};
