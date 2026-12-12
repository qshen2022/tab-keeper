import type { Readable, Writable } from 'node:stream';
import { checkRequest } from '../shared/grouping.ts';
import { TabKeeperError } from '../shared/protocol.ts';
import type { FromHelper } from '../shared/protocol.ts';
import { Auth } from './auth.ts';
import type { Endpoints } from './endpoints.ts';
import { readMessages, writeMessage } from './messaging.ts';
import { OpenAI } from './openai.ts';
import { Store } from './store.ts';

export type Options = { endpoints: Endpoints; dir: string; version: string; input: Readable; output: Writable };

/** Answers the extension until Chrome closes the connection. */
export async function serve({ endpoints, dir, version, input, output }: Options): Promise<void> {
  const auth = new Auth(endpoints, new Store(dir), version);
  const openai = new OpenAI(endpoints, auth);
  const closed = new AbortController();
  const send = (message: FromHelper) => { if (!closed.signal.aborted) writeMessage(output, message); };

  const handle = async (id: number, message: Record<string, unknown>): Promise<unknown> => {
    switch (message.type) {
      case 'status': return auth.status();
      case 'signIn': return auth.signIn(message.newAccount === true, url => send({ id, event: 'open-url', url }), closed.signal);
      case 'signOut': return auth.signOut();
      case 'models': return { models: await openai.models(closed.signal) };
      case 'group': {
        const request = checkRequest(message.request);
        if (!request.ok) throw new TabKeeperError('rejected', request.why);
        return openai.group(typeof message.model === 'string' ? message.model : null, request.value, closed.signal);
      }
      default: throw new TabKeeperError('rejected', 'unknown request');
    }
  };

  try {
    for await (const raw of readMessages(input)) {
      const message = raw as Record<string, unknown> | null;
      const id = message?.id;
      if (!message || typeof id !== 'number') continue;
      handle(id, message).then(
        result => send({ id, ok: true, result }),
        (e: unknown) => send(e instanceof TabKeeperError
          ? { id, ok: false, error: e.code, ...(e.detail ? { detail: e.detail } : {}) }
          : { id, ok: false, error: 'internal', detail: (e as Error)?.name }),
      );
    }
  } finally {
    closed.abort();
  }
}
