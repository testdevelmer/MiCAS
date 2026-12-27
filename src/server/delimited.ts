const MAX_CSV_ROWS = 25000;

export function parseDelimitedRows(input: string, delimiter: ',' | '\t' = ',') {
  const text = input.replace(/^\uFEFF/, '');
  if (!text.trim()) {
    throw new Error('The uploaded CSV file is empty.');
  }

  const rows: Array<{ values: string[]; line: number; raw: string }> = [];
  let line = 1;
  let rowLine = 1;
  let start = 0;
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let closedQuote = false;

  function finishRow(end: number) {
    row.push(field.trim());
    field = '';
    closedQuote = false;
    if (row.some((cell) => cell.length > 0)) {
      rows.push({ values: row, line: rowLine, raw: text.slice(start, end) });
      if (rows.length > MAX_CSV_ROWS + 1) {
        throw new Error(`CSV exceeds the maximum supported limit of ${MAX_CSV_ROWS.toLocaleString()} data rows.`);
      }
    }
    row = [];
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) line++;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          closedQuote = true;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (closedQuote) {
      if (ch === delimiter) {
        row.push(field.trim());
        field = '';
        closedQuote = false;
      } else if (ch === '\r' || ch === '\n') {
        finishRow(i);
        if (ch === '\r' && text[i + 1] === '\n') {
          i++;
          line++;
        }
        rowLine = line;
        start = i + 1;
      } else if (ch !== ' ' && ch !== '\t') {
        throw new Error(`Malformed CSV on line ${rowLine}: unexpected character after closing quote.`);
      }
      continue;
    }

    if (ch === '"' && field.trim().length === 0) {
      field = '';
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      finishRow(i);
      if (ch === '\r' && text[i + 1] === '\n') {
        i++;
        line++;
      }
      rowLine = line;
      start = i + 1;
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unclosed quoted field detected.');
  }

  finishRow(text.length);
  return rows;
}
