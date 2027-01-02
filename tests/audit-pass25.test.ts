import { describe, expect, it } from 'vitest';
import { escapeCsvCell, escapeTsvCell } from '../src/lib/csv.ts';

describe('Audit Pass 25 regression checks', () => {
  it('flattens embedded CR/LF/TAB characters and guards formula prefixes in TSV cells', () => {
    expect(escapeTsvCell('line1\r\nline2\tcol2')).toBe('line1 line2 col2');
    expect(escapeTsvCell('alpha\nbeta\rgamma')).toBe('alpha beta gamma');
    expect(escapeTsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(escapeTsvCell('+639175550199')).toBe("'+639175550199");
    expect(escapeTsvCell('-1+1')).toBe("'-1+1");
    expect(escapeTsvCell('@cmd')).toBe("'@cmd");
    expect(escapeTsvCell('\t=1+1')).toBe("' =1+1");
    expect(escapeTsvCell('\r\n=1+1')).toBe("' =1+1");
  });

  it('guards spreadsheet prefixes after whitespace while preserving ordinary labels and credits', () => {
    for (const escape of [escapeCsvCell, escapeTsvCell]) {
      for (const text of ['   =1+1', '\uFEFF+63917', ' @name', '  -1+1', '\u00a0=1']) {
        expect(escape(text)).toBe("'" + text);
      }
      expect(escape('  Finance')).toBe('  Finance');
      expect(escape(-10.5)).toBe('-10.5');
      expect(escape('-10.50')).toBe('-10.50');
    }
  });

  it('preserves plain text, numbers, dash placeholders, and negative numbers in TSV cells', () => {
    expect(escapeTsvCell('Normal note')).toBe('Normal note');
    expect(escapeTsvCell(1250)).toBe('1250');
    expect(escapeTsvCell('-')).toBe('-');
    expect(escapeTsvCell('-12.34')).toBe('-12.34');
    expect(escapeTsvCell('09175550199')).toBe('09175550199');
    expect(escapeCsvCell('09175550199')).toBe('09175550199');
  });
});
