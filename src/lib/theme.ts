import type { UiThemeSettings } from '../types/smdr.ts';

const ACCENT_PALETTE: Record<
  UiThemeSettings['accentHue'],
  { primary: string; hover: string; soft: string; softDark: string; border: string; bright: string }
> = {
  teal: {
    bright: '#40e5cf',
    primary: '#0f766e',
    hover: '#115e59',
    soft: 'rgba(15, 118, 110, 0.12)',
    softDark: 'rgba(45, 212, 191, 0.14)',
    border: 'rgba(15, 118, 110, 0.28)',
  },
  sky: {
    bright: '#63c9ff',
    primary: '#0369a1',
    hover: '#075985',
    soft: 'rgba(3, 105, 161, 0.12)',
    softDark: 'rgba(56, 189, 248, 0.15)',
    border: 'rgba(3, 105, 161, 0.28)',
  },
  indigo: {
    bright: '#a5a4ff',
    primary: '#4338ca',
    hover: '#3730a3',
    soft: 'rgba(67, 56, 202, 0.12)',
    softDark: 'rgba(129, 140, 248, 0.16)',
    border: 'rgba(67, 56, 202, 0.28)',
  },
  emerald: {
    bright: '#66e8a6',
    primary: '#047857',
    hover: '#065f46',
    soft: 'rgba(4, 120, 87, 0.12)',
    softDark: 'rgba(52, 211, 153, 0.14)',
    border: 'rgba(4, 120, 87, 0.28)',
  },
};

export function getAccentHex(accentHue?: UiThemeSettings['accentHue'], dark = false): string {
  const palette = ACCENT_PALETTE[accentHue ?? 'teal'] ?? ACCENT_PALETTE.teal;
  return dark ? palette.bright : palette.primary;
}

export const DEFAULT_CLIENT_UI_THEME: UiThemeSettings = {
  designStyle: 'console',
  colorMode: 'dark',
  glassBlurPx: 18,
  glassTintPct: 72,
  accentHue: 'teal',
  updatedAt: null,
};

export function normalizeUiTheme(input: unknown, fallback: UiThemeSettings = DEFAULT_CLIENT_UI_THEME): UiThemeSettings {
  if (!input || typeof input !== 'object') return fallback;
  const candidate = ('uiTheme' in input && input.uiTheme && typeof input.uiTheme === 'object'
    ? input.uiTheme
    : input) as Partial<UiThemeSettings>;
  return {
    designStyle: candidate.designStyle === 'console' || candidate.designStyle === 'solid' || candidate.designStyle === 'glass'
      ? candidate.designStyle : fallback.designStyle,
    colorMode: candidate.colorMode === 'dark' ? 'dark' : candidate.colorMode === 'light' ? 'light' : fallback.colorMode,
    glassBlurPx:
      typeof candidate.glassBlurPx === 'number' && Number.isFinite(candidate.glassBlurPx)
        ? Math.min(32, Math.max(8, Math.round(candidate.glassBlurPx)))
        : fallback.glassBlurPx,
    glassTintPct:
      typeof candidate.glassTintPct === 'number' && Number.isFinite(candidate.glassTintPct)
        ? Math.min(92, Math.max(45, Math.round(candidate.glassTintPct)))
        : fallback.glassTintPct,
    accentHue:
      candidate.accentHue && candidate.accentHue in ACCENT_PALETTE
        ? candidate.accentHue
        : fallback.accentHue,
    updatedAt: typeof candidate.updatedAt === 'string' || candidate.updatedAt === null ? candidate.updatedAt : fallback.updatedAt,
  };
}

export function applyUiThemeToDocument(rawTheme?: UiThemeSettings | null): void {
  const theme = normalizeUiTheme(rawTheme);
  const root = document.documentElement;
  const isDark = theme.colorMode === 'dark';
  root.classList.toggle('dark', isDark);
  root.classList.toggle('ui-solid', theme.designStyle === 'solid');
  root.classList.toggle('ui-console', theme.designStyle === 'console');

  const tintLight = Math.min(0.92, Math.max(0.45, theme.glassTintPct / 100));
  const tintDark = Math.min(0.88, Math.max(0.42, (theme.glassTintPct - 6) / 100));
  const palette = ACCENT_PALETTE[theme.accentHue] ?? ACCENT_PALETTE.teal;

  root.style.setProperty('--glass-blur', `${theme.glassBlurPx}px`);
  root.style.setProperty('--glass-tint', tintLight.toFixed(2));
  root.style.setProperty('--glass-tint-dark', tintDark.toFixed(2));
  root.style.setProperty('--dashboard-accent', isDark ? palette.bright : palette.primary);
  root.style.setProperty('--accent-primary', palette.primary);
  root.style.setProperty('--accent-hover', palette.hover);
  root.style.setProperty('--accent-soft', isDark ? palette.softDark : palette.soft);
  root.style.setProperty('--accent-soft-border', palette.border);
}
