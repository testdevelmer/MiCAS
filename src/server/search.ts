// Escape only the user's text. SQL adds wildcards for the selected match mode.
export function literalSearch(value: string, mode = 'contains') {
  const term = value.trim();
  if (mode === 'exact') return term;
  const escaped = term.replace(/[!%_]/g, '!$&');
  if (mode === 'starts') return escaped + '%';
  if (mode === 'ends') return '%' + escaped;
  return '%' + escaped + '%';
}

export const likeLiteral = "LIKE ? ESCAPE '!'";
