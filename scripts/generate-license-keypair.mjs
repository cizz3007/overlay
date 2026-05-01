import { generateKeyPairSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const outDir = path.join(projectRoot, 'release', 'keys');

await mkdir(outDir, { recursive: true });

const { privateKey, publicKey } = generateKeyPairSync('ed25519');

await writeFile(
  path.join(outDir, 'license-private.pem'),
  privateKey.export({ type: 'pkcs8', format: 'pem' }),
  'utf8',
);
await writeFile(
  path.join(outDir, 'license-public.pem'),
  publicKey.export({ type: 'spki', format: 'pem' }),
  'utf8',
);

console.log(`Generated license keypair in ${outDir}`);
