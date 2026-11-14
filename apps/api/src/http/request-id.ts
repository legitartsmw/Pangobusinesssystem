import { uuidv7 } from '@sme/kernel';

// A caller-supplied id is honoured only if it is short and made of safe characters, so it
// can never inject log lines or headers. Anything else is replaced.
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function resolveRequestId(header: string | string[] | undefined): string {
  const candidate = Array.isArray(header) ? header[0] : header;
  if (candidate !== undefined && SAFE_REQUEST_ID.test(candidate)) return candidate;
  return `req_${uuidv7().replace(/-/g, '')}`;
}
