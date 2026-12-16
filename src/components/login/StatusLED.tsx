import { motion } from 'motion/react';
import { LED_STATE_MAP, type LedTone, type PhoneAuthState } from './types.ts';

interface StatusLEDProps {
  phoneState: PhoneAuthState;
  reducedMotion: boolean;
  pageVisible: boolean;
}

const TONE_COLORS: Record<LedTone, { core: string; edge: string; glow: string }> = {
  amber: { core: '#FCD34D', edge: '#D97706', glow: 'rgba(245, 158, 11, 0.78)' },
  green: { core: '#86EFAC', edge: '#16A34A', glow: 'rgba(34, 197, 94, 0.76)' },
  burgundy: { core: '#FDA4AF', edge: '#BE123C', glow: 'rgba(225, 29, 72, 0.84)' },
  red: { core: '#FCA5A5', edge: '#DC2626', glow: 'rgba(239, 68, 68, 0.88)' },
};

export function StatusLED({ phoneState, reducedMotion, pageVisible }: StatusLEDProps) {
  const led = LED_STATE_MAP[phoneState];
  const palette = TONE_COLORS[led.tone];
  const shouldAnimate = !reducedMotion && pageVisible;

  const pulseDuration =
    led.pulse === 'fast'
      ? 0.55
      : led.pulse === 'blink'
        ? 0.9
        : led.pulse === 'boot'
          ? 0.8
          : 2.8;

  const pulseOpacity =
    led.pulse === 'solid'
      ? 1
      : led.pulse === 'fast'
        ? [0.42, 1, 0.42]
        : led.pulse === 'blink'
          ? [0.28, 1, 0.28]
          : [0.68, 1, 0.68];

  return (
    <div
      className="flex items-center gap-2 select-none shrink-0"
      title={`Message waiting / phone status: ${led.label}`}
      aria-label={`Phone status: ${led.label}`}
    >
      {/* Mitel 6900-series top-right wide horizontal message-waiting indicator (MWI) light bar */}
      <div className="relative flex items-center justify-center w-14 sm:w-16 h-2.5 rounded-[3px] bg-[#0B0D11] border border-white/10 px-[2px] shadow-[inset_0_1px_2px_rgba(0,0,0,0.92),0_1px_0_rgba(255,255,255,0.08)]">
        {/* Ambient MWI bloom */}
        <motion.span
          aria-hidden="true"
          className="pointer-events-none absolute -inset-x-1 -inset-y-1 rounded-[4px] blur-[5px]"
          style={{ backgroundColor: palette.glow }}
          animate={
            shouldAnimate && led.pulse !== 'solid'
              ? { opacity: pulseOpacity }
              : { opacity: 0.72 }
          }
          transition={{
            duration: pulseDuration,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
        />
        {/* Illuminated acrylic diffuser light bar */}
        <motion.span
          aria-hidden="true"
          className="relative w-full h-[5px] rounded-[2px]"
          style={{
            background: `linear-gradient(90deg, ${palette.edge} 0%, ${palette.core} 50%, ${palette.edge} 100%)`,
            boxShadow: `0 0 10px ${palette.glow}, inset 0 1px 0 rgba(255,255,255,0.45)`,
          }}
          animate={
            shouldAnimate && led.pulse !== 'solid'
              ? { opacity: pulseOpacity }
              : { opacity: 1 }
          }
          transition={{
            duration: pulseDuration,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
        />
      </div>
    </div>
  );
}
