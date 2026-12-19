// Keep numeric credits numeric, but protect formulas and preserve international
// phone numbers as text when spreadsheets open the file.
export function escapeCsvCell(value: string | number): string {
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r\n]/.test(text) && text !== '-' && !/^-\d+(?:\.\d+)?$/.test(text)) {
    text = "'" + text;
  }
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
