export type PhoneAuthState =
  | 'INITIALIZING'
  | 'STANDBY'
  | 'OFF_HOOK'
  | 'INPUT_FOCUSED'
  | 'AUTHENTICATING'
  | 'AUTHENTICATED'
  | 'AUTHENTICATION_FAILED'
  | 'CONNECTION_FAILED';

export type LedTone = 'amber' | 'green' | 'burgundy' | 'red';

export interface LedVisualState {
  tone: LedTone;
  label: string;
  pulse: 'boot' | 'slow' | 'blink' | 'fast' | 'solid';
}

export const LED_STATE_MAP: Record<PhoneAuthState, LedVisualState> = {
  INITIALIZING: { tone: 'amber', label: 'Powering on', pulse: 'boot' },
  STANDBY: { tone: 'green', label: 'Ready', pulse: 'slow' },
  OFF_HOOK: { tone: 'burgundy', label: 'Off hook', pulse: 'blink' },
  INPUT_FOCUSED: { tone: 'green', label: 'Active input', pulse: 'slow' },
  AUTHENTICATING: { tone: 'amber', label: 'Connecting', pulse: 'fast' },
  AUTHENTICATED: { tone: 'green', label: 'Connected', pulse: 'solid' },
  AUTHENTICATION_FAILED: { tone: 'red', label: 'Authentication failed', pulse: 'blink' },
  CONNECTION_FAILED: { tone: 'amber', label: 'Connection failed', pulse: 'blink' },
};

export interface AreaCodeOption {
  area_code: string;
  area_name: string;
  region?: string;
  subscriber_length: number;
}

export type AuthTransitionMode =
  | 'none'
  | 'entering'
  | 'entering-reduced'
  | 'exiting'
  | 'exiting-reduced';

export interface TouchscreenRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

