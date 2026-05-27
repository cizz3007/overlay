import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const releaseVersion = process.argv[2];

if (!releaseVersion) {
  throw new Error('Usage: node scripts/build-release-library-package.mjs <release-version>');
}

function runNodeScript(scriptName, args = []) {
  const result = spawnSync(process.execPath, [path.join('scripts', scriptName), ...args], {
    cwd: projectRoot,
    stdio: 'inherit',
    shell: false,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

runNodeScript('build-library-package.mjs', [releaseVersion]);
runNodeScript('validate-library-package.mjs', ['--expected-version', releaseVersion]);
