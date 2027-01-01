import { db } from '../db.ts';

// Each superseded error claims one posted occurrence. Losing that link while
// siblings can still be retried lets the same call satisfy two import rows.
// Legacy imports use the same fallback identity as reprocessQuarantinedRecords.
const batchKey = `CASE
  WHEN r.import_batch_id IS NOT NULL THEN json_array(r.pbx_id, r.import_batch_id)
  WHEN NULLIF(r.content_fingerprint, '') IS NOT NULL THEN
    json_array(r.pbx_id, r.content_fingerprint, COALESCE(r.source_checksum, ''), r.received_at,
               COALESCE(r.import_year, -1), COALESCE(r.import_start_date, ''), COALESCE(r.import_end_date, ''))
END`;

const openBatches = `
  SELECT ${batchKey} AS batch_key FROM smdr_parse_errors pending
  JOIN raw_smdr_records r ON r.id = pending.raw_record_id
  WHERE pending.resolved = 0 AND r.source_type = 'import'
`;

// Run inside the deletion transaction, before SQLite can cascade or null the
// evidence. Neither the SMDR text nor the error message belongs in a claim.
export function rememberImportMatches(errorIds: number[], rawIds: number[] = []) {
  if (!errorIds.length && !rawIds.length) return;
  db.prepare(`
    WITH expired AS (SELECT value FROM json_each(@raw)),
         pending AS MATERIALIZED (${openBatches})
    INSERT INTO smdr_import_matches(source_raw_id, batch_key, leg_id)
    SELECT r.id, ${batchKey}, cl.id
    FROM smdr_parse_errors e
    JOIN raw_smdr_records r ON r.id = e.raw_record_id
    JOIN call_legs cl ON cl.raw_record_id = e.superseded_by_raw_record_id
    WHERE e.superseded_by_raw_record_id IS NOT NULL AND r.source_type = 'import'
      AND (e.id IN (SELECT value FROM json_each(@errors))
           OR e.superseded_by_raw_record_id IN expired OR e.raw_record_id IN expired)
      AND ${batchKey} IN pending
    UNION ALL
    -- A parsed sibling must still be recognized as part of this batch
    -- when its own raw capture is gone.
    SELECT r.id, ${batchKey}, cl.id
    FROM raw_smdr_records r JOIN call_legs cl ON cl.raw_record_id = r.id
    WHERE r.id IN expired AND r.source_type = 'import' AND ${batchKey} IN pending
    ON CONFLICT(source_raw_id) DO NOTHING
  `).run({ errors: JSON.stringify(errorIds), raw: JSON.stringify(rawIds) });
}

export function releaseFinishedImportMatches() {
  if (!db.prepare('SELECT 1 FROM smdr_import_matches LIMIT 1').get()) return;
  db.exec(`DELETE FROM smdr_import_matches WHERE batch_key NOT IN (
    SELECT batch_key FROM (${openBatches}) WHERE batch_key IS NOT NULL
  )`);
}

export function claimedImportLegs(rawId: number, candidateIds: number[]): Set<number> {
  if (!candidateIds.length) return new Set();
  const ids = db.prepare(`
    WITH selected AS (SELECT ${batchKey} AS batch_key FROM raw_smdr_records r WHERE r.id = @raw),
         candidates AS (SELECT value FROM json_each(@legs))
    SELECT leg_id FROM smdr_import_matches
    WHERE batch_key IN selected AND leg_id IN candidates
    UNION ALL
    SELECT cl.id FROM call_legs cl
    JOIN smdr_parse_errors e ON e.superseded_by_raw_record_id = cl.raw_record_id
    JOIN raw_smdr_records r ON r.id = e.raw_record_id
    WHERE cl.id IN candidates AND r.source_type = 'import' AND ${batchKey} IN selected
  `).pluck().all({ raw: rawId, legs: JSON.stringify(candidateIds) }) as number[];
  return new Set(ids);
}
