import { LED_STATE_MAP, type PhoneAuthState } from './types';
import { motion } from 'motion/react';
const ledColors = {
  amber: {
    core: '#F59E0B',
    glow: 'rgba(245, 158, 11, 0.78)',
  },
  green: {
    core: '#22C55E',
    glow: 'rgba(34, 197, 94, 0.78)',
  },
  burgundy: {
    core: '#E11D48',
    glow: 'rgba(225, 29, 72, 0.84)',
  },
  red: {
    core: '#EF4444',
    glow: 'rgba(239, 68, 68, 0.85)',
  },
};
const pulseDuration = {
  boot: 0.8,
  slow: 2.8,
  blink: 0.9,
  fast: 0.55,
  solid: 1,
};
export function StatusLED({
  phoneState,
  reducedMotion,
  pageVisible,
}: {
  phoneState: PhoneAuthState;
  reducedMotion: boolean;
  pageVisible: boolean;
}) {
  const state = LED_STATE_MAP[phoneState];
  const color = ledColors[state.tone];
  const pulse = !reducedMotion && pageVisible && state.pulse !== 'solid';
  return (
    <div
      role="status"
      aria-label={`Phone status: ${state.label}`}
      title={`Phone status: ${state.label}`}
      className="w-8 h-2 rounded-sm bg-[#090B0E] p-[2px] shadow-[inset_0_1px_2px_rgba(0,0,0,0.9),0_1px_0_rgba(255,255,255,0.14)]"
    >
      <motion.span
        className="block w-full h-full rounded-sm"
        style={{
          background: color.core,
          boxShadow: `0 0 10px 1px ${color.glow}`,
        }}
        animate={{
          opacity: pulse ? [0.45, 1, 0.45] : 1,
        }}
        transition={
          pulse
            ? {
                duration: pulseDuration[state.pulse],
                repeat: Infinity,
                ease: 'easeInOut',
              }
            : {
                duration: 0.1,
              }
        }
      />
    </div>
  );
}
