const publicScopes = ['core', 'runtime', 'native', 'package', 'security'];
const noReleaseScopes = ['examples', 'renderer', 'docs', 'ci', 'tests', 'release'];
const parserOpts = {
  noteKeywords: ['BREAKING CHANGE', 'BREAKING CHANGES'],
};

const releaseRules = [
  ...noReleaseScopes.map((scope) => ({ scope, release: false })),
  ...publicScopes.map((scope) => ({ breaking: true, scope, release: 'major' })),
  ...publicScopes.map((scope) => ({ type: 'feat', scope, release: 'minor' })),
  ...publicScopes.map((scope) => ({ type: 'fix', scope, release: 'patch' })),
  ...publicScopes.map((scope) => ({ type: 'perf', scope, release: 'patch' })),
  ...publicScopes.map((scope) => ({ type: 'refactor', scope, release: 'patch' })),
  { type: 'fix', scope: 'deps', release: 'patch' },
  { type: 'chore', scope: 'deps', release: 'patch' },
  { type: 'build', scope: 'native', release: 'patch' },
  { type: 'build', scope: 'package', release: 'patch' },
  { type: 'docs', release: false },
  { type: 'test', release: false },
  { type: 'ci', release: false },
  { type: 'chore', release: false },
  { type: 'build', release: false },
];

module.exports = {
  branches: ['main'],
  tagFormat: 'v${version}',
  plugins: [
    [
      '@semantic-release/commit-analyzer',
      {
        preset: 'conventionalcommits',
        parserOpts,
        releaseRules,
      },
    ],
    [
      '@semantic-release/release-notes-generator',
      {
        preset: 'conventionalcommits',
        parserOpts,
      },
    ],
    [
      '@semantic-release/exec',
      {
        verifyConditionsCmd: 'yarn build:library:package && yarn validate:library-package',
        prepareCmd: 'node scripts/build-release-library-package.mjs ${nextRelease.version}',
      },
    ],
    [
      '@semantic-release/npm',
      {
        pkgRoot: 'release/npm/library-package',
        tarballDir: 'release/npm',
        npmPublish: true,
      },
    ],
  ],
};
