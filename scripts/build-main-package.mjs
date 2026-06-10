import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const rootPackagePath = path.join(projectRoot, 'package.json');
const entryPoint = path.join(projectRoot, 'main', 'ch-overlay-bridge.js');

const rootPackage = JSON.parse(await readFile(rootPackagePath, 'utf8'));
const packageName = `${rootPackage.name || 'overlay'}-compat`;
const outDir = path.join(projectRoot, 'release', 'npm', 'main-package');
const outFile = path.join(outDir, 'index.cjs');

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  entryPoints: [entryPoint],
  outfile: outFile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  charset: 'ascii',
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

const publishPackage = {
  name: packageName,
  version: rootPackage.version || '0.0.0',
  description: 'Bundled and minified overlay tracking bridge for Electron apps.',
  main: './index.cjs',
  type: 'commonjs',
  exports: {
    '.': './index.cjs',
  },
  os: ['win32', 'darwin'],
  engines: {
    node: '>=18',
  },
  files: [
    'index.cjs',
    'macos-window-tracker.js',
    'README.md',
  ],
  keywords: [
    'electron',
    'overlay',
    'windows',
    'macos',
    'tracking',
    'ch-overlay',
  ],
  license: 'UNLICENSED',
};

const readme = `# ${packageName}

Bundled/minified overlay tracking bridge extracted from the project's \`main\` runtime.

## Install

\`\`\`bash
npm install ${packageName}
\`\`\`

## Usage

\`\`\`js
const overlayCompat = require('${packageName}');

overlayCompat.setOverlayPid(process.pid);
overlayCompat.setOverlayHwnd(0);
overlayCompat.startTracking([{ name: 'Notepad', mode: 'contains' }], (event) => {
  console.log(event);
});
\`\`\`

## Notes

- On Windows, you must ship \`ch-overlay-node\` \`.node\` binaries separately (same paths as the source app) or rebuild them with \`yarn build:ch-overlay\`.
- On macOS, tracking uses the bundled Accessibility adapter and requires Accessibility permission for the host app.
`;

await writeFile(path.join(outDir, 'package.json'), `${JSON.stringify(publishPackage, null, 2)}\n`, 'utf8');
await writeFile(path.join(outDir, 'README.md'), readme, 'utf8');

console.log(`Created protected npm package at ${outDir}`);
