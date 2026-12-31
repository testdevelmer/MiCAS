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

await import('../server.ts');
