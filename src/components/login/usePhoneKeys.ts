import * as React from 'react';
const frequencies: Record<string, number[]> = {
  1: [697, 1209],
  2: [697, 1336],
  3: [697, 1477],
  4: [770, 1209],
  5: [770, 1336],
  6: [770, 1477],
  7: [852, 1209],
  8: [852, 1336],
  9: [852, 1477],
  '*': [941, 1209],
  0: [941, 1336],
  '#': [941, 1477],
};
export function usePhoneKeys({
  offHook,
  onToggleOffHook,
  muted: controlledMuted,
  onToggleMute,
}: {
  offHook: boolean;
  onToggleOffHook: () => void;
  muted?: boolean;
  onToggleMute?: () => void;
}) {
  const [number, setNumber] = React.useState('');
  const [internalMuted, setInternalMuted] = React.useState(false);
  const muted = controlledMuted ?? internalMuted;
  const [held, setHeld] = React.useState(false);
  const [volume, setVolume] = React.useState(3);
  const [message, setMessage] = React.useState('');
  const lastNumber = React.useRef('');
  const audioContext = React.useRef<AudioContext | null>(null);
  React.useEffect(() => {
    if (!message) return;
    const e = window.setTimeout(() => setMessage(''), 2500);
    return () => window.clearTimeout(e);
  }, [message]);
  React.useEffect(() => () => void audioContext.current?.close().catch(() => void 0), []);
  function play(tones: number[] | undefined, level = volume) {
    if (!tones?.length || muted || level === 0 || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const n = (audioContext.current ??= new AudioCtx());
      if (n.state === 'suspended') void n.resume().catch(() => undefined);
      for (const r of tones) {
        const e = n.createOscillator();
        const i = n.createGain();
        e.frequency.value = r;
        i.gain.setValueAtTime(level * 0.012, n.currentTime);
        i.gain.exponentialRampToValueAtTime(1e-4, n.currentTime + 0.16);
        e.connect(i).connect(n.destination);
        e.start();
        e.stop(n.currentTime + 0.17);
      }
    } catch {
      // Ignore Web Audio errors when autoplay is blocked or unsupported.
    }
  }
  function pressDigit(digit: string) {
    play(frequencies[digit]);
    setMessage('');
    setNumber((t) => {
      const n = (t + digit).slice(-16);
      lastNumber.current = n;
      return n;
    });
  }
  function pressKey(key: string) {
    if (key !== 'mute') play([620]);
    switch (key) {
      case 'contacts':
        document.getElementById('micas-login-username')?.focus();
        setMessage('Enter your username');
        break;
      case 'history':
        setMessage('Sign in to view call history');
        break;
      case 'voicemail':
        setMessage('No new voicemail');
        break;
      case 'settings':
        setMessage('Sign in to open settings');
        break;
      case 'volume-down':
      case 'volume-up': {
        const e = Math.max(0, Math.min(5, volume + (key === 'volume-up' ? 1 : -1)));
        setVolume(e);
        setMessage(`Volume ${'▮'.repeat(e)}${'▯'.repeat(5 - e)}`);
        break;
      }
      case 'goodbye':
        setNumber('');
        setHeld(false);
        setMessage('Call ended');
        offHook && onToggleOffHook();
        break;
      case 'redial':
        setNumber(lastNumber.current);
        setMessage(lastNumber.current ? '' : 'No number to redial');
        break;
      case 'hold':
        setHeld((e) => !e);
        setMessage('');
        break;
      case 'mute':
        if (onToggleMute) {
          onToggleMute();
        } else {
          setInternalMuted((e) => !e);
        }
        setMessage('');
        break;
      case 'speaker':
        onToggleOffHook();
    }
  }
  return {
    status:
      message ||
      [held ? 'On hold' : '', number ? `Dialing ${number}` : '', muted ? 'Muted' : '']
        .filter(Boolean)
        .join(' · '),
    muted,
    held,
    pressDigit,
    pressKey,
  };
}
