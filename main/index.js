const path = require('path');

const envPath = path.join(__dirname, '..', '.env');
require('dotenv').config({ path: envPath });

const { startOverlayRuntime } = require('./runtime');

const DEFAULT_LICENSE_KEY = '64617461227465737440746573742e636f6d7c323032362d30332d333122d27a793b9159631012e330f5440083c34ac009ef511010b517c99116b9708f8f018240d2f82515d40338d60526986c53781ade9fbaebf64ac883b1a260bf6a07';

startOverlayRuntime({
  envPath,
  licenseKey: process.env.STRATUM_LICENSE_KEY || DEFAULT_LICENSE_KEY,
  renderer: {
    devServerUrl: 'http://localhost:3000',
    distIndexPath: path.join(__dirname, '..', 'dist', 'index.html'),
    controlRoute: 'main',
    overlayRoute: 'overlay',
  },
  targets: [
    { name: '메모장', mode: 'contains' },
    { name: '마비노기 모바일', mode: 'exact' },
    { name: 'MapleStory', mode: 'exact' },
    { name: 'Brood War', mode: 'exact' },
  ],
}).catch((error) => {
  console.error('[STRATUM-RS] Failed to start overlay runtime:', error);
  process.exitCode = 1;
});
