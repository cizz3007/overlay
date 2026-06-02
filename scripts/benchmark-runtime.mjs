import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createRuntimeHarness,
  focusEvent,
  moveEvent,
  startRuntime,
  wait,
} from './test-harness/overlay-runtime-harness.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRuntimePath = path.join(projectRoot, 'main', 'runtime.js');
const generatedRuntimePath = path.join(
  projectRoot,
  'release',
  'npm',
  'library-package',
  'main',
  'runtime.js',
);

const BENCHMARKS = [
  {
    name: 'runtime-start',
    iterations: 30,
    maxMsPerOp: 100,
    run: async (runtimePath) => {
      const harness = createRuntimeHarness(runtimePath);
      await startRuntime(harness);
    },
  },
  {
    name: 'visibility-toggle',
    iterations: 2000,
    maxMsPerOp: 5,
    prepare: async (runtimePath) => {
      const harness = createRuntimeHarness(runtimePath);
      const { runtime } = await startRuntime(harness);
      runtime.setOverlayVisibilityIntent(true);
      harness.emitTracking(focusEvent());
      return { runtime };
    },
    runPrepared: ({ runtime }) => {
      runtime.toggleOverlayVisibility();
    },
  },
  {
    name: 'tracking-move-event',
    iterations: 2000,
    maxMsPerOp: 5,
    prepare: async (runtimePath) => {
      const harness = createRuntimeHarness(runtimePath);
      const { runtime } = await startRuntime(harness);
      runtime.setOverlayVisibilityIntent(true);
      harness.emitTracking(focusEvent());
      return { harness };
    },
    runPrepared: ({ harness }, iteration) => {
      harness.emitTracking(moveEvent({ x: 10 + (iteration % 20), y: 20 + (iteration % 20) }));
    },
  },
  {
    name: 'dxgi-client-region',
    iterations: 2000,
    maxMsPerOp: 5,
    prepare: async (runtimePath) => {
      const harness = createRuntimeHarness(runtimePath, {
        dxgiColorReady: true,
        screenScale: 1.5,
      });
      await startRuntime(harness);
      harness.controlWindow.setBounds({ x: 10, y: 20, width: 300, height: 200 });
      return { harness };
    },
    runPrepared: ({ harness }, iteration) => {
      harness.ipcMain.invokeFrom(
        harness.controlWindow.webContents,
        'dxgi-color:capture-client-region-raw',
        { x: iteration % 10, y: iteration % 8, width: 3, height: 4 },
      );
    },
  },
];

function getRuntimeTargets() {
  const runtimeTargets = [{ name: 'source', path: sourceRuntimePath }];
  if (process.argv.includes('--include-generated')) {
    assert.ok(
      existsSync(generatedRuntimePath),
      `generated runtime does not exist: ${generatedRuntimePath}`,
    );
    runtimeTargets.push({ name: 'generated', path: generatedRuntimePath });
  }
  return runtimeTargets;
}

async function measureBenchmark(runtimePath, benchmark) {
  let prepared = null;
  if (benchmark.prepare) {
    prepared = await benchmark.prepare(runtimePath);
  }

  const startedAt = performance.now();
  for (let iteration = 0; iteration < benchmark.iterations; iteration += 1) {
    if (benchmark.runPrepared) {
      await benchmark.runPrepared(prepared, iteration);
    } else {
      await benchmark.run(runtimePath, iteration);
    }
  }
  await wait();
  const totalMs = performance.now() - startedAt;
  const msPerOp = totalMs / benchmark.iterations;

  assert.ok(Number.isFinite(msPerOp), `${benchmark.name} produced a non-finite benchmark result`);
  assert.ok(
    msPerOp <= benchmark.maxMsPerOp,
    `${benchmark.name} regressed: ${msPerOp.toFixed(3)}ms/op > ${benchmark.maxMsPerOp}ms/op`,
  );

  return {
    name: benchmark.name,
    iterations: benchmark.iterations,
    totalMs,
    msPerOp,
    maxMsPerOp: benchmark.maxMsPerOp,
  };
}

for (const runtimeTarget of getRuntimeTargets()) {
  const results = [];
  for (const benchmark of BENCHMARKS) {
    results.push(await measureBenchmark(runtimeTarget.path, benchmark));
  }

  console.log(`Runtime benchmark diagnostics (${runtimeTarget.name}):`);
  for (const result of results) {
    console.log(
      `- ${result.name}: ${result.msPerOp.toFixed(3)}ms/op ` +
        `(${result.iterations} iterations, max ${result.maxMsPerOp}ms/op)`,
    );
  }
}

