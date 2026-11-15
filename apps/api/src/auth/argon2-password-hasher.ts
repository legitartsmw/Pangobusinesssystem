import { hash, verify } from '@node-rs/argon2';
import type { PasswordHasher } from '@sme/foundation';

/**
 * Argon2id with the OWASP-recommended minimum (19 MiB memory, 2 iterations, 1 lane). Parameters
 * are encoded in each hash, so raising them later only requires `needsRehash` to say so: users
 * are upgraded transparently at their next login.
 */
export const ARGON2_PARAMS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/;

export class Argon2PasswordHasher implements PasswordHasher {
  hash(password: string): Promise<string> {
    return hash(password, ARGON2_PARAMS); // Argon2id is the library default
  }

  async verify(storedHash: string, password: string): Promise<boolean> {
    try {
      return await verify(storedHash, password);
    } catch {
      return false; // malformed hash: never a successful login, never an exception
    }
  }

  needsRehash(storedHash: string): boolean {
    const match = PHC.exec(storedHash);
    if (!match) return true;
    return (
      Number(match[1]) < ARGON2_PARAMS.memoryCost ||
      Number(match[2]) < ARGON2_PARAMS.timeCost ||
      Number(match[3]) < ARGON2_PARAMS.parallelism
    );
  }
}
