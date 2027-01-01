import { Mail, Plus, Send, Trash2, Webhook, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiFetch } from '../lib/api.ts';
import { useUnsavedChanges } from '../lib/unsavedChanges.tsx';

interface SmtpConfig {
  revision: string;
  enabled: boolean;
  host: string;
  port: number;
  security: 'none' | 'starttls' | 'smtps';
  username: string;
  fromAddress: string;
  alertRecipients: string;
  hasPassword: boolean;
  passwordSource: 'env' | 'stored' | 'none' | 'unavailable';
  sendmailFallbackConfigured: boolean;
  secretsKeyConfigured: boolean;
}

interface WebhookItem {
  revision: string;
  id: number;
  name: string;
  url: string;
  format: 'json' | 'slack' | 'teams';
  events: Array<'report' | 'alert' | 'collector'>;
  enabled: boolean;
  hasSecret: boolean;
  secretSource: 'stored' | 'env' | 'none' | 'unavailable';
}

interface NotificationSettingsPanelProps {
  canEdit: boolean;
  onDeliveryActivity?: () => void;
}

const EVENT_OPTIONS: Array<{ key: 'alert' | 'collector' | 'report'; label: string }> = [
  { key: 'alert', label: 'Alert rule events' },
  { key: 'collector', label: 'PBX collector alerts' },
  { key: 'report', label: 'Scheduled reports' },
];

export function NotificationSettingsPanel({ canEdit, onDeliveryActivity }: NotificationSettingsPanelProps) {
  const smtpFormId = useId();
  const smtpFeedback = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const [smtpStale, setSmtpStale] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [smtp, setSmtp] = useState<SmtpConfig | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // SMTP form state
  const [smtpEnabled, setSmtpEnabled] = useState(false);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpSecurity, setSmtpSecurity] = useState<'none' | 'starttls' | 'smtps'>('starttls');
  const [smtpUsername, setSmtpUsername] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [smtpClearPassword, setSmtpClearPassword] = useState(false);
  const [smtpFrom, setSmtpFrom] = useState('');
  const [alertRecipients, setAlertRecipients] = useState('');
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [reloadingSmtp, setReloadingSmtp] = useState(false);
  const [testEmail, setTestEmail] = useState('');
  const [testingSmtp, setTestingSmtp] = useState(false);

  // Webhook form state
  const [showWebhookForm, setShowWebhookForm] = useState(false);
  const [editingWebhookId, setEditingWebhookId] = useState<number | null>(null);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whFormat, setWhFormat] = useState<'json' | 'slack' | 'teams'>('json');
  const [whEvents, setWhEvents] = useState<Array<'report' | 'alert' | 'collector'>>(['alert', 'collector', 'report']);
  const [whEnabled, setWhEnabled] = useState(true);
  const [whSecret, setWhSecret] = useState('');
  const [whClearSecret, setWhClearSecret] = useState(false);
  const [webhookError, setWebhookError] = useState<{ message: string; staleId?: number }>();
  const [webhookNotice, setWebhookNotice] = useState('');
  const [reloadingWh, setReloadingWh] = useState(false);
  const webhookFeedback = useRef<HTMLDivElement>(null);
  const webhookName = useRef<HTMLInputElement>(null);
  const [savingWh, setSavingWh] = useState(false);
  const [testingWhId, setTestingWhId] = useState<number | null>(null);
  const [confirmDeleteWhId, setConfirmDeleteWhId] = useState<number | null>(null);
  const [deletingWhId, setDeletingWhId] = useState<number | null>(null);
  const [pendingWebhookSwitch, setPendingWebhookSwitch] = useState<{ kind: 'new' } | { kind: 'edit'; webhook: WebhookItem } | null>(null);

  const smtpDirty = !!smtp && (smtp.enabled !== smtpEnabled || smtp.host !== smtpHost.trim() ||
    smtp.port !== Number(smtpPort) || smtp.security !== smtpSecurity || smtp.username !== smtpUsername.trim() ||
    smtp.fromAddress !== smtpFrom.trim() || smtp.alertRecipients !== alertRecipients.trim() ||
    !!smtpPassword || smtpClearPassword);

  const editingWebhook = editingWebhookId !== null ? webhooks.find((w) => w.id === editingWebhookId) ?? null : null;
  const webhookDirty = showWebhookForm && (
    editingWebhook
      ? (
        editingWebhook.name !== whName.trim() ||
        editingWebhook.url !== whUrl.trim() ||
        editingWebhook.format !== whFormat ||
        editingWebhook.enabled !== whEnabled ||
        editingWebhook.events.slice().sort().join(',') !== whEvents.slice().sort().join(',') ||
        !!whSecret ||
        whClearSecret
      )
      : (
        !!whName.trim() ||
        !!whUrl.trim() ||
        whFormat !== 'json' ||
        !whEnabled ||
        whEvents.slice().sort().join(',') !== 'alert,collector,report' ||
        !!whSecret
      )
  );

  useUnsavedChanges(canEdit && (smtpDirty || webhookDirty), 'notification-settings');

  const smtpBusy = savingSmtp || testingSmtp || reloadingSmtp;
  const webhookBusy = reloadingWh || savingWh || testingWhId !== null || deletingWhId !== null;
  const canTestSmtp = canEdit && !smtpBusy && !smtpStale && smtp?.enabled && !smtpDirty && !!testEmail.trim();

  const applySmtp = useCallback((config: SmtpConfig) => {
    setSmtp(config);
    setSmtpStale(false);
    setSmtpEnabled(config.enabled);
    setSmtpHost(config.host);
    setSmtpPort(String(config.port));
    setSmtpSecurity(config.security);
    setSmtpUsername(config.username);
    setSmtpFrom(config.fromAddress);
    setAlertRecipients(config.alertRecipients);
    setSmtpPassword('');
    setSmtpClearPassword(false);
  }, []);

  async function reloadSmtp() {
    if (smtpBusy) return;
    setReloadingSmtp(true);
    setNotice('');
    setErrorMsg('');
    try {
      const { smtp } = await apiFetch<{ smtp: SmtpConfig }>('/api/v1/notifications/settings');
      if (!mountedRef.current) return;
      applySmtp(smtp);
      setNotice('Latest SMTP settings loaded.');
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to reload SMTP settings.');
      }
    } finally {
      if (mountedRef.current) setReloadingSmtp(false);
    }
  }

  const loadSettings = useCallback(async (signal?: AbortSignal) => {
    setSettingsError('');
    try {
      const res = await apiFetch<{ smtp: SmtpConfig; webhooks: WebhookItem[] }>('/api/v1/notifications/settings', { signal });
      if (signal?.aborted) return;
      setWebhooks(res.webhooks);
      applySmtp(res.smtp);
    } catch (err) {
      if (!signal?.aborted) setSettingsError(err instanceof Error ? err.message : 'Unable to load notification settings.');
    }
  }, [applySmtp]);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    void loadSettings(controller.signal);
    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, [loadSettings]);

  async function handleSaveSmtp(e: FormEvent) {
    e.preventDefault();
    if (!smtp || smtpBusy || smtpStale || !smtpDirty) return;
    setNotice('');
    setErrorMsg('');
    const portNum = Number(smtpPort.trim());
    if (!smtpPort.trim() || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      setErrorMsg('Enter a valid SMTP port between 1 and 65535.');
      return;
    }
    setSavingSmtp(true);
    try {
      const res = await apiFetch<{ smtp: SmtpConfig }>('/api/v1/notifications/smtp', {
        method: 'PUT',
        body: JSON.stringify({
          expectedRevision: smtp.revision,
          enabled: smtpEnabled,
          host: smtpHost.trim(),
          port: portNum,
          security: smtpSecurity,
          username: smtpUsername.trim(),
          ...(smtpPassword && !smtpClearPassword ? { password: smtpPassword } : {}),
          clearPassword: smtpClearPassword,
          fromAddress: smtpFrom.trim(),
          alertRecipients: alertRecipients.trim(),
        }),
      });
      if (!mountedRef.current) return;
      applySmtp(res.smtp);
      setNotice('SMTP notification settings saved.');
      onDeliveryActivity?.();
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) setSmtpStale(true);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save SMTP settings.');
    } finally {
      if (mountedRef.current) setSavingSmtp(false);
    }
  }

  async function handleTestSmtp() {
    if (!smtp || !canTestSmtp) return;
    const recipient = testEmail.trim();
    setNotice('');
    setErrorMsg('');
    setTestingSmtp(true);
    try {
      await apiFetch('/api/v1/notifications/smtp/test', {
        method: 'POST',
        body: JSON.stringify({ recipient, expectedRevision: smtp.revision }),
      });
      if (mountedRef.current) {
        setNotice(`Test email accepted by SMTP server for ${recipient}.`);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) setSmtpStale(true);
      setErrorMsg(err instanceof Error ? err.message : 'SMTP test delivery failed.');
    } finally {
      if (mountedRef.current) {
        setTestingSmtp(false);
        onDeliveryActivity?.();
      }
    }
  }

  useEffect(() => {
    const feedback = smtpFeedback.current;
    if (!feedback?.getClientRects().length) return;
    // A slow send may complete after the operator moves to another editor.
    if (document.activeElement !== document.body && !feedback.parentElement?.contains(document.activeElement)) return;
    feedback.focus({ preventScroll: true });
    feedback.scrollIntoView({ block: 'nearest' });
  }, [notice, errorMsg]);

  useEffect(() => {
    if (!webhookError && !webhookNotice) return;
    const feedback = webhookFeedback.current;
    if (!feedback?.getClientRects().length) return;
    feedback.focus({ preventScroll: true });
    feedback.scrollIntoView({ block: 'center' });
  }, [webhookError, webhookNotice]);

  useEffect(() => {
    if (showWebhookForm) webhookName.current?.focus();
  }, [showWebhookForm, editingWebhookId]);

  function showWebhookError(err: unknown, id: number | null) {
    const stale = err instanceof ApiError && (err.status === 409 || err.status === 404);
    setWebhookError({ message: err instanceof Error ? err.message : 'Webhook request failed.',
      staleId: stale && id !== null ? id : undefined });
  }

  async function reloadWebhook(id: number) {
    if (webhookBusy) return;
    setReloadingWh(true);
    try {
      const { webhooks } = await apiFetch<{ webhooks: WebhookItem[] }>('/api/v1/notifications/settings');
      if (!mountedRef.current) return;
      const latest = webhooks.find(item => item.id === id);
      // Only replace the reviewed endpoint. Other editors may have unfinished changes.
      setWebhooks(prev => latest ? prev.map(item => item.id === id ? latest : item) : prev.filter(item => item.id !== id));
      if (editingWebhookId === id) {
        if (latest) applyEditWebhook(latest);
        else resetWebhookForm();
      }
      setConfirmDeleteWhId(null);
      setWebhookError(undefined);
      setWebhookNotice(latest ? 'Latest webhook settings loaded.' : 'This webhook was removed.');
    } catch (err) {
      if (mountedRef.current) {
        setWebhookError({ message: err instanceof Error ? err.message : 'Unable to reload webhook.', staleId: id });
      }
    } finally {
      if (mountedRef.current) setReloadingWh(false);
    }
  }

  function resetWebhookForm() {
    setEditingWebhookId(null);
    setWhName('');
    setWhUrl('');
    setWhFormat('json');
    setWhEvents(['alert', 'collector', 'report']);
    setWhEnabled(true);
    setWhSecret('');
    setWhClearSecret(false);
    setWebhookError(undefined);
    setPendingWebhookSwitch(null);
    setShowWebhookForm(false);
  }

  function applyEditWebhook(wh: WebhookItem) {
    setEditingWebhookId(wh.id);
    setWhName(wh.name);
    setWhUrl(wh.url);
    setWhFormat(wh.format);
    setWhEvents(wh.events.length ? wh.events : ['alert']);
    setWhEnabled(wh.enabled);
    setWhSecret('');
    setWhClearSecret(false);
    setWebhookNotice('');
    setWebhookError(undefined);
    setPendingWebhookSwitch(null);
    setShowWebhookForm(true);
  }

  function startEditWebhook(wh: WebhookItem) {
    if (editingWebhookId === wh.id && showWebhookForm) return;
    if (webhookDirty) {
      setPendingWebhookSwitch({ kind: 'edit', webhook: wh });
      return;
    }
    applyEditWebhook(wh);
  }

  function toggleEvent(key: 'report' | 'alert' | 'collector') {
    setWhEvents((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  }

  async function handleSaveWebhook(e: FormEvent) {
    e.preventDefault();
    if (webhookBusy || pendingWebhookSwitch) return;
    if (whEvents.length === 0) {
      setWebhookError({ message: 'Select at least one event type for the webhook.' });
      return;
    }
    setWebhookNotice('');
    setWebhookError(undefined);
    setSavingWh(true);
    try {
      const payload = {
        expectedRevision: editingWebhook?.revision,
        name: whName.trim(),
        url: whUrl.trim(),
        format: whFormat,
        events: whEvents,
        enabled: whEnabled,
        ...(whSecret && !whClearSecret ? { signingSecret: whSecret } : {}),
        clearSecret: whClearSecret,
      };
      const url = '/api/v1/notifications/webhooks' + (editingWebhookId ? '/' + editingWebhookId : '');
      const { webhook } = await apiFetch<{ webhook: WebhookItem }>(url, {
        method: editingWebhookId ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      if (!mountedRef.current) return;
      setWebhooks(prev => editingWebhookId ? prev.map(item => item.id === webhook.id ? webhook : item) : [webhook, ...prev]);
      setWebhookNotice(`${editingWebhookId ? 'Updated' : 'Added'} webhook "${webhook.name}".`);
      resetWebhookForm();
      onDeliveryActivity?.();
    } catch (err) {
      if (mountedRef.current) showWebhookError(err, editingWebhookId);
    } finally {
      if (mountedRef.current) setSavingWh(false);
    }
  }

  async function handleTestWebhook({ id, name, revision }: WebhookItem) {
    if (webhookBusy) return;
    setWebhookNotice('');
    setWebhookError(undefined);
    setTestingWhId(id);
    try {
      await apiFetch(`/api/v1/notifications/webhooks/${id}/test`, {
        method: 'POST', body: JSON.stringify({ expectedRevision: revision }),
      });
      if (mountedRef.current) {
        setWebhookNotice(`Test notification delivered to webhook "${name}".`);
      }
    } catch (err) {
      if (mountedRef.current) showWebhookError(err, id);
    } finally {
      if (mountedRef.current) {
        setTestingWhId(null);
        onDeliveryActivity?.();
      }
    }
  }

  async function handleDeleteWebhook({ id, revision }: WebhookItem) {
    if (webhookBusy) return;
    setWebhookNotice('');
    setWebhookError(undefined);
    setDeletingWhId(id);
    try {
      await apiFetch(`/api/v1/notifications/webhooks/${id}`, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: revision }),
      });
      if (!mountedRef.current) return;
      setConfirmDeleteWhId(null);
      setWebhookNotice('Webhook endpoint deleted.');
      setWebhooks(prev => prev.filter(wh => wh.id !== id));
      setPendingWebhookSwitch(prev => (prev?.kind === 'edit' && prev.webhook.id === id ? null : prev));
      if (editingWebhookId === id) resetWebhookForm();
      onDeliveryActivity?.();
    } catch (err) {
      if (!mountedRef.current) return;
      setConfirmDeleteWhId(null);
      showWebhookError(err, id);
    } finally {
      if (mountedRef.current) setDeletingWhId(null);
    }
  }

  if (!smtp) return (
    <div className="glass-panel p-4 text-xs rounded-[18px]">
      {settingsError ? <><span role="alert">{settingsError}</span>
        <button type="button" className="glass-btn-secondary ml-2 p-2" onClick={() => loadSettings()}>Retry settings</button>
      </> : <span role="status">Loading notification settings…</span>}
    </div>
  );

  return (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <div className="grid grid-cols-1 gap-5">
        {/* Direct SMTP Settings */}
        <div className="@container min-w-0 glass-panel rounded-[18px] p-5 space-y-4 text-xs">
          <form id={smtpFormId} aria-label="SMTP settings" onSubmit={handleSaveSmtp} className="space-y-4">
            <fieldset disabled={!canEdit || smtpBusy} className="space-y-4 min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--glass-line)] pb-3">
              <div className="flex items-start gap-2">
                <Mail className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Direct SMTP Delivery
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    SMTP settings apply to scheduled reports, alert events, and PBX collector alerts across all sites.
                  </p>
                </div>
              </div>
              <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-slate-800 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={smtpEnabled}
                  disabled={!canEdit}
                  onChange={(e) => setSmtpEnabled(e.target.checked)}
                />
                <span>Enabled</span>
              </label>
            </div>

            <div className="grid grid-cols-1 @min-[350px]:grid-cols-3 gap-3">
              <label className="flex flex-col gap-1 @min-[350px]:col-span-2">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">SMTP Host</span>
                <input
                  type="text"
                  disabled={!canEdit}
                  placeholder="smtp.office365.com"
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px]"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">Port</span>
                <input
                  type="number"
                  required
                  min={1}
                  max={65535}
                  step={1}
                  disabled={!canEdit}
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px] font-mono tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">Security</span>
                <select
                  disabled={!canEdit}
                  value={smtpSecurity}
                  onChange={(e) => setSmtpSecurity(e.target.value as 'none' | 'starttls' | 'smtps')}
                  className="glass-input px-2.5 py-1.5 rounded-[10px]"
                >
                  <option value="starttls">STARTTLS (587)</option>
                  <option value="smtps">SSL/TLS (465)</option>
                  <option value="none">Plain / Relay (25)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 @min-[350px]:col-span-2">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">From address</span>
                <input
                  type="email"
                  disabled={!canEdit}
                  placeholder="micas-alerts@company.local"
                  value={smtpFrom}
                  onChange={(e) => setSmtpFrom(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px]"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">Username (optional)</span>
                <input
                  type="text"
                  disabled={!canEdit}
                  value={smtpUsername}
                  onChange={(e) => setSmtpUsername(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px]"
                />
              </label>
              <label className="flex flex-col gap-1 @min-[350px]:col-span-2">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  Password{' '}
                  {smtp?.passwordSource === 'env'
                    ? '(overridden by SMDR_SMTP_PASSWORD env)'
                    : smtp?.passwordSource === 'stored'
                      ? '(saved encrypted)'
                      : smtp.passwordSource === 'unavailable' ? '(unavailable)' : '(optional)'}
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  disabled={!canEdit || savingSmtp || smtp?.passwordSource === 'env' || smtpClearPassword}
                  placeholder={
                    smtpClearPassword
                      ? 'Stored password will be cleared on save'
                      : smtp?.passwordSource === 'stored'
                        ? 'Leave blank to keep current password'
                        : 'Enter SMTP password'
                  }
                  value={smtpPassword}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSmtpPassword(next);
                    if (next) setSmtpClearPassword(false);
                  }}
                  className="glass-input px-2.5 py-1.5 rounded-[10px] disabled:opacity-60"
                />
              </label>
              <label className="flex flex-col gap-1 @min-[350px]:col-span-3">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  Alert &amp; PBX collector email recipients (comma-separated)
                </span>
                <input
                  type="text"
                  disabled={!canEdit}
                  placeholder="noc@company.com, telecom-admin@company.com"
                  value={alertRecipients}
                  onChange={(e) => setAlertRecipients(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px]"
                />
                <span className="app-muted">Removing an address stops outstanding alert and collector emails to it.</span>
              </label>
            </div>

            {smtp.passwordSource === 'unavailable' && (
              <p role="alert" className="text-red-700 dark:text-red-300">
                The saved SMTP password cannot be read. Restore the server key or replace the password before sending authenticated mail.
              </p>
            )}
            {canEdit && (smtp.passwordSource === 'stored' || smtp.passwordSource === 'unavailable') && (
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                <input
                  type="checkbox"
                  checked={smtpClearPassword}
                  disabled={savingSmtp}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setSmtpClearPassword(checked);
                    if (checked) setSmtpPassword('');
                  }}
                />
                <span>Clear stored SMTP password on save</span>
              </label>
            )}

            {smtp && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Sendmail fallback: {smtp.sendmailFallbackConfigured ? 'Configured via environment' : 'Not configured'}.
                {!smtp.secretsKeyConfigured && ' Set SMDR_SECRETS_KEY (>= 16 chars) to save SMTP passwords in production, or supply SMDR_SMTP_PASSWORD in server env.'}
              </div>
            )}
            </fieldset>
          </form>

          {(notice || errorMsg) && (
            <div ref={smtpFeedback} tabIndex={-1} className="space-y-2 scroll-mt-24 rounded-[12px]">
              {notice && (
                <div className="glass-notice px-4 py-2 text-xs rounded-[12px] text-slate-900 dark:text-slate-100 flex items-center justify-between gap-2">
                  <span role="status">{notice}</span>
                  <button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')} className="text-slate-500">
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
              {errorMsg && (
                <div className="px-4 py-2 text-xs rounded-[12px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200 flex items-center justify-between gap-2">
                  <span role="alert">{errorMsg}</span>
                  <button type="button" aria-label="Dismiss error" onClick={() => setErrorMsg('')} className="text-red-700 dark:text-red-300">
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          )}

          {canEdit && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--glass-line)]">
              {(smtpDirty || smtpStale) && (
                <div className="flex w-full flex-wrap items-center justify-between gap-2">
                  <span role="status" className="app-muted">{smtpStale
                    ? 'Review the latest SMTP settings before continuing.'
                    : 'Save SMTP changes before sending a test.'}</span>
                  <button type="button" disabled={smtpBusy} onClick={reloadSmtp} className="glass-btn-secondary px-3 py-2">
                    {reloadingSmtp ? 'Reloading…' : smtpDirty ? 'Discard SMTP edits and reload' : 'Reload SMTP settings'}
                  </button>
                </div>
              )}
              <form
                aria-label="Test SMTP delivery"
                className="flex flex-wrap items-center gap-2"
                onSubmit={event => {
                  event.preventDefault();
                  if (canTestSmtp) void handleTestSmtp();
                }}
              >
                <input
                  type="email"
                  required
                  disabled={smtpBusy}
                  aria-label="Test recipient email"
                  placeholder="Test recipient email"
                  value={testEmail}
                  onChange={(e) => setTestEmail(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px] w-48 max-w-full"
                />
                <button
                  type="submit"
                  disabled={!canTestSmtp}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] font-medium"
                >
                  <Send className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{testingSmtp ? 'Sending…' : 'Send Test'}</span>
                </button>
              </form>
              <button
                type="submit"
                form={smtpFormId}
                disabled={smtpBusy || smtpStale || !smtpDirty}
                className="glass-btn-primary px-3.5 py-1.5 rounded-[10px] font-semibold disabled:opacity-60"
              >
                {savingSmtp ? 'Saving…' : 'Save SMTP'}
              </button>
            </div>
          )}
        </div>

        {/* Webhook Endpoints */}
        <div className="@container min-w-0 glass-panel rounded-[18px] p-5 space-y-4 text-xs flex flex-col">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--glass-line)] pb-3">
            <div className="flex items-start gap-2">
              <Webhook className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Webhook Endpoints
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Endpoints receive selected events across all sites. Choose JSON, Slack, or Teams and optionally sign requests.
                </p>
              </div>
            </div>
            {canEdit && (
              <button
                type="button"
                disabled={webhookBusy}
                onClick={() => {
                  if (showWebhookForm && !editingWebhookId) {
                    if (webhookDirty) {
                      setPendingWebhookSwitch({ kind: 'new' });
                    } else {
                      resetWebhookForm();
                    }
                  } else if (webhookDirty) {
                    setPendingWebhookSwitch({ kind: 'new' });
                  } else {
                    resetWebhookForm();
                    setShowWebhookForm(true);
                  }
                }}
                className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] font-medium whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add Webhook</span>
              </button>
            )}
          </div>

          {(webhookError || webhookNotice) && (
            <div ref={webhookFeedback} tabIndex={-1}
              className="glass-notice flex flex-wrap items-center gap-2 rounded-[12px] p-3">
              {webhookError ? <span role="alert" className="text-red-800 dark:text-red-200">{webhookError.message}</span>
                : <span role="status">{webhookNotice}</span>}
              {webhookError?.staleId !== undefined && (
                <button type="button" disabled={webhookBusy} className="glass-btn-secondary rounded-[9px] px-3 py-2"
                  onClick={() => void reloadWebhook(webhookError.staleId!)}>
                  {reloadingWh ? 'Reloading…' : editingWebhookId === webhookError.staleId && webhookDirty
                    ? 'Discard webhook edits and reload' : 'Reload webhook'}
                </button>
              )}
            </div>
          )}

          {pendingWebhookSwitch && (
            <div role="alert" className="px-3.5 py-2.5 rounded-[12px] border border-amber-400/50 bg-amber-500/10 text-amber-950 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2">
              <span>You have unsaved webhook changes. Discard them?</span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPendingWebhookSwitch(null)}
                  className="glass-btn-secondary px-2.5 py-1 rounded-[8px] text-[11px] font-medium"
                >
                  Keep editing
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = pendingWebhookSwitch;
                    if (next.kind === 'edit') {
                      applyEditWebhook(next.webhook);
                    } else if (showWebhookForm && !editingWebhookId) {
                      resetWebhookForm();
                    } else {
                      resetWebhookForm();
                      setShowWebhookForm(true);
                    }
                  }}
                  className="px-2.5 py-1 rounded-[8px] bg-red-600 text-white text-[11px] font-semibold"
                >
                  Discard &amp; switch
                </button>
              </div>
            </div>
          )}

          {showWebhookForm && canEdit && (
            <form aria-label="Webhook settings" onSubmit={handleSaveWebhook} className="glass-subsurface border border-[var(--glass-line)] rounded-[12px] p-3.5 space-y-3">
              <fieldset disabled={webhookBusy || !!pendingWebhookSwitch} className="space-y-3 min-w-0">
              <div className="grid grid-cols-1 @min-[350px]:grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Name</span>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    ref={webhookName}
                    placeholder="NOC Teams Channel"
                    value={whName}
                    onChange={(e) => setWhName(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[9px]"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Format</span>
                  <select
                    value={whFormat}
                    onChange={(e) => setWhFormat(e.target.value as 'json' | 'slack' | 'teams')}
                    className="glass-input px-2.5 py-1.5 rounded-[9px]"
                  >
                    <option value="json">Generic JSON (HMAC-SHA256)</option>
                    <option value="slack">Slack Webhook</option>
                    <option value="teams">Microsoft Teams</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 @min-[350px]:col-span-2">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Endpoint URL (https://)</span>
                  <input
                    type="url"
                    required
                    maxLength={1000}
                    placeholder="https://hooks.slack.com/services/…"
                    value={whUrl}
                    onChange={(e) => setWhUrl(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[9px] font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1 @min-[350px]:col-span-2">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">
                    Signing secret (optional; falls back to SMDR_WEBHOOK_SECRET env)
                  </span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    disabled={savingWh || whClearSecret}
                    placeholder={
                      whClearSecret
                        ? 'Stored signing secret will be cleared on save'
                        : editingWebhookId
                          ? 'Leave blank to keep existing secret'
                          : 'Optional HMAC signing secret'
                    }
                    value={whSecret}
                    onChange={(e) => {
                      const next = e.target.value;
                      setWhSecret(next);
                      if (next) setWhClearSecret(false);
                    }}
                    className="glass-input px-2.5 py-1.5 rounded-[9px] disabled:opacity-60"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                {EVENT_OPTIONS.map((ev) => (
                  <label key={ev.key} className="inline-flex items-center gap-1.5 cursor-pointer text-[11px]">
                    <input
                      type="checkbox"
                      checked={whEvents.includes(ev.key)}
                      onChange={() => toggleEvent(ev.key)}
                    />
                    <span>{ev.label}</span>
                  </label>
                ))}
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] ml-auto font-medium">
                  <input
                    type="checkbox"
                    checked={whEnabled}
                    onChange={(e) => setWhEnabled(e.target.checked)}
                  />
                  <span>Enabled</span>
                </label>
              </div>

              {(editingWebhook?.secretSource === 'stored' || editingWebhook?.secretSource === 'unavailable') && (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                  <input
                    type="checkbox"
                    checked={whClearSecret}
                    disabled={savingWh}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setWhClearSecret(checked);
                      if (checked) setWhSecret('');
                    }}
                  />
                  <span>Clear stored signing secret and use the server default, if configured</span>
                </label>
              )}

              {editingWebhookId && <p className="app-muted">Changing the URL stops outstanding deliveries. Removing an event stops its outstanding deliveries.</p>}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button type="button" disabled={savingWh} onClick={resetWebhookForm} className="glass-btn-secondary px-3 py-1 rounded-[9px] disabled:opacity-60">
                  Cancel
                </button>
                <button type="submit" disabled={savingWh} className="glass-btn-primary px-3 py-1 rounded-[9px] font-semibold disabled:opacity-60">
                  {savingWh ? 'Saving…' : editingWebhookId ? 'Save Changes' : 'Create Webhook'}
                </button>
              </div>
              </fieldset>
            </form>
          )}

          <div className="divide-y divide-[var(--glass-line)] flex-1">
            {webhooks.length === 0 ? (
              <div className="py-6 text-center text-slate-500 dark:text-slate-400">
                No webhooks configured yet. Add a JSON, Slack, or Microsoft Teams endpoint to receive alerts.
              </div>
            ) : (
              webhooks.map((wh) => (
                <div key={wh.id} role="group" aria-label={wh.name} className="py-3 flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 basis-48 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
                      <span className="min-w-0">{wh.name}</span>
                      <span className="text-[11px] font-mono uppercase text-slate-500 dark:text-slate-400">
                        {wh.format}
                      </span>
                      <span className={`text-[11px] ${wh.enabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'}`}>
                        {wh.enabled ? 'Active' : 'Paused'}
                      </span>
                    </div>
                    <div title={wh.url} className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {wh.url}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Events: {wh.events.join(', ')} · Secret:{' '}
                      {wh.secretSource === 'stored' ? 'Saved' : wh.secretSource === 'env' ? 'Env' : wh.secretSource === 'unavailable' ? 'Unavailable' : 'None'}
                    </div>
                    {wh.secretSource === 'unavailable' && (
                      <p role="alert" className="text-red-700 dark:text-red-300">
                        Delivery blocked. Restore the server key or edit this webhook to replace the signing secret.
                      </p>
                    )}
                  </div>
                  {canEdit && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={webhookBusy || !!pendingWebhookSwitch || (editingWebhookId === wh.id && webhookDirty)}
                        aria-label={`Test webhook ${wh.name}`}
                        onClick={() => handleTestWebhook(wh)}
                        className="glass-btn-secondary px-2 py-1 rounded-[8px] text-[11px] disabled:opacity-50"
                      >
                        {testingWhId === wh.id ? 'Testing…' : 'Test'}
                      </button>
                      <button
                        type="button"
                        disabled={webhookBusy || !!pendingWebhookSwitch}
                        aria-label={`Edit webhook ${wh.name}`}
                        onClick={() => startEditWebhook(wh)}
                        className="glass-btn-secondary px-2 py-1 rounded-[8px] text-[11px] disabled:opacity-50"
                      >
                        Edit
                      </button>
                      {confirmDeleteWhId === wh.id ? (
                        <>
                          <button
                            type="button"
                            disabled={webhookBusy || !!pendingWebhookSwitch}
                            onClick={() => handleDeleteWebhook(wh)}
                            className="px-2 py-1 rounded-[8px] bg-red-600 text-white text-[11px] font-semibold disabled:opacity-60"
                          >
                            {deletingWhId === wh.id ? 'Deleting…' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            disabled={deletingWhId !== null}
                            onClick={() => setConfirmDeleteWhId(null)}
                            className="glass-btn-secondary px-2 py-1 rounded-[8px] text-[11px] disabled:opacity-60"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={webhookBusy || !!pendingWebhookSwitch}
                          onClick={() => setConfirmDeleteWhId(wh.id)}
                          className="glass-btn-secondary p-1 rounded-[8px] text-red-700 dark:text-red-300 disabled:opacity-50"
                          aria-label={`Delete webhook ${wh.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
