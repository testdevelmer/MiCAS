import 'dotenv/config';

process.env.NODE_ENV = 'production';

if ((process.env.SMDR_SESSION_SECRET?.trim().length ?? 0) < 16) {
  throw new Error('Set SMDR_SESSION_SECRET to a persistent random secret of at least 16 characters.');
}
if (!process.env.SMDR_DATA_DIR?.trim()) {
  throw new Error('Set SMDR_DATA_DIR to a persistent, writable data directory.');
}
if ((process.env.SMDR_SECRETS_KEY?.trim().length ?? 0) < 16) {
  console.warn(
    '[MiCAS] SMDR_SECRETS_KEY is missing or shorter than 16 characters; UI-saved SMTP passwords and webhook signing secrets will not persist across restarts.'
  );
}

await import('../server.ts');
