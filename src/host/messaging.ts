// Chrome native messaging: each message is JSON in UTF-8 after its length in BYTES (not characters) as 4 little-endian bytes.
// https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
import type { Readable, Writable } from 'node:stream';

const MAX_IN = 2 * 1024 * 1024;

export async function* readMessages(from: Readable): AsyncGenerator<unknown> {
  let buffer = Buffer.alloc(0);
  for await (const chunk of from) {
    buffer = Buffer.concat([buffer, chunk as Buffer]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length > MAX_IN) throw new Error('message too long');
      if (buffer.length < 4 + length) break;
      const text = buffer.subarray(4, 4 + length).toString('utf8');
      buffer = buffer.subarray(4 + length);
      yield JSON.parse(text);
    }
  }
}

export function writeMessage(to: Writable, message: unknown): void {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  to.write(Buffer.concat([head, body]));
}
