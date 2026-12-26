/** Accepts a Buffer, a Uint8Array or a BSON Binary (which has a `buffer` property). */
export function toBuffer(input: unknown): Buffer {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input);
  if (typeof input === 'object' && input !== null) {
    const inner = (input as { buffer?: unknown }).buffer;
    if (inner instanceof Uint8Array) return Buffer.from(inner);
  }
  throw new TypeError('Expected binary data');
}
