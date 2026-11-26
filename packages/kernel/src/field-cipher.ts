import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export class DecryptionError extends Error {
  constructor(message = 'The encrypted value could not be decrypted.') {
    super(message);
    this.name = 'DecryptionError';
  }
}

const VERSION = 'v1';
const KEY_ID = /^[a-z0-9]{1,16}$/;

/**
 * Application-level encryption of individual fields (AES-256-GCM). A value is bound to a context
 * string (for example the organisation and record it belongs to), so a ciphertext copied to another
 * row or tenant fails to decrypt. Keys carry an id, so a new key can be introduced while old rows
 * stay readable; `needsRotation` finds rows still on an old key.
 *
 * Token format: `v1.<keyId>.<iv>.<tag>.<ciphertext>` (base64url parts).
 */
export class FieldCipher {
  private constructor(
    private readonly keys: ReadonlyMap<string, Buffer>,
    private readonly currentId: string,
  ) {}

  /**
   * `config` is `id:base64key[,id:base64key…]`; the FIRST key encrypts, all of them decrypt.
   * Keys are 32 random bytes, for example `openssl rand -base64 32`.
   */
  static fromConfig(config: string): FieldCipher {
    const keys = new Map<string, Buffer>();
    for (const entry of config
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean)) {
      const [id, material] = entry.split(':');
      if (!id || !KEY_ID.test(id))
        throw new Error('Encryption key id must be 1-16 lowercase letters or digits.');
      if (keys.has(id)) throw new Error('Duplicate encryption key id.');
      const key = Buffer.from(material ?? '', 'base64');
      if (key.length !== 32)
        throw new Error('Each encryption key must be 32 bytes, base64 encoded.');
      keys.set(id, key);
    }
    const first = keys.keys().next();
    if (first.done) throw new Error('At least one encryption key is required.');
    return new FieldCipher(keys, first.value);
  }

  encrypt(plaintext: string, context: string): string {
    const key = this.keys.get(this.currentId) as Buffer;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(context));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return [VERSION, this.currentId, iv, cipher.getAuthTag(), ciphertext]
      .map((part, i) => (i < 2 ? (part as string) : (part as Buffer).toString('base64url')))
      .join('.');
  }

  decrypt(token: string, context: string): string {
    const [version, keyId, iv, tag, ciphertext] = token.split('.');
    const key = keyId ? this.keys.get(keyId) : undefined;
    if (version !== VERSION || !key || !iv || !tag || ciphertext === undefined)
      throw new DecryptionError();
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new DecryptionError();
    }
  }

  needsRotation(token: string): boolean {
    return token.split('.')[1] !== this.currentId;
  }
}
