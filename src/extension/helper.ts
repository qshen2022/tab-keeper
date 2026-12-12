// Talks to the local helper. Each call starts the helper and closes it again when the answer is in.
import { HOST_NAME, TabKeeperError } from '../shared/protocol.ts';
import type { CallName, Calls, FromHelper, ToHelper } from '../shared/protocol.ts';

export function callHelper<N extends CallName>(type: N, args: Calls[N]['args'], on: { url?: (url: string) => void; cancel?: AbortSignal } = {}): Promise<Calls[N]['result']> {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(HOST_NAME);   // an open port also keeps this service worker alive
    const finish = (end: () => void) => { port.disconnect(); end(); };
    port.onMessage.addListener((m: FromHelper) => {
      if ('event' in m) on.url?.(m.url);
      else if (m.ok) finish(() => resolve(m.result as Calls[N]['result']));
      else finish(() => reject(new TabKeeperError(m.error, m.detail)));
    });
    port.onDisconnect.addListener(() => {
      const why = chrome.runtime.lastError?.message ?? '';
      reject(/not found|failed to start/i.test(why) ? new TabKeeperError('not-installed') : new TabKeeperError('internal', why));
    });
    on.cancel?.addEventListener('abort', () => finish(() => reject(new TabKeeperError('cancelled'))), { once: true });
    port.postMessage({ id: 1, type, ...args } satisfies ToHelper);
  });
}
