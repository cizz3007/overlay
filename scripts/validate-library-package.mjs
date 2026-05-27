import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const rootPackage = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
const packageDir = path.join(projectRoot, 'release', 'npm', 'library-package');
const packagePath = path.join(packageDir, 'package.json');

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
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

assert(publishPackage.name === rootPackage.name, 'Generated package name must match the public library name.');
assert(publishPackage.private !== true, 'Generated library package must be publishable.');
assert(publishPackage.type === 'commonjs', 'Generated package must keep CommonJS as the default for bundled runtime .js files.');
assert(publishPackage.main === './index.cjs', 'Generated package must expose a CommonJS entry.');
assert(publishPackage.module === './index.mjs', 'Generated package must expose an ESM entry.');
assert(publishPackage.types === './index.d.ts', 'Generated package must expose TypeScript declarations.');
assert(publishPackage.exports?.['.']?.require === './index.cjs', 'Package exports must include the CJS entry.');
assert(publishPackage.exports?.['.']?.import === './index.mjs', 'Package exports must include the ESM entry.');
assert(publishPackage.exports?.['.']?.types === './index.d.ts', 'Package exports must include types.');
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
  'main/dxgi-color-bridge.js',
  'main/integrity.js',
  'main/license.js',
  'native/ch-overlay-node/index.js',
  'native/ch-overlay-node/index.d.ts',
  'native/dxgi-color-node/index.js',
  'native/dxgi-color-node/index.d.ts',
  'INTEGRITY.json',
  'SHA256SUMS.txt',
  'README.md',
]) {
  assert(fileSet.has(requiredFile), `Missing required library package file: ${requiredFile}`);
}

assert(
  files.some((file) => /^native\/ch-overlay-node\/.+\.node$/.test(file)),
  'Missing ch-overlay native .node binding in the library package.',
);
assert(
  files.some((file) => /^native\/dxgi-color-node\/.+\.node$/.test(file)),
  'Missing dxgi-color native .node binding in the library package.',
);

const forbiddenPatterns = [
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

console.log(`Validated library package contents (${files.length} files).`);
