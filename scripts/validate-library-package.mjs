import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const rootPackage = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
const packageDir = path.join(projectRoot, 'release', 'npm', 'library-package');
const packagePath = path.join(packageDir, 'package.json');
const expectedVersion = readFlag('--expected-version') || process.env.THE_OVERLAY_EXPECTED_LIBRARY_VERSION || null;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function readFlag(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) {
    return null;
  }

  return process.argv[index + 1] || null;
}

async function collectFiles(dir, baseDir = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const absolutePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(absolutePath, baseDir)));
      continue;
    }

    const fileStats = await stat(absolutePath);
    if (fileStats.isFile()) {
      files.push(path.relative(baseDir, absolutePath).replace(/\\/g, '/'));
    }
  }

  return files.sort();
}

assert(rootPackage.private === true, 'Root package.json must stay private; publish the generated library package only.');
assert(existsSync(packagePath), 'Library package has not been built. Run yarn build:library:package first.');

const publishPackage = JSON.parse(await readFile(packagePath, 'utf8'));
const files = await collectFiles(packageDir);
const fileSet = new Set(files);
const requiredVersion = expectedVersion || rootPackage.version;

assert(publishPackage.name === rootPackage.name, 'Generated package name must match the public library name.');
assert(publishPackage.version === requiredVersion, `Generated package version must be ${requiredVersion}.`);
assert(publishPackage.private !== true, 'Generated library package must be publishable.');
assert(publishPackage.type === 'commonjs', 'Generated package must keep CommonJS as the default for bundled runtime .js files.');
assert(publishPackage.main === './index.cjs', 'Generated package must expose a CommonJS entry.');
assert(publishPackage.module === './index.mjs', 'Generated package must expose an ESM entry.');
assert(publishPackage.types === './index.d.ts', 'Generated package must expose TypeScript declarations.');
assert(
  Array.isArray(publishPackage.os) &&
    publishPackage.os.includes('win32') &&
    publishPackage.os.includes('darwin'),
  'Generated package must support both win32 and darwin install targets.',
);
assert(publishPackage.exports?.['.']?.require === './index.cjs', 'Package exports must include the CJS entry.');
assert(publishPackage.exports?.['.']?.import === './index.mjs', 'Package exports must include the ESM entry.');
assert(publishPackage.exports?.['.']?.types === './index.d.ts', 'Package exports must include types.');
assert(!publishPackage.files?.includes('README.md'), 'README.md must not be published with the runtime package.');
assert(publishPackage.peerDependencies?.electron, 'Electron must remain a peer dependency of the library package.');
assert(!publishPackage.dependencies?.react, 'Renderer dependencies must not be bundled as runtime library dependencies.');
assert(!publishPackage.dependencies?.['react-dom'], 'Renderer dependencies must not be bundled as runtime library dependencies.');
assert(!publishPackage.dependencies?.['react-router-dom'], 'Renderer dependencies must not be bundled as runtime library dependencies.');

for (const requiredFile of [
  'index.cjs',
  'index.mjs',
  'index.d.ts',
  'main/runtime.js',
  'main/preload.js',
  'main/ch-overlay-bridge.js',
  'main/macos-window-tracker.js',
  'main/screen-color-bridge.js',
  'main/dxgi-color-bridge.js',
  'main/macos-screen-color-bridge.js',
  'main/macos-screen-color-helper.swift',
  'main/integrity.js',
  'main/license.js',
  'native/ch-overlay-node/index.js',
  'native/ch-overlay-node/index.d.ts',
  'native/dxgi-color-node/index.js',
  'native/dxgi-color-node/index.d.ts',
  'INTEGRITY.json',
  'SHA256SUMS.txt',
]) {
  assert(fileSet.has(requiredFile), `Missing required library package file: ${requiredFile}`);
}

const runtimeSource = await readFile(path.join(packageDir, 'main', 'runtime.js'), 'utf8');
const preloadSource = await readFile(path.join(packageDir, 'main', 'preload.js'), 'utf8');
const typeDefinitions = await readFile(path.join(packageDir, 'index.d.ts'), 'utf8');

for (const requiredRuntimeString of [
  'overlay:visibility:get-state',
  'overlay:visibility:get-compat-state',
  'overlay:visibility:set-user-intent',
  'overlay:visibility:toggle-user-intent',
  'overlay:visibility:notify-target-active',
  'overlay:visibility:force-focus-overlay',
  'overlay:visibility-state',
  'deferredVisibilitySyncTimer',
  'inactiveWindowBehavior',
  'keep-window-visible',
  'iride:overlay-visibility',
  'iride:game-active',
  'screen-color-bridge',
]) {
  assert(
    runtimeSource.includes(requiredRuntimeString),
    `Generated runtime is missing visibility contract string: ${requiredRuntimeString}`,
  );
}

for (const requiredPreloadString of [
  'notifyGameState',
  'getOverlayState',
  'toggleOverlayVisibility',
  'forceFocusOverlay',
  'visibility',
  'setUserIntent',
  'toggleUserIntent',
  'onChange',
]) {
  assert(
    preloadSource.includes(requiredPreloadString),
    `Generated preload is missing visibility bridge string: ${requiredPreloadString}`,
  );
}

for (const requiredTypeString of [
  'OverlayVisibilityOptions',
  'OverlayVisibilityState',
  'OverlayInactiveWindowBehavior',
  'inactiveWindowBehavior?: OverlayInactiveWindowBehavior',
  'contentVisible: boolean',
  'windowVisible: boolean',
  'visibility?: OverlayVisibilityOptions',
  'setOverlayVisibilityIntent',
  'toggleOverlayVisibility',
  'forceFocusOverlay',
]) {
  assert(
    typeDefinitions.includes(requiredTypeString),
    `Generated type definitions are missing visibility API: ${requiredTypeString}`,
  );
}

const allowedFilePatterns = [
  /^index\.(?:cjs|mjs|d\.ts)$/,
  /^package\.json$/,
  /^main\/(?:runtime|preload|ch-overlay-bridge|macos-window-tracker|screen-color-bridge|dxgi-color-bridge|macos-screen-color-bridge|integrity|license)\.js$/,
  /^main\/macos-screen-color-helper\.swift$/,
  /^native\/(?:ch-overlay-node|dxgi-color-node)\/(?:index\.js|index\.d\.ts|package\.json|[^/]+\.node)$/,
  /^INTEGRITY\.json$/,
  /^INTEGRITY\.pub\.pem$/,
  /^LICENSE\.pub\.pem$/,
  /^SHA256SUMS\.txt$/,
];

for (const file of files) {
  assert(
    allowedFilePatterns.some((pattern) => pattern.test(file)),
    `Unexpected non-runtime file included in library package: ${file}`,
  );
}

const hasChOverlayNativeBinding = files.some((file) => /^native\/ch-overlay-node\/[^/]+\.node$/.test(file));
if (process.platform === 'win32') {
  assert(
    hasChOverlayNativeBinding,
    'Missing ch-overlay native .node binding in the library package.',
  );
} else if (!hasChOverlayNativeBinding) {
  console.warn(
    'Warning: ch-overlay native .node binding is not present; Windows tracking requires building it on Windows.',
  );
}
assert(
  fileSet.has('main/macos-screen-color-helper.swift'),
  'Missing ScreenCaptureKit helper source in the library package.',
);

const hasDxgiNativeBinding = files.some((file) => /^native\/dxgi-color-node\/[^/]+\.node$/.test(file));
if (process.platform === 'win32') {
  assert(
    hasDxgiNativeBinding,
    'Missing dxgi-color native .node binding in the library package.',
  );
} else if (!hasDxgiNativeBinding) {
  console.warn(
    'Warning: dxgi-color native .node binding is not present; Windows color capture requires building it on Windows.',
  );
}

const forbiddenPatterns = [
  /^README\.md$/,
  /^renderer\//,
  /^dist\//,
  /^win-unpacked\//,
  /^main\/index\.js$/,
  /\.exe$/,
  /\.blockmap$/,
  /main-runtime-package/,
  /main-package/,
];

for (const file of files) {
  const forbidden = forbiddenPatterns.find((pattern) => pattern.test(file));
  assert(!forbidden, `Forbidden app/example artifact included in library package: ${file}`);
}

const integrityPath = path.join(packageDir, 'INTEGRITY.json');
const integrityManifest = JSON.parse(await readFile(integrityPath, 'utf8'));
assert(integrityManifest.version === 1, 'Integrity manifest version must be 1.');
assert(integrityManifest.algorithm === 'sha256', 'Integrity manifest must use sha256.');
assert(integrityManifest.files && typeof integrityManifest.files === 'object', 'Integrity manifest must list files.');

const sha256Sums = await readFile(path.join(packageDir, 'SHA256SUMS.txt'), 'utf8');
const sha256SumSet = new Set(
  sha256Sums
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean),
);

for (const [relativeFile, expectedHash] of Object.entries(integrityManifest.files)) {
  assert(fileSet.has(relativeFile), `Integrity manifest references a missing package file: ${relativeFile}`);

  const absoluteFile = path.resolve(packageDir, ...relativeFile.split('/'));
  assert(
    absoluteFile.startsWith(`${packageDir}${path.sep}`),
    `Integrity manifest references a file outside the package: ${relativeFile}`,
  );

  const content = await readFile(absoluteFile);
  const actualHash = createHash('sha256').update(content).digest('hex');
  assert(actualHash === expectedHash, `Integrity hash mismatch for ${relativeFile}. Rebuild the library package.`);
  assert(
    sha256SumSet.has(`${expectedHash}  ${relativeFile}`),
    `SHA256SUMS.txt is missing the integrity entry for ${relativeFile}.`,
  );
}

console.log(`Validated library package ${publishPackage.name}@${publishPackage.version} (${files.length} files).`);
