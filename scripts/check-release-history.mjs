import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const rootPackage = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
const packageName = rootPackage.name;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    encoding: 'utf8',
    shell: false,
    ...options,
  });

  if (result.error) {
    throw result.error;
  }

  return result;
}

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-.+)?(?:\+.+)?$/.exec(version);
  if (!match) {
    return null;
  }

  return match.slice(1, 4).map((part) => Number(part));
}

function compareVersions(left, right) {
  const leftParts = parseVersion(left);
  const rightParts = parseVersion(right);

  if (!leftParts || !rightParts) {
    return left.localeCompare(right);
  }

  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] - rightParts[index];
    }
  }

  return left.localeCompare(right);
}

function readGitTagVersions() {
  const result = run('git', ['tag', '--list', 'v*']);
  if (result.status !== 0) {
    throw new Error(result.stderr || 'Failed to read git tags.');
  }

  return result.stdout
    .split(/\r?\n/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .map((tag) => /^v(.+)$/.exec(tag)?.[1])
    .filter((version) => version && parseVersion(version))
    .sort(compareVersions);
}

async function readPublishedVersions() {
  const encodedPackageName = packageName.startsWith('@') ? packageName.replace('/', '%2F') : packageName;
  const response = await fetch(`https://registry.npmjs.org/${encodedPackageName}`, {
    headers: {
      accept: 'application/json',
    },
  });

  if (response.status === 404) {
    return [];
  }

  if (!response.ok) {
    throw new Error(`Failed to read npm versions for ${packageName}: ${response.status} ${response.statusText}`);
  }

  const metadata = await response.json();
  return Object.keys(metadata.versions || {})
    .filter((version) => parseVersion(version))
    .sort(compareVersions);
}

const gitVersions = readGitTagVersions();
const publishedVersions = await readPublishedVersions();
const publishedSet = new Set(publishedVersions);
const missingVersions = gitVersions.filter((version) => !publishedSet.has(version));

console.log(`package=${packageName}`);
console.log(`git_tag_versions=${gitVersions.length ? gitVersions.join(', ') : '(none)'}`);
console.log(`npm_versions=${publishedVersions.length ? publishedVersions.join(', ') : '(none)'}`);

if (missingVersions.length > 0) {
  console.error('');
  console.error('Git release tags exist for versions that are not published to npm:');
  for (const version of missingVersions) {
    console.error(`- v${version}`);
  }
  console.error('');
  console.error('Delete the failed release tags before publishing again, or semantic-release may skip those versions.');
  for (const version of missingVersions) {
    console.error(`  git push origin :refs/tags/v${version}`);
    console.error(`  git tag -d v${version}`);
  }
  process.exit(1);
}

console.log('Release tags and npm published versions are aligned.');
