import { generateKeyPairSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const outDir = path.join(projectRoot, 'release', 'keys');

await mkdir(outDir, { recursive: true });

const { privateKey, publicKey } = generateKeyPairSync('ed25519');

const privateKeyPem = privateKey.export({
  type: 'pkcs8',
  format: 'pem',
});

const publicKeyPem = publicKey.export({
  type: 'spki',
  format: 'pem',
});

await writeFile(path.join(outDir, 'integrity-private.pem'), privateKeyPem, 'utf8');
await writeFile(path.join(outDir, 'integrity-public.pem'), publicKeyPem, 'utf8');

console.log(`Generated integrity keypair in ${outDir}`);
