import * as React from 'react';
import { motion } from 'motion/react';
import {
  Headphones,
  History,
  MicOff,
  Pause,
  PhoneOff,
  RotateCcw,
  Settings,
  User,
  Voicemail,
  Volume1,
  Volume2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { usePhoneKeys } from './usePhoneKeys';
import { HandsetCradle } from './HandsetCradle.tsx';
import { PhoneHandset } from './PhoneHandset.tsx';
import { StatusLED } from './StatusLED.tsx';
import type { AuthTransitionMode, PhoneAuthState } from './types.ts';
interface PhoneChassisProps {
  phoneState: PhoneAuthState;
  mode: 'bootstrap' | 'login';
  hovered: boolean;
  offHook: boolean;
  shakeTick: number;
  reducedMotion: boolean;
  pageVisible: boolean;
  transitionMode?: AuthTransitionMode;
  onHoverChange: (hovered: boolean) => void;
  onToggleOffHook: () => void;
  children: ReactNode;
  keys: ReturnType<typeof usePhoneKeys>;
}
const keyStyle =
  'flex items-center justify-center gap-1 rounded-[5px] border-t border-white/15 bg-gradient-to-b from-[#3A4048] to-[#22262C] shadow-[0_3px_0_#0A0C0F] text-slate-200 cursor-pointer select-none touch-manipulation hover:from-[#474E58] active:translate-y-[3px] active:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-gradient-end,#be123c)]';
const digits = [
  ['1', ''],
  ['2', 'ABC'],
  ['3', 'DEF'],
  ['4', 'GHI'],
  ['5', 'JKL'],
  ['6', 'MNO'],
  ['7', 'PQRS'],
  ['8', 'TUV'],
  ['9', 'WXYZ'],
  ['*', ''],
  ['0', ''],
  ['#', ''],
];
function PhoneKeypad({
  muted,
  held,
  speaker,
  onDigit,
  onKey,
}: {
  muted: boolean;
  held: boolean;
  speaker: boolean;
  onDigit: (digit: string) => void;
  onKey: (key: string) => void;
}) {
  const renderKey = (
    action: string,
    label: string,
    icon: ReactNode,
    pressed?: boolean,
    extraClasses = '',
  ) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={() => onKey(action)}
      className={`${keyStyle} h-8 ${pressed ? '!text-rose-400 ring-1 ring-rose-400/70' : ''} ${extraClasses}`}
    >
      {icon}
    </button>
  );
  const iconSize = 'w-4 h-4';
  return (
    <div role="group" aria-label="Phone keys" className="flex justify-between gap-4 px-2 pb-1">
      <div className="w-16 flex flex-col justify-between gap-2">
        {renderKey('contacts', 'Contacts', <User className={iconSize} aria-hidden="true" />)}
        {renderKey('history', 'Call history', <History className={iconSize} aria-hidden="true" />)}
        {renderKey('voicemail', 'Voicemail', <Voicemail className={iconSize} aria-hidden="true" />)}
        {renderKey('settings', 'Settings', <Settings className={iconSize} aria-hidden="true" />)}
        <div className="flex gap-px">
          {renderKey(
            'volume-down',
            'Volume down',
            <Volume1 className="w-3.5 h-3.5" aria-hidden="true" />,
            void 0,
            'flex-1',
          )}
          {renderKey('volume-up', 'Volume up', <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />, void 0, 'flex-1')}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-x-3 gap-y-2 flex-1 max-w-[300px] self-center">
        {digits.map(([e, t]) => (
          <button
            key={e}
            type="button"
            aria-label={`${e}${t ? ` ${t}` : ''}`}
            onClick={() => onDigit(e)}
            className={`${keyStyle} h-10`}
          >
            <span className="text-base font-semibold leading-none">{e}</span>
            {t && <span className="text-[8px] font-semibold tracking-wider text-slate-400">{t}</span>}
          </button>
        ))}
      </div>
      <div className="w-16 flex flex-col justify-between gap-2">
        {renderKey('goodbye', 'Goodbye', <PhoneOff className={`${iconSize} text-rose-400`} aria-hidden="true" />)}
        {renderKey('redial', 'Redial', <RotateCcw className={iconSize} aria-hidden="true" />)}
        {renderKey('hold', 'Hold', <Pause className={iconSize} aria-hidden="true" />, held)}
        {renderKey('mute', 'Mute', <MicOff className={iconSize} aria-hidden="true" />, muted)}
        {renderKey(
          'speaker',
          'Speaker',
          <React.Fragment>
            <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
            {'/'}
            <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
          </React.Fragment>,
          speaker,
        )}
      </div>
    </div>
  );
}
export function PhoneChassis({
  phoneState,
  mode,
  hovered,
  offHook,
  shakeTick,
  reducedMotion,
  pageVisible,
  transitionMode = 'none',
  onHoverChange,
  onToggleOffHook,
  keys,
  children,
}: PhoneChassisProps) {
  const glareRef = React.useRef<HTMLDivElement>(null);
  const chassisRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(1);
  React.useLayoutEffect(() => {
    function updateScale() {
      const el = chassisRef.current;
      if (!el || mode !== 'login' || window.innerWidth < 768 || el.offsetHeight <= 0) {
        setScale(1);
        return;
      }
      setScale(Math.max(0.72, Math.min(1, (window.innerHeight - 100) / (el.offsetHeight + 40))));
    }
    updateScale();
    window.addEventListener('resize', updateScale);
    return () => window.removeEventListener('resize', updateScale);
  }, [mode]);
  const isEntering = transitionMode === 'entering';
  const enteringReduced = transitionMode === 'entering-reduced';
  const isExiting = transitionMode === 'exiting';
  const exitingReduced = transitionMode === 'exiting-reduced';
  const opacity = isEntering || enteringReduced ? 0 : 1;
  const transition: import('motion/react').Transition = isEntering
    ? {
        duration: 0.35,
        delay: 0.15,
        ease: [0.22, 1, 0.36, 1],
      }
    : enteringReduced || exitingReduced
      ? {
          duration: 0.16,
          ease: 'easeOut',
        }
      : isExiting
        ? {
            duration: 0.36,
            delay: 0.46,
            ease: [0.16, 1, 0.3, 1],
          }
        : {
            duration: 0.25,
            ease: 'easeOut',
          };
  function handlePointerMove(event: React.MouseEvent<HTMLDivElement>) {
    if (reducedMotion || transitionMode !== 'none' || !glareRef.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const xPercent = Math.round(((event.clientX - bounds.left) / Math.max(bounds.width, 1)) * 100);
    const yPercent = Math.round(((event.clientY - bounds.top) / Math.max(bounds.height, 1)) * 100);
    glareRef.current.style.setProperty('--glare-x', `${xPercent}%`);
    glareRef.current.style.setProperty('--glare-y', `${yPercent}%`);
  }
  return (
    <motion.div
      onMouseMove={handlePointerMove}
      ref={chassisRef}
      style={{
        zoom: scale,
      }}
      className="relative w-full mx-auto max-w-[900px] md:mt-10"
      initial={
        reducedMotion || isExiting || exitingReduced
          ? false
          : {
              opacity: 0,
              y: 18,
              scale: 0.985,
            }
      }
      animate={{
        opacity: 1,
        y: 0,
        scale: 1,
      }}
      transition={{
        duration: reducedMotion ? 0.01 : 0.72,
        ease: [0.16, 1, 0.3, 1],
      }}
    >
      <div className="relative rounded-[22px] p-3 sm:p-4 md:p-5 overflow-visible">
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[22px] overflow-hidden"
          initial={
            isExiting
              ? {
                  opacity: 0,
                }
              : false
          }
          animate={{
            opacity,
          }}
          transition={transition}
          style={{
            background: 'linear-gradient(172deg, #30353D 0%, #1D2127 16%, #16191E 70%, #0E1014 100%)',
            boxShadow:
              '0 32px 64px -18px rgba(15, 23, 42, 0.45), 0 12px 26px -10px rgba(15, 23, 42, 0.30), inset 0 1px 1px rgba(255, 255, 255, 0.14), inset 0 -2px 4px rgba(0, 0, 0, 0.65)',
          }}
        >
          <div
            ref={glareRef}
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            style={{
              background:
                'radial-gradient(520px circle at var(--glare-x, 50%) var(--glare-y, 20%), rgba(255,255,255,0.06), transparent 60%)',
            }}
          />
          <div className="pointer-events-none absolute inset-[2px] rounded-[20px] border border-white/[0.06]" />
        </motion.div>
        <motion.div
          className="relative z-10 flex items-center justify-between mb-3 md:mb-0 md:block md:h-4 md:pointer-events-none"
          initial={
            isExiting
              ? {
                  opacity: 0,
                }
              : false
          }
          animate={{
            opacity,
          }}
          transition={transition}
        >
          <div className="w-full mr-3 md:hidden">
            <PhoneHandset
              phoneState={phoneState}
              hovered={hovered}
              offHook={offHook}
              shakeTick={shakeTick}
              reducedMotion={reducedMotion}
              compact={true}
              onHoverChange={onHoverChange}
              onToggleOffHook={onToggleOffHook}
            />
          </div>
          <div className="md:absolute md:top-1.5 md:right-7 md:pointer-events-auto">
            <StatusLED phoneState={phoneState} reducedMotion={reducedMotion} pageVisible={pageVisible} />
          </div>
        </motion.div>
        <div className="relative z-20 flex flex-col md:flex-row items-stretch gap-3 md:pt-1">
          <motion.div
            className="hidden md:block relative w-[164px] lg:w-[176px] shrink-0 -mt-[76px] z-30"
            initial={
              isExiting
                ? {
                    opacity: 0,
                  }
                : false
            }
            animate={{
              opacity,
            }}
            transition={transition}
          >
            <HandsetCradle hovered={hovered} offHook={offHook} reducedMotion={reducedMotion}>
              <PhoneHandset
                phoneState={phoneState}
                hovered={hovered}
                offHook={offHook}
                shakeTick={shakeTick}
                reducedMotion={reducedMotion}
                onHoverChange={onHoverChange}
                onToggleOffHook={onToggleOffHook}
              />
            </HandsetCradle>
          </motion.div>
          <div className="flex-1 min-w-0 flex flex-col gap-3">
            <div className="flex">{children}</div>
            {mode === 'login' && (
              <motion.div
                className="hidden md:block"
                initial={
                  isExiting
                    ? {
                        opacity: 0,
                      }
                    : false
                }
                animate={{
                  opacity,
                }}
                transition={transition}
              >
                <PhoneKeypad
                  muted={keys.muted}
                  held={keys.held}
                  speaker={offHook}
                  onDigit={keys.pressDigit}
                  onKey={keys.pressKey}
                />
              </motion.div>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
