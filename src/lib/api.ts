let sessionGeneration = 0;
let memoryToken: string | null = null;
let reauthHandler: (() => void) | null = null;
let unauthorizedHandler: (() => void) | null = null;

// getRandomValues also works on installations served over a local HTTP network.
export function newRequestKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function setAuthToken(token: string | null): void {
  // A cookie-only session and a signed-out workspace both have a null token.
  sessionGeneration++;
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function setReauthenticationHandler(handler: (() => void) | null): void {
  reauthHandler = handler;
}

function checkSession(generation: number) {
  if (generation !== sessionGeneration) throw new DOMException('Session changed', 'AbortError');
}

function handleUnauthorizedIfNeeded(status: number, url: string): void {
  const path = url.split('?')[0];
  if (status === 401 && !['/api/v1/auth/login', '/api/v1/auth/bootstrap', '/api/v1/auth/me'].includes(path)) {
    setAuthToken(null);
    unauthorizedHandler?.();
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly field?: string,
    readonly mfaRequired?: boolean,
    readonly reauthRequired?: boolean,
  ) {
    super(message);
  }
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const generation = sessionGeneration;
  const headers = new Headers(options.headers);
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'MiCAS');
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { credentials: 'same-origin', ...options, headers });
  checkSession(generation);
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({})) as {
      error?: unknown;
      issues?: { path?: unknown[] }[];
      mfaRequired?: boolean;
      reauthRequired?: boolean;
      verificationFailed?: boolean;
    };
    checkSession(generation);
    // A failed second check leaves the authenticated workspace intact.
    if (errBody?.verificationFailed !== true) handleUnauthorizedIfNeeded(res.status, url);
    if (res.status === 403 && errBody?.reauthRequired === true) reauthHandler?.();
    const fallback = res.status === 413 ? 'Request too large. Send fewer records or choose a smaller file.' : `Request failed (${res.status})`;
    const field = errBody?.issues?.[0]?.path?.[0];
    throw new ApiError(
      res.status,
      typeof errBody?.error === 'string' && errBody.error.trim() ? errBody.error : fallback,
      typeof field === 'string' ? field : undefined,
      errBody?.mfaRequired === true,
      errBody?.reauthRequired === true,
    );
  }
  const result = await res.json() as T;
  checkSession(generation);
  return result;
}

// A proxy can return an HTML sign-in page with HTTP 200. Check the file
// envelope and a small prefix, leaving full integrity checks to restore.
async function matchesDownload(blob: Blob, name: string): Promise<boolean> {
  if (!blob.size) return false;
  const type = blob.type.split(';')[0].trim();
  if (type === 'text/html' || type === 'application/xhtml+xml') return false;
  const extension = name.split('.').pop()?.toLowerCase();
  const header = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
  if (extension === 'gz') return header[0] === 0x1f && header[1] === 0x8b;
  const prefix = new TextDecoder().decode(header);
  switch (extension) {
    case 'enc':
      return blob.size >= 32 && prefix.startsWith('Salted__');
    case 'db':
    case 'sqlite':
    case 'sqlite3':
      return prefix.startsWith('SQLite format 3\0');
    case 'xlsx':
      return prefix.startsWith('PK\x03\x04');
    case 'pdf':
      return prefix.startsWith('%PDF-');
    case 'json':
      return prefix.trimStart().startsWith('{') || prefix.trimStart().startsWith('[');
    case 'csv':
      return type === 'text/csv' && !/^\s*<(?:!doctype|html)\b/i.test(prefix);
    default:
      return type !== 'application/json';
  }
}

export async function apiDownload(url: string, fallbackName: string, signal?: AbortSignal): Promise<void> {
  const generation = sessionGeneration;
  const headers = new Headers();
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  headers.set('X-Requested-With', 'MiCAS');
  const res = await fetch(url, { credentials: 'same-origin', headers, signal });
  checkSession(generation);
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({})) as { error?: unknown };
    checkSession(generation);
    handleUnauthorizedIfNeeded(res.status, url);
    throw new ApiError(res.status, typeof errBody?.error === 'string' && errBody.error.trim() ? errBody.error : `Download failed (${res.status})`);
  }
  if (res.status !== 200 || res.headers.has('content-range') ||
      !/^attachment(?:\s*;|$)/i.test(res.headers.get('content-disposition') ?? '')) {
    await res.body?.cancel().catch(() => {});
    throw new Error('Download failed. The server did not return a complete file.');
  }
  const blob = await res.blob();
  const valid = await matchesDownload(blob, fallbackName);
  checkSession(generation);
  signal?.throwIfAborted();
  if (!valid) throw new Error('Download failed. The file was empty or in an unexpected format.');
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = fallbackName;
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
  }
}

export function formatPhp(centavos: number): string {
  const safeCentavos = Number.isFinite(centavos) && centavos !== 0 ? centavos : 0;
  return `₱${(safeCentavos / 100).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatDuration(sec: number): string {
  const safeSec = Number.isFinite(sec) ? Math.max(0, Math.round(sec)) : 0;
  const h = Math.floor(safeSec / 3600);
  const m = Math.floor((safeSec % 3600) / 60);
  const s = safeSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.replace('T', ' ').slice(0, 19);
}
