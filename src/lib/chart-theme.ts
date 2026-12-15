import { useEffect, useState } from 'react';
import { getAccentHex } from './theme.ts';
import type { UiThemeSettings } from '../types/smdr.ts';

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
  goodSoft: string;
  warn: string;
  warnSoft: string;
  danger: string;
  dangerSoft: string;
  info: string;
  indigo: string;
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
  const clean = hex.replace('#', '');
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

export function getChartTheme(
  dark: boolean,
  accentHue: UiThemeSettings['accentHue'] = 'burgundy'
): ChartThemeTokens {
  const accent = getAccentHex(accentHue, dark);
  const accentRgb = hexToRgbTuple(accent);

  const cyan = dark ? '#2dd4bf' : '#0d9488';
  const indigo = dark ? '#818cf8' : '#4f46e5';
  const emerald = dark ? '#34d399' : '#059669';
  const amber = dark ? '#fbbf24' : '#d97706';
  const sky = dark ? '#38bdf8' : '#0284c7';
  const rose = dark ? '#f472b6' : '#db2777';

  // Ensure the primary hue isn't duplicated too closely in the series palette
  const candidates = [accent, cyan, indigo, amber, emerald, sky, rose];
  const series = candidates.filter((c, i) => candidates.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i);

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
    goodSoft: dark ? 'rgba(52, 211, 153, 0.16)' : 'rgba(5, 150, 105, 0.12)',
    warn: amber,
    warnSoft: dark ? 'rgba(251, 191, 36, 0.16)' : 'rgba(217, 119, 6, 0.12)',
    danger: dark ? '#fb7185' : '#e11d48',
    dangerSoft: dark ? 'rgba(251, 113, 133, 0.16)' : 'rgba(225, 29, 72, 0.12)',
    info: cyan,
    indigo,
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
  const accentHue: UiThemeSettings['accentHue'] =
    hue === 'teal' || hue === 'sky' || hue === 'indigo' || hue === 'emerald' || hue === 'burgundy'
      ? hue
      : 'burgundy';
  return { dark, accentHue };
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

