import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourcePreloadPath = path.join(projectRoot, 'main', 'preload.js');
const generatedPreloadPath = path.join(
  projectRoot,
  'release',
  'npm',
  'library-package',
  'main',
  'preload.js',
);

class FakeIpcRenderer extends EventEmitter {
  constructor() {
    super();
    this.invocations = [];
    this.sends = [];
    this.invokeResults = new Map();
  }

  invoke(channel, ...args) {
    this.invocations.push({ channel, args });
    if (this.invokeResults.has(channel)) {
      return Promise.resolve(this.invokeResults.get(channel));
    }
    return Promise.resolve(true);
  }

  send(channel, ...args) {
    this.sends.push({ channel, args });
  }
}

function loadPreload(preloadPath) {
  const exposed = {};
  const ipcRenderer = new FakeIpcRenderer();
  const contextBridge = {
    exposeInMainWorld: (name, api) => {
      exposed[name] = api;
    },
  };

  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') {
      return { contextBridge, ipcRenderer };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[require.resolve(preloadPath)];
    require(preloadPath);
  } finally {
    Module._load = originalLoad;
  }

  assert.ok(exposed.overlayAPI, 'preload must expose window.overlayAPI');
  return { api: exposed.overlayAPI, ipcRenderer };
}

function getPreloadTargets() {
  const preloadTargets = [{ name: 'source', path: sourcePreloadPath }];
  if (process.argv.includes('--include-generated')) {
    assert.ok(
      existsSync(generatedPreloadPath),
      `generated preload does not exist: ${generatedPreloadPath}`,
    );
    preloadTargets.push({ name: 'generated', path: generatedPreloadPath });
  }
  return preloadTargets;
}

async function assertTopLevelBridgeMethods(preloadPath) {
  const { api, ipcRenderer } = loadPreload(preloadPath);
  ipcRenderer.invokeResults.set('overlay:visibility:toggle-user-intent', { userIntent: 1 });

  const off = api.onEvent(() => {});
  assert.equal(typeof off, 'function');
  off();
  assert.equal(ipcRenderer.listenerCount('stratum:event'), 0);

  assert.equal(await api.setIgnore(false), true);
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:set-ignore',
    args: [false],
  });

  assert.equal(await api.setInputMode(true), true);
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:set-input-mode',
    args: [true],
  });

  assert.equal(await api.focusLastTarget(), true);
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:focus-last-target',
    args: [],
  });

  api.notifyGameState(true);
  assert.deepEqual(ipcRenderer.sends.at(-1), {
    channel: 'overlay:visibility:notify-target-active',
    args: [true],
  });

  assert.equal(await api.toggleOverlayVisibility(), true);
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:visibility:toggle-user-intent',
    args: [],
  });

  await api.getOverlayState();
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:visibility:get-compat-state',
    args: [],
  });

  await api.forceFocusOverlay();
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:visibility:force-focus-overlay',
    args: [],
  });
}

async function assertVisibilityNamespace(preloadPath) {
  const { api, ipcRenderer } = loadPreload(preloadPath);

  await api.visibility.getState();
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:visibility:get-state',
    args: [],
  });

  await api.visibility.setUserIntent(true);
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:visibility:set-user-intent',
    args: [true],
  });

  await api.visibility.toggleUserIntent();
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:visibility:toggle-user-intent',
    args: [],
  });

  await api.visibility.forceFocusOverlay();
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'overlay:visibility:force-focus-overlay',
    args: [],
  });

  const changes = [];
  const off = api.visibility.onChange((state, payload) => {
    changes.push({ state, payload });
  });
  ipcRenderer.emit('stratum:event', {}, { type: 'tracking-focus' });
  ipcRenderer.emit('stratum:event', {}, {
    type: 'overlay:visibility-state',
    reason: 'test',
    state: { contentVisible: true },
  });
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].state, { contentVisible: true });
  off();
  ipcRenderer.emit('stratum:event', {}, {
    type: 'overlay:visibility-state',
    state: { contentVisible: false },
  });
  assert.equal(changes.length, 1);
}

async function assertScreenColorAndWindowBridge(preloadPath) {
  const { api, ipcRenderer } = loadPreload(preloadPath);

  await api.window.setContentSize({ width: 200, height: 120 });
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'window:set-content-size',
    args: [{ width: 200, height: 120 }],
  });

  await api.screenColor.isReady();
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'dxgi-color:is-ready',
    args: [],
  });

  await api.screenColor.listDisplays();
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'dxgi-color:list-displays',
    args: [],
  });

  await api.screenColor.sampleClientPoint({ x: 1, y: 2 });
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'dxgi-color:sample-client-point',
    args: [{ x: 1, y: 2 }],
  });

  await api.screenColor.samplePoint({ x: 3, y: 4 });
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'dxgi-color:sample-point',
    args: [{ x: 3, y: 4 }],
  });

  await api.screenColor.sampleClientAverageColor({ x: 1, y: 2, width: 3, height: 4 });
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'dxgi-color:sample-client-average-color',
    args: [{ x: 1, y: 2, width: 3, height: 4 }],
  });

  await api.screenColor.sampleAverageColor({ x: 5, y: 6, width: 7, height: 8 });
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'dxgi-color:sample-average-color',
    args: [{ x: 5, y: 6, width: 7, height: 8 }],
  });

  await api.screenColor.captureClientRegionRaw({ x: 1, y: 2, width: 3, height: 4 });
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'dxgi-color:capture-client-region-raw',
    args: [{ x: 1, y: 2, width: 3, height: 4 }],
  });

  await api.screenColor.captureRegionRaw({ x: 5, y: 6, width: 7, height: 8 });
  assert.deepEqual(ipcRenderer.invocations.at(-1), {
    channel: 'dxgi-color:capture-region-raw',
    args: [{ x: 5, y: 6, width: 7, height: 8 }],
  });

  api.debugLog({ channel: 'test', ok: true });
  assert.deepEqual(ipcRenderer.sends.at(-1), {
    channel: 'overlay:debug-log',
    args: [{ channel: 'test', ok: true }],
  });
}

const tests = [
  assertTopLevelBridgeMethods,
  assertVisibilityNamespace,
  assertScreenColorAndWindowBridge,
];

for (const preloadTarget of getPreloadTargets()) {
  for (const test of tests) {
    await test(preloadTarget.path);
  }
  console.log(`Validated ${tests.length} preload bridge scenarios (${preloadTarget.name}).`);
}

