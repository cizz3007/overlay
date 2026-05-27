import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const [packageDirArg, tarballArg] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!packageDirArg || !tarballArg) {
  fail('Usage: node scripts/pack-generated-package.mjs <package-dir> <tarball-path>');
}

const packageDir = path.resolve(projectRoot, packageDirArg);
const tarballPath = path.resolve(projectRoot, tarballArg);

if (!packageDir.startsWith(projectRoot + path.sep)) {
  fail(`Package directory must stay inside the project: ${packageDir}`);
}

if (!tarballPath.startsWith(projectRoot + path.sep)) {
  fail(`Tarball path must stay inside the project: ${tarballPath}`);
}

if (!existsSync(path.join(packageDir, 'package.json'))) {
  fail(`Generated package is missing package.json: ${packageDir}`);
}

const yarnCommand = process.platform === 'win32' ? 'yarn.cmd' : 'yarn';
const result = spawnSync(yarnCommand, ['pack', '--filename', tarballPath], {
  cwd: packageDir,
  env: process.env,
  shell: process.platform === 'win32',
  stdio: 'inherit',
});

if (result.error) {
  console.error(result.error.message);
}

process.exit(result.status ?? 1);
