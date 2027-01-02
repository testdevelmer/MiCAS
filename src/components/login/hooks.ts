import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch, setAuthToken } from '../../lib/api.ts';
import type { SessionUser } from '../../types/smdr.ts';
import type { PhoneAuthState } from './types.ts';

export const REMEMBERED_USERNAME_KEY = 'micas_remembered_username';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

export function usePageVisibility(): boolean {
  const [visible, setVisible] = useState<boolean>(() => {
    if (typeof document === 'undefined') return true;
    return !document.hidden;
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  return visible;
}

export const PHONE_SOUND_MUTED_KEY = 'micas_phone_sound_muted';

export function resolvePhoneSoundEnabled(
  storedMutedValue: string | null | undefined,
  serverDefaultEnabled = true
): boolean {
  if (storedMutedValue === '1') return false;
  if (storedMutedValue === '0') return true;
  return serverDefaultEnabled;
}

function readStoredPhoneSoundMuted(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PHONE_SOUND_MUTED_KEY);
    return raw === '1' || raw === '0' ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredPhoneSoundMuted(muted: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PHONE_SOUND_MUTED_KEY, muted ? '1' : '0');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Synthesized Web Audio telephony cues (defaults to backend setting, ON unless muted).
 */
export function usePhoneSound(defaultEnabled = true) {
  const [localOverride, setLocalOverride] = useState<string | null>(() => readStoredPhoneSoundMuted());
  const soundEnabled = resolvePhoneSoundEnabled(localOverride, defaultEnabled);
  const ctxRef = useRef<AudioContext | null>(null);

  const playTone = useCallback(
    (type: 'pickup' | 'hangup' | 'connecting' | 'connected' | 'error') => {
      if (!soundEnabled || typeof window === 'undefined') return;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      try {
        if (!ctxRef.current) {
          ctxRef.current = new AudioCtx();
        }
        const ctx = ctxRef.current;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }

        const now = ctx.currentTime;
        const scheduleBeep = (freq: number, start: number, duration: number, peak = 0.035) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(peak, start + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(start);
          osc.stop(start + duration + 0.01);
        };

        if (type === 'pickup') {
          scheduleBeep(350, now, 0.14, 0.025);
          scheduleBeep(440, now, 0.14, 0.025);
        } else if (type === 'hangup') {
          scheduleBeep(310, now, 0.08, 0.025);
        } else if (type === 'connecting') {
          scheduleBeep(480, now, 0.1, 0.025);
        } else if (type === 'connected') {
          scheduleBeep(523.25, now, 0.11, 0.03);
          scheduleBeep(659.25, now + 0.09, 0.16, 0.03);
        } else if (type === 'error') {
          scheduleBeep(280, now, 0.1, 0.03);
          scheduleBeep(210, now + 0.11, 0.14, 0.03);
        }
      } catch {
        // Ignore audio context restrictions gracefully
      }
    },
    [soundEnabled]
  );

  useEffect(() => {
    return () => {
      if (ctxRef.current) {
        void ctxRef.current.close().catch(() => undefined);
        ctxRef.current = null;
      }
    };
  }, []);

  const toggleSound = useCallback(() => {
    const nextMuted = soundEnabled;
    writeStoredPhoneSoundMuted(nextMuted);
    setLocalOverride(nextMuted ? '1' : '0');
  }, [soundEnabled]);

  return {
    soundEnabled,
    toggleSound,
    playTone,
  };
}

export function useHandsetInteraction(reducedMotion: boolean) {
  const [hovered, setHovered] = useState(false);
  const [offHook, setOffHook] = useState(false);

  const toggleOffHook = useCallback(() => {
    setOffHook((prev) => !prev);
  }, []);

  return {
    hovered,
    setHovered,
    offHook,
    setOffHook,
    toggleOffHook,
    reducedMotion,
  };
}

export function isConnectionFailureError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TypeError') return true;
  const msg = err.message.toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('unable to connect') ||
    msg.includes('request failed (502)') ||
    msg.includes('request failed (503)') ||
    msg.includes('request failed (504)')
  );
}

interface UseAuthStateOptions {
  reducedMotion: boolean;
  skipBoot?: boolean;
  offHook: boolean;
  inputFocused: boolean;
  onAuthenticated: (user: SessionUser, enterpriseName?: string, mfaSetupRecommended?: boolean) => void;
  onSoundCue?: (cue: 'connecting' | 'connected' | 'error') => void;
}

export function useAuthenticationState({
  reducedMotion,
  skipBoot = false,
  offHook,
  inputFocused,
  onAuthenticated,
  onSoundCue,
}: UseAuthStateOptions) {
  const [booting, setBooting] = useState(!reducedMotion && !skipBoot);
  const [authPhase, setAuthPhase] = useState<
    'idle' | 'authenticating' | 'authenticated' | 'auth_failed' | 'connection_failed'
  >('idle');
  const [error, setError] = useState('');
  const [errorField, setErrorField] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [shakeTick, setShakeTick] = useState(0);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (reducedMotion || skipBoot) {
      setBooting(false);
      return;
    }
    const timer = window.setTimeout(() => setBooting(false), 900);
    return () => window.clearTimeout(timer);
  }, [reducedMotion, skipBoot]);

  const clearErrorState = useCallback(() => {
    setError('');
    setErrorField('');
    setAuthPhase((prev) =>
      prev === 'auth_failed' || prev === 'connection_failed' ? 'idle' : prev
    );
  }, []);

  const clearMfaRequired = useCallback(() => {
    setMfaRequired(false);
    setError('');
    setErrorField('');
    setAuthPhase((prev) => (prev === 'auth_failed' ? 'idle' : prev));
  }, []);

  const submitLogin = useCallback(
    async (
      username: string,
      password: string,
      mfa?: { mfaCode?: string; recoveryCode?: string }
    ) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setError('');
      setAuthPhase('authenticating');
      onSoundCue?.('connecting');

      try {
        const body: Record<string, string> = { username, password };
        if (mfa?.mfaCode?.trim()) body.mfaCode = mfa.mfaCode.trim();
        if (mfa?.recoveryCode?.trim()) body.recoveryCode = mfa.recoveryCode.trim();
        const res = await apiFetch<{
          token: string;
          user: SessionUser;
          mfaSetupRecommended?: boolean;
        }>('/api/v1/auth/login', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        setAuthToken(res.token);
        setMfaRequired(false);
        setAuthPhase('authenticated');
        onSoundCue?.('connected');
        onAuthenticated(res.user, undefined, res.mfaSetupRecommended);
      } catch (err) {
        inFlightRef.current = false;
        if (err instanceof ApiError && err.mfaRequired) {
          setMfaRequired(true);
          setErrorField('mfaCode');
          setError(err.message || 'Enter your 6-digit verification code or a recovery code.');
          setAuthPhase('idle');
          return;
        }
        onSoundCue?.('error');
        if (isConnectionFailureError(err)) {
          setError('Unable to connect to server.');
          setAuthPhase('connection_failed');
        } else {
          setErrorField(mfa?.mfaCode || mfa?.recoveryCode ? 'mfaCode' : 'password');
          setError(err instanceof Error ? err.message : 'Invalid credentials.');
          setAuthPhase('auth_failed');
          setShakeTick((t) => t + 1);
        }
      }
    },
    [onAuthenticated, onSoundCue]
  );

  const submitBootstrap = useCallback(
    async (payload: {
      username: string;
      fullName: string;
      email: string;
      password: string;
      enterpriseName: string;
      pbxLocation: string;
      pbxHomeAreaCode: string;
      pbxIpAddress: string;
      pbxSmdrPort: number;
      bootstrapToken?: string;
    }) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setError('');
      setAuthPhase('authenticating');
      onSoundCue?.('connecting');

      try {
        const res = await apiFetch<{ token: string; user: SessionUser; enterpriseName?: string; mfaSetupRecommended?: boolean }>(
          '/api/v1/auth/bootstrap',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          }
        );
        setAuthToken(res.token);
        setAuthPhase('authenticated');
        onSoundCue?.('connected');
        onAuthenticated(res.user, res.enterpriseName ?? payload.enterpriseName, res.mfaSetupRecommended);
      } catch (err) {
        inFlightRef.current = false;
        onSoundCue?.('error');
        if (isConnectionFailureError(err)) {
          setError('Unable to connect to server.');
          setAuthPhase('connection_failed');
        } else {
          setErrorField(err instanceof ApiError ? err.field ?? '' : '');
          setError(err instanceof Error ? err.message : 'Setup failed.');
          setAuthPhase('auth_failed');
          setShakeTick((t) => t + 1);
        }
      }
    },
    [onAuthenticated, onSoundCue]
  );

  const triggerValidationError = useCallback(
    (message: string, field: string) => {
      setErrorField(field);
      setError(message);
      setAuthPhase('auth_failed');
      setShakeTick((t) => t + 1);
      onSoundCue?.('error');
    },
    [onSoundCue]
  );

  let phoneState: PhoneAuthState = 'STANDBY';
  if (authPhase === 'authenticating') {
    phoneState = 'AUTHENTICATING';
  } else if (authPhase === 'authenticated') {
    phoneState = 'AUTHENTICATED';
  } else if (authPhase === 'connection_failed') {
    phoneState = 'CONNECTION_FAILED';
  } else if (authPhase === 'auth_failed') {
    phoneState = 'AUTHENTICATION_FAILED';
  } else if (booting) {
    phoneState = 'INITIALIZING';
  } else if (offHook) {
    phoneState = 'OFF_HOOK';
  } else if (inputFocused) {
    phoneState = 'INPUT_FOCUSED';
  }

  return {
    phoneState,
    authPhase,
    error,
    errorField,
    mfaRequired,
    shakeTick,
    submitting: authPhase === 'authenticating' || authPhase === 'authenticated',
    clearErrorState,
    clearMfaRequired,
    triggerValidationError,
    submitLogin,
    submitBootstrap,
  };
}
