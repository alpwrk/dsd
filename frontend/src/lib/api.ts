export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Don't treat a 401 as an expired session (e.g. a wrong sudo password). */
  suppressUnauthorized?: boolean;
}

function extractErrorMessage(status: number, statusText: string, text: string): string {
  const fallback = statusText || `Request failed (${status})`;
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === 'string') return parsed;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      for (const key of ['error', 'message', 'detail', 'msg']) {
        const v = obj[key];
        if (typeof v === 'string' && v.trim()) return v;
      }
    }
  } catch {
    // Plain-text error body
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, signal, headers = {}, suppressUnauthorized = false } = options;
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    signal,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }

  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('Unable to reach the DSD backend. Is the server running?', 0);
  }

  if (!res.ok) {
    let text = '';
    try {
      text = await res.text();
    } catch {
      // ignore
    }
    const message = extractErrorMessage(res.status, res.statusText, text);
    if (res.status === 401 && !suppressUnauthorized && !path.startsWith('/api/auth/')) {
      window.dispatchEvent(new CustomEvent('dsd:unauthorized'));
    }
    throw new ApiError(message, res.status);
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json') || text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text) as T;
    } catch {
      // fall through
    }
  }
  return text as unknown as T;
}

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'Something went wrong';
}

export function errStatus(err: unknown): number | null {
  return err instanceof ApiError ? err.status : null;
}
