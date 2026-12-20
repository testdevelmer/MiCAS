import { isUiAccentHue, type UiThemeSettings } from '../types/smdr.ts';

const ACCENT_PALETTE: Record<
  UiThemeSettings['accentHue'],
  {
    primary: string;
    hover: string;
    gradientEnd: string;
    soft: string;
    softDark: string;
    border: string;
    bright: string;
    canvasGlow1: string;
    canvasGlow2: string;
    canvasGlow3: string;
    canvasGlow1Dark: string;
    canvasGlow2Dark: string;
  }
> = {
  burgundy: {
    bright: '#fb7185',
    primary: '#881337',
    hover: '#6b0f2b',
    gradientEnd: '#be123c',
    soft: 'rgba(136, 19, 55, 0.11)',
    softDark: 'rgba(251, 113, 133, 0.16)',
    border: 'rgba(136, 19, 55, 0.28)',
    canvasGlow1: 'rgba(159, 18, 57, 0.15)',
    canvasGlow2: 'rgba(99, 102, 241, 0.13)',
    canvasGlow3: 'rgba(136, 19, 55, 0.10)',
    canvasGlow1Dark: 'rgba(159, 18, 57, 0.30)',
    canvasGlow2Dark: 'rgba(79, 70, 229, 0.20)',
  },
  teal: {
    bright: '#40e5cf',
    primary: '#0f766e',
    hover: '#115e59',
    gradientEnd: '#0d9488',
    soft: 'rgba(15, 118, 110, 0.12)',
    softDark: 'rgba(45, 212, 191, 0.14)',
    border: 'rgba(15, 118, 110, 0.28)',
    canvasGlow1: 'rgba(20, 184, 166, 0.18)',
    canvasGlow2: 'rgba(56, 189, 248, 0.17)',
    canvasGlow3: 'rgba(14, 116, 144, 0.12)',
    canvasGlow1Dark: 'rgba(15, 118, 110, 0.28)',
    canvasGlow2Dark: 'rgba(3, 105, 161, 0.23)',
  },
  sky: {
    bright: '#63c9ff',
    primary: '#0369a1',
    hover: '#075985',
    gradientEnd: '#0284c7',
    soft: 'rgba(3, 105, 161, 0.12)',
    softDark: 'rgba(56, 189, 248, 0.15)',
    border: 'rgba(3, 105, 161, 0.28)',
    canvasGlow1: 'rgba(14, 165, 233, 0.18)',
    canvasGlow2: 'rgba(99, 102, 241, 0.15)',
    canvasGlow3: 'rgba(3, 105, 161, 0.12)',
    canvasGlow1Dark: 'rgba(3, 105, 161, 0.30)',
    canvasGlow2Dark: 'rgba(67, 56, 202, 0.22)',
  },
  indigo: {
    bright: '#a5a4ff',
    primary: '#4338ca',
    hover: '#3730a3',
    gradientEnd: '#6366f1',
    soft: 'rgba(67, 56, 202, 0.12)',
    softDark: 'rgba(129, 140, 248, 0.16)',
    border: 'rgba(67, 56, 202, 0.28)',
    canvasGlow1: 'rgba(99, 102, 241, 0.18)',
    canvasGlow2: 'rgba(168, 85, 247, 0.14)',
    canvasGlow3: 'rgba(67, 56, 202, 0.11)',
    canvasGlow1Dark: 'rgba(67, 56, 202, 0.30)',
    canvasGlow2Dark: 'rgba(126, 34, 206, 0.22)',
  },
  wooden: {
    bright: '#f2b980',
    primary: '#804521',
    hover: '#613319',
    gradientEnd: '#99572d',
    soft: 'rgba(128, 69, 33, 0.11)',
    softDark: 'rgba(242, 185, 128, 0.15)',
    border: 'rgba(128, 69, 33, 0.30)',
    canvasGlow1: 'rgba(185, 117, 61, 0.19)',
    canvasGlow2: 'rgba(208, 158, 98, 0.14)',
    canvasGlow3: 'rgba(123, 74, 41, 0.10)',
    canvasGlow1Dark: 'rgba(139, 74, 36, 0.30)',
    canvasGlow2Dark: 'rgba(174, 118, 66, 0.16)',
  },
  emerald: {
    bright: '#66e8a6',
    primary: '#047857',
    hover: '#065f46',
    gradientEnd: '#10b981',
    soft: 'rgba(4, 120, 87, 0.12)',
    softDark: 'rgba(52, 211, 153, 0.14)',
    border: 'rgba(4, 120, 87, 0.28)',
    canvasGlow1: 'rgba(16, 185, 129, 0.17)',
    canvasGlow2: 'rgba(56, 189, 248, 0.14)',
    canvasGlow3: 'rgba(4, 120, 87, 0.11)',
    canvasGlow1Dark: 'rgba(4, 120, 87, 0.28)',
    canvasGlow2Dark: 'rgba(3, 105, 161, 0.20)',
  },
};

export function getAccentHex(accentHue?: UiThemeSettings['accentHue'], dark = false): string {
  const palette = ACCENT_PALETTE[accentHue ?? 'burgundy'] ?? ACCENT_PALETTE.burgundy;
  return dark ? palette.bright : palette.primary;
}

export const COLOR_MODE_STORAGE_KEY = 'micas_color_mode';

export function readStoredColorMode(): UiThemeSettings['colorMode'] | null {
  try {
    const raw = window.localStorage.getItem(COLOR_MODE_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark') return raw;
  } catch {
    // Ignore storage access errors
  }
  return null;
}

export function writeStoredColorMode(mode: UiThemeSettings['colorMode']): void {
  try {
    window.localStorage.setItem(COLOR_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage access errors
  }
}

export function readSystemColorMode(): UiThemeSettings['colorMode'] | null {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
  } catch {
    // Ignore matchMedia errors
  }
  return null;
}

export const DEFAULT_CLIENT_UI_THEME: UiThemeSettings = {
  designStyle: 'glass',
  colorMode: 'light',
  glassBlurPx: 20,
  glassTintPct: 78,
  accentHue: 'burgundy',
  phoneSoundEnabled: true,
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
      isUiAccentHue(candidate.accentHue)
        ? candidate.accentHue
        : fallback.accentHue,
    phoneSoundEnabled:
      typeof candidate.phoneSoundEnabled === 'boolean'
        ? candidate.phoneSoundEnabled
        : fallback.phoneSoundEnabled,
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
  root.dataset.accentHue = theme.accentHue;

  const tintLight = Math.min(0.92, Math.max(0.45, theme.glassTintPct / 100));
  const tintDark = Math.min(0.88, Math.max(0.42, (theme.glassTintPct - 6) / 100));
  const palette = ACCENT_PALETTE[theme.accentHue] ?? ACCENT_PALETTE.burgundy;

  root.style.setProperty('--glass-blur', `${theme.glassBlurPx}px`);
  root.style.setProperty('--glass-tint', tintLight.toFixed(2));
  root.style.setProperty('--glass-tint-dark', tintDark.toFixed(2));
  root.style.setProperty('--dashboard-accent', isDark ? palette.bright : palette.primary);
  root.style.setProperty('--accent-primary', palette.primary);
  root.style.setProperty('--accent-hover', palette.hover);
  root.style.setProperty('--accent-gradient-end', palette.gradientEnd);
  root.style.setProperty('--accent-soft', isDark ? palette.softDark : palette.soft);
  root.style.setProperty('--accent-soft-border', isDark ? `color-mix(in srgb, ${palette.bright} 35%, transparent)` : palette.border);
  root.style.setProperty('--canvas-glow-1', isDark ? palette.canvasGlow1Dark : palette.canvasGlow1);
  root.style.setProperty('--canvas-glow-2', isDark ? palette.canvasGlow2Dark : palette.canvasGlow2);
  root.style.setProperty('--canvas-glow-3', isDark ? palette.canvasGlow1Dark : palette.canvasGlow3);
}
