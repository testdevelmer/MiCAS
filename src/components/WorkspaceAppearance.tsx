import { Check, Moon, Palette, RotateCcw, Sun, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../lib/api.ts';
import { getAccentHex, normalizeUiTheme } from '../lib/theme.ts';
import { UI_ACCENT_HUES, type UiAccentHue, type UiThemeSettings, type UserAppearance } from '../types/smdr.ts';
import { Modal } from './ui/Modal.tsx';
import { useToast } from './ui/ToastRegion.tsx';

const accentNames: Record<UiAccentHue, string> = {
  burgundy: 'Burgundy', teal: 'Teal', sky: 'Sky Blue', purple: 'Purple', emerald: 'Emerald', wooden: 'Wooden',
};

export function AccentPicker({ value, disabled, onChange }: {
  value: UiAccentHue;
  disabled: boolean;
  onChange: (hue: UiAccentHue) => void;
}) {
  return (
    <div className="appearance-swatches" role="group" aria-label="Accent palette">
      {UI_ACCENT_HUES.map(hue => (
        <button key={hue} type="button" disabled={disabled} aria-pressed={value === hue}
          onClick={() => onChange(hue)}>
          <span data-swatch={hue} style={{ backgroundColor: getAccentHex(hue) }}>
            {value === hue && <Check size={15} strokeWidth={3} aria-hidden="true" />}
          </span>
          {accentNames[hue]}
        </button>
      ))}
    </div>
  );
}

const sliders = [
  { field: 'glassBlurPx', label: 'Backdrop blur', min: 8, max: 32, unit: ' px' },
  { field: 'glassTintPct', label: 'Glass opacity', min: 45, max: 92, unit: '%' },
] as const;

export function GlassControls({ theme, disabled, onChange, onCommit }: {
  theme: UiThemeSettings;
  disabled: boolean;
  onChange: (change: UserAppearance) => void;
  onCommit?: () => void;
}) {
  return (
    <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' }}>
      {sliders.map(({ field, label, min, max, unit }) => (
        <label key={field} className="grid gap-1.5 text-xs font-medium">
          <span className="flex justify-between">
            {label}
            <span className="app-muted tabular-nums">{theme[field]}{unit}</span>
          </span>
          <input type="range" min={min} max={max} step={1} disabled={disabled} value={theme[field]}
            aria-label={label} aria-valuetext={theme[field] + unit}
            onChange={event => onChange({ [field]: event.currentTarget.valueAsNumber })}
            onPointerUp={onCommit} onBlur={onCommit} onPointerCancel={onCommit}
            onKeyUp={event => {
              if (event.key.startsWith('Arrow') || ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
                onCommit?.();
              }
            }}
            className="w-full accent-[var(--accent-primary)] disabled:opacity-60" />
        </label>
      ))}
    </div>
  );
}

export function WorkspaceAppearance({ theme, preferences, original, setOriginal, onPreview, onDefaults }: {
  theme: UiThemeSettings;
  preferences: UserAppearance;
  original: UserAppearance | null;
  setOriginal: (previous: UserAppearance | null) => void;
  onPreview: (next: UserAppearance) => void;
  onDefaults: (next: UiThemeSettings) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const toast = useToast();
  const dark = theme.colorMode === 'dark';
  const open = original !== null;

  useEffect(() => () => request.current?.abort(), []);

  function cancel() {
    if (saving || !original) return;
    onPreview(original);
    setOriginal(null);
    setError('');
  }

  async function save(next: UserAppearance) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    onPreview(next);
    try {
      const result = await apiFetch<{ appearance: UserAppearance; uiTheme: UiThemeSettings }>('/api/v1/me/appearance', {
        method: open ? 'PUT' : 'PATCH',
        body: JSON.stringify(open ? { ...next, expectedAppearance: original } : { colorMode: next.colorMode }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      onPreview(result.appearance);
      onDefaults(normalizeUiTheme(result.uiTheme));
      setOriginal(null);
      if (open) toast.success(Object.keys(next).length ? 'Appearance saved to your account.' : 'Workspace defaults restored.');
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'Could not save your appearance.';
      if (open && err instanceof ApiError && err.status === 409) {
        try {
          const latest = await apiFetch<{ user: { appearance: UserAppearance } }>('/api/v1/auth/me', {
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          setOriginal(latest.user.appearance);
          setError('Your appearance changed elsewhere. Cancel to use the latest settings or save again to replace them with this preview.');
        } catch {
          if (!controller.signal.aborted) setError('Could not refresh your saved preferences. Your preview is still here. Try again.');
        }
      } else if (open) setError(message);
      else {
        onPreview(preferences);
        toast.error(message);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <>
      <button type="button" className="app-icon-button" aria-label="Workspace appearance"
        title="Workspace appearance" aria-haspopup="dialog" aria-expanded={open}
        disabled={saving} onClick={() => setOriginal(preferences)}>
        <Palette size={18} aria-hidden="true" />
      </button>
      <button type="button" className="app-icon-button"
        aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        title={dark ? 'Switch to light mode' : 'Switch to dark mode'} disabled={saving}
        onClick={() => save({ ...preferences, colorMode: dark ? 'light' : 'dark' })}>
        {dark ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
      </button>
      <Modal open={open} onClose={cancel} ariaLabelledBy="appearance-title" size="sm"
        panelClassName="appearance-panel overflow-y-auto p-4 sm:p-5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <h2 id="appearance-title" className="text-base font-semibold">Workspace appearance</h2>
          <button type="button" className="app-icon-button" aria-label="Close appearance" disabled={saving} onClick={cancel}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="app-muted leading-relaxed">{!Object.keys(preferences).length && original && Object.keys(original).length > 0
          ? 'Previewing shared defaults. Save changes to follow them on your account.'
          : 'Changes apply only to your account.'}</p>
        <fieldset disabled={saving} className="mt-4 grid gap-4 min-w-0">
          <div className="glass-seg w-full" role="group" aria-label="Color mode">
            {(['light', 'dark'] as const).map(mode => (
              <button key={mode} type="button" className="glass-seg-btn flex-1 flex items-center justify-center gap-2"
                aria-pressed={mode === theme.colorMode} onClick={() => onPreview({ ...preferences, colorMode: mode })}>
                {mode === 'light' ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
                {mode === 'light' ? 'Light' : 'Dark'}
              </button>
            ))}
          </div>
          <div>
            <h3 className="font-semibold mb-2">Accent palette</h3>
            <AccentPicker value={theme.accentHue} disabled={saving}
              onChange={accentHue => onPreview({ ...preferences, accentHue })} />
          </div>
          <GlassControls theme={theme} disabled={saving} onChange={patch => onPreview({ ...preferences, ...patch })} />
          <button type="button" className="inline-flex items-center gap-2 justify-self-start app-muted hover:underline"
            onClick={() => onPreview({})}>
            <RotateCcw size={14} aria-hidden="true" /> Restore workspace defaults
          </button>
        </fieldset>
        {error && <p role="alert" className="mt-3 text-red-700 dark:text-red-300">{error}</p>}
        <div className="flex justify-end gap-2 border-t border-[var(--glass-line)] pt-4 mt-4">
          <button type="button" disabled={saving} onClick={cancel} className="glass-btn-secondary px-4 py-2 rounded-xl">Cancel</button>
          <button type="button" disabled={saving} onClick={() => save(preferences)} className="glass-btn-primary px-4 py-2 rounded-xl font-semibold">
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </Modal>
    </>
  );
}
