import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const trackedFiles = execFileSync('git', ['ls-files', '*.js', '*.jsx', '*.mjs', '*.cjs'], {
  cwd: projectRoot,
  encoding: 'utf8',
})
  .split(/\r?\n/)
  .filter(Boolean)
  .filter((file) => !file.startsWith('release/'))
  .filter((file) => !file.startsWith('dist/'))
  .filter((file) => !file.includes('/target/'));

const errors = [];

for (const relativeFile of trackedFiles) {
  const absoluteFile = path.join(projectRoot, relativeFile);
  const source = await readFile(absoluteFile, 'utf8');
  const ext = path.extname(relativeFile).toLowerCase();
  const loader = ext === '.jsx' ? 'jsx' : 'js';

  try {
    await transform(source, {
      loader,
      sourcefile: relativeFile,
      jsx: 'automatic',
      logLevel: 'silent',
    });
  } catch (error) {
    errors.push(`${relativeFile}: ${error.message}`);
  }
}

if (errors.length > 0) {
  console.error(errors.join('\n\n'));
  process.exit(1);
}

console.log(`Checked JavaScript syntax for ${trackedFiles.length} files.`);
