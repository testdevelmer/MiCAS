import { z } from 'zod';
import { isUiAccentHue, UI_ACCENT_HUES, type UiAccentHue, type UserAppearance } from '../types/smdr.ts';
import { db } from './db.ts';

export type UiColorMode = 'light' | 'dark';
export type { UiAccentHue };

export interface UiSurfacePalette {
  name: 'mitel';
  light: {
    base: string;
    surface: string;
    border: string;
    ink: string;
    mutedInk: string;
    footerBorder: string;
  };
  dark: {
    base: string;
    surface: string;
    border: string;
    navyAccent: string;
    glowBlue: string;
    glowSky: string;
  };
}

export const MITEL_SURFACE_PALETTE: UiSurfacePalette = {
  name: 'mitel',
  light: {
    base: '#f4f7fa',
    surface: '#eaf1f8',
    border: '#c8d6e5',
    ink: '#0a1733',
    mutedInk: '#445873',
    footerBorder: '#7b93b0',
  },
  dark: {
    base: '#030a24',
    surface: '#0d1c3d',
    border: '#162b54',
    navyAccent: '#15325f',
    glowBlue: '#159fda',
    glowSky: '#00a1f4',
  },
};

export interface UiThemeSettings {
  designStyle: 'glass';
  colorMode: UiColorMode;
  glassBlurPx: number;
  glassTintPct: number;
  accentHue: UiAccentHue;
  phoneSoundEnabled: boolean;
  surfaceTheme: 'mitel';
  surfacePalette: UiSurfacePalette;
  updatedAt: string | null;
}

export const DEFAULT_UI_THEME: UiThemeSettings = {
  designStyle: 'glass',
  colorMode: 'light',
  glassBlurPx: 20,
  glassTintPct: 78,
  accentHue: 'burgundy',
  phoneSoundEnabled: true,
  surfaceTheme: 'mitel',
  surfacePalette: MITEL_SURFACE_PALETTE,
  updatedAt: null,
};

export const ACCENT_HEX_MAP: Record<UiAccentHue, { primary: string; hover: string; softLight: string; softDark: string }> = {
  burgundy: { primary: '#881337', hover: '#6b0f2b', softLight: '#ffe4e6', softDark: '#4c0519' },
  teal: { primary: '#0f766e', hover: '#115e59', softLight: '#ccfbf1', softDark: '#134e4a' },
  sky: { primary: '#0369a1', hover: '#075985', softLight: '#e0f2fe', softDark: '#0c4a6e' },
  purple: { primary: '#7e22ce', hover: '#6b21a8', softLight: '#f3e8ff', softDark: '#3b0764' },
  wooden: { primary: '#804521', hover: '#613319', softLight: '#f5e2cc', softDark: '#46291e' },
  emerald: { primary: '#047857', hover: '#065f46', softLight: '#d1fae5', softDark: '#064e3b' },
};

export function getUiThemeSettings(): UiThemeSettings {
  const rows = db
    .prepare("SELECT key, value, updated_at FROM system_settings WHERE key LIKE 'ui_%'")
    .all() as Array<{ key: string; value: string; updated_at: string }>;

  const map = new Map<string, { value: string; updatedAt: string }>();
  let latestUpdated: string | null = null;
  for (const r of rows) {
    map.set(r.key, { value: r.value, updatedAt: r.updated_at });
    if (!latestUpdated || r.updated_at > latestUpdated) {
      latestUpdated = r.updated_at;
    }
  }

  const mode = map.get('ui_color_mode')?.value;
  const colorMode = mode === 'dark' || mode === 'light' ? mode : DEFAULT_UI_THEME.colorMode;
  const rawBlur = Number(map.get('ui_glass_blur')?.value);
  const glassBlurPx = Number.isFinite(rawBlur) ? Math.min(32, Math.max(8, Math.round(rawBlur))) : DEFAULT_UI_THEME.glassBlurPx;
  const rawTint = Number(map.get('ui_glass_tint')?.value);
  const glassTintPct = Number.isFinite(rawTint) ? Math.min(92, Math.max(45, Math.round(rawTint))) : DEFAULT_UI_THEME.glassTintPct;
  const hueVal = map.get('ui_accent_hue')?.value;
  const accentHue = isUiAccentHue(hueVal) ? hueVal : DEFAULT_UI_THEME.accentHue;

  const rawPhoneSound = map.get('ui_phone_sound_enabled')?.value;
  const phoneSoundEnabled =
    rawPhoneSound === '0' || rawPhoneSound === 'false'
      ? false
      : rawPhoneSound === '1' || rawPhoneSound === 'true'
        ? true
        : DEFAULT_UI_THEME.phoneSoundEnabled;

  return {
    designStyle: 'glass',
    colorMode,
    glassBlurPx,
    glassTintPct,
    accentHue,
    phoneSoundEnabled,
    surfaceTheme: 'mitel',
    surfacePalette: MITEL_SURFACE_PALETTE,
    updatedAt: latestUpdated,
  };
}

export function saveUiThemeSettings(
  partial: Partial<Omit<UiThemeSettings, 'updatedAt' | 'surfaceTheme' | 'surfacePalette'>>
): UiThemeSettings {
  const upsert = db.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
     WHERE system_settings.value IS NOT excluded.value`
  );
  return db.transaction(() => {
    const current = getUiThemeSettings();
    const next: Omit<UiThemeSettings, 'updatedAt' | 'surfaceTheme' | 'surfacePalette'> = {
      designStyle: 'glass',
      colorMode: partial.colorMode ?? current.colorMode,
      glassBlurPx:
        partial.glassBlurPx !== undefined && Number.isFinite(partial.glassBlurPx)
          ? Math.min(32, Math.max(8, Math.round(partial.glassBlurPx)))
          : current.glassBlurPx,
      glassTintPct:
        partial.glassTintPct !== undefined && Number.isFinite(partial.glassTintPct)
          ? Math.min(92, Math.max(45, Math.round(partial.glassTintPct)))
          : current.glassTintPct,
      accentHue: partial.accentHue ?? current.accentHue,
      phoneSoundEnabled: partial.phoneSoundEnabled ?? current.phoneSoundEnabled,
    };

    upsert.run('ui_design_style', next.designStyle);
    upsert.run('ui_color_mode', next.colorMode);
    upsert.run('ui_glass_blur', String(next.glassBlurPx));
    upsert.run('ui_glass_tint', String(next.glassTintPct));
    upsert.run('ui_accent_hue', next.accentHue);
    upsert.run('ui_phone_sound_enabled', next.phoneSoundEnabled ? '1' : '0');
    return getUiThemeSettings();
  }).immediate();
}

// Store only the fields the user changed. All other fields follow workspace defaults.
export const appearanceSchema = z.object({
  colorMode: z.enum(['light', 'dark']).optional(),
  glassBlurPx: z.number().int().min(8).max(32).optional(),
  glassTintPct: z.number().int().min(45).max(92).optional(),
  accentHue: z.enum(UI_ACCENT_HUES).optional(),
}).strict();

export function getUserAppearance(userId: number): UserAppearance {
  const row = db.prepare('SELECT settings_json FROM user_appearance WHERE user_id = ?').get(userId) as
    { settings_json: string } | undefined;
  if (!row) return {};
  try {
    return appearanceSchema.safeParse(JSON.parse(row.settings_json)).data ?? {};
  } catch {
    // An unreadable preference must never prevent sign-in.
    return {};
  }
}

export function saveUserAppearance(userId: number, appearance: UserAppearance) {
  if (!Object.keys(appearance).length) {
    db.prepare('DELETE FROM user_appearance WHERE user_id = ?').run(userId);
    return;
  }
  db.prepare(`INSERT INTO user_appearance (user_id, settings_json) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET settings_json = excluded.settings_json`)
    .run(userId, JSON.stringify(appearance));
}
