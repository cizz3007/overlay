import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  blurEvent,
  createRuntimeHarness,
  cursorEvent,
  focusEvent,
  lastVisibilityState,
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

async function assertImmediateTrackingBlurHidesControlledOverlay(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);

  harness.emitTracking(blurEvent());
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(lastVisibilityState(harness).contentVisible, false);
}

async function assertCursorAfterBlurDoesNotForwardOrResurrect(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  harness.emitTracking(blurEvent());
  const sentBeforeCursor = harness.overlayWindow.webContents.sent.length;

  harness.emitTracking(cursorEvent());

  assert.equal(harness.overlayWindow.webContents.sent.length, sentBeforeCursor);
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().targetActive, false);
}

async function assertBlurDuringGraceEventuallyHides(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  await harness.ipcMain.invoke('overlay:set-ignore', false);
  harness.emitTracking(blurEvent());

  assert.equal(harness.overlayWindow.isVisible(), true);
  await wait(35);
  assert.equal(harness.overlayWindow.isVisible(), false);
}

async function assertRuntimeWindowFocusKeepsOverlayVisibleUntilBlurred(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  harness.controlWindow.focus();
  harness.emitTracking(blurEvent());

  assert.equal(harness.overlayWindow.isVisible(), true);
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(runtime.getOverlayState().runtimeWindowActive, true);

  harness.controlWindow.blur();
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().runtimeWindowActive, false);
}

async function assertRuntimeWindowMinimizeClearsStaleFocus(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  harness.controlWindow.focus();
  harness.controlWindow.minimize();
  harness.emitTracking(blurEvent());

  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(runtime.getOverlayState().runtimeWindowActive, false);
  assert.equal(lastVisibilityState(harness).contentVisible, false);
}

async function assertPersistentWindowStaysVisibleAfterTrackingBlur(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness, {
    visibility: {
      mode: 'controlled',
      initialUserIntent: false,
      inactiveWindowBehavior: 'keep-window-visible',
    },
  });

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);
  assert.equal(runtime.getOverlayState().contentVisible, true);

  harness.emitTracking(blurEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);
  assert.equal(runtime.getOverlayState().windowVisible, true);
  assert.equal(runtime.getOverlayState().contentVisible, false);
  assert.equal(runtime.getOverlayState().targetActive, false);
  assert.equal(lastVisibilityState(harness).contentVisible, false);
}

async function assertPersistentWindowStillHonorsUserIntentOff(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness, {
    visibility: {
      mode: 'controlled',
      initialUserIntent: false,
      inactiveWindowBehavior: 'keep-window-visible',
    },
  });

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', true);
  harness.emitTracking(focusEvent());
  harness.emitTracking(blurEvent());
  assert.equal(harness.overlayWindow.isVisible(), true);

  await harness.ipcMain.invoke('overlay:visibility:set-user-intent', false);
  assert.equal(harness.overlayWindow.isVisible(), false);
  assert.equal(runtime.getOverlayState().contentVisible, false);
}

async function assertPersistentWindowCanOpenBeforeTargetFocus(runtimePath) {
  const harness = createRuntimeHarness(runtimePath);
  const { runtime } = await startRuntime(harness, {
    visibility: {
      mode: 'controlled',
      initialUserIntent: true,
      inactiveWindowBehavior: 'keep-window-visible',
    },
  });

  assert.equal(harness.overlayWindow.isVisible(), true);
  assert.equal(runtime.getOverlayState().windowVisible, true);
  assert.equal(runtime.getOverlayState().contentVisible, false);
  assert.equal(runtime.getOverlayState().targetActive, false);
}

const tests = [
  assertImmediateTrackingBlurHidesControlledOverlay,
  assertCursorAfterBlurDoesNotForwardOrResurrect,
  assertBlurDuringGraceEventuallyHides,
  assertRuntimeWindowFocusKeepsOverlayVisibleUntilBlurred,
  assertRuntimeWindowMinimizeClearsStaleFocus,
  assertPersistentWindowStaysVisibleAfterTrackingBlur,
  assertPersistentWindowStillHonorsUserIntentOff,
  assertPersistentWindowCanOpenBeforeTargetFocus,
];

const runtimeTargets = [{ name: 'source', path: sourceRuntimePath }];
if (process.argv.includes('--include-generated')) {
  assert.ok(
    existsSync(generatedRuntimePath),
    `generated runtime does not exist: ${generatedRuntimePath}`,
  );
  runtimeTargets.push({ name: 'generated', path: generatedRuntimePath });
}

for (const runtimeTarget of runtimeTargets) {
  for (const test of tests) {
    await test(runtimeTarget.path);
  }
  console.log(
    `Validated ${tests.length} controlled visibility regression scenarios (${runtimeTarget.name}).`,
  );
}
