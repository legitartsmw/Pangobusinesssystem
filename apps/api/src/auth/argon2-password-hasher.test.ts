import { describe, expect, it } from 'vitest';
import { ARGON2_PARAMS, Argon2PasswordHasher } from './argon2-password-hasher.js';

const hasher = new Argon2PasswordHasher();

describe('Argon2PasswordHasher', () => {
  it('produces Argon2id hashes with the required parameters and a unique salt each time', async () => {
    const a = await hasher.hash('vermilion-harbour-tractor-81');
    const b = await hasher.hash('vermilion-harbour-tractor-81');
    expect(a).toMatch(
      new RegExp(
        `^\\$argon2id\\$v=19\\$m=${ARGON2_PARAMS.memoryCost},t=${ARGON2_PARAMS.timeCost},p=${ARGON2_PARAMS.parallelism}\\$`,
      ),
    );
    expect(a).not.toBe(b);
    expect(a).not.toContain('vermilion');
  });

  it('verifies the right password and rejects wrong ones', async () => {
    const hash = await hasher.hash('vermilion-harbour-tractor-81');
    expect(await hasher.verify(hash, 'vermilion-harbour-tractor-81')).toBe(true);
    expect(await hasher.verify(hash, 'vermilion-harbour-tractor-82')).toBe(false);
    expect(await hasher.verify(hash, '')).toBe(false);
  });

  it('treats malformed or foreign hashes as a failed login, never an exception', async () => {
    for (const bad of ['', 'not-a-hash', '$2b$12$abcdefghijklmnopqrstuv', '$argon2id$garbage']) {
      expect(await hasher.verify(bad, 'whatever-password-1')).toBe(false);
    }
  });

  it('asks for a rehash only when parameters are weaker or the algorithm differs', async () => {
    expect(hasher.needsRehash(await hasher.hash('vermilion-harbour-tractor-81'))).toBe(false);
    expect(hasher.needsRehash('$argon2id$v=19$m=4096,t=2,p=1$c29tZXNhbHQ$aGFzaA')).toBe(true);
    expect(hasher.needsRehash('$argon2id$v=19$m=19456,t=1,p=1$c29tZXNhbHQ$aGFzaA')).toBe(true);
    expect(hasher.needsRehash('$argon2i$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$aGFzaA')).toBe(true);
    expect(hasher.needsRehash('$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$aGFzaA')).toBe(false);
  });
});
