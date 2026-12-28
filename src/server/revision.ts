import crypto from 'node:crypto';

// Use the same projections for display and optimistic checks at commit time.
export function snapshotRevision(value: unknown) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
