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

export function activeImportMatches(removing?: number[]) {
  // A page deletion may remove all the outstanding rows together with their matches.
  return db.prepare(`
    SELECT e.id AS errorId, r.id AS sourceId, e.superseded_by_raw_record_id AS targetId
    FROM smdr_parse_errors e JOIN raw_smdr_records r ON r.id = e.raw_record_id
    WHERE e.superseded_by_raw_record_id IS NOT NULL AND r.source_type = 'import'
      ${removing ? 'AND e.id IN (SELECT value FROM json_each(@ids))' : ''}
      AND ${batchKey} IN (
        SELECT ${batchKey} FROM smdr_parse_errors pending
        JOIN raw_smdr_records r ON r.id = pending.raw_record_id
        WHERE pending.resolved = 0 AND r.source_type = 'import'
          ${removing ? 'AND pending.id NOT IN (SELECT value FROM json_each(@ids))' : ''}
      )
  `).all(removing ? { ids: JSON.stringify(removing) } : {}) as Array<{
    errorId: number; sourceId: number; targetId: number;
  }>;
}
