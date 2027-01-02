import { Check, CheckCircle2, Copy, KeyRound, RefreshCw, ShieldCheck, ShieldOff, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import type { MfaStatus, SessionUser } from '../types/smdr.ts';
import { Modal } from './ui/Modal.tsx';
import { useToast } from './ui/ToastRegion.tsx';

interface AccountSecurityModalProps {
  verifyOnly: boolean;
  user: SessionUser;
  onClose: () => void;
  onUserUpdated?: (patch: Partial<SessionUser>) => void;
}

export function AccountSecurityModal({
  verifyOnly,
  user,
  onClose,
  onUserUpdated,
}: AccountSecurityModalProps) {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedKey, setCopiedKey] = useState<'secret' | 'codes' | null>(null);

  const [enrollPrompt, setEnrollPrompt] = useState(false);
  const [enrollPassword, setEnrollPassword] = useState('');
  const [enrollData, setEnrollData] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const [regenMode, setRegenMode] = useState(false);
  const [regenPassword, setRegenPassword] = useState('');
  const [regenCode, setRegenCode] = useState('');

  const [disableMode, setDisableMode] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disableUseRecovery, setDisableUseRecovery] = useState(false);

  const [reauthMode, setReauthMode] = useState(verifyOnly);
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthCode, setReauthCode] = useState('');
  const [reauthOk, setReauthOk] = useState(false);

  const toast = useToast();
  const mountedRef = useRef(true);

  const statusRequest = useRef<AbortController | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);

  async function loadStatus() {
    statusRequest.current?.abort();
    const request = new AbortController();
    statusRequest.current = request;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<MfaStatus>('/api/v1/auth/mfa/status', { signal: request.signal });
      if (!request.signal.aborted) setStatus(res);
    } catch (err) {
      if (!request.signal.aborted) setErrorMsg(err instanceof Error ? err.message : 'Unable to load security status.');
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    void loadStatus();
    return () => {
      mountedRef.current = false;
      statusRequest.current?.abort();
      window.clearTimeout(copyTimer.current);
    };
  }, []);

  async function copyText(text: string, which: 'secret' | 'codes') {
    try {
      await navigator.clipboard.writeText(text);
      if (mountedRef.current) {
        setCopiedKey(which);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => {
          if (mountedRef.current) setCopiedKey((cur) => (cur === which ? null : cur));
        }, 2000);
      }
      toast.success(which === 'secret' ? 'Setup key copied.' : 'Recovery codes copied.');
    } catch {
      toast.error('Clipboard access unavailable. Copy the values manually.');
    }
  }

  async function handleStartEnroll(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ secret: string; otpauthUri: string }>('/api/v1/auth/mfa/enroll', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: enrollPassword }),
      });
      if (!mountedRef.current) return;
      setEnrollPrompt(false);
      setEnrollPassword('');
      setEnrollData(res);
      setConfirmCode('');
      setRecoveryCodes(null);
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to start MFA enrollment.');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleConfirmEnroll(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; recoveryCodes: string[] }>('/api/v1/auth/mfa/confirm', {
        method: 'POST',
        body: JSON.stringify({ code: confirmCode.trim() }),
      });
      if (!mountedRef.current) return;
      setEnrollData(null);
      setConfirmCode('');
      setRecoveryCodes(res.recoveryCodes);
      onUserUpdated?.({ mfaEnabled: true });
      toast.success('Two-factor authentication enabled.');
      await loadStatus();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleRegenerateCodes(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; recoveryCodes: string[] }>('/api/v1/auth/mfa/recovery-codes', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: regenPassword,
          mfaCode: regenCode.trim(),
        }),
      });
      if (!mountedRef.current) return;
      setRegenMode(false);
      setRegenPassword('');
      setRegenCode('');
      setRecoveryCodes(res.recoveryCodes);
      toast.success('New recovery codes generated.');
      await loadStatus();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to regenerate recovery codes.');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleDisableMfa(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const trimmed = disableCode.trim();
      await apiFetch<{ ok: boolean }>('/api/v1/auth/mfa/disable', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: disablePassword,
          ...(disableUseRecovery ? { recoveryCode: trimmed } : { mfaCode: trimmed }),
        }),
      });
      if (!mountedRef.current) return;
      setDisableMode(false);
      setDisablePassword('');
      setDisableCode('');
      setRecoveryCodes(null);
      onUserUpdated?.({ mfaEnabled: false });
      toast.success('Two-factor authentication disabled.');
      await loadStatus();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to disable MFA.');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleReauth(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrorMsg('');
    setReauthOk(false);
    try {
      const result = await apiFetch<{ ok: boolean; token: string }>('/api/v1/auth/reauth', {
        method: 'POST',
        body: JSON.stringify({
          password: reauthPassword,
          mfaCode: reauthCode.trim() || undefined,
        }),
      });
      if (!mountedRef.current) return;
      setAuthToken(result.token);
      setReauthPassword('');
      setReauthCode('');
      setReauthOk(true);
      setReauthMode(false);
      toast.success(verifyOnly ? 'Identity verified. Retry your action.' : 'Identity verified for the next 10 minutes.');
      if (verifyOnly) onClose();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  const handleClose = () => {
    if (!busy) onClose();
  };

  return (
    <Modal
      open
      onClose={handleClose}
      ariaLabelledBy="account-security-title"
      size="md"
      panelClassName="p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--glass-line)] pb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-[10px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4 text-[var(--dashboard-accent)]" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="account-security-title" className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Account Security &amp; Two-Factor Authentication
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 [overflow-wrap:anywhere]">
              Operator: <span className="font-mono font-semibold">{user.username}</span> ({user.role})
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleClose}
          disabled={busy}
          aria-label="Close account security dialog"
          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-white/50 dark:hover:bg-white/10 transition-colors disabled:opacity-50"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {errorMsg && (!reauthMode || !status) && (
        <div
          role="alert"
          className="px-3.5 py-2.5 text-xs rounded-[12px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200"
        >
          {errorMsg}
          {!status && !loading && (
            <button type="button" className="glass-btn-secondary block mt-2 px-3 py-2 rounded-[10px]" onClick={() => void loadStatus()}>
              Retry security settings
            </button>
          )}
        </div>
      )}

      {reauthOk && (
        <div role="status" className="glass-notice rounded-[12px] p-3 flex items-center gap-2 text-xs">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
          <span>Session re-verified for sensitive administrative operations.</span>
        </div>
      )}

      {loading && !status ? (
        <p role="status" className="text-xs text-slate-600 dark:text-slate-400 py-4 text-center">Loading security settings...</p>
      ) : status ? (
        <div className="space-y-4 text-xs">
          {!verifyOnly && (<>
          <div className="glass-subsurface border rounded-[12px] p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <span>Authenticator App (TOTP)</span>
                <span
                  className={`font-mono text-[11px] font-semibold uppercase ${
                    status.enabled
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : status.requiredByPolicy
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {status.enabled ? 'Enabled' : 'Not enabled'}
                </span>
              </div>
              <p className="text-slate-600 dark:text-slate-400">
                {status.enabled
                  ? `${status.recoveryCodesRemaining} single-use recovery code(s) remaining.`
                  : status.requiredByPolicy
                    ? 'Your administrator recommends enabling MFA for this role.'
                    : 'Add an extra verification step using any RFC 6238 authenticator app.'}
              </p>
            </div>
            {!status.enabled && !enrollData && !enrollPrompt && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEnrollPrompt(true);
                  setReauthMode(false);
                  setErrorMsg('');
                }}
                className="glass-btn-primary px-3.5 py-2 text-xs font-semibold rounded-[11px] disabled:opacity-60"
              >
                Enable MFA
              </button>
            )}
          </div>

          {enrollPrompt && (
            <form onSubmit={handleStartEnroll} className="glass-subsurface border rounded-[12px] p-3.5 space-y-2.5">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Confirm your password to begin MFA setup
              </div>
              <div>
                <label htmlFor="mfa-enroll-pw" className="block font-medium mb-1">Current Password</label>
                <input
                  id="mfa-enroll-pw"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={enrollPassword}
                  onChange={(e) => setEnrollPassword(e.target.value)}
                  className="glass-input w-full px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEnrollPrompt(false);
                    setEnrollPassword('');
                  }}
                  className="glass-btn-secondary px-3 py-1.5 rounded-[10px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="glass-btn-primary px-3.5 py-1.5 rounded-[10px] font-semibold disabled:opacity-60"
                >
                  {busy ? 'Generating...' : 'Continue'}
                </button>
              </div>
            </form>
          )}

          {enrollData && (
            <form onSubmit={handleConfirmEnroll} className="glass-subsurface border rounded-[12px] p-3.5 space-y-3">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                1. Add this key to your authenticator app
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 min-w-0 px-3 py-2 rounded-[10px] bg-slate-900/5 dark:bg-white/5 border border-[var(--glass-line)] font-mono text-[11px] break-all select-all">
                  {enrollData.secret}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText(enrollData.secret, 'secret')}
                  className="glass-btn-secondary px-2.5 py-2 rounded-[10px] inline-flex items-center gap-1 shrink-0"
                >
                  {copiedKey === 'secret' ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                  <span>{copiedKey === 'secret' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 break-all">
                Account URI: <span className="font-mono">{enrollData.otpauthUri}</span>
              </p>
              <div>
                <label htmlFor="mfa-confirm-code" className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  2. Enter the 6-digit code shown in your app
                </label>
                <input
                  id="mfa-confirm-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  value={confirmCode}
                  onChange={(e) => setConfirmCode(e.target.value)}
                  placeholder="123456"
                  className="glass-input w-full px-3 py-2 font-mono tracking-widest text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEnrollData(null);
                    setConfirmCode('');
                  }}
                  className="glass-btn-secondary px-3 py-1.5 rounded-[10px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="glass-btn-primary px-3.5 py-1.5 rounded-[10px] font-semibold disabled:opacity-60"
                >
                  {busy ? 'Verifying...' : 'Confirm & Activate'}
                </button>
              </div>
            </form>
          )}

          {recoveryCodes && (
            <div className="glass-notice rounded-[12px] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Save your single-use recovery codes
                </span>
                <button
                  type="button"
                  onClick={() => void copyText(recoveryCodes.join('\n'), 'codes')}
                  className="glass-btn-secondary px-2.5 py-1 rounded-[9px] inline-flex items-center gap-1"
                >
                  {copiedKey === 'codes' ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                  <span>{copiedKey === 'codes' ? 'Copied' : 'Copy all'}</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-700 dark:text-slate-300">
                Store these codes in a password manager or printed safe. Each code works once and cannot be shown again.
              </p>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] bg-white/60 dark:bg-black/25 p-2.5 rounded-[10px] border border-[var(--glass-line)]">
                {recoveryCodes.map((code) => (
                  <div key={code} className="select-all">
                    {code}
                  </div>
                ))}
              </div>
            </div>
          )}

          {status.enabled && !disableMode && !regenMode && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setRegenMode(true);
                  setReauthMode(false);
                  setErrorMsg('');
                }}
                className="glass-btn-secondary px-3 py-2 rounded-[11px] inline-flex items-center gap-1.5 disabled:opacity-60"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Regenerate Recovery Codes</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDisableMode(true);
                  setReauthMode(false);
                  setErrorMsg('');
                }}
                className="glass-btn-secondary px-3 py-2 rounded-[11px] inline-flex items-center gap-1.5 text-red-700 dark:text-red-300 disabled:opacity-60"
              >
                <ShieldOff className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Disable MFA</span>
              </button>
            </div>
          )}

          {regenMode && (
            <form onSubmit={handleRegenerateCodes} className="glass-subsurface border rounded-[12px] p-3.5 space-y-2.5">
              <div className="font-semibold text-slate-900 dark:text-slate-100">Regenerate recovery codes</div>
              <div>
                <label htmlFor="mfa-regen-pw" className="block font-medium mb-1">Current Password</label>
                <input
                  id="mfa-regen-pw"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={regenPassword}
                  onChange={(e) => setRegenPassword(e.target.value)}
                  className="glass-input w-full px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor="mfa-regen-code" className="block font-medium mb-1">6-digit authenticator code</label>
                <input
                  id="mfa-regen-code"
                  type="text"
                  inputMode="numeric"
                  required
                  autoComplete="one-time-code"
                  value={regenCode}
                  onChange={(e) => setRegenCode(e.target.value)}
                  className="glass-input w-full px-3 py-2 font-mono"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setRegenMode(false)}
                  className="glass-btn-secondary px-3 py-1.5 rounded-[10px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="glass-btn-primary px-3.5 py-1.5 rounded-[10px] font-semibold disabled:opacity-60"
                >
                  {busy ? 'Generating...' : 'Regenerate Codes'}
                </button>
              </div>
            </form>
          )}

          {disableMode && (
            <form onSubmit={handleDisableMfa} className="glass-subsurface border rounded-[12px] p-3.5 space-y-2.5">
              <div className="font-semibold text-slate-900 dark:text-slate-100">Confirm disabling MFA</div>
              <div>
                <label htmlFor="mfa-disable-pw" className="block font-medium mb-1">Current Password</label>
                <input
                  id="mfa-disable-pw"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)}
                  className="glass-input w-full px-3 py-2"
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label htmlFor="mfa-disable-code" className="block font-medium">
                    {disableUseRecovery ? 'Recovery code' : '6-digit authenticator code'}
                  </label>
                  <button
                    type="button"
                    onClick={() => setDisableUseRecovery((v) => !v)}
                    className="text-[11px] text-[var(--dashboard-accent)] hover:underline cursor-pointer"
                  >
                    {disableUseRecovery ? 'Use authenticator code' : 'Use recovery code'}
                  </button>
                </div>
                <input
                  id="mfa-disable-code"
                  type="text"
                  required
                  autoComplete="one-time-code"
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value)}
                  className="glass-input w-full px-3 py-2 font-mono"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDisableMode(false)}
                  className="glass-btn-secondary px-3 py-1.5 rounded-[10px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="glass-btn-primary px-3.5 py-1.5 rounded-[10px] font-semibold disabled:opacity-60"
                >
                  {busy ? 'Disabling...' : 'Disable MFA'}
                </button>
              </div>
            </form>
          )}

          </>)}
          <div className={verifyOnly ? undefined : "pt-2 border-t border-[var(--glass-line)] space-y-2.5"}>
            {!reauthMode ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">
                  Sensitive actions require verification within the last 10 minutes.
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setReauthMode(true);
                    setEnrollPrompt(false);
                    setRegenMode(false);
                    setDisableMode(false);
                    setReauthOk(false);
                    setErrorMsg('');
                  }}
                  className="glass-btn-secondary px-3 py-1.5 rounded-[10px] inline-flex items-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Re-verify Identity</span>
                </button>
              </div>
            ) : (
              <form onSubmit={handleReauth} className="glass-subsurface border rounded-[12px] p-3.5 space-y-2.5">
                <div className="font-semibold text-slate-900 dark:text-slate-100">Verify your identity</div>
                {verifyOnly && <p>Verify your identity, then retry the action. Nothing will be submitted automatically.</p>}
                {errorMsg && <p role="alert" className="text-red-800 dark:text-red-200">{errorMsg}</p>}
                <div>
                  <label htmlFor="reauth-pw" className="block font-medium mb-1">Password</label>
                  <input
                    id="reauth-pw"
                    autoFocus
                    type="password"
                    required
                    autoComplete="current-password"
                    value={reauthPassword}
                    onChange={(e) => setReauthPassword(e.target.value)}
                    className="glass-input w-full px-3 py-2"
                  />
                </div>
                {status.enabled && (
                  <div>
                    <label htmlFor="reauth-mfa" className="block font-medium mb-1">6-digit authenticator code</label>
                    <input
                      id="reauth-mfa"
                      aria-describedby="reauth-code-hint"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      required
                      autoComplete="one-time-code"
                      value={reauthCode}
                      onChange={(e) => setReauthCode(e.target.value)}
                      className="glass-input w-full px-3 py-2 font-mono"
                    />
                    <p id="reauth-code-hint" className="mt-1 text-slate-600 dark:text-slate-400">
                      If you just used this code, wait for the next one in your authenticator app.
                    </p>
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (verifyOnly) return onClose();
                      setReauthPassword('');
                      setReauthCode('');
                      setErrorMsg('');
                      setReauthMode(false);
                    }}
                    className="glass-btn-secondary px-3 py-1.5 rounded-[10px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="glass-btn-primary px-3.5 py-1.5 rounded-[10px] font-semibold disabled:opacity-60"
                  >
                    {busy ? 'Verifying...' : 'Verify'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
