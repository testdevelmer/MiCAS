// Keep numeric credits numeric, but protect formulas and preserve international
// phone numbers as text when spreadsheets open the file.
function spreadsheetText(value: string | number): string {
  if (typeof value === 'number' || value === '-' || /^-\d+(?:\.\d+)?$/.test(value)) return String(value);
  // Importers can discard leading spaces or the byte-order mark before parsing.
  return /^(?:[\t\r\n]|\s*[=+\-@])/.test(value) ? "'" + value : value;
}

export function escapeCsvCell(value: string | number): string {
  const text = spreadsheetText(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// Flatten tabs and line breaks so copied TSV rows stay single-line and aligned,
// while matching CSV formula-injection and leading-plus phone-number protection.
export function escapeTsvCell(value: string | number): string {
  return spreadsheetText(value).replace(/\r\n|\r|\n|\t/g, ' ');
}
