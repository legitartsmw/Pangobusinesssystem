import { randomBytes } from 'node:crypto';

// UUIDv7 (RFC 9562): 48-bit Unix-ms timestamp + 12-bit monotonic counter + random.
// Time-ordered ids keep B-tree inserts local and can be generated offline by clients (ADR-0010).
// The counter guarantees strictly increasing ids within one process, even inside one
// millisecond or if the wall clock steps backwards.
let lastMs = -1;
let counter = 0;

const seedCounter = () => randomBytes(2).readUInt16BE(0) & 0x7ff; // leave headroom below 0xfff

export function uuidv7(nowMs: number = Date.now()): string {
  let ms = nowMs;
  if (ms > lastMs) {
    lastMs = ms;
    counter = seedCounter();
  } else {
    counter += 1;
    if (counter > 0xfff) {
      lastMs += 1;
      counter = seedCounter();
    }
    ms = lastMs;
  }

  const bytes = Buffer.alloc(16);
  bytes.writeUIntBE(ms, 0, 6);
  bytes[6] = 0x70 | (counter >> 8);
  bytes[7] = counter & 0xff;
  randomBytes(8).copy(bytes, 8);
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // RFC 4122 variant

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID_PATTERN.test(value);

/** Milliseconds since epoch embedded in a UUIDv7. */
export function uuidv7Timestamp(id: string): number {
  if (!isUuid(id) || id[14] !== '7') throw new Error('Not a UUIDv7');
  return parseInt(id.replace(/-/g, '').slice(0, 12), 16);
}
