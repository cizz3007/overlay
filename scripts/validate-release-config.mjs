import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const require = createRequire(import.meta.url);
const commitlintConfig = require(path.join(projectRoot, 'commitlint.config.cjs'));
const releaseConfig = require(path.join(projectRoot, 'release.config.cjs'));
const rootPackage = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
const workflow = await readFile(path.join(projectRoot, '.github', 'workflows', 'release.yml'), 'utf8');

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function pluginTuple(pluginName) {
  return releaseConfig.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === pluginName);
}

const scopeEnum = commitlintConfig.rules?.['scope-enum']?.[2] || [];
for (const requiredScope of ['core', 'runtime', 'native', 'package', 'security', 'deps', 'examples', 'renderer', 'docs', 'ci', 'tests', 'release']) {
  assert(scopeEnum.includes(requiredScope), `Commitlint scope is missing: ${requiredScope}`);
}

assert(commitlintConfig.rules?.['scope-empty']?.[0] === 2, 'Commitlint must require an explicit scope.');
assert(rootPackage.packageManager === 'yarn@1.22.22', 'Package manager must be pinned to Yarn 1.22.22.');
assert(rootPackage.scripts?.preinstall === 'node scripts/enforce-yarn.mjs', 'preinstall must enforce Yarn usage.');
assert(rootPackage.scripts?.prepare === 'husky', 'prepare must install Husky hooks.');
assert(rootPackage.scripts?.commit === 'node scripts/commitizen.mjs', 'commit script must launch Commitizen through the wrapper.');
assert(
  rootPackage.scripts?.['release:check-history'] === 'node scripts/check-release-history.mjs',
  'release:check-history must validate git tags against npm versions.',
);
assert(
  rootPackage.scripts?.['release:ci'] === 'node scripts/run-semantic-release-with-retry.mjs',
  'release:ci must run semantic-release through the GitHub tag-push retry wrapper.',
);
assert(rootPackage.config?.commitizen?.path === 'node_modules/cz-git', 'Commitizen must use the cz-git adapter.');
assert(!existsSync(path.join(projectRoot, 'package-lock.json')), 'package-lock.json must not exist when Yarn is fixed.');

for (const scriptName of ['pack:library', 'pack:main:package', 'pack:main:runtime-package']) {
  const script = rootPackage.scripts?.[scriptName] || '';
  assert(
    script.includes('node scripts/pack-generated-package.mjs'),
    `${scriptName} must pack through scripts/pack-generated-package.mjs.`,
  );
  assert(!script.includes('yarn --cwd'), `${scriptName} must not mix yarn --cwd with relative --filename paths.`);
}

assert(releaseConfig.branches?.includes('main'), 'Semantic release must publish from main.');
assert(releaseConfig.tagFormat === 'v${version}', 'Semantic release must keep v-prefixed npm version tags.');

const execPlugin = pluginTuple('@semantic-release/exec');
assert(execPlugin, 'Semantic release must include @semantic-release/exec.');
assert(
  execPlugin[1]?.verifyConditionsCmd === 'yarn build:library:package && yarn validate:library-package',
  'Semantic release verifyConditions must prebuild and validate the generated package before npm auth checks.',
);
assert(
  execPlugin[1]?.prepareCmd === 'node scripts/build-release-library-package.mjs ${nextRelease.version}',
  'Semantic release prepare must build the package with the computed release version.',
);

const npmPlugin = pluginTuple('@semantic-release/npm');
assert(npmPlugin, 'Semantic release must include @semantic-release/npm.');
assert(npmPlugin[1]?.pkgRoot === 'release/npm/library-package', 'npm publish must target release/npm/library-package.');
assert(npmPlugin[1]?.npmPublish === true, 'npm publishing must be enabled for the generated library package.');
assert(!pluginTuple('@semantic-release/github'), 'GitHub release asset publishing is not part of the library-only release flow.');

assert(workflow.includes('corepack prepare yarn@1.22.22 --activate'), 'Workflow must activate the pinned Yarn version.');
assert(workflow.includes('cache: yarn'), 'Workflow dependency cache must use Yarn.');
assert(workflow.includes('yarn install --frozen-lockfile'), 'Workflow must install with the Yarn lockfile.');
assert(workflow.includes('yarn commitlint:ci'), 'Workflow must lint commit messages before publishing.');
assert(workflow.includes('yarn lint'), 'Workflow must run project lint checks before publishing.');
assert(workflow.includes('yarn validate:library-package'), 'Workflow must validate the generated library package.');
assert(workflow.includes('::group::GitHub context'), 'Workflow must log GitHub context.');
assert(workflow.includes('::group::Commitlint range'), 'Workflow must log commitlint range inputs.');
assert(workflow.includes('::group::Native artifacts'), 'Workflow must log native artifacts.');
assert(workflow.includes('::group::Generated package summary'), 'Workflow must log generated package contents.');
assert(workflow.includes('::group::Pack verification'), 'Workflow must log pack verification details.');
assert(workflow.includes('::group::NPM authentication'), 'Workflow must log npm authentication details.');
assert(workflow.includes('::group::Publish context'), 'Workflow must log npm publish context.');
assert(workflow.includes('npm whoami --registry https://registry.npmjs.org/'), 'Workflow must verify npm authentication before semantic-release.');
assert(workflow.includes('yarn release:check-history'), 'Workflow must block stale git release tags before publishing.');
assert(workflow.includes('NPM_CONFIG_PROVENANCE: false'), 'Private repository npm publish must disable provenance.');
assert(!workflow.includes('NPM_CONFIG_PROVENANCE: true'), 'Private repository npm publish must not enable provenance.');
assert(!workflow.includes('id-token: write'), 'Private repository npm publish must not request OIDC id-token for npm provenance.');
assert(workflow.includes('Push-Location release\\npm\\library-package'), 'Workflow must pack from the generated library package directory.');
assert(workflow.includes('yarn pack --filename the-overlay-check.tgz'), 'Workflow must verify package packing with Yarn.');
assert(workflow.includes('yarn release:ci'), 'Workflow must publish through the semantic-release CI wrapper.');
assert(workflow.includes('NPM_TOKEN'), 'Workflow must require NPM_TOKEN for npm publishing.');
assert(!workflow.includes('npm ci'), 'Workflow must not install with npm.');
assert(!workflow.includes('npm run'), 'Workflow must not run project scripts through npm.');
assert(!workflow.includes('npm run build:win'), 'Workflow must not build Electron Windows artifacts for npm library releases.');
assert(!workflow.includes('electron-builder'), 'Workflow must not invoke electron-builder for npm library releases.');
assert(!workflow.includes('softprops/action-gh-release'), 'Workflow must not publish GitHub Release assets for npm library releases.');

console.log('Validated commitlint and library release configuration.');
