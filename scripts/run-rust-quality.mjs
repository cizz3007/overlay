import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const nativeDir = path.join(projectRoot, 'native');
const nativePackages = ['ch-overlay', 'ch-overlay-node', 'dxgi-color-node'];
const command = process.argv[2] || 'test';
const allowMissing = process.argv.includes('--allow-missing');
const isWindows = process.platform === 'win32';
const commandArgs = process.argv.slice(3).filter((arg) => arg !== '--allow-missing');

const toolHints = {
  audit: 'cargo install cargo-audit --locked',
  deny: 'cargo install cargo-deny --locked',
  geiger: 'cargo install cargo-geiger --locked',
  'llvm-cov': 'cargo install cargo-llvm-cov --locked',
  nextest: 'cargo install cargo-nextest --locked',
  miri: 'rustup toolchain install nightly && rustup +nightly component add miri',
};

function run(program, args, options = {}) {
  const label = options.label || `${program} ${args.join(' ')}`;
  console.log(`[rust-quality] ${label}`);
  const result = spawnSync(program, args, {
    cwd: nativeDir,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

function hasCargoSubcommand(subcommand) {
  const result = spawnSync('cargo', [subcommand, '--version'], {
    cwd: nativeDir,
    stdio: 'ignore',
    shell: false,
    windowsHide: true,
  });
  return !result.error && result.status === 0;
}

function requireCargoSubcommand(subcommand, displayName = subcommand) {
  if (hasCargoSubcommand(subcommand)) {
    return true;
  }

  const hint = toolHints[subcommand] || `cargo install cargo-${subcommand} --locked`;
  const message = `[rust-quality] missing ${displayName}. Install it with: ${hint}`;
  if (allowMissing) {
    console.warn(`${message} (skipped)`);
    return false;
  }

  console.error(message);
  process.exit(1);
}

function hasNightlyMiri() {
  const result = spawnSync('cargo', ['+nightly', 'miri', '--version'], {
    cwd: nativeDir,
    stdio: 'ignore',
    shell: false,
    windowsHide: true,
  });
  return !result.error && result.status === 0;
}

function requireNightlyMiri() {
  if (hasNightlyMiri()) {
    return true;
  }

  const message = `[rust-quality] missing nightly Miri. Install it with: ${toolHints.miri}`;
  if (allowMissing) {
    console.warn(`${message} (skipped)`);
    return false;
  }

  console.error(message);
  process.exit(1);
}

function runRustTests() {
  run('cargo', ['check', '--workspace'], {
    label: 'cargo check --workspace',
  });

  if (hasCargoSubcommand('nextest')) {
    run('cargo', ['nextest', 'run', '-p', 'ch-overlay'], {
      label: 'cargo nextest run -p ch-overlay',
    });
    return;
  }

  console.warn(
    `[rust-quality] cargo-nextest not found; falling back to cargo test. ` +
      `Install with: ${toolHints.nextest}`,
  );
  run('cargo', ['test', '-p', 'ch-overlay'], {
    label: 'cargo test -p ch-overlay',
  });
}

function runClippy() {
  run('cargo', ['clippy', '--workspace', '--all-targets', '--', '-D', 'warnings'], {
    label: 'cargo clippy --workspace --all-targets -- -D warnings',
  });
}

function runBenchmarks() {
  if (!isWindows) {
    console.warn('[rust-quality] ch-overlay engine benchmarks are Windows-only; skipped.');
    return;
  }

  run('cargo', ['bench', '-p', 'ch-overlay', '--features', 'internal-bench', '--bench', 'engine_state'], {
    label: 'cargo bench -p ch-overlay --features internal-bench --bench engine_state',
  });
}

function runBenchWithCriterionArgs(args, labelSuffix) {
  if (!isWindows) {
    console.warn('[rust-quality] ch-overlay engine benchmarks are Windows-only; skipped.');
    return;
  }

  run(
    'cargo',
    [
      'bench',
      '-p',
      'ch-overlay',
      '--features',
      'internal-bench',
      '--bench',
      'engine_state',
      '--',
      ...args,
    ],
    {
      label:
        `cargo bench -p ch-overlay --features internal-bench --bench engine_state -- ` +
        labelSuffix,
    },
  );
}

function runBenchSaveBaseline() {
  const baseline = commandArgs[0] || 'main';
  runBenchWithCriterionArgs(['--save-baseline', baseline], `--save-baseline ${baseline}`);
}

function runBenchCompareBaseline() {
  const baseline = commandArgs[0] || 'main';
  runBenchWithCriterionArgs(['--baseline', baseline], `--baseline ${baseline}`);
}

function runBenchProfileTime() {
  const seconds = commandArgs[0] || '10';
  runBenchWithCriterionArgs(['--profile-time', seconds], `--profile-time ${seconds}`);
}

function runBenchSmoke() {
  run('cargo', ['test', '-p', 'ch-overlay', '--benches', '--features', 'internal-bench'], {
    label: 'cargo test -p ch-overlay --benches --features internal-bench',
  });
}

function runProfilingBuild() {
  run('cargo', ['build', '--workspace', '--profile', 'profiling'], {
    label: 'cargo build --workspace --profile profiling',
  });
}

function runAudit() {
  if (!requireCargoSubcommand('audit', 'cargo-audit')) {
    return;
  }
  run('cargo', ['audit'], {
    label: 'cargo audit',
  });
}

function runDeny() {
  if (!requireCargoSubcommand('deny', 'cargo-deny')) {
    return;
  }
  run('cargo', ['deny', 'check', 'advisories', 'bans', 'sources'], {
    label: 'cargo deny check advisories bans sources',
  });
}

function runGeiger() {
  if (!requireCargoSubcommand('geiger', 'cargo-geiger')) {
    return;
  }

  for (const packageName of nativePackages) {
    const manifestPath = path.join(nativeDir, packageName, 'Cargo.toml');
    run('cargo', ['geiger', '--manifest-path', manifestPath, '--all-features', '--forbid-only'], {
      label: `cargo geiger --manifest-path ${manifestPath} --all-features --forbid-only`,
    });
  }
}

function runCoverage() {
  if (!requireCargoSubcommand('llvm-cov', 'cargo-llvm-cov')) {
    return;
  }
  run('cargo', ['llvm-cov', '--workspace', '--summary-only'], {
    label: 'cargo llvm-cov --workspace --summary-only',
  });
}

function runMiri() {
  if (!requireNightlyMiri()) {
    return;
  }
  run('cargo', ['+nightly', 'miri', 'test', '-p', 'ch-overlay', '--lib'], {
    label: 'cargo +nightly miri test -p ch-overlay --lib',
  });
}

const commands = {
  test: runRustTests,
  clippy: runClippy,
  bench: runBenchmarks,
  'bench:save-baseline': runBenchSaveBaseline,
  'bench:baseline': runBenchCompareBaseline,
  'bench:profile-time': runBenchProfileTime,
  'bench:smoke': runBenchSmoke,
  'profile:build': runProfilingBuild,
  audit: runAudit,
  deny: runDeny,
  geiger: runGeiger,
  coverage: runCoverage,
  miri: runMiri,
  security: () => {
    runAudit();
    runDeny();
    runGeiger();
  },
  quality: () => {
    runRustTests();
    runClippy();
    runBenchmarks();
  },
  diagnostics: () => {
    runRustTests();
    runClippy();
    runBenchmarks();
    runAudit();
    runDeny();
    runGeiger();
    runCoverage();
  },
};

if (!commands[command]) {
  console.error(
    `[rust-quality] unknown command "${command}". ` +
      `Expected one of: ${Object.keys(commands).join(', ')}`,
  );
  process.exit(1);
}

commands[command]();
