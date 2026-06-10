import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  blurEvent,
  createRuntimeHarness,
  focusEvent,
  moveEvent,
  startRuntime,
  wait,
} from './test-harness/overlay-runtime-harness.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRuntimePath = path.join(projectRoot, 'main', 'runtime.js');
const generatedRuntimePath = path.join(
  projectRoot,
  'release',
  'npm',
  'library-package',
  'main',
  'runtime.js',
);

function getRuntimeTargets() {
  const runtimeTargets = [{ name: 'source', path: sourceRuntimePath }];
  if (process.argv.includes('--include-generated')) {
    assert.ok(
      existsSync(generatedRuntimePath),
      `generated runtime does not exist: ${generatedRuntimePath}`,
    );
    runtimeTargets.push({ name: 'generated', path: generatedRuntimePath });
  }
  return runtimeTargets;
}

async function assertRuntimeStartConfiguresWindowsAndTracking(runtimePath) {
  const harness = createRuntimeHarness(runtimePath, {
    trackingReady: true,
    dxgiColorReady: true,
  });
  const targets = [{ name: 'Game', mode: 'exact' }];
  const { startResult } = await startRuntime(harness, {
    targets,
    renderer: {
      devServerUrl: 'http://localhost:5173',
      controlRoute: 'control',
      overlayRoute: 'hud',
    },
    controlWindowTitle: 'Control Surface',
    controlWindowOptions: {
      width: 640,
      webPreferences: {
        additionalArguments: ['--control-test'],
      },
    },
    overlayWindowOptions: {
      webPreferences: {
        sandbox: true,
      },
    },
  });

  assert.equal(startResult.controlWindow, harness.controlWindow);
  assert.equal(startResult.overlayWindow, harness.overlayWindow);
  assert.equal(startResult.trackingReady, true);
  assert.equal(startResult.dxgiColorReady, true);
  assert.equal(harness.controlWindow.options.title, 'Control Surface');
  assert.equal(harness.controlWindow.options.width, 640);
  assert.equal(harness.controlWindow.loadedUrl, 'http://localhost:5173/#/control');
  assert.equal(harness.overlayWindow.loadedUrl, 'http://localhost:5173/#/hud');
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(harness.controlWindow.options.webPreferences.nodeIntegration, false);
  assert.equal(harness.controlWindow.options.webPreferences.contextIsolation, true);
  assert.deepEqual(harness.controlWindow.options.webPreferences.additionalArguments, [
    '--control-test',
  ]);
  assert.equal(harness.overlayWindow.options.webPreferences.sandbox, true);
  assert.ok(startResult.preloadPath.endsWith(path.join('main', 'preload.js')));
  assert.deepEqual(harness.stratumCalls.startTracking[0], targets);
  assert.equal(harness.stratumCalls.setOverlayHwnd.length, 1);
  assert.ok(harness.stratumCalls.setOverlayPid.length >= 1);
}

async function assertPackagedRendererUsesLoadFile(runtimePath) {
  const harness = createRuntimeHarness(runtimePath, { isPackaged: true });
  const distIndexPath = path.join(projectRoot, 'dist', 'index.html');
  await startRuntime(harness, {
    renderer: {
      devServerUrl: 'http://localhost:5173',
      distIndexPath,
      controlRoute: 'control',
      overlayRoute: 'hud',
    },
  });

  assert.deepEqual(harness.controlWindow.loadedFile, {
    file: distIndexPath,
    options: { hash: '/control' },
  });
  assert.deepEqual(harness.overlayWindow.loadedFile, {
    file: distIndexPath,
    options: { hash: '/hud' },
  });
}

async function assertProcessTrackingStartsRuntime(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const result = await harness.runtimeModule.processTracking({
    targets: [{ name: 'Game', mode: 'contains' }],
    renderer: {
      devServerUrl: 'http://localhost:3000',
      controlRoute: 'main',
      overlayRoute: 'overlay',
    },
    logNativeStatus: false,
    verifyIntegrity: false,
  });
  await wait();

  assert.equal(result.controlWindow, harness.controlWindow);
  assert.equal(result.overlayWindow, harness.overlayWindow);
  assert.equal(typeof result.getOverlayState, 'function');
  assert.equal(result.getOverlayState().exists, true);
}

async function assertVisibilityMethodsAndCompatState(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness);

  const intentOnlyState = runtime.setOverlayVisibilityIntent(true);
  assert.equal(intentOnlyState.userIntent, true);
  assert.equal(intentOnlyState.contentVisible, false);
  assert.equal(harness.overlayWindow.isVisible(), false);

  harness.emitTracking(focusEvent());
  assert.equal(runtime.getOverlayState().contentVisible, true);
  assert.equal(harness.overlayWindow.isVisible(), true);

  const compatState = await harness.ipcMain.invoke('overlay:visibility:get-compat-state');
  assert.equal(compatState.visible, true);
  assert.equal(compatState.effectiveVisible, true);

  const toggledOff = runtime.toggleOverlayVisibility();
  assert.equal(toggledOff.userIntent, false);
  assert.equal(harness.overlayWindow.isVisible(), false);

  runtime.setOverlayVisibilityIntent(true);
  harness.emitTracking(focusEvent());
  assert.equal(runtime.forceFocusOverlay(), true);
  assert.equal(harness.overlayWindow.isFocused(), true);
  assert.equal(harness.app.focusCalls.length, 1);
}

async function assertVisibilityCallbacksGateShowAndHide(runtimePath) {
  const canShowCalls = [];
  const showHarness = createRuntimeHarness(runtimePath);
  await startRuntime(showHarness, {
    visibility: {
      mode: 'controlled',
      initialUserIntent: false,
      canShow: (state, reason, event) => {
        canShowCalls.push({ state, reason, event });
        return false;
      },
    },
  });

  await showHarness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  showHarness.emitTracking(focusEvent());
  assert.equal(showHarness.overlayWindow.isVisible(), false);
  assert.equal(canShowCalls.some((call) => call.reason === 'tracking-focus'), true);

  const hideHarness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(hideHarness, {
    visibility: {
      mode: 'controlled',
      initialUserIntent: false,
      canHide: () => false,
    },
  });

  runtime.setOverlayVisibilityIntent(true);
  hideHarness.emitTracking(focusEvent());
  assert.equal(hideHarness.overlayWindow.isVisible(), true);
  runtime.setOverlayVisibilityIntent(false);
  assert.equal(runtime.getOverlayState().userIntent, false);
  assert.equal(runtime.getOverlayState().contentVisible, false);
  assert.equal(hideHarness.overlayWindow.isVisible(), true);
}

async function assertInputModeAndInteractionControls(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness);

  runtime.setOverlayVisibilityIntent(true);
  harness.emitTracking(focusEvent());

  assert.equal(await harness.ipcMain.invoke('overlay:set-ignore', false), true);
  assert.deepEqual(harness.overlayWindow.ignoreMouseEventsHistory.at(-1), [
    false,
    { forward: true },
  ]);
  assert.equal(runtime.getOverlayState().overlayMouseIgnored, false);

  assert.equal(await harness.ipcMain.invoke('overlay:set-input-mode', true), true);
  assert.deepEqual(harness.overlayWindow.focusableHistory.at(-1), [true]);
  assert.equal(runtime.getOverlayState().inputMode, true);
  assert.equal(harness.overlayWindow.isFocused(), true);

  harness.emitTracking(blurEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);
}

async function assertTrackingBoundsAreDeduplicated(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness);

  runtime.setOverlayVisibilityIntent(true);
  harness.emitTracking(focusEvent({ x: 10, y: 20, width: 800, height: 600 }));
  const afterFocusBoundsWrites = harness.overlayWindow.boundsHistory.length;

  harness.emitTracking(moveEvent({ x: 10, y: 20, width: 800, height: 600 }));
  assert.equal(harness.overlayWindow.boundsHistory.length, afterFocusBoundsWrites);

  harness.emitTracking(moveEvent({ x: 12, y: 24, width: 800, height: 600 }));
  assert.equal(harness.overlayWindow.boundsHistory.length, afterFocusBoundsWrites + 1);
}

async function assertDxgiClientCoordinatesAndWindowSizing(runtimePath) {
  const harness = createRuntimeHarness(runtimePath, {
    dxgiColorReady: true,
    screenScale: 2,
    samplePointResult: { r: 1, g: 2, b: 3, a: 255, hex: '#010203' },
    captureRegionRawResult: {
      width: 8,
      height: 10,
      stride: 32,
      pixelFormat: 'rgba',
      data: Buffer.alloc(320),
    },
  });
  await startRuntime(harness);
  harness.controlWindow.setBounds({ x: 10, y: 20, width: 320, height: 240 });

  const sampleResult = await harness.ipcMain.invokeFrom(
    harness.controlWindow.webContents,
    'dxgi-color:sample-client-point',
    { x: 3, y: 4 },
  );
  assert.deepEqual(sampleResult.screenPoint, { x: 26, y: 48 });
  assert.deepEqual(harness.dxgiCalls.samplePoint.at(-1), { x: 26, y: 48 });

  const captureResult = await harness.ipcMain.invokeFrom(
    harness.controlWindow.webContents,
    'dxgi-color:capture-client-region-raw',
    { x: 2, y: 3, width: 4, height: 5 },
  );
  assert.deepEqual(captureResult.clientRegion, { x: 2, y: 3, width: 4, height: 5 });
  assert.deepEqual(captureResult.screenRegion, { x: 24, y: 46, width: 8, height: 10 });
  assert.deepEqual(harness.dxgiCalls.captureRegionRaw.at(-1), {
    x: 24,
    y: 46,
    width: 8,
    height: 10,
  });

  const resized = await harness.ipcMain.invokeFrom(
    harness.controlWindow.webContents,
    'window:set-content-size',
    { width: 1, height: 2 },
  );
  assert.equal(resized.width, 100);
  assert.equal(resized.height, 100);

  assert.throws(() => {
    harness.ipcMain.invokeFrom(
      harness.controlWindow.webContents,
      'dxgi-color:sample-client-point',
      { x: Number.NaN, y: 0 },
    );
  }, /client point must contain finite x\/y values/);
}

async function assertRendererTargetNotificationsDriveControlledState(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness);

  runtime.setOverlayVisibilityIntent(true);
  harness.ipcMain.sendFrom(
    harness.overlayWindow.webContents,
    'overlay:visibility:notify-target-active',
    true,
  );
  assert.equal(runtime.getOverlayState().targetActive, true);
  assert.equal(harness.overlayWindow.isVisible(), true);

  harness.ipcMain.sendFrom(
    harness.overlayWindow.webContents,
    'overlay:visibility:notify-target-active',
    false,
  );
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(harness.overlayWindow.isVisible(), false);
}

const tests = [
  assertRuntimeStartConfiguresWindowsAndTracking,
  assertPackagedRendererUsesLoadFile,
  assertProcessTrackingStartsRuntime,
  assertVisibilityMethodsAndCompatState,
  assertVisibilityCallbacksGateShowAndHide,
  assertInputModeAndInteractionControls,
  assertTrackingBoundsAreDeduplicated,
  assertDxgiClientCoordinatesAndWindowSizing,
  assertRendererTargetNotificationsDriveControlledState,
];

for (const runtimeTarget of getRuntimeTargets()) {
  for (const test of tests) {
    await test(runtimeTarget.path);
  }
  console.log(`Validated ${tests.length} runtime feature scenarios (${runtimeTarget.name}).`);
}
