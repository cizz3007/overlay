const allowedScopes = [
  'core',
  'runtime',
  'native',
  'package',
  'security',
  'deps',
  'examples',
  'renderer',
  'docs',
  'ci',
  'tests',
  'release',
];

const allowedTypes = [
  'feat',
  'fix',
  'perf',
  'refactor',
  'docs',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
];

module.exports = {
  extends: ['@commitlint/config-conventional'],
  defaultIgnores: true,
  rules: {
    'type-enum': [2, 'always', allowedTypes],
    'scope-empty': [2, 'never'],
    'scope-enum': [2, 'always', allowedScopes],
    'subject-case': [0],
    'body-max-line-length': [1, 'always', 120],
    'footer-max-line-length': [1, 'always', 120],
  },
  prompt: {
    useEmoji: false,
    allowCustomScopes: false,
    allowEmptyScopes: false,
    types: allowedTypes.map((type) => ({ value: type, name: type })),
    scopes: allowedScopes.map((scope) => ({ value: scope, name: scope })),
    messages: {
      type: 'Select the change type:',
      scope: 'Select the scope:',
      subject: 'Write a short subject:',
      body: 'Write a longer body if needed:',
      breaking: 'List breaking changes if any:',
      footerPrefixsSelect: 'Select issue footer type:',
      footer: 'List issue references if any:',
      confirmCommit: 'Use this commit message?',
    },
  },
};
