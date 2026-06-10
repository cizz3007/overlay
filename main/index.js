const path = require('path');

const envPath = path.join(__dirname, '..', '.env');
require('dotenv').config({ path: envPath });

const { processTracking } = require('./runtime');

function resolveDemoTargets() {
  if (process.platform === 'darwin') {
    return [
      { name: 'TextEdit', mode: 'exact' },
      { name: '텍스트 편집기', mode: 'exact' },
      { name: 'Notes', mode: 'exact' },
      { name: '메모', mode: 'exact' },
      { name: 'Safari', mode: 'exact' },
      { name: 'Google Chrome', mode: 'exact' },
      { name: 'Cursor', mode: 'exact' },
    ];
  }

  return [
    { name: '메모장', mode: 'contains' },
    { name: '마비노기 모바일', mode: 'exact' },
    { name: 'MapleStory', mode: 'exact' },
    { name: 'Brood War', mode: 'exact' },
  ];
}

processTracking({
  envPath,
  renderer: {
    devServerUrl: 'http://localhost:3000',
    distIndexPath: path.join(__dirname, '..', 'dist', 'index.html'),
    controlRoute: 'main',
    overlayRoute: 'overlay',
  },
  targets: resolveDemoTargets(),
}).catch((error) => {
  console.error('[CH-OVERLAY] Failed to start overlay runtime:', error);
  process.exitCode = 1;
});
