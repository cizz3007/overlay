import { readFile } from 'node:fs/promises';
import path from 'node:path';

const inputPath = process.argv[2];

if (!inputPath) {
  console.error('Usage: node scripts/prepare-csc-link.mjs <path-to-pfx>');
  process.exit(1);
}

const absolutePath = path.resolve(inputPath);
const content = await readFile(absolutePath);
const base64 = content.toString('base64');

console.log(base64);
