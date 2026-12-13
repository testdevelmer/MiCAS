import 'dotenv/config';

process.env.NODE_ENV = 'production';

if ((process.env.SMDR_SESSION_SECRET?.trim().length ?? 0) < 16) {
  throw new Error('Set SMDR_SESSION_SECRET to a persistent random secret of at least 16 characters.');
}
if (!process.env.SMDR_DATA_DIR?.trim()) {
  throw new Error('Set SMDR_DATA_DIR to a persistent, writable data directory.');
}

await import('../server.ts');
