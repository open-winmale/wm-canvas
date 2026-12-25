export class ApiError extends Error {
  status: number;
  code?: string;
  hint?: string;
  retryable?: boolean;
  detail?: any;

  constructor(message: string, status: number, detail?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.code = detail?.code;
    this.hint = detail?.hint;
    this.retryable = typeof detail?.retryable === 'boolean' ? detail.retryable : undefined;
  }
}

export async function requestJson<T = any>(
  path: string,
  options: RequestInit & { signal?: AbortSignal } = {},
): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const detail = body?.detail ?? body;
    const msg = typeof detail === 'object' && detail?.message ? detail.message : (typeof detail === 'string' ? detail : `HTTP ${res.status}`);
    throw new ApiError(msg, res.status, detail);
  }
  return body as T;
}

export const apiGet = <T = any>(path: string, signal?: AbortSignal) => requestJson<T>(path, { signal });

export const apiPost = <T = any>(path: string, body?: any, signal?: AbortSignal) =>
  requestJson<T>(path, { method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined, signal });

export const apiPut = <T = any>(path: string, body?: any) =>
  requestJson<T>(path, { method: 'PUT', body: body !== undefined ? JSON.stringify(body) : undefined });

export const apiPatch = <T = any>(path: string, body?: any) =>
  requestJson<T>(path, { method: 'PATCH', body: body !== undefined ? JSON.stringify(body) : undefined });

export const apiDelete = <T = any>(path: string) => requestJson<T>(path, { method: 'DELETE' });
