import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');

const hasCodeSigningMaterial = Boolean(
  process.env.CSC_LINK ||
    process.env.WIN_CSC_LINK ||
    process.env.CSC_NAME ||
    process.env.WIN_CSC_NAME,
);

const publisherName = process.env.WIN_PUBLISHER_NAME
  ? process.env.WIN_PUBLISHER_NAME.split(',').map((value) => value.trim()).filter(Boolean)
  : undefined;

const config = {
  appId: 'com.stratumrs.overlay.demo',
  productName: 'Stratum RS Overlay Demo App',
  directories: {
    output: 'release',
  },
  files: [
    'dist/**/*',
    'main/**/*',
    'native/ch-overlay-node/index.js',
    'native/ch-overlay-node/*.node',
    'native/dxgi-color-node/index.js',
    'native/dxgi-color-node/*.node',
    'package.json',
  ],
  extraMetadata: {
    main: 'main/index.js',
  },
  win: {
    target: ['nsis', 'portable'],
    signAndEditExecutable: hasCodeSigningMaterial,
    verifyUpdateCodeSignature: hasCodeSigningMaterial,
    artifactName: '${productName}-${version}-${arch}.${ext}',
    ...(publisherName ? { publisherName } : {}),
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
  },
};

if (!hasCodeSigningMaterial) {
  console.warn(
    '[build:win] No code signing material detected. Build will remain unsigned. ' +
      'Set CSC_LINK/CSC_KEY_PASSWORD or CSC_NAME to enable Windows signing.',
  );
}

export default config;
