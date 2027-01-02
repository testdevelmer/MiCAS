import 'dotenv/config';

process.env.NODE_ENV = 'production';

if ((process.env.SMDR_SESSION_SECRET?.trim().length ?? 0) < 16) {
  throw new Error('Set SMDR_SESSION_SECRET to a persistent random secret of at least 16 characters.');
}
if (!process.env.SMDR_DATA_DIR?.trim()) {
  throw new Error('Set SMDR_DATA_DIR to a persistent, writable data directory.');
}
const rawSecretsKey = process.env.SMDR_SECRETS_KEY?.trim() ?? '';
if (rawSecretsKey.length > 0 && rawSecretsKey.length < 16) {
  throw new Error('SMDR_SECRETS_KEY must be at least 16 characters long.');
}
if (rawSecretsKey.length === 0) {
  console.warn(
    '[MiCAS] SMDR_SECRETS_KEY is not set; saving SMTP passwords or webhook signing secrets in the UI is disabled in production. Use SMDR_SECRETS_KEY or env overrides (SMDR_SMTP_PASSWORD, SMDR_WEBHOOK_SECRET).'
  );
}
if (process.env.SMDR_REQUIRE_ADMIN_MFA !== 'true') {
  console.warn(
    '[MiCAS] SMDR_REQUIRE_ADMIN_MFA is not enabled; set SMDR_REQUIRE_ADMIN_MFA=true to require TOTP MFA for privileged operator accounts.'
  );
}
if (process.env.SMDR_BACKUP_ENCRYPT !== 'true' || !process.env.SMDR_BACKUP_PASSPHRASE?.trim()) {
  console.warn(
    '[MiCAS] Automated backup encryption is not enabled; set SMDR_BACKUP_ENCRYPT=true and SMDR_BACKUP_PASSPHRASE (and/or use full-disk encryption) for production data protection.'
  );
}
if (!process.env.SMDR_FRAME_ANCESTORS?.trim()) {
  console.warn(
    "[MiCAS] SMDR_FRAME_ANCESTORS is not explicitly set; defaulting CSP frame-ancestors to 'self'."
  );
}

await import('../server.ts');
