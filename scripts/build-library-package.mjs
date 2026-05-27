import { build } from 'esbuild';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const outDir = path.join(projectRoot, 'release', 'npm', 'library-package');
const rootPackagePath = path.join(projectRoot, 'package.json');
const rootPackage = JSON.parse(await readFile(rootPackagePath, 'utf8'));

const publicPackageName = rootPackage.name || 'the-overlay';
const version = resolvePackageVersion();

function resolvePackageVersion() {
  const requestedVersion = process.argv[2] || process.env.THE_OVERLAY_LIBRARY_VERSION;
  const resolvedVersion = requestedVersion || rootPackage.version || '0.0.0';
  const semverPattern =
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

  if (!semverPattern.test(resolvedVersion)) {
    throw new Error(`Invalid library package version: ${resolvedVersion}`);
  }

  return resolvedVersion;
}

const runtimeEntries = [
  {
    entry: path.join(projectRoot, 'main', 'runtime.js'),
    outfile: path.join(outDir, 'main', 'runtime.js'),
  },
  {
    entry: path.join(projectRoot, 'main', 'preload.js'),
    outfile: path.join(outDir, 'main', 'preload.js'),
  },
  {
    entry: path.join(projectRoot, 'main', 'ch-overlay-bridge.js'),
    outfile: path.join(outDir, 'main', 'ch-overlay-bridge.js'),
  },
  {
    entry: path.join(projectRoot, 'main', 'dxgi-color-bridge.js'),
    outfile: path.join(outDir, 'main', 'dxgi-color-bridge.js'),
  },
  {
    entry: path.join(projectRoot, 'main', 'integrity.js'),
    outfile: path.join(outDir, 'main', 'integrity.js'),
  },
  {
    entry: path.join(projectRoot, 'main', 'license.js'),
    outfile: path.join(outDir, 'main', 'license.js'),
  },
];

const nativeDirs = [
  ['ch-overlay-node', ['index.js', 'index.d.ts', 'package.json']],
  ['dxgi-color-node', ['index.js', 'index.d.ts', 'package.json']],
];

await rm(outDir, { recursive: true, force: true });
await mkdir(path.join(outDir, 'main'), { recursive: true });
await mkdir(path.join(outDir, 'native'), { recursive: true });

for (const config of runtimeEntries) {
  await build({
    entryPoints: [config.entry],
    outfile: config.outfile,
    bundle: false,
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    charset: 'ascii',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
  });
}

for (const [dirName, files] of nativeDirs) {
  const sourceDir = path.join(projectRoot, 'native', dirName);
  const destDir = path.join(outDir, 'native', dirName);
  await mkdir(destDir, { recursive: true });

  for (const fileName of files) {
    await cp(path.join(sourceDir, fileName), path.join(destDir, fileName));
  }

  const sourceEntries = await readdir(sourceDir);
  for (const fileName of sourceEntries) {
    if (!fileName.endsWith('.node')) {
      continue;
    }

    await cp(path.join(sourceDir, fileName), path.join(destDir, fileName));
  }
}

const cjsEntry = `'use strict';
const runtime = require('./main/runtime.js');

module.exports = runtime;
`;

const esmEntry = `import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const runtime = require('./main/runtime.js');

export const DEFAULT_INTERACTION_GRACE_MS = runtime.DEFAULT_INTERACTION_GRACE_MS;
export const createOverlayRuntime = runtime.createOverlayRuntime;
export const resolvePreloadPath = runtime.resolvePreloadPath;
export const processTracking = runtime.processTracking;
export default runtime;
`;

const typeDefs = `export type OverlayTargetMode = 'exact' | 'contains';

export interface OverlayTarget {
  name: string;
  mode?: OverlayTargetMode;
}

export interface OverlayRendererOptions {
  devServerUrl?: string;
  distIndexPath?: string;
  controlRoute?: string;
  overlayRoute?: string;
}

export interface OverlayRuntimeOptions {
  envPath?: string;
  targets?: OverlayTarget[];
  renderer?: OverlayRendererOptions;
  interactionGraceMs?: number;
  controlWindowTitle?: string;
  controlWindowOptions?: Record<string, unknown>;
  overlayWindowOptions?: Record<string, unknown>;
  quitOnAllWindowsClosed?: boolean;
  logNativeStatus?: boolean;
  logLicenseStatus?: boolean;
  verifyIntegrity?: boolean;
  requireSignedIntegrity?: boolean;
  integrityPublicKey?: string;
  integrityManifestPath?: string;
  license?: {
    enabled?: boolean;
    required?: boolean;
    endpoint?: string;
    method?: string;
    apiKey?: string;
    headers?: Record<string, string>;
    token?: string | Record<string, unknown>;
    publicKey?: string;
    appId?: string;
    appVersion?: string;
    machineId?: string;
    metadata?: Record<string, unknown>;
    timeoutMs?: number;
  };
}

export interface OverlayRuntimeHandle {
  start(): Promise<{
    controlWindow: unknown;
    overlayWindow: unknown;
    trackingReady: boolean;
    dxgiColorReady: boolean;
    preloadPath: string;
  }>;
  getWindows(): {
    controlWindow: unknown;
    overlayWindow: unknown;
  };
  getPreloadPath(): string;
}

export declare const DEFAULT_INTERACTION_GRACE_MS: number;
export declare function createOverlayRuntime(options?: OverlayRuntimeOptions): OverlayRuntimeHandle;
export declare function resolvePreloadPath(): string;
export declare function processTracking(options?: OverlayRuntimeOptions): Promise<{
  controlWindow: unknown;
  overlayWindow: unknown;
  trackingReady: boolean;
  dxgiColorReady: boolean;
  preloadPath: string;
}>;

declare const _default: {
  DEFAULT_INTERACTION_GRACE_MS: typeof DEFAULT_INTERACTION_GRACE_MS;
  createOverlayRuntime: typeof createOverlayRuntime;
  resolvePreloadPath: typeof resolvePreloadPath;
  processTracking: typeof processTracking;
};

export default _default;
`;

const readme = `# ${publicPackageName}

Electron overlay runtime packaged as a reusable library.

## Install

\`\`\`bash
npm install ${publicPackageName}
\`\`\`

## Usage

\`\`\`js
import path from 'node:path';
import { processTracking } from '${publicPackageName}';

await processTracking({
  envPath: path.join(process.cwd(), '.env'),
  renderer: {
    devServerUrl: 'http://localhost:3000',
    distIndexPath: path.join(process.cwd(), 'dist', 'index.html'),
    controlRoute: 'main',
    overlayRoute: 'overlay',
  },
  targets: [
    { name: 'Notepad', mode: 'contains' },
  ],
});
\`\`\`

## Distribution Notes

- The package ships minified CommonJS runtime files plus an ESM entry wrapper.
- Native Windows bindings are included under \`native/\`.
- \`INTEGRITY.json\` is verified automatically by the runtime when present.
- Optional signed license tokens can be verified with a bundled or injected public key.
- \`SHA256SUMS.txt\` can be used for manual verification after packing.
- Do not embed long-lived secrets in client bundles. Use external secret delivery or a server-side licensing check.

## Limits

Client-side obfuscation raises effort, but it does not make reverse engineering impossible. Pair this package with code signing, server-side checks, and per-release key rotation when the threat model justifies it.
`;

const publishPackage = {
  name: publicPackageName,
  version,
  description: 'Reusable Electron overlay runtime with bundled Windows native bridges.',
  license: 'UNLICENSED',
  type: 'commonjs',
  main: './index.cjs',
  module: './index.mjs',
  types: './index.d.ts',
  exports: {
    '.': {
      types: './index.d.ts',
      import: './index.mjs',
      require: './index.cjs',
    },
    './preload': './main/preload.js',
    './package.json': './package.json',
  },
  files: [
    'index.cjs',
    'index.mjs',
    'index.d.ts',
    'main/',
    'native/',
    'INTEGRITY.json',
    'INTEGRITY.pub.pem',
    'LICENSE.pub.pem',
    'README.md',
    'SHA256SUMS.txt',
  ],
  os: ['win32'],
  engines: {
    node: '>=18',
  },
  peerDependencies: {
    electron: '>=28',
  },
  dependencies: {
    dotenv: rootPackage.dependencies?.dotenv || '^17.2.3',
  },
  keywords: [
    'electron',
    'overlay',
    'windows',
    'napi',
    'game-overlay',
  ],
};

await writeFile(path.join(outDir, 'index.cjs'), cjsEntry, 'utf8');
await writeFile(path.join(outDir, 'index.mjs'), esmEntry, 'utf8');
await writeFile(path.join(outDir, 'index.d.ts'), typeDefs, 'utf8');
await writeFile(path.join(outDir, 'README.md'), readme, 'utf8');
await writeFile(path.join(outDir, 'package.json'), `${JSON.stringify(publishPackage, null, 2)}\n`, 'utf8');

async function collectFiles(dir, baseDir = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const absolutePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(absolutePath, baseDir)));
      continue;
    }

    files.push(path.relative(baseDir, absolutePath).replace(/\\/g, '/'));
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

const packagedFiles = (await collectFiles(outDir)).filter(
  (file) => file !== 'SHA256SUMS.txt' && file !== 'INTEGRITY.json',
);
const checksums = [];
const integrityFiles = {};

for (const relativeFile of packagedFiles) {
  const absoluteFile = path.join(outDir, relativeFile);
  const fileStats = await stat(absoluteFile);
  if (!fileStats.isFile()) {
    continue;
  }

  const content = await readFile(absoluteFile);
  const digest = createHash('sha256').update(content).digest('hex');
  checksums.push(`${digest}  ${relativeFile}`);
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
await writeFile(path.join(outDir, 'SHA256SUMS.txt'), `${checksums.join('\n')}\n`, 'utf8');

console.log(`Created library package ${publicPackageName}@${version} at ${outDir}`);
