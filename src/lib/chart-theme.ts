import { useEffect, useState } from 'react';
import { getAccentHex } from './theme.ts';
import { isUiAccentHue, type UiThemeSettings } from '../types/smdr.ts';

export interface ChartThemeTokens {
  dark: boolean;
  accent: string;
  accentRgb: string;
  ink: string;
  muted: string;
  axisLabel: string;
  axisLine: string;
  splitLine: string;
  trackBg: string;
  cardBg: string;
  good: string;
  goodText: string;
  goodSoft: string;
  warn: string;
  warnText: string;
  warnSoft: string;
  danger: string;
  dangerText: string;
  dangerSoft: string;
  series: string[];
  tooltip: {
    backgroundColor: string;
    borderColor: string;
    borderWidth: number;
    padding: [number, number];
    textStyle: {
      color: string;
      fontSize: number;
      fontFamily: string;
    };
    extraCssText: string;
  };
}

export function hexToRgbTuple(hex: string): string {
  const raw = hex.replace('#', '');
  const clean = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  if (clean.length !== 6) return '136, 19, 55';
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '136, 19, 55';
  return `${r}, ${g}, ${b}`;
}

export function rgbaFromHex(hex: string, alpha: number): string {
  return `rgba(${hexToRgbTuple(hex)}, ${alpha})`;
}

// Light and dark counterparts, ordered per accent to keep the leading series far apart.
const seriesColors = {
  blue: ['#2261cc', '#60a5fa'], red: ['#cf273e', '#ff6476'],
  gold: ['#b77904', '#facc15'], violet: ['#7634c9', '#c084fc'],
  teal: ['#087f83', '#2dd4bf'], orange: ['#d94c08', '#fb923c'],
  pink: ['#bf268f', '#f472ce'], green: ['#528315', '#a3e635'],
  slate: ['#536177', '#94a3b8'], cyan: ['#009cc6', '#67e8f9'],
  plum: ['#762966', '#9778db'], mint: ['#059669', '#45ce82'],
} as const;

const seriesOrder: Record<UiThemeSettings['accentHue'], (keyof typeof seriesColors)[]> = {
  burgundy: ['cyan', 'gold', 'violet', 'slate', 'mint', 'orange', 'blue', 'pink', 'green'],
  teal: ['pink', 'gold', 'blue', 'green', 'plum', 'red', 'violet', 'mint', 'slate'],
  sky: ['red', 'green', 'plum', 'gold', 'pink', 'teal', 'cyan', 'violet', 'slate'],
  purple: ['green', 'red', 'cyan', 'gold', 'orange', 'pink', 'slate', 'teal', 'blue'],
  emerald: ['pink', 'blue', 'orange', 'plum', 'cyan', 'gold', 'slate', 'green', 'violet'],
  wooden: ['blue', 'pink', 'mint', 'cyan', 'plum', 'red', 'slate', 'gold', 'violet'],
};

// Category identity, not current rank, determines the legend and slice color in every report.
const destinations = ['MOBILE', 'NDD', 'IDD', 'LOCAL', 'PRIVATE_TRUNK', 'TOLL_FREE', 'SPECIAL_SERVICE', 'INVALID', 'UNKNOWN', 'INTERNAL'];

export function destinationColor(theme: ChartThemeTokens, type?: string | null): string {
  if (type === 'TRANSIT') return '#808080';
  const index = destinations.indexOf(type === 'PRIVATE_NETWORK' ? 'INTERNAL' : type ?? 'UNKNOWN');
  return theme.series[index < 0 ? destinations.indexOf('UNKNOWN') : index];
}

export function getChartTheme(
  dark: boolean,
  accentHue: UiThemeSettings['accentHue'] = 'burgundy'
): ChartThemeTokens {
  const accent = getAccentHex(accentHue, dark);
  const accentRgb = hexToRgbTuple(accent);

  const emerald = dark ? '#34d399' : '#059669';
  const amber = dark ? '#fbbf24' : '#d97706';
  const order = seriesOrder[accentHue] ?? seriesOrder.burgundy;
  const series = [accent, ...order.map(name => seriesColors[name][dark ? 1 : 0])];

  return {
    dark,
    accent,
    accentRgb,
    ink: dark ? '#f8f4f7' : '#0f172a',
    muted: dark ? '#94a3b8' : '#64748b',
    axisLabel: dark ? '#9aa5b5' : '#64748b',
    axisLine: dark ? 'rgba(255, 255, 255, 0.11)' : 'rgba(15, 23, 42, 0.10)',
    splitLine: dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.07)',
    trackBg: dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.06)',
    cardBg: dark ? '#130b11' : '#ffffff',
    good: emerald,
    goodText: dark ? emerald : '#066146',
    goodSoft: dark ? 'rgba(52, 211, 153, 0.16)' : 'rgba(5, 150, 105, 0.12)',
    warn: amber,
    warnText: dark ? amber : '#92400e',
    warnSoft: dark ? 'rgba(251, 191, 36, 0.16)' : 'rgba(217, 119, 6, 0.12)',
    danger: dark ? '#fb7185' : '#e11d48',
    dangerText: dark ? '#fda4af' : '#9f1239',
    dangerSoft: dark ? 'rgba(251, 113, 133, 0.16)' : 'rgba(225, 29, 72, 0.12)',
    series,
    tooltip: {
      backgroundColor: dark ? 'rgba(15, 12, 18, 0.94)' : 'rgba(255, 255, 255, 0.97)',
      borderColor: dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.10)',
      borderWidth: 1,
      padding: [10, 12],
      textStyle: {
        color: dark ? '#f8fafc' : '#0f172a',
        fontSize: 12,
        fontFamily: '"DM Sans", -apple-system, BlinkMacSystemFont, sans-serif',
      },
      extraCssText: dark
        ? 'backdrop-filter: blur(12px); border-radius: 12px; box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55);'
        : 'backdrop-filter: blur(12px); border-radius: 12px; box-shadow: 0 12px 28px rgba(15, 23, 42, 0.12);',
    },
  };
}

function readDocumentTheme(): { dark: boolean; accentHue: UiThemeSettings['accentHue'] } {
  if (typeof document === 'undefined') {
    return { dark: false, accentHue: 'burgundy' };
  }
  const root = document.documentElement;
  const dark = root.classList.contains('dark');
  const hue = root.dataset.accentHue;
  return { dark, accentHue: isUiAccentHue(hue) ? hue : 'burgundy' };
}

export function useDocumentTheme(): { dark: boolean; accentHue: UiThemeSettings['accentHue'] } {
  const [state, setState] = useState(readDocumentTheme);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => {
      const next = readDocumentTheme();
      setState((prev) => (prev.dark === next.dark && prev.accentHue === next.accentHue ? prev : next));
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-accent-hue'],
    });
    return () => observer.disconnect();
  }, []);

  return state;
}

