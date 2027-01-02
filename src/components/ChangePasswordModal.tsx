import { CheckCircle2, Eye, EyeOff, KeyRound, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import type { SessionUser } from '../types/smdr.ts';
import { Modal } from './ui/Modal.tsx';
import { useToast } from './ui/ToastRegion.tsx';

interface ChangePasswordModalProps {
  open: boolean;
  username: string;
  minPasswordLength?: number;
  onClose: () => void;
  onPasswordChanged?: (updatedUser: SessionUser, envPasscodeNotice?: string) => void;
}

export function ChangePasswordModal({
  open,
  username,
  minPasswordLength = 8,
  onClose,
  onPasswordChanged,
}: ChangePasswordModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [envNotice, setEnvNotice] = useState('');

  const toast = useToast();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowCurrent(false);
    setShowNew(false);
    setShowConfirm(false);
    setSaving(false);
    setErrorMsg('');
    setSuccessMsg('');
    setEnvNotice('');
  }, [open]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setErrorMsg('');
    setSuccessMsg('');
    setEnvNotice('');

    if (!currentPassword) {
      setErrorMsg('Enter your current password.');
      return;
    }
    if (newPassword.length < minPasswordLength) {
      setErrorMsg(`New password must be at least ${minPasswordLength} characters.`);
      return;
    }
    if (newPassword === currentPassword) {
      setErrorMsg('New password must be different from your current password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        token: string;
        user: SessionUser;
        envPasscodeNotice?: string;
      }>('/api/v1/auth/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setAuthToken(res.token);
      if (!mountedRef.current) return;
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMsg('Password updated. Any older active sessions on other browsers have been signed out.');
      if (res.envPasscodeNotice) {
        setEnvNotice(res.envPasscodeNotice);
      }
      toast.success('Password updated successfully.');
      onPasswordChanged?.(res.user, res.envPasscodeNotice);
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to update password');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  const handleClose = () => {
    if (!saving) onClose();
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      ariaLabelledBy="change-password-title"
      size="md"
      panelClassName="p-5 space-y-4"
    >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--glass-line)] pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-[10px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center shrink-0">
              <KeyRound className="w-4 h-4 text-[var(--dashboard-accent)]" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id="change-password-title" className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Change Account Password
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 truncate">
                Operator: <span className="font-mono font-semibold">{username}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={saving}
            aria-label="Close change password dialog"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-white/50 dark:hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="px-3.5 py-2.5 text-xs rounded-[12px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200"
          >
            {errorMsg}
          </div>
        )}

        {successMsg ? (
          <div className="space-y-3 text-xs">
            <div role="status" className="glass-notice rounded-[12px] p-3.5 flex items-start gap-2.5 text-slate-900 dark:text-slate-100">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-300 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-semibold">Password Updated</div>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{successMsg}</p>
                {envNotice && (
                  <p className="text-amber-800 dark:text-amber-200 leading-relaxed">{envNotice}</p>
                )}
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="glass-btn-primary px-4 py-2 text-xs font-semibold rounded-[11px]"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <fieldset disabled={saving} className="space-y-3 min-w-0">
              <div>
                <label
                  htmlFor="cp-current-password"
                  className="block text-slate-700 dark:text-slate-300 font-medium mb-1"
                >
                  Current Password
                </label>
                <div className="relative">
                  <input
                    id="cp-current-password"
                    type={showCurrent ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="glass-input w-full pl-3 pr-9 py-2 text-xs disabled:opacity-60"
                    placeholder="Enter current password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrent((v) => !v)}
                    aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                    aria-pressed={showCurrent}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 disabled:opacity-50"
                  >
                    {showCurrent ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="cp-new-password"
                  className="block text-slate-700 dark:text-slate-300 font-medium mb-1"
                >
                  New Password (minimum {minPasswordLength} characters)
                </label>
                <div className="relative">
                  <input
                    id="cp-new-password"
                    type={showNew ? 'text' : 'password'}
                    required
                    minLength={minPasswordLength}
                    maxLength={128}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="glass-input w-full pl-3 pr-9 py-2 text-xs disabled:opacity-60"
                    placeholder="Enter new password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNew((v) => !v)}
                    aria-label={showNew ? 'Hide new password' : 'Show new password'}
                    aria-pressed={showNew}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 disabled:opacity-50"
                  >
                    {showNew ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="cp-confirm-password"
                  className="block text-slate-700 dark:text-slate-300 font-medium mb-1"
                >
                  Confirm New Password
                </label>
                <div className="relative">
                  <input
                    id="cp-confirm-password"
                    type={showConfirm ? 'text' : 'password'}
                    required
                    minLength={minPasswordLength}
                    maxLength={128}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="glass-input w-full pl-3 pr-9 py-2 text-xs disabled:opacity-60"
                    placeholder="Re-enter new password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((v) => !v)}
                    aria-label={showConfirm ? 'Hide confirmation password' : 'Show confirmation password'}
                    aria-pressed={showConfirm}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 disabled:opacity-50"
                  >
                    {showConfirm ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
                  </button>
                </div>
              </div>
            </fieldset>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--glass-line)]">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="glass-btn-secondary px-3.5 py-2 text-xs font-medium rounded-[11px] disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="glass-btn-primary px-4 py-2 text-xs font-semibold rounded-[11px] disabled:opacity-60"
              >
                {saving ? 'Updating...' : 'Update Password'}
              </button>
            </div>
          </form>
        )}
    </Modal>
  );
}
