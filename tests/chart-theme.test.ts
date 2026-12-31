import { expect, it } from 'vitest';
import { destinationColor, getChartTheme, hexToRgbTuple } from '../src/lib/chart-theme.ts';
import { UI_ACCENT_HUES } from '../src/types/smdr.ts';

// Compare perceived color differences in OKLab. Comparing hex strings alone misses near-duplicates.
function oklab(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.41222147 * r + 0.53633254 * g + 0.05144599 * b);
  const m = Math.cbrt(0.2119035 * r + 0.68069955 * g + 0.10739696 * b);
  const s = Math.cbrt(0.08830246 * r + 0.28171884 * g + 0.6299787 * b);
  return [
    0.21045426 * l + 0.79361779 * m - 0.00407205 * s,
    1.9779985 * l - 2.42859221 * m + 0.45059371 * s,
    0.02590404 * l + 0.78277177 * m - 0.80867577 * s,
  ];
}

function distance(a: string, b: string) {
  const target = oklab(b);
  return Math.hypot(...oklab(a).map((v, i) => v - target[i]));
}

for (const dark of [false, true]) {
  it.each(UI_ACCENT_HUES)(`separates %s chart categories in ${dark ? 'dark' : 'light'} mode`, hue => {
    const theme = getChartTheme(dark, hue);
    const types = ['MOBILE', 'NDD', 'LOCAL', 'IDD', 'PRIVATE_TRUNK', 'INTERNAL', 'TRANSIT', 'TOLL_FREE', 'SPECIAL_SERVICE', 'INVALID', 'UNKNOWN'];
    const colors = types.map(type => destinationColor(theme, type));
    expect(new Set(colors).size).toBe(types.length);
    expect(distance(colors[0], colors[1])).toBeGreaterThan(0.2);
    expect(theme.series.length).toBeGreaterThanOrEqual(10);
    for (const [i, color] of theme.series.entries()) {
      for (const other of theme.series.slice(0, i)) {
        expect(distance(color, other), color + ' and ' + other).toBeGreaterThan(0.08);
      }
    }
  });
}

it('expands 3-digit hex values in hexToRgbTuple and falls back cleanly on invalid input', () => {
  expect(hexToRgbTuple('#fff')).toBe('255, 255, 255');
  expect(hexToRgbTuple('#0af')).toBe('0, 170, 255');
  expect(hexToRgbTuple('#7e22ce')).toBe('126, 34, 206');
  expect(hexToRgbTuple('invalid')).toBe('136, 19, 55');
});

it.each([false, true])('keeps dashboard status text readable (dark=%s)', dark => {
  const theme = getChartTheme(dark);
  function luminance(hex: string) {
    const [r, g, b] = [1, 3, 5].map(i => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const bg = luminance(dark ? '#0d1c3d' : '#f4f7fa');
  for (const color of [theme.goodText, theme.warnText, theme.dangerText]) {
    const fg = luminance(color);
    expect((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});
