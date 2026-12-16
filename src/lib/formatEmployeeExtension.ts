export function formatEmployeeExtension(
  employeeName?: string | null,
  extensionNumber?: string | null,
  fallback = ''
): string {
  const emp = employeeName?.trim() || '';
  const ext = extensionNumber?.trim() || '';
  if (emp && ext) return `${emp} (${ext})`;
  if (emp) return emp;
  if (ext) return ext;
  return fallback;
}

export function formatPartyWithEmployee(
  party?: string | null,
  employeeName?: string | null
): string {
  const cleanParty = party?.trim() || '—';
  const emp = employeeName?.trim() || '';
  if (emp && cleanParty !== '—') return `${emp} (${cleanParty})`;
  return cleanParty;
}
