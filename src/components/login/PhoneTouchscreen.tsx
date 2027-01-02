import * as React from 'react';
import { motion } from 'motion/react';
import {
  Check,
  CircleAlert,
  CircleQuestionMark,
  Eye,
  EyeOff,
  LoaderCircle,
  Lock,
  Moon,
  PhoneCall,
  RefreshCw,
  ShieldCheck,
  Sun,
  User,
} from 'lucide-react';
import { AudioWaveform } from './AudioWaveform.tsx';
import { ConnectionIndicator, OfflinePhoneBadge } from './ConnectionIndicator.tsx';
import { PhoneDigitalClock } from './PhoneDigitalClock.tsx';
import { REMEMBERED_USERNAME_KEY } from './hooks.ts';
import type { AreaCodeOption, AuthTransitionMode, PhoneAuthState } from './types.ts';
const FALLBACK_PH_AREA_CODES: AreaCodeOption[] = [
  {
    area_code: '02',
    area_name: 'Metro Manila / NCR, Rizal, Bacoor, San Pedro',
    subscriber_length: 8,
  },
  {
    area_code: '032',
    area_name: 'Cebu (Cebu City, Mandaue, Lapu-Lapu)',
    subscriber_length: 7,
  },
  {
    area_code: '033',
    area_name: 'Iloilo & Guimaras',
    subscriber_length: 7,
  },
  {
    area_code: '034',
    area_name: 'Negros Occidental (Bacolod)',
    subscriber_length: 7,
  },
  {
    area_code: '035',
    area_name: 'Negros Oriental (Dumaguete) & Siquijor',
    subscriber_length: 7,
  },
  {
    area_code: '036',
    area_name: 'Aklan, Antique & Capiz',
    subscriber_length: 7,
  },
  {
    area_code: '038',
    area_name: 'Bohol (Tagbilaran)',
    subscriber_length: 7,
  },
  {
    area_code: '042',
    area_name: 'Aurora, Marinduque, Quezon & Romblon',
    subscriber_length: 7,
  },
  {
    area_code: '043',
    area_name: 'Batangas, Occidental Mindoro & Oriental Mindoro',
    subscriber_length: 7,
  },
  {
    area_code: '044',
    area_name: 'Bulacan & Nueva Ecija',
    subscriber_length: 7,
  },
  {
    area_code: '045',
    area_name: 'Pampanga (Angeles, Clark, San Fernando) & Tarlac',
    subscriber_length: 7,
  },
  {
    area_code: '046',
    area_name: 'Cavite (excl. Bacoor)',
    subscriber_length: 7,
  },
  {
    area_code: '047',
    area_name: 'Bataan & Zambales (Subic, Olongapo)',
    subscriber_length: 7,
  },
  {
    area_code: '048',
    area_name: 'Palawan (Puerto Princesa)',
    subscriber_length: 7,
  },
  {
    area_code: '049',
    area_name: 'Laguna (excl. San Pedro)',
    subscriber_length: 7,
  },
  {
    area_code: '052',
    area_name: 'Albay (Legazpi) & Catanduanes',
    subscriber_length: 7,
  },
  {
    area_code: '053',
    area_name: 'Leyte (Tacloban), Southern Leyte & Biliran',
    subscriber_length: 7,
  },
  {
    area_code: '054',
    area_name: 'Camarines Norte & Camarines Sur (Naga)',
    subscriber_length: 7,
  },
  {
    area_code: '055',
    area_name: 'Samar, Northern Samar & Eastern Samar',
    subscriber_length: 7,
  },
  {
    area_code: '056',
    area_name: 'Masbate & Sorsogon',
    subscriber_length: 7,
  },
  {
    area_code: '062',
    area_name: 'Zamboanga del Sur, Zamboanga Sibugay, Basilan & Zamboanga City',
    subscriber_length: 7,
  },
  {
    area_code: '063',
    area_name: 'Lanao del Norte (Iligan) & Lanao del Sur',
    subscriber_length: 7,
  },
  {
    area_code: '064',
    area_name: 'Cotabato, Maguindanao & Sultan Kudarat',
    subscriber_length: 7,
  },
  {
    area_code: '065',
    area_name: 'Zamboanga del Norte (Dipolog)',
    subscriber_length: 7,
  },
  {
    area_code: '068',
    area_name: 'Sulu & Tawi-Tawi',
    subscriber_length: 7,
  },
  {
    area_code: '072',
    area_name: 'La Union (San Fernando)',
    subscriber_length: 7,
  },
  {
    area_code: '074',
    area_name: 'Benguet (Baguio), Abra, Apayao, Ifugao, Kalinga & Mt. Province',
    subscriber_length: 7,
  },
  {
    area_code: '075',
    area_name: 'Pangasinan (Dagupan)',
    subscriber_length: 7,
  },
  {
    area_code: '077',
    area_name: 'Ilocos Norte (Laoag) & Ilocos Sur (Vigan)',
    subscriber_length: 7,
  },
  {
    area_code: '078',
    area_name: 'Cagayan, Isabela, Batanes, Nueva Vizcaya & Quirino',
    subscriber_length: 7,
  },
  {
    area_code: '082',
    area_name: 'Davao del Sur (Davao City) & Davao Occidental',
    subscriber_length: 7,
  },
  {
    area_code: '083',
    area_name: 'South Cotabato (General Santos) & Sarangani',
    subscriber_length: 7,
  },
  {
    area_code: '084',
    area_name: 'Davao del Norte (Tagum) & Davao de Oro',
    subscriber_length: 7,
  },
  {
    area_code: '085',
    area_name: 'Agusan del Norte (Butuan) & Agusan del Sur',
    subscriber_length: 7,
  },
  {
    area_code: '086',
    area_name: 'Surigao del Norte, Surigao del Sur & Dinagat Islands',
    subscriber_length: 7,
  },
  {
    area_code: '087',
    area_name: 'Davao Oriental (Mati)',
    subscriber_length: 7,
  },
  {
    area_code: '088',
    area_name: 'Misamis Oriental (Cagayan de Oro), Misamis Occ., Bukidnon & Camiguin',
    subscriber_length: 7,
  },
];
const LOCATION_AREA_HINTS: Array<[RegExp, string]> = [
  [
    /\b(manila|makati|bgc|taguig|ortigas|pasig|quezon city|qc|mandaluyong|pasay|alabang|muntinlupa|paranaque|marikina|caloocan|rizal|bacoor|san pedro|ncr)\b/i,
    '02',
  ],
  [/\b(cebu|mandaue|lapu-lapu|lapulapu)\b/i, '032'],
  [/\b(iloilo|guimaras)\b/i, '033'],
  [/\b(bacolod|negros occidental)\b/i, '034'],
  [/\b(dumaguete|negros oriental|siquijor)\b/i, '035'],
  [/\b(aklan|kalibo|boracay|antique|capiz|roxas)\b/i, '036'],
  [/\b(bohol|tagbilaran)\b/i, '038'],
  [/\b(lucena|quezon|marinduque|romblon|aurora)\b/i, '042'],
  [/\b(batangas|lipa|mindoro)\b/i, '043'],
  [/\b(bulacan|malolos|nueva ecija|cabanatuan)\b/i, '044'],
  [/\b(pampanga|clark|angeles|tarlac)\b/i, '045'],
  [/\b(cavite|tagaytay|dasmari|imus)\b/i, '046'],
  [/\b(subic|olongapo|zambales|bataan|balanga)\b/i, '047'],
  [/\b(palawan|puerto princesa)\b/i, '048'],
  [/\b(laguna|santa rosa|sta\.?\s*rosa|calamba|bi[nñ]an)\b/i, '049'],
  [/\b(legazpi|albay|catanduanes)\b/i, '052'],
  [/\b(tacloban|leyte|ormoc|biliran)\b/i, '053'],
  [/\b(naga|camarines)\b/i, '054'],
  [/\b(samar|catbalogan|calbayog|borongan)\b/i, '055'],
  [/\b(sorsogon|masbate)\b/i, '056'],
  [/\b(zamboanga|basilan)\b/i, '062'],
  [/\b(iligan|lanao|marawi)\b/i, '063'],
  [/\b(cotabato|maguindanao|sultan kudarat)\b/i, '064'],
  [/\b(dipolog|dapitan)\b/i, '065'],
  [/\b(sulu|jolo|tawi)\b/i, '068'],
  [/\b(la union)\b/i, '072'],
  [/\b(baguio|benguet|abra|apayao|ifugao|kalinga)\b/i, '074'],
  [/\b(pangasinan|dagupan|urdaneta)\b/i, '075'],
  [/\b(laoag|vigan|ilocos)\b/i, '077'],
  [/\b(tuguegarao|cagayan valley|isabela|santiago|batanes|nueva vizcaya|quirino)\b/i, '078'],
  [/\b(davao city|davao del sur)\b/i, '082'],
  [/\b(general santos|gensan|koronadal|south cotabato|sarangani)\b/i, '083'],
  [/\b(tagum|davao del norte|davao de oro)\b/i, '084'],
  [/\b(butuan|agusan)\b/i, '085'],
  [/\b(surigao|dinagat)\b/i, '086'],
  [/\b(mati|davao oriental)\b/i, '087'],
  [/\b(cagayan de oro|cdo|misamis|bukidnon|camiguin)\b/i, '088'],
];
function inferAreaCodeFromLocation(location: string): string | null {
  for (const [pattern, code] of LOCATION_AREA_HINTS) {
    if (pattern.test(location)) return code;
  }
  return null;
}
interface PhoneTouchscreenProps {
  needsBootstrap: boolean;
  bootstrapTokenRequired?: boolean;
  minPasswordLength?: number;
  mfaRequired?: boolean;
  envPasscodeActive: boolean;
  enterpriseName: string;
  defaultPbxLocation?: string;
  defaultPbxHomeAreaCode?: string;
  defaultPbxIpAddress?: string;
  defaultPbxSmdrPort?: number;
  areaCodes?: AreaCodeOption[];
  sessionNotice?: string;
  keyStatus?: string;
  mode: 'bootstrap' | 'login';
  onModeChange: (mode: 'bootstrap' | 'login') => void;
  phoneState: PhoneAuthState;
  error: string;
  errorField: string;
  shakeTick: number;
  submitting: boolean;
  offHook: boolean;
  reducedMotion: boolean;
  pageVisible: boolean;
  soundEnabled: boolean;
  colorMode: 'light' | 'dark';
  transitionMode?: AuthTransitionMode;
  touchscreenRef?: React.RefObject<HTMLDivElement | null>;
  onToggleSound: () => void;
  onToggleColorMode: () => void;
  onInputFocusChange: (focused: boolean) => void;
  onClearError: () => void;
  onResetMfa?: () => void;
  onValidationError: (msg: string, field: string) => void;
  onSubmitLogin: (
    username: string,
    password: string,
    mfa?: { mfaCode?: string; recoveryCode?: string },
  ) => Promise<void>;
  onSubmitBootstrap: (payload: {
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
  }) => Promise<void>;
}
function readRememberedUsername(): {
  username: string;
  remembered: boolean;
} {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {
        username: '',
        remembered: false,
      };
    }
    const saved = window.localStorage.getItem(REMEMBERED_USERNAME_KEY);
    if (saved && saved.trim()) {
      return {
        username: saved.trim(),
        remembered: true,
      };
    }
  } catch {
    // Ignore storage unavailability
  }
  return {
    username: '',
    remembered: false,
  };
}
export function PhoneTouchscreen({
  needsBootstrap,
  bootstrapTokenRequired = false,
  minPasswordLength = 8,
  mfaRequired = false,
  envPasscodeActive,
  enterpriseName,
  defaultPbxLocation,
  defaultPbxHomeAreaCode,
  defaultPbxIpAddress,
  defaultPbxSmdrPort,
  areaCodes,
  sessionNotice,
  keyStatus,
  mode,
  onModeChange,
  phoneState,
  error,
  errorField,
  shakeTick,
  submitting,
  offHook,
  reducedMotion,
  pageVisible,
  soundEnabled,
  colorMode,
  transitionMode = 'none',
  touchscreenRef,
  onToggleSound,
  onToggleColorMode,
  onInputFocusChange,
  onClearError,
  onResetMfa,
  onValidationError,
  onSubmitLogin,
  onSubmitBootstrap,
}: PhoneTouchscreenProps) {
  const initialSaved = readRememberedUsername();
  const availableAreaCodes = areaCodes && areaCodes.length > 0 ? areaCodes : FALLBACK_PH_AREA_CODES;
  const [username, setUsername] = React.useState(
    mode === 'bootstrap' ? 'admin' : initialSaved.username || '',
  );
  const [rememberUsername, setRememberUsername] = React.useState(initialSaved.remembered);
  const [showForgotHelp, setShowForgotHelp] = React.useState(false);
  const [fullName, setFullName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [entName, setEntName] = React.useState(needsBootstrap ? '' : enterpriseName || '');
  const [pbxLocation, setPbxLocation] = React.useState(needsBootstrap ? '' : defaultPbxLocation || '');
  const [pbxHomeAreaCode, setPbxHomeAreaCode] = React.useState(defaultPbxHomeAreaCode || '02');
  const [areaCodeTouched, setAreaCodeTouched] = React.useState(false);
  const [pbxIpAddress, setPbxIpAddress] = React.useState(defaultPbxIpAddress || '192.168.10.10');
  const [pbxSmdrPort, setPbxSmdrPort] = React.useState(String(defaultPbxSmdrPort || 1752));
  const [bootstrapToken, setBootstrapToken] = React.useState('');
  const [mfaCode, setMfaCode] = React.useState('');
  const [recoveryCode, setRecoveryCode] = React.useState('');
  const [useRecoveryCode, setUseRecoveryCode] = React.useState(false);
  const [password, setPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = React.useState(false);
  const [activityTick, setActivityTick] = React.useState(0);
  const [capsLock, setCapsLock] = React.useState(false);
  const usernameInputRef = React.useRef<HTMLInputElement>(null);
  const formRef = React.useRef<HTMLFormElement>(null);
  const passwordRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    mode === 'login' &&
      window.matchMedia?.('(pointer: fine)').matches &&
      (initialSaved.remembered ? passwordRef : usernameInputRef).current?.focus({
        preventScroll: true,
      });
  }, []);
  React.useEffect(() => {
    mode === 'bootstrap' && !username.trim() && setUsername('admin');
    setShowForgotHelp(false);
  }, [mode]);
  React.useEffect(() => {
    offHook && usernameInputRef.current?.focus();
  }, [offHook]);
  React.useEffect(() => {
    if (!error || submitting) return;
    const invalid = formRef.current?.elements.namedItem(errorField);
    if (invalid instanceof HTMLElement) invalid.focus();
    else document.getElementById('micas-login-error')?.focus();
  }, [error, errorField, submitting, shakeTick]);

  function fieldProps(name: string) {
    const invalid = Boolean(error && name === errorField);
    return { name, 'aria-invalid': invalid, 'aria-describedby': invalid ? 'micas-login-error' : undefined };
  }

  function bumpActivity() {
    setActivityTick((e) => e + 1);
  }
  function persistRememberedUsername(user: string, remember: boolean) {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      remember && user.trim()
        ? window.localStorage.setItem(REMEMBERED_USERNAME_KEY, user.trim())
        : window.localStorage.removeItem(REMEMBERED_USERNAME_KEY);
    } catch {
      // Ignore blocked or full localStorage (e.g., private browsing).
    }
  }
  async function executeSubmit() {
    if (!submitting) {
      onClearError();
      const invalid = formRef.current?.querySelector<HTMLInputElement | HTMLSelectElement>('input:invalid, select:invalid');
      if (invalid) {
        onValidationError(invalid.validationMessage, invalid.name);
        return;
      }
      if (mode === 'bootstrap') {
        if (password !== confirmPassword) {
          onValidationError('Passwords do not match.', 'confirmPassword');
          return;
        }
        if (password.length < minPasswordLength) {
          onValidationError(`Password must be at least ${minPasswordLength} characters.`, 'password');
          return;
        }
        if (bootstrapTokenRequired && !bootstrapToken.trim()) {
          onValidationError('Enter the one-time setup authorization token from the server.', 'bootstrapToken');
          return;
        }
        const parsedPort = Number(pbxSmdrPort.trim());
        if (!pbxSmdrPort.trim() || !Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
          onValidationError('SMDR port must be an integer between 1 and 65535.', 'pbxSmdrPort');
          return;
        }
        await onSubmitBootstrap({
          username,
          fullName,
          email,
          password,
          enterpriseName: entName,
          pbxLocation,
          pbxHomeAreaCode,
          pbxIpAddress,
          pbxSmdrPort: parsedPort,
          ...(bootstrapToken.trim() ? { bootstrapToken: bootstrapToken.trim() } : {}),
        });
      } else {
        persistRememberedUsername(username, rememberUsername);
        if (mfaRequired) {
          if (useRecoveryCode) {
            if (!recoveryCode.trim()) {
              onValidationError('Enter a recovery code.', 'mfaCode');
              return;
            }
            await onSubmitLogin(username, password, { recoveryCode: recoveryCode.trim() });
          } else {
            if (!mfaCode.trim()) {
              onValidationError('Enter your 6-digit verification code.', 'mfaCode');
              return;
            }
            await onSubmitLogin(username, password, { mfaCode: mfaCode.trim() });
          }
        } else {
          await onSubmitLogin(username, password);
        }
      }
    }
  }
  function clearFields() {
    setUsername('');
    setPassword('');
    setConfirmPassword('');
    setBootstrapToken('');
    setMfaCode('');
    setRecoveryCode('');
    setUseRecoveryCode(false);
    onResetMfa?.();
    onClearError();
    usernameInputRef.current?.focus();
  }
  const softKeys = [
    ...(mode === 'login'
      ? [
          {
            label: 'Sign in',
            run: () => formRef.current?.requestSubmit(),
            disabled: submitting,
          },
        ]
      : []),
    {
      label: showPassword ? 'Hide' : 'Show',
      run: () => setShowPassword((e) => !e),
      disabled: false,
    },
    ...(mode === 'login'
      ? [
          {
            label: 'Clear',
            run: clearFields,
            disabled: submitting,
          },
          {
            label: 'Help',
            run: () => setShowForgotHelp((e) => !e),
            disabled: false,
          },
        ]
      : []),
    {
      label: 'Sound',
      run: onToggleSound,
      disabled: false,
    },
  ];
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await executeSubmit();
  }
  const isAuthError = phoneState === 'AUTHENTICATION_FAILED';
  const isConnError = phoneState === 'CONNECTION_FAILED';
  const isConnected = phoneState === 'AUTHENTICATED';
  const isEntering = transitionMode === 'entering';
  const isExiting = transitionMode === 'exiting';
  return (
    <motion.div
      className="relative flex-1 min-w-0 flex flex-col"
      initial={
        isExiting && !reducedMotion
          ? {
              opacity: 0,
            }
          : false
      }
      animate={
        isEntering
          ? {
              opacity: 0,
            }
          : {
              opacity: 1,
            }
      }
      transition={
        isEntering
          ? {
              duration: 0.24,
              delay: 0.26,
              ease: 'easeOut',
            }
          : isExiting
            ? {
                duration: 0.28,
                delay: 0.5,
                ease: 'easeOut',
              }
            : {
                duration: 0.16,
              }
      }
    >
      <div className="flex-1 flex flex-col rounded-[10px] bg-[#030405] px-3 pb-4 pt-1 shadow-[inset_0_2px_8px_rgba(0,0,0,0.85),0_1px_0_rgba(255,255,255,0.10)]">
        <div
          aria-hidden="true"
          className="flex justify-end items-center h-6 pr-1 text-[11px] font-semibold tracking-wide text-slate-300 select-none"
        >
          {'MiCAS'}
        </div>
        <motion.div
          ref={touchscreenRef}
          className={`relative flex-1 rounded-[3px] bg-white/95 dark:bg-[#0a1733]/95 text-slate-900 dark:text-slate-100 flex flex-col overflow-hidden ${mode === 'bootstrap' ? 'max-h-[78vh] overflow-y-auto' : 'md:min-h-[396px]'}`}
          style={{
            boxShadow: isConnected
              ? '0 0 0 1.5px rgba(20, 184, 166, 0.55), 0 0 34px rgba(20, 184, 166, 0.32), inset 0 0 22px rgba(20, 184, 166, 0.10)'
              : 'inset 0 1px 0 rgba(255,255,255,0.85), inset 0 -10px 24px rgba(24,10,20,0.04), 0 0 28px rgba(136, 19, 55, 0.10)',
            transition: 'box-shadow 220ms cubic-bezier(0.16, 1, 0.3, 1)',
          }}
          initial={
            !reducedMotion && {
              opacity: isExiting ? 0 : 0.2,
            }
          }
          animate={
            isAuthError && shakeTick > 0 && !reducedMotion
              ? {
                  opacity: 1,
                  x: [0, -7, 7, -5, 5, -2, 0],
                }
              : {
                  opacity: 1,
                  x: 0,
                }
          }
          transition={
            isAuthError && shakeTick > 0
              ? {
                  duration: 0.38,
                  ease: 'easeInOut',
                }
              : isExiting
                ? {
                    duration: 0.26,
                    delay: 0.54,
                    ease: 'easeOut',
                  }
                : {
                    duration: 0.55,
                    ease: 'easeOut',
                  }
          }
        >
          <motion.div
            aria-hidden="true"
            className="pointer-events-none absolute -top-12 -left-12 w-64 h-44 rotate-[-16deg] bg-gradient-to-b from-white/55 via-white/10 to-transparent dark:from-white/[0.06] dark:via-white/[0.01]"
            animate={{
              opacity: +!isEntering,
            }}
            transition={{
              duration: 0.22,
              delay: isEntering ? 0.18 : 0,
            }}
          />
          <motion.div
            className="relative z-10 flex flex-col flex-1"
            initial={
              isExiting && !reducedMotion
                ? {
                    opacity: 0,
                  }
                : false
            }
            animate={{
              opacity: +!isEntering,
            }}
            transition={
              isEntering
                ? {
                    duration: 0.22,
                    delay: 0.28,
                    ease: 'easeOut',
                  }
                : isExiting
                  ? {
                      duration: 0.28,
                      delay: 0.62,
                      ease: 'easeOut',
                    }
                  : {
                      duration: 0.15,
                    }
            }
          >
            <ConnectionIndicator
              phoneState={phoneState}
              soundEnabled={soundEnabled}
              onToggleSound={onToggleSound}
              message={keyStatus}
            >
              <button
                type="button"
                onClick={onToggleColorMode}
                aria-pressed={colorMode === 'dark'}
                aria-label={colorMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                title={colorMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                className="p-1 rounded-md text-white/80 hover:text-white hover:bg-white/15 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-white/70"
              >
                {colorMode === 'dark' ? (
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>
            </ConnectionIndicator>
            <div
              className={
                mode === 'login' ? 'flex-1 grid md:grid-cols-[minmax(0,4fr)_minmax(0,5fr)]' : 'flex-1'
              }
            >
              <div
                className={`flex flex-col gap-4 px-5 pt-4 md:py-5 ${mode === 'login' ? 'md:justify-between md:border-r md:border-[var(--glass-line)]' : ''}`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-11 h-11 rounded-full shrink-0 grid place-items-center border border-[var(--accent-soft-border)] bg-[var(--accent-soft)]">
                    <img
                      src={'/micas.png'}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="w-7 h-7 rounded-md object-contain"
                    />
                  </div>
                  <div className="min-w-0">
                    <h1 className="text-[22px] font-bold tracking-tight font-display leading-none">
                      {'MiCAS'}
                    </h1>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-snug">
                      {'Mitel MiVoice Business Call Accounting'}
                    </p>
                  </div>
                </div>
                <div className="hidden md:flex justify-center">
                  <AudioWaveform
                    phoneState={phoneState}
                    activityTick={activityTick}
                    reducedMotion={reducedMotion}
                    pageVisible={pageVisible}
                  />
                </div>
                <PhoneDigitalClock reducedMotion={reducedMotion} />
              </div>
              <div className="px-5 py-4 md:py-5 flex flex-col justify-center min-w-0">
                {mode === 'bootstrap' ? (
                  <div className="mb-4 p-3 rounded-xl glass-notice">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1">
                      <ShieldCheck
                        className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0"
                        aria-hidden="true"
                      />
                      <span>{'First-Time Administrator & MiVB Setup'}</span>
                    </div>
                    <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                      {
                        'Configure your company profile, primary MiVoice Business IP & location, and Super Administrator credentials to commission this server.'
                      }
                    </p>
                  </div>
                ) : (
                  <div className="mb-4">
                    <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 font-display">
                      {'Sign in'}
                      {enterpriseName ? ` to ${enterpriseName}` : ''}
                    </h2>
                    {envPasscodeActive && (
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                        {'Server configured with ADMIN_PASSCODE environment credentials.'}
                      </p>
                    )}
                  </div>
                )}
                {sessionNotice && !error && (
                  <div
                    role="status"
                    className="mb-3.5 text-xs text-amber-800 dark:text-amber-200 bg-amber-500/15 border border-amber-400/40 rounded-xl px-3 py-2"
                  >
                    {sessionNotice}
                  </div>
                )}
                <form
                  key={mode}
                  ref={formRef}
                  onSubmit={handleSubmit}
                  className="space-y-3.5"
                  noValidate
                >
                  {mode === 'bootstrap' && (
                    <fieldset disabled={submitting} onChange={onClearError} className="space-y-3.5 min-w-0">
                      <div className="glass-subsurface border rounded-xl p-3 space-y-2.5">
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          {'Company & MiVoice Business Endpoint'}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label htmlFor="micas-boot-company" className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                              {'Company Name'}
                            </label>
                            <input
                              id="micas-boot-company" {...fieldProps('enterpriseName')}
                              type="text"
                              required={true}
                              value={entName}
                              onFocus={() => onInputFocusChange(true)}
                              onBlur={() => onInputFocusChange(false)}
                              onChange={(e) => {
                                bumpActivity();
                                setEntName(e.target.value);
                              }}
                              placeholder="e.g. Acme Holdings Corp."
                              className="glass-input w-full px-3 py-2 text-xs rounded-xl"
                            />
                          </div>
                          <div>
                            <label htmlFor="micas-boot-location" className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                              {'MiVoice Business Location'}
                            </label>
                            <input
                              id="micas-boot-location" {...fieldProps('pbxLocation')}
                              type="text"
                              required={true}
                              value={pbxLocation}
                              onFocus={() => onInputFocusChange(true)}
                              onBlur={() => onInputFocusChange(false)}
                              onChange={(e) => {
                                bumpActivity();
                                const t = e.target.value;
                                if ((setPbxLocation(t), !areaCodeTouched)) {
                                  const e = inferAreaCodeFromLocation(t);
                                  e && setPbxHomeAreaCode(e);
                                }
                              }}
                              placeholder="e.g. Manila HQ or Cebu Branch"
                              className="glass-input w-full px-3 py-2 text-xs rounded-xl"
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor="micas-boot-area" className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                            {'Location PH Area Code (Local vs. NDD Classification)'}
                          </label>
                          <select
                            id="micas-boot-area" {...fieldProps('pbxHomeAreaCode')}
                            value={pbxHomeAreaCode}
                            onFocus={() => onInputFocusChange(true)}
                            onBlur={() => onInputFocusChange(false)}
                            onChange={(e) => {
                              setAreaCodeTouched(true);
                              setPbxHomeAreaCode(e.target.value);
                            }}
                            className="glass-input w-full px-3 py-2 text-xs rounded-xl"
                          >
                            {availableAreaCodes.map((e) => (
                              <option key={e.area_code} value={e.area_code}>
                                {e.area_code}
                                {' — '}
                                {e.area_name}
                                {' ('}
                                {e.subscriber_length}
                                {'-digit local)'}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="grid grid-cols-3 gap-2.5">
                          <div className="col-span-2">
                            <label htmlFor="micas-boot-ip" className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                              {'MiVoice Business IP Address'}
                            </label>
                            <input
                              id="micas-boot-ip" {...fieldProps('pbxIpAddress')}
                              type="text"
                              required={true}
                              value={pbxIpAddress}
                              onFocus={() => onInputFocusChange(true)}
                              onBlur={() => onInputFocusChange(false)}
                              onChange={(e) => {
                                bumpActivity();
                                setPbxIpAddress(e.target.value);
                              }}
                              placeholder="e.g. 192.168.10.10"
                              className="glass-input w-full px-3 py-2 text-xs font-mono rounded-xl"
                            />
                          </div>
                          <div>
                            <label htmlFor="micas-boot-port" className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                              {'SMDR Port'}
                            </label>
                            <input
                              id="micas-boot-port" {...fieldProps('pbxSmdrPort')}
                              type="number"
                              required={true}
                              min={1}
                              max={65535}
                              value={pbxSmdrPort}
                              onFocus={() => onInputFocusChange(true)}
                              onBlur={() => onInputFocusChange(false)}
                              onChange={(e) => {
                                bumpActivity();
                                setPbxSmdrPort(e.target.value);
                              }}
                              className="glass-input w-full px-3 py-2 text-xs font-mono tabular-nums rounded-xl"
                            />
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400">
                          {'MiVoice Business controllers typically stream SMDR on TCP port 1752.'}
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label htmlFor="micas-boot-fullname" className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                            {'Full Name'}
                          </label>
                          <input
                            id="micas-boot-fullname" {...fieldProps('fullName')}
                            type="text"
                            required={true}
                            value={fullName}
                            onFocus={() => onInputFocusChange(true)}
                            onBlur={() => onInputFocusChange(false)}
                            onChange={(e) => {
                              bumpActivity();
                              setFullName(e.target.value);
                            }}
                            placeholder="e.g. Juan Dela Cruz"
                            className="glass-input w-full px-3 py-2 text-xs rounded-xl"
                          />
                        </div>
                        <div>
                          <label htmlFor="micas-boot-email" className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                            {'Email'}
                          </label>
                          <input
                            id="micas-boot-email" {...fieldProps('email')}
                            type="email"
                            required={true}
                            value={email}
                            onFocus={() => onInputFocusChange(true)}
                            onBlur={() => onInputFocusChange(false)}
                            onChange={(e) => {
                              bumpActivity();
                              setEmail(e.target.value);
                            }}
                            placeholder="e.g. admin@company.com"
                            className="glass-input w-full px-3 py-2 text-xs rounded-xl"
                          />
                        </div>
                      </div>
                      {bootstrapTokenRequired && (
                        <div>
                          <label htmlFor="micas-boot-token" className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                            {'Setup Authorization Token'}
                          </label>
                          <input
                            id="micas-boot-token" {...fieldProps('bootstrapToken')}
                            type="password"
                            required={true}
                            autoComplete="off"
                            value={bootstrapToken}
                            onFocus={() => onInputFocusChange(true)}
                            onBlur={() => onInputFocusChange(false)}
                            onChange={(e) => {
                              bumpActivity();
                              setBootstrapToken(e.target.value);
                            }}
                            placeholder="One-time setup token from SMDR_BOOTSTRAP_TOKEN"
                            className="glass-input w-full px-3 py-2 text-xs font-mono rounded-xl"
                          />
                        </div>
                      )}
                    </fieldset>
                  )}
                  <div>
                    <label
                      htmlFor="micas-login-username"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {'Username'}
                    </label>
                    <div className="relative">
                      <User
                        className="pointer-events-none absolute z-10 left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-slate-500"
                        aria-hidden="true"
                      />
                      <input
                        id="micas-login-username" {...fieldProps('username')}
                        ref={usernameInputRef}
                        type="text"
                        required={true}
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={username}
                        readOnly={submitting}
                        onFocus={() => onInputFocusChange(true)}
                        onBlur={() => onInputFocusChange(false)}
                        onChange={(e) => {
                          bumpActivity();
                          onClearError();
                          setUsername(e.target.value);
                        }}
                        placeholder="Enter username"
                        className="glass-input w-full pl-9 pr-3.5 py-2.5 text-sm rounded-xl placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60"
                      />
                    </div>
                  </div>
                  <div className={mode === 'bootstrap' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : ''}>
                    <div>
                      <label
                        htmlFor="micas-login-password"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        {'Password'}
                      </label>
                      <div className="relative">
                        <Lock
                          className="pointer-events-none absolute z-10 left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-slate-500"
                          aria-hidden="true"
                        />
                        <input
                          id="micas-login-password" {...fieldProps('password')}
                          ref={passwordRef}
                          onKeyDown={(e) => setCapsLock(e.getModifierState('CapsLock'))}
                          onKeyUp={(e) => setCapsLock(e.getModifierState('CapsLock'))}
                          type={showPassword ? 'text' : 'password'}
                          required={true}
                          autoComplete={mode === 'bootstrap' ? 'new-password' : 'current-password'}
                          value={password}
                          readOnly={submitting}
                          onFocus={() => onInputFocusChange(true)}
                          onBlur={() => {
                            onInputFocusChange(false);
                            setCapsLock(false);
                          }}
                          onChange={(e) => {
                            bumpActivity();
                            onClearError();
                            setPassword(e.target.value);
                          }}
                          placeholder={mode === 'bootstrap' ? `Minimum ${minPasswordLength} characters` : 'Enter password'}
                          className="glass-input w-full pl-9 pr-10 py-2.5 text-sm rounded-xl placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((e) => !e)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute z-10 right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-[var(--dashboard-accent)] transition-colors cursor-pointer"
                        >
                          {showPassword ? (
                            <EyeOff className="w-4 h-4" aria-hidden="true" />
                          ) : (
                            <Eye className="w-4 h-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      {capsLock && (
                        <p
                          role="status"
                          className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300"
                        >
                          {'Caps Lock is on'}
                        </p>
                      )}
                    </div>
                    {mode === 'bootstrap' && (
                      <div>
                        <label
                          htmlFor="micas-login-confirm-password"
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                        >
                          {'Confirm Password'}
                        </label>
                        <div className="relative">
                          <Lock
                            className="pointer-events-none absolute z-10 left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-slate-500"
                            aria-hidden="true"
                          />
                          <input
                            id="micas-login-confirm-password" {...fieldProps('confirmPassword')}
                            type={showConfirmPassword ? 'text' : 'password'}
                            required={true}
                            autoComplete="new-password"
                            value={confirmPassword}
                            readOnly={submitting}
                            onFocus={() => onInputFocusChange(true)}
                            onBlur={() => onInputFocusChange(false)}
                            onChange={(e) => {
                              bumpActivity();
                              onClearError();
                              setConfirmPassword(e.target.value);
                            }}
                            placeholder="Repeat password"
                            className="glass-input w-full pl-9 pr-10 py-2.5 text-sm rounded-xl placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60"
                          />
                          <button
                            type="button"
                            onClick={() => setShowConfirmPassword((e) => !e)}
                            aria-label={
                              showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                            }
                            className="absolute z-10 right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-[var(--dashboard-accent)] transition-colors cursor-pointer"
                          >
                            {showConfirmPassword ? (
                              <EyeOff className="w-4 h-4" aria-hidden="true" />
                            ) : (
                              <Eye className="w-4 h-4" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {mode === 'login' && mfaRequired && (
                    <div className="glass-subsurface border rounded-xl p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="micas-login-mfa"
                          className="text-xs font-semibold text-slate-800 dark:text-slate-200"
                        >
                          {useRecoveryCode ? 'Recovery Code' : '6-Digit Verification Code'}
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setUseRecoveryCode((v) => !v);
                            onClearError();
                          }}
                          className="text-[11px] font-medium text-[var(--dashboard-accent)] hover:underline cursor-pointer"
                        >
                          {useRecoveryCode ? 'Use authenticator app' : 'Use recovery code'}
                        </button>
                      </div>
                      <input
                        id="micas-login-mfa" {...fieldProps('mfaCode')}
                        type="text"
                        required={true}
                        inputMode={useRecoveryCode ? 'text' : 'numeric'}
                        autoComplete="one-time-code"
                        value={useRecoveryCode ? recoveryCode : mfaCode}
                        readOnly={submitting}
                        onFocus={() => onInputFocusChange(true)}
                        onBlur={() => onInputFocusChange(false)}
                        onChange={(e) => {
                          bumpActivity();
                          onClearError();
                          if (useRecoveryCode) setRecoveryCode(e.target.value);
                          else setMfaCode(e.target.value);
                        }}
                        placeholder={useRecoveryCode ? 'XXXX-XXXX' : '123456'}
                        className="glass-input w-full px-3 py-2 text-sm font-mono tracking-wider rounded-xl"
                      />
                    </div>
                  )}
                  {mode === 'login' && (
                    <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                      <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-400 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rememberUsername}
                          disabled={submitting}
                          onChange={(e) => {
                            const t = e.target.checked;
                            setRememberUsername(t);
                            persistRememberedUsername(username, t);
                          }}
                          className="w-4 h-4 rounded border-slate-300 accent-[var(--accent-primary)] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                        />
                        <span>{'Remember username'}</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowForgotHelp((e) => !e)}
                        aria-expanded={showForgotHelp}
                        className="text-xs font-medium text-[var(--dashboard-accent)] hover:underline cursor-pointer"
                      >
                        {'Forgot password?'}
                      </button>
                    </div>
                  )}
                  {mode === 'login' && showForgotHelp && (
                    <div
                      role="note"
                      className="flex items-start gap-2 rounded-xl glass-notice px-3 py-2 text-[11px] text-slate-700 dark:text-slate-300"
                    >
                      <CircleQuestionMark
                        className="w-3.5 h-3.5 text-[var(--dashboard-accent)] shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <span>
                        {'Contact your MiCAS Super Administrator to reset your credentials under'}{' '}
                        <strong className="font-semibold text-slate-900 dark:text-slate-100">
                          {'Administration → Users'}
                        </strong>
                        {'.'}
                      </span>
                    </div>
                  )}
                  {error && (
                    <div
                      id="micas-login-error" tabIndex={-1} role="alert"
                      className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-xs border ${isConnError ? 'bg-amber-500/15 border-amber-400/40 text-amber-800 dark:text-amber-200' : 'bg-red-500/15 border-red-400/40 text-red-700 dark:text-red-300'}`}
                    >
                      <div className="flex flex-col gap-0.5 min-w-0">
                        {isConnError ? (
                          <React.Fragment>
                            <OfflinePhoneBadge />
                            <span className="text-[11px] text-amber-900/90 dark:text-amber-100/90">
                              {error}
                              {' Verify the MiCAS service is running and try again.'}
                            </span>
                          </React.Fragment>
                        ) : (
                          <div className="flex items-center gap-2 min-w-0">
                            <CircleAlert
                              className="w-4 h-4 shrink-0 text-red-500 dark:text-red-400"
                              aria-hidden="true"
                            />
                            <span>{error}</span>
                          </div>
                        )}
                      </div>
                      {isConnError && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => formRef.current?.requestSubmit()}
                          className="inline-flex items-center gap-1 shrink-0 font-semibold text-amber-900 dark:text-amber-200 hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <RefreshCw className="w-3 h-3" aria-hidden="true" />
                          <span>{'Retry'}</span>
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={submitting}
                    className={`w-full py-2.5 px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap transition-all duration-200 ${isConnected ? 'bg-emerald-600 text-white border border-emerald-500 shadow-[0_0_24px_rgba(20,184,166,0.38)]' : 'glass-btn-primary disabled:opacity-65 disabled:cursor-not-allowed'}`}
                  >
                    {isConnected ? (
                      <motion.span
                        role="status"
                        aria-live="polite"
                        className="inline-flex items-center gap-2"
                        initial={
                          !reducedMotion && {
                            scale: 0.78,
                            opacity: 0,
                          }
                        }
                        animate={{
                          scale: 1,
                          opacity: 1,
                        }}
                        transition={{
                          duration: reducedMotion ? 0.01 : 0.2,
                          ease: [0.16, 1, 0.3, 1],
                        }}
                      >
                        <Check className="w-4 h-4 stroke-[2.6]" aria-hidden="true" />
                        <span>{'Connected'}</span>
                      </motion.span>
                    ) : phoneState === 'AUTHENTICATING' ? (
                      <React.Fragment>
                        <LoaderCircle className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{'Connecting...'}</span>
                      </React.Fragment>
                    ) : mode === 'bootstrap' ? (
                      <span>{'Claim Super Administrator & Launch'}</span>
                    ) : (
                      <span>{'Sign in'}</span>
                    )}
                  </button>
                  {needsBootstrap && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => onModeChange(mode === 'bootstrap' ? 'login' : 'bootstrap')}
                      className="w-full text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 pt-1 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {mode === 'bootstrap'
                        ? 'Already have an account? Sign in'
                        : 'Back to first-time setup'}
                    </button>
                  )}
                </form>
              </div>
            </div>
            <div className="border-t border-[var(--glass-line)] bg-slate-500/5 px-2 pt-1 pb-2">
              <div aria-hidden="true" className="flex justify-center gap-1.5 pb-1">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
                <span className="w-1.5 h-1.5 rounded-full border border-slate-400" />
                <span className="w-1.5 h-1.5 rounded-full border border-slate-400" />
              </div>
              <div className="flex gap-1.5" role="group" aria-label="Phone softkeys">
                {softKeys.map((e) => (
                  <button
                    key={e.label === 'Hide' ? 'Show' : e.label}
                    type="button"
                    onClick={e.run}
                    disabled={e.disabled}
                    aria-pressed={e.label === 'Sound' ? soundEnabled : void 0}
                    className="flex-1 min-w-0 h-9 rounded-[4px] border border-slate-400/40 bg-slate-100 dark:bg-white/10 text-[11px] font-bold text-[#1B3566] dark:text-slate-100 cursor-pointer active:translate-y-px active:bg-slate-300 dark:active:bg-white/25 hover:bg-slate-200 dark:hover:bg-white/15 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
                  >
                    {e.label}
                  </button>
                ))}
              </div>
            </div>
          </motion.div>
        </motion.div>
      </div>
    </motion.div>
  );
}
