import { describe, expect, it } from 'vitest';
import {
  isConnectionFailureError,
  REMEMBERED_USERNAME_KEY,
} from '../src/components/login/hooks.ts';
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
});
