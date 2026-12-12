// Sign in with ChatGPT for open-source apps.
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { TabKeeperError } from '../shared/protocol.ts';
import type { Status } from '../shared/protocol.ts';
import type { Endpoints } from './endpoints.ts';
import { errorCode, request } from './http.ts';
import type { Account, Store, Tokens } from './store.ts';

const APP_NAME = 'tab-keeper';
const CALLBACK = '/auth/callback';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const SIGN_IN_MS = 10 * 60_000;
const NETWORK_MS = 30_000;
const REFRESH_EARLY_MS = 5 * 60_000;
const DEAD_TOKEN = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

const random = () => randomBytes(32).toString('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const hasPlan = (account: Account | null) => !!account?.tokens?.scopes.includes(PLAN_SCOPE);

type TokenReply = { access_token?: unknown; refresh_token?: unknown; id_token?: unknown; expires_in?: unknown; scope?: unknown };

export class Auth {
  private readonly at: Endpoints;
  private readonly store: Store;
  private readonly version: string;
  constructor(at: Endpoints, store: Store, version: string) {
    this.at = at;
    this.store = store;
    this.version = version;
  }

  async status(): Promise<Status> {
    const { account } = await this.store.read();
    return { version: this.version, signedIn: !!account?.tokens, planEnabled: hasPlan(account), email: account?.email ?? null };
  }

  async signIn(newAccount: boolean, openUrl: (url: string) => void, cancel: AbortSignal): Promise<Status> {
    const { hostId, account } = await this.store.read();
    const known = newAccount ? null : account;
    const state = random(), nonce = random(), verifier = random();
    const callback = await listen(state, cancel);
    try {
      const url = new URL(this.at.authorize);
      url.search = new URLSearchParams({
        ...(known ? { client_id: known.clientId } : { client_id: 'dynamic_agent_client', agent_name_hint: APP_NAME }),
        ...(known?.email ? { login_hint: known.email } : {}),
        // Asked for only when the person signed in before without allowing plan use and now chooses to.
        ...(known?.tokens && !hasPlan(known) ? { prompt: 'consent' } : {}),
        ext_agent_host_id: hostId,
        response_type: 'code',
        redirect_uri: callback.uri,
        scope: SCOPES,
        resource: this.at.resource,
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }).toString();
      openUrl(url.href);

      const reply = await callback.reply;
      if (reply.get('error')) throw new TabKeeperError(reply.get('error') === 'access_denied' ? 'declined' : 'rejected', errorCode({ error: reply.get('error') }));
      const code = reply.get('code');
      const issued = reply.get('client_id');
      if (known && issued && issued !== known.clientId) throw new TabKeeperError('wrong-account');
      const clientId = known?.clientId ?? issued;
      if (!code || !clientId || clientId === 'dynamic_agent_client') throw new TabKeeperError('rejected', 'incomplete_registration');

      const { tokens, idToken } = await this.askForTokens({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: callback.uri, resource: this.at.resource });
      const who = await this.readIdToken(idToken, clientId, nonce);
      if (known && known.subject !== who.subject) throw new TabKeeperError('wrong-account');
      await this.store.locked(() => this.store.saveAccount({ clientId, ...who, tokens }));
      return await this.status();
    } finally {
      callback.close();
    }
  }

  /** Ends the session at OpenAI, then forgets the tokens. The app registration is kept for the next sign-in. */
  async signOut(): Promise<Status & { revoked: boolean }> {
    const revoked = await this.store.locked(async () => {
      const { account } = await this.store.read();
      if (!account?.tokens) return true;
      const done = await this.revoke(account.clientId, account.tokens.refresh);
      await this.store.saveAccount({ ...account, tokens: null });
      return done;
    });
    return { ...(await this.status()), revoked };
  }

  /** `rejected` is a token the server just refused, so it must not be handed out again. */
  async accessToken(rejected?: string): Promise<string> {
    const usable = (t: Tokens) => t.access !== rejected && t.expiresAt - Date.now() > REFRESH_EARLY_MS;
    const now = signedIn((await this.store.read()).account);
    if (usable(now.tokens)) return now.tokens.access;
    return this.store.locked(async () => {
      const account = signedIn((await this.store.read()).account);   // another helper may have refreshed while we waited
      if (usable(account.tokens)) return account.tokens.access;
      try {
        const { tokens } = await this.askForTokens({ grant_type: 'refresh_token', client_id: account.clientId, refresh_token: account.tokens.refresh, resource: this.at.resource }, account.tokens.scopes);
        await this.store.saveAccount({ ...account, tokens });
        return tokens.access;
      } catch (e) {
        if (!(e instanceof TabKeeperError) || !DEAD_TOKEN.has(e.detail ?? '')) throw e;
        await this.store.saveAccount({ ...account, tokens: null });
        throw new TabKeeperError('not-signed-in');
      }
    });
  }

  private async askForTokens(form: Record<string, string>, oldScopes: string[] = []): Promise<{ tokens: Tokens; idToken: unknown }> {
    const r = await request(this.at.token, { method: 'POST', body: new URLSearchParams(form) }, NETWORK_MS);
    const body = await r.json().catch(() => null) as TokenReply | null;
    if (!r.ok) throw new TabKeeperError(r.status >= 500 ? 'unavailable' : 'rejected', errorCode(body) || `http_${r.status}`);
    if (typeof body?.access_token !== 'string' || typeof body.refresh_token !== 'string' || typeof body.expires_in !== 'number') throw new TabKeeperError('rejected', 'incomplete_token_reply');
    return {
      tokens: { access: body.access_token, refresh: body.refresh_token, expiresAt: Date.now() + body.expires_in * 1000, scopes: typeof body.scope === 'string' ? body.scope.split(' ') : oldScopes },
      idToken: body.id_token,
    };
  }

  private async readIdToken(token: unknown, clientId: string, nonce: string): Promise<{ subject: string; email: string | null }> {
    try {
      const { payload } = await jwtVerify(String(token), createRemoteJWKSet(new URL(this.at.jwks)), { issuer: this.at.issuer, audience: clientId, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'nonce'] });
      if (payload.nonce !== nonce) throw new Error('nonce');
      return { subject: payload.sub!, email: typeof payload.email === 'string' ? payload.email : null };
    } catch {
      throw new TabKeeperError('rejected', 'id_token');
    }
  }

  private async revoke(clientId: string, token: string): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await request(this.at.revoke, { method: 'POST', body: new URLSearchParams({ token, token_type_hint: 'refresh_token', client_id: clientId }) }, 5_000);
        if (r.ok) return true;
        if (r.status < 500) return false;
      } catch { /* try again */ }
      await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
    }
    return false;
  }
}

function signedIn(account: Account | null): Account & { tokens: Tokens } {
  if (!account?.tokens) throw new TabKeeperError('not-signed-in');
  if (!hasPlan(account)) throw new TabKeeperError('plan-not-enabled');
  return account as Account & { tokens: Tokens };
}

const PAGE = '<!doctype html><meta charset="utf-8"><title>tab-keeper</title><body style="font:16px system-ui;margin:20vh auto;max-width:24em;text-align:center"><p>You can close this tab and go back to tab-keeper.</p><p lang="zh">可以关掉这个页面，回到 tab-keeper。</p>';

/** Waits on this computer only for OpenAI to send the browser back. Replies that do not carry our `state` are ignored. */
async function listen(state: string, cancel: AbortSignal) {
  const { promise: reply, resolve, reject } = Promise.withResolvers<URLSearchParams>();
  reply.catch(() => {});   // it may fail before anyone is waiting for it
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const ours = req.method === 'GET' && url.pathname === CALLBACK && same(url.searchParams.get('state') ?? '', state);
    res.writeHead(ours ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", connection: 'close' });
    res.end(ours ? PAGE : '');
    if (ours) resolve(url.searchParams);
  });
  await new Promise<void>((ready, failed) => server.once('error', failed).listen(0, '127.0.0.1', ready));
  const timer = setTimeout(() => reject(new TabKeeperError('timeout')), SIGN_IN_MS);
  cancel.addEventListener('abort', () => reject(new TabKeeperError('cancelled')), { once: true });
  return {
    uri: `http://127.0.0.1:${(server.address() as AddressInfo).port}${CALLBACK}`,
    reply,
    close: () => { clearTimeout(timer); server.close(); },
  };
}
