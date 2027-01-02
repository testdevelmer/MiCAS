import crypto from 'node:crypto';

// Match the default in scripts/backup.sh. This covers scheduled snapshots only.
export function isScheduledBackupEncryptionConfigured(): boolean {
  return (process.env.SMDR_BACKUP_ENCRYPT || 'true') === 'true'
    && Boolean(process.env.SMDR_BACKUP_PASSPHRASE?.trim());
}

export function isSecretsKeyConfigured(): boolean {
  return Boolean(process.env.SMDR_SECRETS_KEY && process.env.SMDR_SECRETS_KEY.trim().length >= 16);
}

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);

function getEncryptionKey(): Buffer {
  const configured = process.env.SMDR_SECRETS_KEY;
  if (configured && configured.trim().length >= 16) {
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
  return EPHEMERAL_FALLBACK_KEY;
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptSecret(encoded: string | null | undefined): string | null {
  if (!encoded) return null;
  const parts = encoded.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const data = Buffer.from(parts[2], 'base64');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function encryptBuffer(plaintext: Buffer, keyOverride?: Buffer): Buffer {
  const key = keyOverride ?? getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('MICAS1', 'ascii'), iv, tag, encrypted]);
}

export function decryptBuffer(payload: Buffer, keyOverride?: Buffer): Buffer | null {
  if (payload.length < 6 + 12 + 16) return null;
  if (payload.subarray(0, 6).toString('ascii') !== 'MICAS1') return null;
  try {
    const key = keyOverride ?? getEncryptionKey();
    const iv = payload.subarray(6, 18);
    const tag = payload.subarray(18, 34);
    const data = payload.subarray(34);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    return null;
  }
}
