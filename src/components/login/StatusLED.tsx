import { motion } from 'motion/react';
import { LED_STATE_MAP, type LedTone, type PhoneAuthState } from './types.ts';

interface StatusLEDProps {
  phoneState: PhoneAuthState;
  reducedMotion: boolean;
  pageVisible: boolean;
}

const TONE_COLORS: Record<LedTone, { core: string; glow: string }> = {
  amber: { core: '#F59E0B', glow: 'rgba(245, 158, 11, 0.78)' },
  green: { core: '#22C55E', glow: 'rgba(34, 197, 94, 0.78)' },
  burgundy: { core: '#E11D48', glow: 'rgba(225, 29, 72, 0.84)' },
  red: { core: '#EF4444', glow: 'rgba(239, 68, 68, 0.85)' },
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
        ? [0.45, 1, 0.45]
        : led.pulse === 'blink'
          ? [0.35, 1, 0.35]
          : [0.68, 1, 0.68];

  return (
    <div
      className="flex items-center gap-2 select-none"
      title={`Phone status: ${led.label}`}
      aria-label={`Phone status: ${led.label}`}
    >
      <div className="relative w-3.5 h-3.5 rounded-full grid place-items-center bg-[#0D1014] shadow-[inset_0_1px_2px_rgba(0,0,0,0.9),0_1px_0_rgba(255,255,255,0.12)]">
        {/* Ambient LED bloom */}
        <motion.span
          className="absolute -inset-1.5 rounded-full blur-[5px]"
          style={{ backgroundColor: palette.glow }}
          animate={
            shouldAnimate && led.pulse !== 'solid'
              ? { opacity: pulseOpacity, scale: [0.92, 1.15, 0.92] }
              : { opacity: 0.75, scale: 1 }
          }
          transition={{
            duration: pulseDuration,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
        />
        {/* Physical LED lens */}
        <motion.span
          className="relative w-2 h-2 rounded-full"
          style={{
            background: `radial-gradient(circle at 35% 30%, #FFFFFF 0%, ${palette.core} 48%, #0F172A 130%)`,
            boxShadow: `0 0 8px ${palette.glow}`,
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
