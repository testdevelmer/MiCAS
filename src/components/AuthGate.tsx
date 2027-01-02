import { usePhoneKeys } from './login/usePhoneKeys';
import { motion } from 'motion/react';
import { useRef, useState } from 'react';
import type { SessionUser } from '../types/smdr.ts';
import { AnimatedBackground } from './login/AnimatedBackground.tsx';
import { LoginTransition, measureTouchscreenRect } from './login/LoginTransition.tsx';
import { PhoneChassis } from './login/PhoneChassis.tsx';
import { PhoneTouchscreen } from './login/PhoneTouchscreen.tsx';
import {
  useAuthenticationState,
  useHandsetInteraction,
  usePageVisibility,
  usePhoneSound,
  useReducedMotion,
} from './login/hooks.ts';
import type { AreaCodeOption, AuthTransitionMode, TouchscreenRect } from './login/types.ts';

interface AuthGateProps {
  needsBootstrap: boolean;
  bootstrapTokenRequired?: boolean;
  minPasswordLength?: number;
  envPasscodeActive: boolean;
  enterpriseName: string;
  defaultPbxLocation?: string;
  defaultPbxHomeAreaCode?: string;
  defaultPbxIpAddress?: string;
  defaultPbxSmdrPort?: number;
  areaCodes?: AreaCodeOption[];
  sessionNotice?: string;
  transitionMode?: AuthTransitionMode;
  originRect?: TouchscreenRect | null;
  skipBoot?: boolean;
  colorMode: 'light' | 'dark';
  defaultPhoneSoundEnabled?: boolean;
  onToggleColorMode: () => void;
  onAuthenticated: (
    user: SessionUser,
    enterpriseName?: string,
    originRect?: TouchscreenRect | null,
    mfaSetupRecommended?: boolean,
  ) => void;
}

export function AuthGate({
  needsBootstrap,
  bootstrapTokenRequired = false,
  minPasswordLength = 8,
  envPasscodeActive,
  enterpriseName,
  defaultPbxLocation,
  defaultPbxHomeAreaCode,
  defaultPbxIpAddress,
  defaultPbxSmdrPort,
  areaCodes,
  sessionNotice,
  transitionMode = 'none',
  originRect = null,
  skipBoot = false,
  colorMode,
  defaultPhoneSoundEnabled = true,
  onToggleColorMode,
  onAuthenticated,
}: AuthGateProps) {
  const [mode, setMode] = useState<'bootstrap' | 'login'>(needsBootstrap ? 'bootstrap' : 'login');
  const [inputFocused, setInputFocused] = useState(false);
  const touchscreenRef = useRef<HTMLDivElement>(null);

  const reducedMotion = useReducedMotion();
  const pageVisible = usePageVisibility();
  const { soundEnabled, toggleSound, playTone } = usePhoneSound(defaultPhoneSoundEnabled);
  const handset = useHandsetInteraction(reducedMotion);

  const auth = useAuthenticationState({
    reducedMotion,
    skipBoot,
    offHook: handset.offHook,
    inputFocused,
    onAuthenticated: (u, updatedCompanyName, mfaSetupRecommended) => {
      const rect = measureTouchscreenRect(touchscreenRef.current);
      onAuthenticated(u, updatedCompanyName, rect, mfaSetupRecommended);
    },
    onSoundCue: playTone,
  });

  function handleToggleOffHook() {
    const nextOffHook = !handset.offHook;
    handset.toggleOffHook();
    playTone(nextOffHook ? 'pickup' : 'hangup');
  }

  const keys = usePhoneKeys({
    offHook: handset.offHook,
    onToggleOffHook: handleToggleOffHook,
    muted: !soundEnabled,
    onToggleMute: toggleSound,
  });
  const isTransitioning = transitionMode !== 'none';
  const isEntering = transitionMode === 'entering';
  const isEnteringReduced = transitionMode === 'entering-reduced';
  const isExiting = transitionMode === 'exiting';
  const isExitingReduced = transitionMode === 'exiting-reduced';

  const footerOpacity = isEntering || isEnteringReduced ? 0 : 1;
  const footerTransition = isEntering
    ? { duration: 0.25, delay: 0.15, ease: 'easeOut' as const }
    : isExiting
      ? { duration: 0.3, delay: 0.48, ease: 'easeOut' as const }
      : { duration: 0.15, ease: 'easeOut' as const };

  return (
    <motion.div
      aria-hidden={isEntering || isEnteringReduced ? true : undefined}
      className={`${
        isTransitioning ? 'fixed inset-0 z-40 pointer-events-none' : 'relative min-h-screen w-full'
      } overflow-x-hidden flex items-center justify-center px-3 py-4 sm:px-6 sm:py-3`}
      animate={
        isEnteringReduced
          ? { opacity: 0 }
          : isExitingReduced
            ? { opacity: 1 }
            : isEntering
              ? { opacity: [1, 1, 0] }
              : { opacity: 1 }
      }
      transition={
        isEnteringReduced || isExitingReduced
          ? { duration: 0.16, ease: 'easeOut' }
          : isEntering
            ? { duration: 0.92, times: [0, 0.7, 1], ease: 'easeOut' }
            : { duration: 0.2 }
      }
    >
      <AnimatedBackground
        phoneState={auth.phoneState}
        reducedMotion={reducedMotion}
        pageVisible={pageVisible}
        transitionMode={transitionMode}
      />

      <main
        aria-label="MiCAS IP Phone Login"
        className="relative z-10 w-full flex flex-col items-center justify-center"
      >
        <PhoneChassis
          keys={keys}
          phoneState={auth.phoneState}
          mode={mode}
          hovered={handset.hovered}
          offHook={handset.offHook}
          shakeTick={auth.shakeTick}
          reducedMotion={reducedMotion}
          pageVisible={pageVisible}
          transitionMode={transitionMode}
          onHoverChange={handset.setHovered}
          onToggleOffHook={handleToggleOffHook}
        >
          <PhoneTouchscreen
            keyStatus={keys.status}
            needsBootstrap={needsBootstrap}
            bootstrapTokenRequired={bootstrapTokenRequired}
            minPasswordLength={minPasswordLength}
            mfaRequired={auth.mfaRequired}
            envPasscodeActive={envPasscodeActive}
            enterpriseName={enterpriseName}
            defaultPbxLocation={defaultPbxLocation}
            defaultPbxHomeAreaCode={defaultPbxHomeAreaCode}
            defaultPbxIpAddress={defaultPbxIpAddress}
            defaultPbxSmdrPort={defaultPbxSmdrPort}
            areaCodes={areaCodes}
            sessionNotice={sessionNotice}
            mode={mode}
            onModeChange={(nextMode) => {
              auth.clearMfaRequired();
              setMode(nextMode);
            }}
            phoneState={auth.phoneState}
            error={auth.error}
            errorField={auth.errorField}
            shakeTick={auth.shakeTick}
            submitting={auth.submitting}
            offHook={handset.offHook}
            reducedMotion={reducedMotion}
            pageVisible={pageVisible}
            soundEnabled={soundEnabled}
            colorMode={colorMode}
            transitionMode={transitionMode}
            touchscreenRef={touchscreenRef}
            onToggleSound={toggleSound}
            onToggleColorMode={onToggleColorMode}
            onInputFocusChange={setInputFocused}
            onClearError={auth.clearErrorState}
            onResetMfa={auth.clearMfaRequired}
            onValidationError={auth.triggerValidationError}
            onSubmitLogin={auth.submitLogin}
            onSubmitBootstrap={auth.submitBootstrap}
          />
        </PhoneChassis>

        <motion.p
          initial={isExiting ? { opacity: 0 } : false}
          animate={{ opacity: footerOpacity }}
          transition={footerTransition}
          className="mt-4 app-credit-capsule select-none"
        >
          Developed by{' '}
          <a
            href="https://elmertech.work"
            target="_blank"
            rel="noopener noreferrer"
          >
            elmertech.work
          </a>
        </motion.p>
      </main>

      <LoginTransition
        transitionMode={transitionMode}
        originRect={originRect}
        touchscreenRef={touchscreenRef}
      />
    </motion.div>
  );
}
