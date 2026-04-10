import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const rootPackagePath = path.join(projectRoot, 'package.json');
const entryPoint = path.join(projectRoot, 'main', 'stratum-overlay-compat.js');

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

const publishPackage = {
  name: packageName,
  version: rootPackage.version || '0.0.0',
  description: 'Bundled and minified Windows overlay tracking bridge (ch-overlay-node) for Electron apps.',
  main: './index.cjs',
  type: 'commonjs',
  exports: {
    '.': './index.cjs',
  },
  os: ['win32'],
  engines: {
    node: '>=18',
  },
  files: [
    'index.cjs',
    'README.md',
  ],
  keywords: [
    'electron',
    'overlay',
    'windows',
    'tracking',
    'ch-overlay',
  ],
  license: 'UNLICENSED',
};

const readme = `# ${packageName}

Bundled/minified Windows overlay tracking bridge (\`ch-overlay-node\`) extracted from the project's \`main\` runtime.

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

- This package ships only the bundled JS bridge. You must ship \`ch-overlay-node\` \`.node\` binaries separately (same paths as the source app) or rebuild them with \`npm run build:ch-overlay\`.
`;

await writeFile(path.join(outDir, 'package.json'), `${JSON.stringify(publishPackage, null, 2)}\n`, 'utf8');
await writeFile(path.join(outDir, 'README.md'), readme, 'utf8');

console.log(`Created protected npm package at ${outDir}`);
