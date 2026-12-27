import { describe, expect, it } from 'vitest';
import { isSafeRegexPattern } from '../src/lib/regex-safety.ts';

describe('Audit Pass 29 regressions', () => {
  it('rejects named regex backreferences while preserving valid tariff patterns', () => {
    expect(isSafeRegexPattern('(?<a>\\d+)\\k<a>').ok).toBe(false);
    expect(isSafeRegexPattern('(?<seg>09\\d+)-\\k<seg>').ok).toBe(false);
    expect(isSafeRegexPattern('^09\\d{9}$').ok).toBe(true);
    expect(isSafeRegexPattern('^00(1|44|65)\\d+$').ok).toBe(true);
    expect(isSafeRegexPattern('*').ok).toBe(true);
  });
});
