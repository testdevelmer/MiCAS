// Round the decimal value supplied by the operator, without introducing
// binary floating-point error at half-centavo boundaries.
function roundedProduct(units: number, decimal: number, shift: number): number {
  const [mantissa, exponent = '0'] = Math.abs(decimal).toString().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const power = Number(exponent) + shift - fraction.length;
  const numerator = BigInt(units) * BigInt(whole + fraction);
  const divisor = 10n ** BigInt(Math.max(0, -power));
  const scaled = numerator * 10n ** BigInt(Math.max(0, power));
  const rounded = Number((scaled + divisor / 2n) / divisor);
  return decimal < 0 ? -rounded : rounded;
}

export function phpToCentavos(amount: number): number {
  return roundedProduct(1, amount, 2);
}

export function percentageCentavos(centavos: number, percent: number): number {
  if (Number.isInteger(percent) && Number.isSafeInteger(centavos * percent)) {
    return Math.round((centavos * percent) / 100);
  }
  return roundedProduct(centavos, percent, -2);
}

export function formatMarkup(cost: number, charge: number): string {
  return cost > 0 ? `${Math.round(((charge - cost) * 100) / cost)}% markup` : 'Markup unavailable';
}
