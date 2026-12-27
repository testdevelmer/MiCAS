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
