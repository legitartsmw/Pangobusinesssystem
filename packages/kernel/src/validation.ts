import type { ErrorDetail } from '@sme/contracts';
import type { ZodType, z } from 'zod';
import { ValidationError } from './errors.js';

interface IssueLike {
  readonly path: readonly PropertyKey[];
  readonly code: string;
  readonly message: string;
}

/** ['lines', 0, 'quantity'] -> 'lines[0].quantity' */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const segment of path) {
    if (typeof segment === 'number') out += `[${segment}]`;
    else out += out === '' ? String(segment) : `.${String(segment)}`;
  }
  return out;
}

export function zodIssuesToDetails(issues: readonly IssueLike[]): ErrorDetail[] {
  return issues.map((issue) => {
    const path = formatPath(issue.path);
    return path === ''
      ? { code: issue.code, message: issue.message }
      : { path, code: issue.code, message: issue.message };
  });
}

/** Validates untrusted input at a boundary; throws ValidationError (400) with field details. */
export function parseOrThrow<S extends ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new ValidationError(undefined, zodIssuesToDetails(result.error.issues));
}
