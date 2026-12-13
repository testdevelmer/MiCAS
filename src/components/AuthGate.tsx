import { ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import type { SessionUser } from '../types/smdr.ts';

interface AreaCodeOption {
  area_code: string;
  area_name: string;
  region?: string;
  subscriber_length: number;
}

const FALLBACK_PH_AREA_CODES: AreaCodeOption[] = [
  { area_code: '02', area_name: 'Metro Manila / NCR, Rizal, Bacoor, San Pedro', subscriber_length: 8 },
  { area_code: '032', area_name: 'Cebu (Cebu City, Mandaue, Lapu-Lapu)', subscriber_length: 7 },
  { area_code: '033', area_name: 'Iloilo & Guimaras', subscriber_length: 7 },
  { area_code: '034', area_name: 'Negros Occidental (Bacolod)', subscriber_length: 7 },
  { area_code: '035', area_name: 'Negros Oriental (Dumaguete) & Siquijor', subscriber_length: 7 },
  { area_code: '036', area_name: 'Aklan, Antique & Capiz', subscriber_length: 7 },
  { area_code: '038', area_name: 'Bohol (Tagbilaran)', subscriber_length: 7 },
  { area_code: '042', area_name: 'Aurora, Marinduque, Quezon & Romblon', subscriber_length: 7 },
  { area_code: '043', area_name: 'Batangas, Occidental Mindoro & Oriental Mindoro', subscriber_length: 7 },
  { area_code: '044', area_name: 'Bulacan & Nueva Ecija', subscriber_length: 7 },
  { area_code: '045', area_name: 'Pampanga (Angeles, Clark, San Fernando) & Tarlac', subscriber_length: 7 },
  { area_code: '046', area_name: 'Cavite (excl. Bacoor)', subscriber_length: 7 },
  { area_code: '047', area_name: 'Bataan & Zambales (Subic, Olongapo)', subscriber_length: 7 },
  { area_code: '048', area_name: 'Palawan (Puerto Princesa)', subscriber_length: 7 },
  { area_code: '049', area_name: 'Laguna (excl. San Pedro)', subscriber_length: 7 },
  { area_code: '052', area_name: 'Albay (Legazpi) & Catanduanes', subscriber_length: 7 },
  { area_code: '053', area_name: 'Leyte (Tacloban), Southern Leyte & Biliran', subscriber_length: 7 },
  { area_code: '054', area_name: 'Camarines Norte & Camarines Sur (Naga)', subscriber_length: 7 },
  { area_code: '055', area_name: 'Samar, Northern Samar & Eastern Samar', subscriber_length: 7 },
  { area_code: '056', area_name: 'Masbate & Sorsogon', subscriber_length: 7 },
  { area_code: '062', area_name: 'Zamboanga del Sur, Zamboanga Sibugay, Basilan & Zamboanga City', subscriber_length: 7 },
  { area_code: '063', area_name: 'Lanao del Norte (Iligan) & Lanao del Sur', subscriber_length: 7 },
  { area_code: '064', area_name: 'Cotabato, Maguindanao & Sultan Kudarat', subscriber_length: 7 },
  { area_code: '065', area_name: 'Zamboanga del Norte (Dipolog)', subscriber_length: 7 },
  { area_code: '068', area_name: 'Sulu & Tawi-Tawi', subscriber_length: 7 },
  { area_code: '072', area_name: 'La Union (San Fernando)', subscriber_length: 7 },
  { area_code: '074', area_name: 'Benguet (Baguio), Abra, Apayao, Ifugao, Kalinga & Mt. Province', subscriber_length: 7 },
  { area_code: '075', area_name: 'Pangasinan (Dagupan)', subscriber_length: 7 },
  { area_code: '077', area_name: 'Ilocos Norte (Laoag) & Ilocos Sur (Vigan)', subscriber_length: 7 },
  { area_code: '078', area_name: 'Cagayan, Isabela, Batanes, Nueva Vizcaya & Quirino', subscriber_length: 7 },
  { area_code: '082', area_name: 'Davao del Sur (Davao City) & Davao Occidental', subscriber_length: 7 },
  { area_code: '083', area_name: 'South Cotabato (General Santos) & Sarangani', subscriber_length: 7 },
  { area_code: '084', area_name: 'Davao del Norte (Tagum) & Davao de Oro', subscriber_length: 7 },
  { area_code: '085', area_name: 'Agusan del Norte (Butuan) & Agusan del Sur', subscriber_length: 7 },
  { area_code: '086', area_name: 'Surigao del Norte, Surigao del Sur & Dinagat Islands', subscriber_length: 7 },
  { area_code: '087', area_name: 'Davao Oriental (Mati)', subscriber_length: 7 },
  { area_code: '088', area_name: 'Misamis Oriental (Cagayan de Oro), Misamis Occ., Bukidnon & Camiguin', subscriber_length: 7 },
];

const LOCATION_AREA_HINTS: Array<[RegExp, string]> = [
  [/\b(manila|makati|bgc|taguig|ortigas|pasig|quezon city|qc|mandaluyong|pasay|alabang|muntinlupa|paranaque|marikina|caloocan|rizal|bacoor|san pedro|ncr)\b/i, '02'],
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

interface AuthGateProps {
  needsBootstrap: boolean;
  bootstrapTokenRequired?: boolean;
  envPasscodeActive: boolean;
  enterpriseName: string;
  defaultPbxLocation?: string;
  defaultPbxHomeAreaCode?: string;
  defaultPbxIpAddress?: string;
  defaultPbxSmdrPort?: number;
  areaCodes?: AreaCodeOption[];
  sessionNotice?: string;
  onAuthenticated: (user: SessionUser, enterpriseName?: string) => void;
}

export function AuthGate({
  needsBootstrap,
  bootstrapTokenRequired = false,
  envPasscodeActive,
  enterpriseName,
  defaultPbxLocation,
  defaultPbxHomeAreaCode,
  defaultPbxIpAddress,
  defaultPbxSmdrPort,
  areaCodes,
  sessionNotice,
  onAuthenticated,
}: AuthGateProps) {
  const availableAreaCodes = areaCodes && areaCodes.length > 0 ? areaCodes : FALLBACK_PH_AREA_CODES;
  const [mode, setMode] = useState<'bootstrap' | 'login'>(needsBootstrap ? 'bootstrap' : 'login');
  const [username, setUsername] = useState('admin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [entName, setEntName] = useState(needsBootstrap ? '' : enterpriseName || '');
  const [pbxLocation, setPbxLocation] = useState(needsBootstrap ? '' : defaultPbxLocation || '');
  const [pbxHomeAreaCode, setPbxHomeAreaCode] = useState(defaultPbxHomeAreaCode || '02');
  const [areaCodeTouched, setAreaCodeTouched] = useState(false);
  const [pbxIpAddress, setPbxIpAddress] = useState(defaultPbxIpAddress || '192.168.10.10');
  const [pbxSmdrPort, setPbxSmdrPort] = useState(String(defaultPbxSmdrPort || 1752));
  const [clearSampleCalls, setClearSampleCalls] = useState(false);
  const [setupToken, setSetupToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (mode === 'bootstrap' && bootstrapTokenRequired && !setupToken.trim()) {
      setError('Enter the server setup token.');
      return;
    }

    if (mode === 'bootstrap' && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (mode === 'bootstrap' && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        const res = await apiFetch<{ token: string; user: SessionUser; enterpriseName?: string }>(
          '/api/v1/auth/bootstrap',
          {
            method: 'POST',
            body: JSON.stringify({
              username,
              fullName,
              email,
              password,
              enterpriseName: entName,
              pbxLocation,
              pbxHomeAreaCode,
              pbxIpAddress,
              pbxSmdrPort: Number(pbxSmdrPort) || 1752,
              setupToken: bootstrapTokenRequired ? setupToken : undefined,
              clearSampleCalls,
            }),
          }
        );
        setAuthToken(res.token);
        onAuthenticated(res.user, res.enterpriseName ?? entName);
      } else {
        const res = await apiFetch<{ token: string; user: SessionUser }>('/api/v1/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen glass-canvas flex items-center justify-center p-6">
      <div className={`w-full ${mode === 'bootstrap' ? 'max-w-lg' : 'max-w-md'} glass-panel rounded-2xl p-8 ui-card-enter`}>
        <div className="flex items-center gap-3.5 mb-6">
          <div className="w-11 h-11 rounded-xl shrink-0 grid place-items-center border border-[var(--accent-soft-border)] bg-[var(--accent-soft)] shadow-sm">
            <img
              src="/micas.png"
              alt=""
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-lg object-contain"
            />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              MiCAS
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Mitel MiVoice Business Call Accounting
            </p>
          </div>
        </div>

        {mode === 'bootstrap' ? (
          <div className="mb-5 p-3.5 rounded-xl glass-notice">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100 mb-1">
              <ShieldCheck className="w-4 h-4 text-[var(--dashboard-accent)]" />
              <span>First-Time Administrator & MiVB Setup</span>
            </div>
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              Configure your company profile, primary MiVoice Business IP &amp; location, and Super Administrator credentials to commission this server.
            </p>
          </div>
        ) : (
          <div className="mb-5">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Sign in to {enterpriseName || 'MiCAS'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              {envPasscodeActive
                ? 'Server configured with ADMIN_PASSCODE environment credentials.'
                : 'Enter your operator username and password.'}
            </p>
          </div>
        )}

        {mode === 'login' && sessionNotice && !error && (
          <div className="mb-4 text-xs text-amber-800 dark:text-amber-200 bg-amber-500/15 backdrop-blur-sm border border-amber-400/40 rounded-xl px-3 py-2">
            {sessionNotice}
          </div>
        )}

        <form key={mode} onSubmit={handleSubmit} className="space-y-4 ui-view-enter">
          {mode === 'bootstrap' && (
            <>
              <div className="glass-subsurface border rounded-xl p-3.5 space-y-3">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Company &amp; MiVoice Business Endpoint
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Company Name
                    </label>
                    <input
                      type="text"
                      required
                      value={entName}
                      onChange={(e) => setEntName(e.target.value)}
                      placeholder="e.g. Acme Holdings Corp."
                      className="glass-input w-full px-3 py-2 text-sm rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      MiVoice Business Location
                    </label>
                    <input
                      type="text"
                      required
                      value={pbxLocation}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPbxLocation(val);
                        if (!areaCodeTouched) {
                          const inferred = inferAreaCodeFromLocation(val);
                          if (inferred) setPbxHomeAreaCode(inferred);
                        }
                      }}
                      placeholder="e.g. Manila HQ or Cebu Branch"
                      className="glass-input w-full px-3 py-2 text-sm rounded-xl"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Location PH Area Code (Local vs. NDD Classification)
                  </label>
                  <select
                    value={pbxHomeAreaCode}
                    onChange={(e) => {
                      setAreaCodeTouched(true);
                      setPbxHomeAreaCode(e.target.value);
                    }}
                    className="glass-input w-full px-3 py-2 text-sm rounded-xl"
                  >
                    {availableAreaCodes.map((a) => (
                      <option key={a.area_code} value={a.area_code}>
                        {a.area_code} — {a.area_name} ({a.subscriber_length}-digit local)
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      MiVoice Business IP Address
                    </label>
                    <input
                      type="text"
                      required
                      value={pbxIpAddress}
                      onChange={(e) => setPbxIpAddress(e.target.value)}
                      placeholder="e.g. 192.168.10.10"
                      className="glass-input w-full px-3 py-2 text-sm font-mono rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      SMDR Port
                    </label>
                    <input
                      type="number"
                      required
                      min={1}
                      max={65535}
                      value={pbxSmdrPort}
                      onChange={(e) => setPbxSmdrPort(e.target.value)}
                      className="glass-input w-full px-3 py-2 text-sm font-mono tabular-nums rounded-xl"
                    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  MiVoice Business controllers typically stream SMDR on TCP port 1752.
                </p>
                {!bootstrapTokenRequired && (
                  <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none pt-0.5">
                    <input
                      type="checkbox"
                      checked={clearSampleCalls}
                      onChange={(e) => setClearSampleCalls(e.target.checked)}
                      className="mt-0.5 rounded"
                    />
                    <span>
                      Start clean for production (clear sample calls, demo departments, employees, extensions, and trunks while keeping tariff plans &amp; area codes)
                    </span>
                  </label>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Juan Dela Cruz"
                    className="glass-input w-full px-3 py-2 text-sm rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="e.g. admin@company.com"
                    className="glass-input w-full px-3 py-2 text-sm rounded-xl"
                  />
                </div>
              </div>
            </>
          )}

          {mode === 'bootstrap' && bootstrapTokenRequired && (
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Server setup token
              <input
                autoComplete="off"
                type="password"
                required
                value={setupToken}
                onChange={(event) => setSetupToken(event.target.value)}
                className="glass-input mt-1 block w-full px-3 py-2 text-sm rounded-xl"
              />
            </label>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Username
            </label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="glass-input w-full px-3 py-2 text-sm rounded-xl"
            />
          </div>

          <div className={mode === 'bootstrap' ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : ''}>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Password
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'bootstrap' ? 'Minimum 8 characters' : 'Enter password'}
                className="glass-input w-full px-3 py-2 text-sm rounded-xl"
              />
            </div>

            {mode === 'bootstrap' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Confirm Password
                </label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="glass-input w-full px-3 py-2 text-sm rounded-xl"
                />
              </div>
            )}
          </div>

          {error && (
            <div className="text-xs text-red-700 dark:text-red-300 bg-red-500/15 backdrop-blur-sm border border-red-400/40 rounded-xl px-3 py-2">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="glass-btn-primary w-full py-2.5 px-4 text-sm font-semibold rounded-xl disabled:opacity-60 whitespace-nowrap"
          >
            {submitting
              ? 'Verifying...'
              : mode === 'bootstrap'
              ? 'Claim Super Administrator & Launch'
              : 'Sign In'}
          </button>

          {needsBootstrap && (
            <button
              type="button"
              onClick={() => setMode(mode === 'bootstrap' ? 'login' : 'bootstrap')}
              className="w-full text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 pt-1"
            >
              {mode === 'bootstrap' ? 'Already have an account? Sign in' : 'Back to first-time setup'}
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
