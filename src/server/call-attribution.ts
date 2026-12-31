// Locked periods retain the combined destination code from earlier releases.
// Use their recorded direction for consistent labels and drill-down filters.
export const callDestinationSql = `CASE WHEN lc.destination_type = 'PRIVATE_NETWORK'
  THEN lc.direction ELSE lc.destination_type END`;

// Shared by the dashboard, reports and call list/detail queries. lc is the
// logical call, emp and d are its recorded employee and department.
export const callExtExpr =
  "TRIM(COALESCE(NULLIF(TRIM(lc.extension_number), ''), CASE WHEN lc.direction = 'INBOUND' THEN lc.called_party ELSE lc.calling_party END, ''))";
export const resolvedExtSql =
  `CASE WHEN UPPER(${callExtExpr}) IN ('SYSTEM', 'UNKNOWN') OR ${callExtExpr} GLOB '[TtXxCc][0-9]*' THEN NULL ELSE NULLIF(${callExtExpr}, '') END`;

// Older imports may lack a period ID. Apply the same ID and date lock
// checks used when synchronizing open calls before consulting the directory.
export const callIsOpenSql = `NOT EXISTS (SELECT 1 FROM billing_periods locked
        WHERE locked.status = 'locked' AND (locked.id = lc.billing_period_id
          OR substr(lc.started_at, 1, 10) BETWEEN locked.start_date AND locked.end_date))`;

function assignment(field: 'ea.employee_id' | 'owner.full_name' | 'dept.name', number = callExtExpr) {
  return `(SELECT ${field} FROM extensions ext
    JOIN extension_assignments ea ON ea.extension_id = ext.id
    ${field === 'ea.employee_id' ? '' : 'JOIN employees owner ON owner.id = ea.employee_id'}
    ${field === 'dept.name' ? 'JOIN departments dept ON dept.id = owner.department_id' : ''}
    WHERE ext.pbx_id = lc.pbx_id AND TRIM(ext.extension_number) = ${number}
      AND ea.effective_from <= substr(lc.started_at, 1, 10)
      AND (ea.effective_to IS NULL OR ea.effective_to >= substr(lc.started_at, 1, 10))
      AND ${callIsOpenSql}
    ORDER BY ea.effective_from DESC, ea.id DESC LIMIT 1)`;
}

export const effectiveEmpIdSql = `COALESCE(${assignment('ea.employee_id')}, lc.employee_id)`;
export const effectiveEmpNameSql = `COALESCE(${assignment('owner.full_name')}, emp.full_name)`;
export const callAttributionSql = `
  ${resolvedExtSql} AS resolved_extension,
  ${effectiveEmpNameSql} AS employee_name,
  COALESCE(${assignment('dept.name')}, d.name) AS department_name,
  COALESCE(${assignment('owner.full_name', 'TRIM(lc.calling_party)')},
    CASE WHEN lc.direction != 'INBOUND' AND TRIM(lc.calling_party) = ${callExtExpr} THEN emp.full_name END) AS calling_employee_name,
  COALESCE(${assignment('owner.full_name', 'TRIM(lc.called_party)')},
    CASE WHEN lc.direction = 'INBOUND' AND TRIM(lc.called_party) = ${callExtExpr} THEN emp.full_name END) AS called_employee_name`;

// Legacy installations could store differently cased or padded aliases.
// Use the oldest mapping consistently and never multiply a logical call.
export const accountCodeJoinSql = `LEFT JOIN account_codes ac ON ac.id = (
  SELECT a.id FROM account_codes a
  WHERE LOWER(TRIM(a.code)) = LOWER(NULLIF(TRIM(lc.account_code), ''))
  ORDER BY a.id LIMIT 1
)`;
export const accountCenterSql =
  'SELECT cost_center_id FROM account_codes WHERE LOWER(TRIM(code)) = LOWER(TRIM(?)) ORDER BY id LIMIT 1';

// Match the holder on the call date, including the last day of a bounded
// assignment. A desk label edit must not replace a call's independent center.
export const syncExtensionCallsSql = `
  UPDATE logical_calls AS target
  SET employee_id = owner.id, department_id = owner.department_id,
      cost_center_id = CASE
        WHEN lc.employee_id IS owner.id AND lc.cost_center_id IS NOT NULL THEN lc.cost_center_id
        ELSE COALESCE(ac.cost_center_id, owner.cost_center_id) END
  FROM logical_calls lc
  LEFT JOIN employees owner ON owner.id = (
    SELECT ea.employee_id FROM extensions ext
    JOIN extension_assignments ea ON ea.extension_id = ext.id
    WHERE ext.pbx_id = @pbxId AND TRIM(ext.extension_number) = @number
      AND ea.effective_from <= substr(lc.started_at, 1, 10)
      AND (ea.effective_to IS NULL OR ea.effective_to >= substr(lc.started_at, 1, 10))
    ORDER BY ea.effective_from DESC, ea.id DESC LIMIT 1
  )
  ${accountCodeJoinSql}
  WHERE target.id = lc.id AND lc.pbx_id = @pbxId AND ${callExtExpr} = @number
    AND substr(lc.started_at, 1, 10) BETWEEN @start AND @end
    AND ${callIsOpenSql}`;
