import { ErrorEnvelope } from '@sme/contracts';

/** Error from the API's standard envelope, with per-field details when present. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: Array<{ path?: string; code: string; message: string }> = [],
  ) {
    super(message);
  }
}

// The CSRF token lives in memory only (never localStorage); the session itself is an HttpOnly cookie.
let csrfToken: string | null = null;
export const setCsrfToken = (token: string | null): void => {
  csrfToken = token;
};

interface Options {
  body?: unknown;
  headers?: Record<string, string>;
  /** Sends a fresh Idempotency-Key so a retry of this command cannot run twice. */
  idempotent?: boolean;
  etag?: string;
}

export async function api<T>(method: string, path: string, options: Options = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  if (options.idempotent) headers['idempotency-key'] = crypto.randomUUID();
  if (options.etag) headers['if-match'] = options.etag;

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const json: unknown = text ? JSON.parse(text) : undefined;
  if (!response.ok) {
    const envelope = ErrorEnvelope.safeParse(json);
    if (envelope.success) {
      throw new ApiError(response.status, envelope.data.error.message, envelope.data.error.details);
    }
    throw new ApiError(response.status, `Request failed (${response.status}).`);
  }
  return json as T;
}
