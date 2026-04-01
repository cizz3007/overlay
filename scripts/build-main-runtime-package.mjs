import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const rootPackagePath = path.join(projectRoot, 'package.json');
const trackerSourcePath = path.join(projectRoot, 'main', 'stratum-overlay-tracker.ps1');
const runtimeEntryPoint = path.join(projectRoot, 'main', 'runtime.js');
const preloadEntryPoint = path.join(projectRoot, 'main', 'preload.js');

const rootPackage = JSON.parse(await readFile(rootPackagePath, 'utf8'));
const packageName = `${rootPackage.name || 'overlay'}-main`;
const outDir = path.join(projectRoot, 'release', 'npm', 'main-runtime-package');
const trackerSource = await readFile(trackerSourcePath, 'utf8');
const embeddedTrackerSource = gzipSync(Buffer.from(trackerSource, 'utf8')).toString('base64');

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
  define: {
    __STRATUM_EMBEDDED_TRACKER_SOURCE_GZIP_BASE64__: JSON.stringify(embeddedTrackerSource),
  },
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

const publishPackage = {
  name: packageName,
  version: rootPackage.version || '0.0.0',
  description: 'Bundled Electron main-process runtime for the overlay system.',
  main: './index.cjs',
  type: 'commonjs',
  exports: {
    '.': './index.cjs',
    './preload': './preload.cjs',
  },
  os: ['win32'],
  engines: {
    node: '>=18',
  },
  peerDependencies: {
    electron: '>=28',
  },
  files: [
    'index.cjs',
    'preload.cjs',
    'README.md',
  ],
  keywords: [
    'electron',
    'overlay',
    'windows',
    'main-process',
    'stratum',
  ],
  license: 'UNLICENSED',
};

const readme = `# ${packageName}

Bundled/minified Electron main-process runtime for the overlay system.

## Install

\`\`\`bash
npm install ${packageName}
\`\`\`

## Usage

\`\`\`js
const path = require('path');
const { startOverlayRuntime } = require('${packageName}');

startOverlayRuntime({
  licenseKey: process.env.STRATUM_LICENSE_KEY,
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
- The tracking PowerShell source is compressed and restored at runtime.
- This reduces casual inspection, but it does not make reverse engineering impossible.
`;

await writeFile(path.join(outDir, 'package.json'), `${JSON.stringify(publishPackage, null, 2)}\n`, 'utf8');
await writeFile(path.join(outDir, 'README.md'), readme, 'utf8');

console.log(`Created protected Electron main package at ${outDir}`);
