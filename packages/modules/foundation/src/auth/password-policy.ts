import type { ErrorDetail } from '@sme/contracts';
import { normalizeEmail } from './tokens.js';

export const MIN_PASSWORD_LENGTH = 12;
/** Upper bound so a huge "password" cannot be used to burn CPU in the hasher. */
export const MAX_PASSWORD_LENGTH = 128;

/**
 * Breached-password hook (ADR-0008). The default is a small built-in list; production can plug
 * in a k-anonymity lookup (e.g. Have I Been Pwned) behind the same port.
 */
export interface PasswordBreachChecker {
  isBreached(password: string): Promise<boolean>;
}

const COMMON = [
  'password1234',
  'password12345',
  'password123456',
  'passw0rd1234',
  'qwertyuiop12',
  'qwertyuiop123',
  'qwerty123456',
  'qwertyuiopas',
  '123456789012',
  '1234567890123',
  '12345678901234',
  'abcdefghijkl',
  'iloveyou1234',
  'letmein12345',
  'welcome12345',
  'administrator',
  'changeme1234',
  'changemenow1',
  'adminadmin12',
  'admin1234567',
  'monkey123456',
  'dragon123456',
  'football1234',
  'baseball1234',
  'sunshine1234',
  'princess1234',
  'trustno1trustno1',
];

export class CommonPasswordChecker implements PasswordBreachChecker {
  private readonly common: ReadonlySet<string>;

  constructor(extra: readonly string[] = []) {
    this.common = new Set([...COMMON, ...extra].map((value) => value.toLowerCase()));
  }

  async isBreached(password: string): Promise<boolean> {
    return this.common.has(password.toLowerCase());
  }
}

/**
 * Checks a new password. Returns field details (never echoing the password); empty means
 * acceptable. Length is counted in characters, so passphrases and non-Latin scripts work.
 */
export async function checkPasswordPolicy(
  password: string,
  context: { email: string },
  breachChecker: PasswordBreachChecker,
): Promise<ErrorDetail[]> {
  const problems: ErrorDetail[] = [];
  const add = (code: string, message: string) => problems.push({ path: 'password', code, message });
  const characters = [...password];

  if (characters.length < MIN_PASSWORD_LENGTH) {
    add('password_too_short', `Use at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (characters.length > MAX_PASSWORD_LENGTH) {
    add('password_too_long', `Use at most ${MAX_PASSWORD_LENGTH} characters.`);
  }
  if (characters.length > 0 && new Set(characters).size === 1) {
    add('password_too_simple', 'Do not repeat a single character.');
  }

  const email = normalizeEmail(context.email);
  const localPart = email.split('@')[0] ?? '';
  const lowered = password.toLowerCase();
  if (lowered === email || (localPart.length >= 4 && lowered.includes(localPart))) {
    add('password_contains_email', 'Do not use your e-mail address in your password.');
  }

  if (problems.length === 0 && (await breachChecker.isBreached(password))) {
    add('password_breached', 'This password is too common or has appeared in a data breach.');
  }
  return problems;
}
