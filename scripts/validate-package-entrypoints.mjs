import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRuntimeHarness, wait } from './test-harness/overlay-runtime-harness.mjs';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = path.join(projectRoot, 'release', 'npm', 'library-package');
const packageJsonPath = path.join(packageDir, 'package.json');
const generatedRuntimePath = path.join(packageDir, 'main', 'runtime.js');
const cjsEntryPath = path.join(packageDir, 'index.cjs');
const esmEntryPath = path.join(packageDir, 'index.mjs');
const typeEntryPath = path.join(packageDir, 'index.d.ts');

for (const requiredPath of [packageJsonPath, generatedRuntimePath, cjsEntryPath, esmEntryPath, typeEntryPath]) {
  assert.ok(existsSync(requiredPath), `generated package entry is missing: ${requiredPath}`);
}

const publishPackage = JSON.parse(await readFile(packageJsonPath, 'utf8'));
assert.equal(publishPackage.type, 'commonjs');
assert.equal(publishPackage.main, './index.cjs');
assert.equal(publishPackage.module, './index.mjs');
assert.equal(publishPackage.types, './index.d.ts');
assert.equal(publishPackage.exports?.['.']?.require, './index.cjs');
assert.equal(publishPackage.exports?.['.']?.import, './index.mjs');
assert.equal(publishPackage.exports?.['.']?.types, './index.d.ts');

const harness = createRuntimeHarness(generatedRuntimePath, {
  trackingReady: true,
  dxgiColorReady: true,
});
delete require.cache[require.resolve(cjsEntryPath)];
const cjsEntry = require(cjsEntryPath);
const esmEntry = await import(pathToFileURL(esmEntryPath).href);

for (const exportName of [
  'DEFAULT_INTERACTION_GRACE_MS',
  'createOverlayRuntime',
  'resolvePreloadPath',
  'processTracking',
]) {
  assert.ok(exportName in cjsEntry, `CJS entry is missing ${exportName}`);
  assert.ok(exportName in esmEntry, `ESM entry is missing ${exportName}`);
}

assert.equal(typeof cjsEntry.createOverlayRuntime, 'function');
assert.equal(typeof cjsEntry.processTracking, 'function');
assert.equal(esmEntry.createOverlayRuntime, cjsEntry.createOverlayRuntime);
assert.equal(esmEntry.processTracking, cjsEntry.processTracking);
assert.equal(esmEntry.default.createOverlayRuntime, cjsEntry.createOverlayRuntime);
assert.equal(esmEntry.default.processTracking, cjsEntry.processTracking);

const runtime = cjsEntry.createOverlayRuntime({
  targets: [{ name: 'Game', mode: 'contains' }],
  renderer: {
    devServerUrl: 'http://localhost:3000',
    controlRoute: 'main',
    overlayRoute: 'overlay',
  },
  logNativeStatus: false,
  verifyIntegrity: false,
});
const startResult = await runtime.start();
await wait();

assert.equal(startResult.controlWindow, harness.controlWindow);
assert.equal(startResult.overlayWindow, harness.overlayWindow);
assert.equal(startResult.trackingReady, true);
assert.equal(startResult.dxgiColorReady, true);
assert.equal(startResult.getOverlayState().exists, true);
assert.ok(startResult.preloadPath.endsWith(path.join('main', 'preload.js')));

console.log(`Validated generated package entrypoints for ${publishPackage.name}@${publishPackage.version}.`);

