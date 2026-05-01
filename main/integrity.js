const { createHash, createPublicKey, verify: verifySignature } = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_MANIFEST_NAME = 'INTEGRITY.json';
const DEFAULT_PUBLIC_KEY_NAME = 'INTEGRITY.pub.pem';
const DEFAULT_PUBLIC_KEY_ENV = 'STRATUM_INTEGRITY_PUBLIC_KEY_PEM';

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }

  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
}

function sha256File(filePath) {
  const content = fs.readFileSync(filePath);
  return createHash('sha256').update(content).digest('hex');
}

function resolvePackageRoot(baseDir) {
  return path.resolve(baseDir, '..');
}

function resolveManifestPath(baseDir, options = {}) {
  return options.integrityManifestPath || path.join(resolvePackageRoot(baseDir), DEFAULT_MANIFEST_NAME);
}

function readManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) {
    return null;
  }

  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

function readBundledPublicKey(packageRoot) {
  const publicKeyPath = path.join(packageRoot, DEFAULT_PUBLIC_KEY_NAME);
  if (!fs.existsSync(publicKeyPath)) {
    return null;
  }

  return fs.readFileSync(publicKeyPath, 'utf8');
}

function verifyManifestSignature(manifest, options = {}) {
  if (!manifest.signature) {
    return false;
  }

  const packageRoot = path.dirname(resolveManifestPath(__dirname, options));
  const publicKeyPem =
    options.integrityPublicKey ||
    process.env[DEFAULT_PUBLIC_KEY_ENV] ||
    readBundledPublicKey(packageRoot) ||
    null;

  if (!publicKeyPem) {
    if (options.requireSignedIntegrity) {
      throw new Error(
        `Integrity signature is present but ${DEFAULT_PUBLIC_KEY_ENV} or integrityPublicKey was not provided.`,
      );
    }
    return false;
  }

  const payload = {
    version: manifest.version,
    algorithm: manifest.algorithm,
    files: manifest.files,
  };

  const publicKey = createPublicKey(publicKeyPem);
  const signature = Buffer.from(String(manifest.signature), 'base64');
  const verified = verifySignature(null, Buffer.from(stableStringify(payload)), publicKey, signature);
  if (!verified) {
    throw new Error('Integrity signature verification failed.');
  }

  return true;
}

function verifyPackagedArtifacts(baseDir, options = {}) {
  const manifestPath = resolveManifestPath(baseDir, options);
  const manifest = readManifest(manifestPath);

  if (!manifest) {
    return {
      verified: false,
      manifestPath,
      reason: 'manifest-missing',
    };
  }

  if (manifest.version !== 1 || manifest.algorithm !== 'sha256' || !manifest.files) {
    throw new Error(`Unsupported integrity manifest format: ${manifestPath}`);
  }

  const packageRoot = path.dirname(manifestPath);
  const bundledPublicKey = readBundledPublicKey(packageRoot);
  const requireSignedIntegrity =
    options.requireSignedIntegrity === true ||
    Boolean(process.env.STRATUM_INTEGRITY_REQUIRE_SIGNED) ||
    Boolean(bundledPublicKey);
  const entries = Object.entries(manifest.files);
  for (const [relativePath, expectedHash] of entries) {
    const targetPath = path.join(packageRoot, relativePath);
    if (!fs.existsSync(targetPath)) {
      throw new Error(`Integrity check failed: missing file ${relativePath}`);
    }

    const actualHash = sha256File(targetPath);
    if (actualHash !== expectedHash) {
      throw new Error(`Integrity check failed: hash mismatch for ${relativePath}`);
    }
  }

  const signatureVerified = verifyManifestSignature(manifest, {
    ...options,
    requireSignedIntegrity,
    integrityPublicKey: options.integrityPublicKey || bundledPublicKey || null,
  });

  if (requireSignedIntegrity && !signatureVerified) {
    throw new Error('Integrity signature is required but missing.');
  }

  return {
    verified: true,
    manifestPath,
    fileCount: entries.length,
    signatureVerified,
    requireSignedIntegrity,
  };
}

module.exports = {
  stableStringify,
  verifyPackagedArtifacts,
};
