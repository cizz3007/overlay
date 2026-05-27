import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const commitlintCliPath = path.join(
  projectRoot,
  'node_modules',
  '@commitlint',
  'cli',
  'cli.js',
);

function git(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
  });

  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(result.stderr || `git ${args.join(' ')} failed`);
  }

  return result;
}

function hasCommit(ref) {
  return git(['cat-file', '-e', `${ref}^{commit}`], { allowFailure: true }).status === 0;
}

function isZeroSha(value) {
  return !value || /^0+$/.test(value);
}

function runCommitlint(args, input) {
  const result = spawnSync(process.execPath, [commitlintCliPath, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    input,
    stdio: input ? ['pipe', 'inherit', 'inherit'] : 'inherit',
  });

  if (result.error) {
    console.error(result.error.message);
  }

  process.exit(result.status ?? 1);
}

function readGitHubEvent() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || !existsSync(eventPath)) {
    return {};
  }

  try {
    return JSON.parse(readFileSync(eventPath, 'utf8'));
  } catch (error) {
    console.warn(`Failed to read GitHub event payload: ${error.message}`);
    return {};
  }
}

const passthroughArgs = process.argv.slice(2);
if (passthroughArgs.length > 0) {
  runCommitlint(passthroughArgs);
}

const eventPayload = readGitHubEvent();
const eventName = process.env.GITHUB_EVENT_NAME || '';
const before = process.env.GITHUB_EVENT_BEFORE || process.env.GITHUB_BEFORE || eventPayload.before || '';
const sha = process.env.GITHUB_SHA || 'HEAD';
const baseRef = process.env.GITHUB_BASE_REF || eventPayload.pull_request?.base?.ref || '';

if (eventName === 'pull_request' && baseRef) {
  const base = `origin/${baseRef}`;
  if (hasCommit(base)) {
    runCommitlint(['--from', base, '--to', 'HEAD', '--verbose']);
  }
}

if (eventName === 'push' && !isZeroSha(before) && hasCommit(before)) {
  runCommitlint(['--from', before, '--to', sha, '--verbose']);
}

if (hasCommit('HEAD~1')) {
  runCommitlint(['--from', 'HEAD~1', '--to', 'HEAD', '--verbose']);
}

const message = git(['log', '-1', '--pretty=%B'], { stdio: ['ignore', 'pipe', 'inherit'] }).stdout;
runCommitlint(['--verbose'], message);
