import crypto from 'node:crypto';

// The key comes from an environment variable on the server (RAFIQ_VAULT_KEY) - 32 bytes in hex.
// Not in the code, not in the database and not in git.
export function vaultKey() {
  const raw = String(process.env.RAFIQ_VAULT_KEY || '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) return null;
  return Buffer.from(raw, 'hex');
}

export function vaultReady() {
  return vaultKey() !== null;
}

// AES-256-GCM: a random 12-byte IV on every save, and the AAD ties the secret to its owner and its
// position (moving a row elsewhere fails to decrypt).
export function encryptSecret(plain, aad) {
  const key = vaultKey();
  if (!key) throw new Error('vault_locked');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  const body = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return {
    ct: body.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptSecret(row, aad) {
  const key = vaultKey();
  if (!key) throw new Error('vault_locked');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(row.secret_iv, 'base64'));
  decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  decipher.setAuthTag(Buffer.from(row.secret_tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(row.secret_ct, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
