import { TabKeeperError } from '../shared/protocol.ts';

/** fetch, but every failure to get a reply becomes one of our own error codes. */
export async function request(url: string, init: RequestInit, timeoutMs: number, cancel?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout });
  } catch {
    throw lostConnection(timeout, cancel);
  }
}

export function lostConnection(timeout?: AbortSignal, cancel?: AbortSignal): TabKeeperError {
  return new TabKeeperError(cancel?.aborted ? 'cancelled' : timeout?.aborted ? 'timeout' : 'offline');
}

/** The machine-readable code from an error reply. Server messages are not passed on, since they can quote what was sent. */
export function errorCode(body: unknown): string {
  const error = (body as { error?: unknown } | null)?.error;
  const code = typeof error === 'string' ? error : (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[\w.-]{1,80}$/.test(code) ? code : '';
}
