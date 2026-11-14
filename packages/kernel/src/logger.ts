import { systemClock } from './clock.js';
import type { Clock } from './clock.js';
import { getRequestContext } from './request-context.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export const REDACTED = '[REDACTED]';

// Keys are compared lowercased with non-alphanumerics removed, so `Set-Cookie`, `api_key`
// and `apiKey` are all caught. Over-redaction is the safe failure mode.
const SENSITIVE_KEY =
  /(password|passwd|secret|token|authorization|cookie|apikey|privatekey|credential|sessionid)/;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi;
const MAX_DEPTH = 6;

/** True for keys that must never appear in logs or event payloads (password, token, secret...). */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

function scrubString(value: string): string {
  return value.replace(URL_CREDENTIALS, `$1${REDACTED}@`);
}

export function redact(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return scrubString(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? String(value) : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';
  seen.add(value);

  if (value instanceof Error) {
    const extra = value as Error & { code?: unknown };
    return {
      name: value.name,
      message: scrubString(value.message),
      ...(extra.code !== undefined ? { code: redact(extra.code, depth + 1, seen) } : {}),
      stack: value.stack === undefined ? undefined : scrubString(value.stack),
    };
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1, seen));

  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = isSensitiveKey(key) ? REDACTED : redact(inner, depth + 1, seen);
  }
  return out;
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  /** Receives one JSON line per entry. Defaults to stdout/stderr by level. */
  sink?: (line: string, level: LogLevel) => void;
  clock?: Clock;
  bindings?: Record<string, unknown>;
}

const defaultSink = (line: string, level: LogLevel): void => {
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
};

/** Structured JSON logger with redaction. Picks up the request id from the ambient request context. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const threshold = LEVEL_ORDER[options.level ?? 'info'];
  const sink = options.sink ?? defaultSink;
  const clock = options.clock ?? systemClock;
  const bindings = options.bindings ?? {};

  const write = (level: LogLevel, message: string, fields?: Record<string, unknown>): void => {
    if (LEVEL_ORDER[level] < threshold) return;
    const requestId = getRequestContext()?.requestId;
    const entry = {
      ...(redact({ ...bindings, ...fields }) as Record<string, unknown>),
      level,
      time: clock.now().toISOString(),
      msg: scrubString(message),
      ...(requestId === undefined ? {} : { requestId }),
    };
    sink(JSON.stringify(entry), level);
  };

  return {
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
    child: (extra) => createLogger({ ...options, bindings: { ...bindings, ...extra } }),
  };
}
