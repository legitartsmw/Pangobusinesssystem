import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DecryptionError, FieldCipher } from './field-cipher.js';

const key = () => randomBytes(32).toString('base64');

describe('FieldCipher', () => {
  const cipher = FieldCipher.fromConfig(`k1:${key()}`);

  it('round-trips and never repeats a ciphertext', () => {
    const a = cipher.encrypt('1234567890', 'ctx');
    expect(a).not.toContain('1234567890');
    expect(cipher.decrypt(a, 'ctx')).toBe('1234567890');
    expect(cipher.encrypt('1234567890', 'ctx')).not.toBe(a);
    expect(cipher.decrypt(cipher.encrypt('', 'ctx'), 'ctx')).toBe('');
  });

  it('refuses a different context (another row or tenant) and tampering', () => {
    const token = cipher.encrypt('secret', 'org1:row1');
    expect(() => cipher.decrypt(token, 'org2:row1')).toThrow(DecryptionError);
    const parts = token.split('.');
    parts[4] = Buffer.from('tampered').toString('base64url');
    expect(() => cipher.decrypt(parts.join('.'), 'org1:row1')).toThrow(DecryptionError);
    expect(() => cipher.decrypt('garbage', 'x')).toThrow(DecryptionError);
  });

  it('keeps old rows readable after a key rotation and flags them', () => {
    const k1 = key();
    const old = FieldCipher.fromConfig(`k1:${k1}`).encrypt('v', 'c');
    const rotated = FieldCipher.fromConfig(`k2:${key()},k1:${k1}`);
    expect(rotated.decrypt(old, 'c')).toBe('v');
    expect(rotated.needsRotation(old)).toBe(true);
    expect(rotated.needsRotation(rotated.encrypt('v', 'c'))).toBe(false);
    expect(() => FieldCipher.fromConfig(`k2:${key()}`).decrypt(old, 'c')).toThrow(DecryptionError);
  });

  it('rejects bad configuration without echoing it', () => {
    expect(() => FieldCipher.fromConfig('')).toThrow(/required/);
    expect(() => FieldCipher.fromConfig('k1:c2hvcnQ=')).toThrow(/32 bytes/);
    expect(() => FieldCipher.fromConfig(`BAD ID:${key()}`)).toThrow(/key id/);
    const k = key();
    expect(() => FieldCipher.fromConfig(`a:${k},a:${k}`)).toThrow(/Duplicate/);
  });
});
