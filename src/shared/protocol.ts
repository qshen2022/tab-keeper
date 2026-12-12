// Messages between the extension and the local helper. The helper can do these few things and nothing else.
import type { Grouping, GroupingRequest } from './grouping.ts';

export const HOST_NAME = 'com.tabkeeper.helper';

export type ErrorCode =
  | 'not-installed'     // Chrome could not start the helper
  | 'not-signed-in'
  | 'plan-not-enabled'  // signed in, but the person did not allow use of their ChatGPT plan
  | 'wrong-account'
  | 'declined'
  | 'usage-limit'
  | 'not-eligible'
  | 'unavailable'
  | 'offline'
  | 'timeout'
  | 'bad-answer'
  | 'rejected'
  | 'cancelled'
  | 'internal';

export type Status = { version: string; signedIn: boolean; planEnabled: boolean; email: string | null };
export type Model = { slug: string; name: string };

export type Calls = {
  status: { args: object; result: Status };
  signIn: { args: { newAccount: boolean }; result: Status };
  signOut: { args: object; result: Status & { revoked: boolean } };
  models: { args: object; result: { models: Model[] } };
  group: { args: { model: string | null; request: GroupingRequest }; result: { grouping: Grouping; model: string } };
};
export type CallName = keyof Calls;

export type ToHelper = { id: number; type: CallName } & Record<string, unknown>;
export type FromHelper =
  | { id: number; event: 'open-url'; url: string }
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: ErrorCode; detail?: string };

export class TabKeeperError extends Error {
  readonly code: ErrorCode;
  readonly detail: string | undefined;
  constructor(code: ErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.detail = detail;
  }
}
