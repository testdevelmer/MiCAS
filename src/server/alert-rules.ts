// Keep the normalized destination identical for ingestion, rule previews and call records.
export const alertDestinationSql =
  "COALESCE(NULLIF(TRIM(normalized_number), ''), NULLIF(TRIM(dialed_digits), ''), NULLIF(TRIM(called_party), ''))";

export function repeatedDestinationsSql(scope: string) {
  return `SELECT lc.pbx_id, ${alertDestinationSql} AS target
    FROM logical_calls lc
    WHERE lc.direction = 'OUTBOUND' AND ${alertDestinationSql} IS NOT NULL AND ${scope}
    GROUP BY lc.pbx_id, target HAVING COUNT(*) >= ?`;
}
