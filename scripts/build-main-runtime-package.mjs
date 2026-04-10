import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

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
  description: 'Bundled Electron main-process runtime for the ch-overlay system.',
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
- Window tracking requires \`ch-overlay-node\` native binaries next to your app (build with \`npm run build:ch-overlay\` in the source repo).
`;

await writeFile(path.join(outDir, 'package.json'), `${JSON.stringify(publishPackage, null, 2)}\n`, 'utf8');
await writeFile(path.join(outDir, 'README.md'), readme, 'utf8');

console.log(`Created protected Electron main package at ${outDir}`);
