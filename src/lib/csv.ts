// Keep numeric credits numeric, but protect formulas and preserve international
// phone numbers as text when spreadsheets open the file.
export function escapeCsvCell(value: string | number): string {
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r\n]/.test(text) && text !== '-' && !/^-\d+(?:\.\d+)?$/.test(text)) {
    text = "'" + text;
  }
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// Flatten tabs and line breaks so copied TSV rows stay single-line and aligned,
// while matching CSV formula-injection and leading-plus phone-number protection.
export function escapeTsvCell(value: string | number): string {
  const raw = String(value);
  const needsPrefix =
    typeof value === 'string' &&
    /^[=+\-@\t\r\n]/.test(raw) &&
    raw !== '-' &&
    !/^-\d+(?:\.\d+)?$/.test(raw);
  const flattened = raw.replace(/\r\n|\r|\n|\t/g, ' ');
  return needsPrefix ? "'" + flattened : flattened;
}

