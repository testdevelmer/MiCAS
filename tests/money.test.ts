import { expect, it } from 'vitest';
import { formatPhp } from '../src/lib/api.ts';
import { formatMarkup, phpToCentavos } from '../src/lib/money.ts';

it('converts peso values to centavos symmetrically at half-centavo ties', () => {
  expect(phpToCentavos(1.005)).toBe(101);
  expect(phpToCentavos(-1.005)).toBe(-101);
  expect(phpToCentavos(1.00499)).toBe(100);
  expect(phpToCentavos(1e-7)).toBe(0);
  expect(Object.is(phpToCentavos(-1e-7), 0)).toBe(true);
  expect(Number.isNaN(phpToCentavos(Number.NaN))).toBe(true);
  expect(phpToCentavos(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
});

it('calculates markup against carrier cost and handles zero cost', () => {
  expect(formatMarkup(10000, 12500)).toBe('25% markup');
  expect(formatMarkup(10000, 9000)).toBe('-10% markup');
  expect(formatMarkup(0, 100)).toBe('Markup unavailable');
});

it('formats negative zero and non-finite peso amounts cleanly', () => {
  expect(formatPhp(-0)).toBe('₱0.00');
  expect(formatPhp(Number.NaN)).toBe('₱0.00');
  expect(formatPhp(Number.POSITIVE_INFINITY)).toBe('₱0.00');
});
