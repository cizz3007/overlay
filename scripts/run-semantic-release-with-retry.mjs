import { spawn, spawnSync } from 'node:child_process';

const maxAttempts = Number(process.env.SEMANTIC_RELEASE_MAX_ATTEMPTS || 3);
const baseDelayMs = Number(process.env.SEMANTIC_RELEASE_RETRY_DELAY_MS || 30000);
const yarnCommand = 'yarn';
const useShell = process.platform === 'win32';

function runRelease() {
  return new Promise((resolve) => {
    const child = spawn(yarnCommand, ['release', '--debug'], {
      env: process.env,
      shell: useShell,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stdout.write(text);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stderr.write(text);
    });

    child.on('error', (error) => {
      process.stderr.write(`${error.stack || error.message}\n`);
      resolve({ status: 1, output: `${output}\n${error.stack || error.message}` });
    });

    child.on('close', (status) => {
      resolve({ status: status ?? 1, output });
    });
  });
}

function isTransientGitHubTagPushError(output) {
  return (
    /git push --tags/i.test(output) &&
    /remote:\s+Internal Server Error/i.test(output) &&
    /failed to push some refs/i.test(output) &&
    Boolean(extractRejectedTag(output))
  );
}

function extractRejectedTag(output) {
  return /!\s+\[remote rejected]\s+(v[^\s]+)\s+->\s+\1/i.exec(output)?.[1] || null;
}

function runGit(args, options = {}) {
  return spawnSync('git', args, {
    encoding: 'utf8',
    shell: false,
    ...options,
  });
}

function cleanupFailedLocalReleaseState(tagName) {
  const tagResult = runGit(['tag', '--list', tagName]);
  if (tagResult.status === 0 && tagResult.stdout.trim() === tagName) {
    const deleteResult = runGit(['tag', '-d', tagName]);
    process.stdout.write(deleteResult.stdout || '');
    process.stderr.write(deleteResult.stderr || '');

    if (deleteResult.status !== 0) {
      return false;
    }
  }

  const notesResult = runGit(['notes', '--ref', 'semantic-release', 'remove', 'HEAD']);
  if (notesResult.status !== 0 && !/no note found/i.test(notesResult.stderr || notesResult.stdout || '')) {
    process.stderr.write(notesResult.stderr || notesResult.stdout || '');
    return false;
  }

  return true;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
  console.log(`semantic_release_attempt=${attempt}/${maxAttempts}`);

  const result = await runRelease();
  if (result.status === 0) {
    process.exit(0);
  }

  if (attempt >= maxAttempts || !isTransientGitHubTagPushError(result.output)) {
    process.exit(result.status);
  }

  const rejectedTag = extractRejectedTag(result.output);
  if (!rejectedTag || !cleanupFailedLocalReleaseState(rejectedTag)) {
    process.exit(result.status);
  }

  const delayMs = baseDelayMs * attempt;
  console.warn(`semantic_release_transient_github_tag_push_error=true rejected_tag=${rejectedTag} retry_after_ms=${delayMs}`);
  await sleep(delayMs);
}
