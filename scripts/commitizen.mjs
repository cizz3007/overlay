import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const commitizenBin = path.join(projectRoot, 'node_modules', 'commitizen', 'bin', 'git-cz.js');

const result = spawnSync(process.execPath, [commitizenBin, ...process.argv.slice(2)], {
  cwd: projectRoot,
  env: {
    ...process.env,
    THE_OVERLAY_COMMITIZEN_ACTIVE: '1',
  },
  stdio: 'inherit',
});

if (result.error) {
  console.error(result.error.message);
}

process.exit(result.status ?? 1);
