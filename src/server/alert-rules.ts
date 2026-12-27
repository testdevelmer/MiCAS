// Keep the normalized destination identical for ingestion, rule previews and call records.
export const alertDestinationSql =
  "COALESCE(NULLIF(TRIM(normalized_number), ''), NULLIF(TRIM(dialed_digits), ''), NULLIF(TRIM(called_party), ''))";

export function repeatedDestinationsSql(scope: string) {
  return `SELECT lc.pbx_id, ${alertDestinationSql} AS target
    FROM logical_calls lc
    WHERE lc.direction = 'OUTBOUND' AND ${alertDestinationSql} IS NOT NULL AND ${scope}
    GROUP BY lc.pbx_id, target HAVING COUNT(*) >= ?`;
}

// One aggregate for the call-level counters. Repeated destinations and
// department spend have different grouping keys and are counted separately.
export function callRuleCountsSql(rules: {rule_type: string; threshold_value: number}[], scope: string) {
  const thresholds: number[] = [];
  const columns: string[] = [];
  rules.forEach((rule, index) => {
    let condition: string;
    switch (rule.rule_type) {
      case 'high_cost_centavos':
        condition = 'lc.subscriber_charge_centavos >= ?';
        thresholds.push(rule.threshold_value);
        break;
      case 'long_duration_sec':
        condition = 'lc.total_duration_sec >= ?';
        thresholds.push(rule.threshold_value);
        break;
      case 'idd_call':
        condition = "lc.destination_type = 'IDD'";
        break;
      case 'unrated_call':
        condition = "lc.direction = 'OUTBOUND' AND lc.outcome = 'ANSWERED' AND lc.billing_status = 'UNRATED'";
        break;
      case 'after_hours':
        condition = `lc.direction = 'OUTBOUND' AND (
          CAST(strftime('%w', substr(lc.started_at, 1, 10)) AS INTEGER) IN (0, 6)
          OR CAST(substr(lc.started_at, 12, 2) AS INTEGER) NOT BETWEEN 7 AND 19)`;
        break;
      default:
        return;
    }
    columns.push(`COUNT(*) FILTER (WHERE ${condition}) AS rule_${index}`);
  });
  return columns.length ? {
    sql: `SELECT ${columns.join(', ')} FROM logical_calls lc WHERE ${scope}`,
    thresholds,
  } : null;
}
