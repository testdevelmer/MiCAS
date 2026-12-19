import { describe, expect, it } from 'vitest';
import {
  isConnectionFailureError,
  PHONE_SOUND_MUTED_KEY,
  REMEMBERED_USERNAME_KEY,
  resolvePhoneSoundEnabled,
} from '../src/components/login/hooks.ts';
import {
  computeFlipTransform,
  measureTouchscreenRect,
} from '../src/components/login/LoginTransition.tsx';
import {
  CLOCK_FORMAT_STORAGE_KEY,
  formatPhoneClockParts,
  msUntilNextMinute,
  resolveHour12,
} from '../src/components/login/PhoneDigitalClock.tsx';
import { LED_STATE_MAP, type PhoneAuthState } from '../src/components/login/types.ts';

describe('IP Phone Login State Machine & Visual Mapping', () => {
  it('defines distinct LED states for every PhoneAuthState', () => {
    const states: PhoneAuthState[] = [
      'INITIALIZING',
      'STANDBY',
      'OFF_HOOK',
      'INPUT_FOCUSED',
      'AUTHENTICATING',
      'AUTHENTICATED',
      'AUTHENTICATION_FAILED',
      'CONNECTION_FAILED',
    ];

    for (const state of states) {
      const led = LED_STATE_MAP[state];
      expect(led).toBeDefined();
      expect(led.label.length).toBeGreaterThan(0);
    }

    expect(LED_STATE_MAP.INITIALIZING.tone).toBe('amber');
    expect(LED_STATE_MAP.STANDBY.tone).toBe('green');
    expect(LED_STATE_MAP.OFF_HOOK.tone).toBe('burgundy');
    expect(LED_STATE_MAP.AUTHENTICATING.tone).toBe('amber');
    expect(LED_STATE_MAP.AUTHENTICATED.tone).toBe('green');
    expect(LED_STATE_MAP.AUTHENTICATION_FAILED.tone).toBe('red');
    expect(LED_STATE_MAP.CONNECTION_FAILED.tone).toBe('amber');
  });

  it('classifies network & gateway outages as connection failures rather than credential errors', () => {
    expect(isConnectionFailureError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isConnectionFailureError(new Error('NetworkError when attempting to fetch resource.'))).toBe(true);
    expect(isConnectionFailureError(new Error('Request failed (502)'))).toBe(true);
    expect(isConnectionFailureError(new Error('Request failed (503)'))).toBe(true);
    expect(isConnectionFailureError(new Error('Request failed (504)'))).toBe(true);

    // Real credential/rate-limit errors must stay credential failures
    expect(isConnectionFailureError(new Error('Invalid credentials or inactive account.'))).toBe(false);
    expect(isConnectionFailureError(new Error('Too many authentication attempts. Try again later.'))).toBe(false);
    expect(isConnectionFailureError(new Error('Request failed (401)'))).toBe(false);
  });

  it('uses a dedicated client-only key for remembered username without storing secrets', () => {
    expect(REMEMBERED_USERNAME_KEY).toBe('micas_remembered_username');
  });

  it('defaults login phone sound to server setting (on) and honors explicit local mute/unmute overrides', () => {
    expect(PHONE_SOUND_MUTED_KEY).toBe('micas_phone_sound_muted');
    expect(resolvePhoneSoundEnabled(null, true)).toBe(true);
    expect(resolvePhoneSoundEnabled(undefined, true)).toBe(true);
    expect(resolvePhoneSoundEnabled(null, false)).toBe(false);
    expect(resolvePhoneSoundEnabled('1', true)).toBe(false);
    expect(resolvePhoneSoundEnabled('0', false)).toBe(true);
  });
});

describe('Enterprise IP Phone Digital Clock', () => {
  it('formats 12-hour and 24-hour times consistently without affecting backend state', () => {
    const sample = new Date(2026, 11, 16, 14, 5, 12); // Dec 16, 2026 2:05 PM local

    const h12 = formatPhoneClockParts(sample, '12h', 'en-US');
    expect(h12.resolvedHour12).toBe(true);
    expect(h12.timeMain).toBe('2:05');
    expect(h12.period).toBe('PM');
    expect(h12.dateLabel).toContain('December');
    expect(h12.dateLabel).toContain('2026');

    const h24 = formatPhoneClockParts(sample, '24h', 'en-US');
    expect(h24.resolvedHour12).toBe(false);
    expect(h24.timeMain).toBe('14:05');
    expect(h24.period).toBeNull();
  });

  it('rolls date and clock cleanly across midnight boundaries', () => {
    const beforeMidnight = new Date(2026, 11, 15, 23, 59, 45);
    const afterMidnight = new Date(2026, 11, 16, 0, 0, 1);

    const beforeParts = formatPhoneClockParts(beforeMidnight, '24h', 'en-US');
    const afterParts = formatPhoneClockParts(afterMidnight, '24h', 'en-US');

    expect(beforeParts.timeMain).toBe('23:59');
    expect(afterParts.timeMain).toBe('00:00');
    expect(beforeParts.dateLabel).toContain('December 15, 2026');
    expect(afterParts.dateLabel).toContain('December 16, 2026');
  });

  it('respects explicit format overrides and locale defaults', () => {
    expect(resolveHour12('12h', 'de-DE')).toBe(true);
    expect(resolveHour12('24h', 'en-US')).toBe(false);
    expect(resolveHour12('auto', 'en-US')).toBe(true);
    expect(resolveHour12('auto', 'en-GB')).toBe(false);
    expect(CLOCK_FORMAT_STORAGE_KEY).toBe('micas_clock_format');
  });

  it('computes bounded millisecond delay until the next exact minute boundary', () => {
    const midMinute = new Date(2026, 11, 16, 10, 45, 30, 500);
    const nearBoundary = new Date(2026, 11, 16, 10, 45, 59, 950);
    const zeroSec = new Date(2026, 11, 16, 10, 45, 0, 0);

    expect(msUntilNextMinute(midMinute)).toBe(29_530);
    expect(msUntilNextMinute(nearBoundary)).toBeGreaterThanOrEqual(250);
    expect(msUntilNextMinute(zeroSec)).toBe(60_030);
  });
});

describe('Cinematic Telephone-to-Dashboard Transition Helpers', () => {
  it('computes safe FLIP translation and scale factors from touchscreen bounds', () => {
    const flip = computeFlipTransform(
      { top: 120, left: 320, width: 520, height: 480 },
      { width: 1280, height: 800 }
    );

    expect(flip.tx).toBe(320);
    expect(flip.ty).toBe(120);
    expect(flip.sx).toBeCloseTo(520 / 1280, 4);
    expect(flip.sy).toBeCloseTo(480 / 800, 4);
    expect(flip.scaledRadius).toBeGreaterThan(18);
  });

  it('returns null safely when touchscreen bounds are missing or zero-sized', () => {
    expect(measureTouchscreenRect(null)).toBeNull();
    const zeroElement = {
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    } as unknown as HTMLElement;
    expect(measureTouchscreenRect(zeroElement)).toBeNull();
  });
});
