// Round the decimal value supplied by the operator, without introducing
// binary floating-point error at half-centavo boundaries.
function toScaledBigInt(value: number): { digits: bigint; scale: number } {
  const [mantissa, exponent = '0'] = Math.abs(value).toString().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return {
    digits: BigInt(whole + fraction),
    scale: Number(exponent) - fraction.length,
  };
}

function roundedProduct(units: number, decimal: number, shift: number): number {
  if (!Number.isFinite(units) || !Number.isFinite(decimal)) return units * decimal;
  const negative = (units < 0) !== (decimal < 0);
  const left = toScaledBigInt(units);
  const right = toScaledBigInt(decimal);
  const power = left.scale + right.scale + shift;
  const numerator = left.digits * right.digits;
  const divisor = 10n ** BigInt(Math.max(0, -power));
  const scaled = numerator * 10n ** BigInt(Math.max(0, power));
  const rounded = Number((scaled + divisor / 2n) / divisor);
  const signed = negative ? -rounded : rounded;
  return signed === 0 ? 0 : signed;
}

export function phpToCentavos(amount: number): number {
  return roundedProduct(1, amount, 2);
}

export function percentageCentavos(centavos: number, percent: number): number {
  if (Number.isInteger(percent) && Number.isSafeInteger(centavos * percent)) {
    const product = centavos * percent;
    const rounded = Math.sign(product) * Math.round(Math.abs(product) / 100);
    return rounded === 0 ? 0 : rounded;
  }
  return roundedProduct(centavos, percent, -2);
}

export function formatMarkup(cost: number, charge: number): string {
  return cost > 0 ? `${Math.round(((charge - cost) * 100) / cost)}% markup` : 'Markup unavailable';
}
