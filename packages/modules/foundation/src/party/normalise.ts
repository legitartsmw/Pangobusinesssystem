/** Normalisers for party contact data. They return `null` (never throw) for unusable input. */

const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Normalises a phone number to E.164. Accepts international (`+265…`, `00265…`) and national
 * (`0999…`) formats; a national number needs the organisation's country calling code (`+265`).
 * This checks shape, not whether the number is allocated: per-country length rules arrive
 * with a numbering-plan library if one is ever needed.
 */
export function normalisePhone(raw: string, callingCode: string | null): string | null {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(cleaned)) return null;
  let candidate: string;
  if (cleaned.startsWith('+')) candidate = cleaned;
  else if (cleaned.startsWith('00')) candidate = `+${cleaned.slice(2)}`;
  else if (cleaned.startsWith('0') && callingCode) candidate = `${callingCode}${cleaned.slice(1)}`;
  else return null; // national format without a known country: ambiguous
  return E164.test(candidate) ? candidate : null;
}

export function normaliseEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  // Pragmatic shape check; delivery is the only real validation.
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email) && email.length <= 254 ? email : null;
}

/** Upper-case, spaces and dashes removed, so "tpin 123-45" and "TPIN12345" are the same id. */
export function normaliseTaxId(raw: string): string | null {
  const id = raw
    .trim()
    .toUpperCase()
    .replace(/[\s\-/]/g, '');
  return /^[A-Z0-9.]{1,40}$/.test(id) ? id : null;
}
