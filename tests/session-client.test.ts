import { afterEach, expect, it, vi } from 'vitest';
import { apiDownload, apiFetch, getAuthToken, setAuthToken, setUnauthorizedHandler } from '../src/lib/api.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorizedHandler(null);
  setAuthToken(null);
});

it.each(['json', 'download'])('ignores a late %s rejection after changing sessions', async kind => {
  const expired = vi.fn();
  setUnauthorizedHandler(expired);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })));
  const pending = kind === 'json' ? apiFetch('/api/v1/organization') : apiDownload('/api/v1/reports/1/download', 'test.csv');
  setAuthToken('next');
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(getAuthToken()).toBe('next');
  expect(expired).not.toHaveBeenCalled();
});

it('drops data decoded after signing out, including cookie-only sessions', async () => {
  let finish!: (value: object) => void;
  const body = new Promise(resolve => { finish = resolve; });
  const json = vi.fn(() => body);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json }));
  const pending = apiFetch('/api/v1/organization');
  await vi.waitFor(() => expect(json).toHaveBeenCalled());
  setAuthToken(null);
  finish({ sites: [] });
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('handles session expiry during a password change without treating sign-in errors as expiry', async () => {
  const expired = vi.fn();
  setUnauthorizedHandler(expired);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
  await expect(apiFetch('/api/v1/auth/login')).rejects.toThrow();
  expect(expired).not.toHaveBeenCalled();
  await expect(apiFetch('/api/v1/auth/password')).rejects.toThrow();
  expect(expired).toHaveBeenCalledOnce();
});

it('explains a proxy upload limit even when the error response is HTML', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Too large</html>', { status: 413 })));
  await expect(apiFetch('/api/v1/smdr/import', { method: 'POST', body: new FormData() })).rejects.toThrow('smaller file');
});

it.each([
  ['backup.db.enc', 200, 'application/octet-stream', 'wrong file'],
  ['backup.db', 200, 'text/html', '<html>Gateway login</html>'],
  ['backup.db', 200, 'application/octet-stream', 'not a database'],
  ['audit.csv', 200, 'text/csv', ''],
  ['export.csv', 200, 'application/json', '{"error":"try again"}'],
  ['report.xlsx', 206, 'application/octet-stream', 'PK\x03\x04'],
  ['bundle.json.gz', 200, 'application/gzip', 'not gzip'],
  ['report.pdf', 200, 'application/pdf', '<html>Proxy error</html>'],
] as const)('rejects invalid %s responses (%i, %s) before creating a file', async (name, status, type, body) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, {
    status, headers: { 'Content-Type': type, 'Content-Disposition': 'attachment' },
  })));
  await expect(apiDownload('/api/v1/file', name)).rejects.toThrow(/download/i);
});

it('rejects a successful page response without an attachment', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('Login', { status: 200 })));
  await expect(apiDownload('/api/v1/file', 'report.csv')).rejects.toThrow(/download/i);
});

it('preserves the session on a failed verification but expires it on a real 401 at the same URL', async () => {
  const expired = vi.fn();
  setUnauthorizedHandler(expired);
  setAuthToken('current');
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ verificationFailed: true }, { status: 401 }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 })));
  const url = '/api/v1/auth/reauth';
  await expect(apiFetch(url)).rejects.toMatchObject({ status: 401 });
  expect(expired).not.toHaveBeenCalled();
  expect(getAuthToken()).toBe('current');
  await expect(apiFetch(url)).rejects.toMatchObject({ status: 401 });
  expect(expired).toHaveBeenCalledOnce();
  expect(getAuthToken()).toBeNull();
});
