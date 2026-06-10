import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const rootPackagePath = path.join(projectRoot, 'package.json');
const runtimeEntryPoint = path.join(projectRoot, 'main', 'runtime.js');
const preloadEntryPoint = path.join(projectRoot, 'main', 'preload.js');

const rootPackage = JSON.parse(await readFile(rootPackagePath, 'utf8'));
const packageName = `${rootPackage.name || 'overlay'}-main`;
const outDir = path.join(projectRoot, 'release', 'npm', 'main-runtime-package');

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  entryPoints: [runtimeEntryPoint],
  outfile: path.join(outDir, 'index.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  charset: 'ascii',
  external: ['electron'],
});

await build({
  entryPoints: [path.join(projectRoot, 'main', 'license.js')],
  outfile: path.join(outDir, 'license.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  charset: 'ascii',
  external: ['electron'],
});

await build({
  entryPoints: [preloadEntryPoint],
  outfile: path.join(outDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  charset: 'ascii',
  external: ['electron'],
});

await build({
  entryPoints: [path.join(projectRoot, 'main', 'macos-window-tracker.js')],
  outfile: path.join(outDir, 'macos-window-tracker.js'),
  bundle: false,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  charset: 'ascii',
});

await cp(
  path.join(projectRoot, 'main', 'macos-screen-color-helper.swift'),
  path.join(outDir, 'macos-screen-color-helper.swift'),
);

const publishPackage = {
  name: packageName,
  version: rootPackage.version || '0.0.0',
  description: 'Bundled Electron main-process runtime for the ch-overlay system.',
  main: './index.cjs',
  type: 'commonjs',
  exports: {
    '.': './index.cjs',
    './preload': './preload.cjs',
  },
  os: ['win32', 'darwin'],
  engines: {
    node: '>=18',
  },
  peerDependencies: {
    electron: '>=28',
  },
  files: [
    'index.cjs',
    'license.cjs',
    'macos-screen-color-helper.swift',
    'macos-window-tracker.js',
    'preload.cjs',
    'INTEGRITY.json',
    'INTEGRITY.pub.pem',
    'LICENSE.pub.pem',
    'README.md',
  ],
  keywords: [
    'electron',
    'overlay',
    'windows',
    'macos',
    'main-process',
    'ch-overlay',
  ],
  license: 'UNLICENSED',
};

const readme = `# ${packageName}

Bundled/minified Electron main-process runtime for the ch-overlay system.

## Install

\`\`\`bash
npm install ${packageName}
\`\`\`

## Usage

\`\`\`js
const path = require('path');
const { startOverlayRuntime } = require('${packageName}');

startOverlayRuntime({
  renderer: {
    devServerUrl: 'http://localhost:3000',
    distIndexPath: path.join(__dirname, 'dist', 'index.html'),
    controlRoute: 'main',
    overlayRoute: 'overlay',
  },
  targets: [
    { name: 'Notepad', mode: 'contains' },
  ],
});
\`\`\`

## Notes

- The package uses its own bundled \`preload.cjs\` internally.
- Window tracking uses \`ch-overlay-node\` on Windows and the bundled macOS Accessibility adapter on macOS.
- Screen color capture uses \`dxgi-color-node\` on Windows and the bundled ScreenCaptureKit helper source on macOS.
`;

await writeFile(path.join(outDir, 'package.json'), `${JSON.stringify(publishPackage, null, 2)}\n`, 'utf8');
await writeFile(path.join(outDir, 'README.md'), readme, 'utf8');

async function collectFiles(dir, baseDir = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const absolutePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(absolutePath, baseDir)));
      continue;
    }

    files.push(path.relative(baseDir, absolutePath));
  }

  return files.sort();
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }

  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
}

function loadOptionalPrivateKey() {
  const inlineKey = process.env.STRATUM_INTEGRITY_PRIVATE_KEY_PEM;
  if (inlineKey) {
    return inlineKey;
  }

  const keyPath = process.env.STRATUM_INTEGRITY_PRIVATE_KEY_PATH;
  if (keyPath && existsSync(keyPath)) {
    return readFileSync(keyPath, 'utf8');
  }

  return null;
}

function derivePublicKeyPem(privateKeyPem) {
  return createPublicKey(createPrivateKey(privateKeyPem)).export({
    type: 'spki',
    format: 'pem',
  });
}

const packagedFiles = (await collectFiles(outDir)).filter((file) => file !== 'INTEGRITY.json');
const integrityFiles = {};
for (const relativeFile of packagedFiles) {
  const absolutePath = path.join(outDir, relativeFile);
  const fileStats = await stat(absolutePath);
  if (!fileStats.isFile()) {
    continue;
  }

  const digest = createHash('sha256').update(await readFile(absolutePath)).digest('hex');
  integrityFiles[relativeFile] = digest;
}

const integrityManifest = {
  version: 1,
  algorithm: 'sha256',
  files: integrityFiles,
};

const privateKeyPem = loadOptionalPrivateKey();
if (privateKeyPem) {
  integrityManifest.signature = sign(
    null,
    Buffer.from(stableStringify(integrityManifest)),
    createPrivateKey(privateKeyPem),
  ).toString('base64');

  await writeFile(path.join(outDir, 'INTEGRITY.pub.pem'), derivePublicKeyPem(privateKeyPem), 'utf8');
}

const bundledLicensePublicKeyPath = process.env.STRATUM_LICENSE_PUBLIC_KEY_PATH;
if (bundledLicensePublicKeyPath && existsSync(bundledLicensePublicKeyPath)) {
  await writeFile(
    path.join(outDir, 'LICENSE.pub.pem'),
    readFileSync(bundledLicensePublicKeyPath, 'utf8'),
    'utf8',
  );
}

await writeFile(
  path.join(outDir, 'INTEGRITY.json'),
  `${JSON.stringify(integrityManifest, null, 2)}\n`,
  'utf8',
);

console.log(`Created protected Electron main package at ${outDir}`);
