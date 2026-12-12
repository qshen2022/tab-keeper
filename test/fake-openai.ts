// A stand-in for OpenAI's sign-in and Responses API on this computer. It refuses anything the documentation does not allow.
// https://developers.openai.com/siwc/token-sharing-open-source
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Endpoints } from '../src/host/endpoints.ts';

const PLAN = 'chatgpt.tokens.use.direct';
const NOT_ALLOWED = ['background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata', 'moderation', 'multi_agent', 'prompt', 'prompt_cache_retention', 'safety_identifier', 'temperature', 'top_logprobs', 'top_p', 'truncation', 'user', 'previous_response_id'];

type Ask = { mode: 'organize' | 'place' | 'split'; tabs: { id: number; title: string; site: string }[]; groups: { key: string; name: string; examples: string[] }[] };
export type Behavior = {
  answer: (ask: Ask) => unknown;
  stream: null | ((answer: string) => object[]);   // replaces the normal stream of events
  grant: string[] | null;                          // scopes to grant instead of the requested ones
  claims: Record<string, unknown>;                 // overrides in the ID token
  forge: boolean;                                  // sign the ID token with the wrong key
  subject: string;
  refreshError: string | null;
  delayMs: number;
  revokeStatus: number;
};

export async function fakeOpenAI(behavior: Partial<Behavior> = {}) {
  const be: Behavior = { answer: ask => ({ existing: [], groups: [], other: ask.tabs.map(t => t.id) }), stream: null, grant: null, claims: {}, forge: false, subject: 'user-1', refreshError: null, delayMs: 0, revokeStatus: 200, ...behavior };
  const good = await generateKeyPair('RS256'), bad = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(good.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { clientId: string; challenge: string; redirect: string; nonce: string; scopes: string[] }>();
  const access = new Map<string, number>();        // token -> expiry
  const refresh = new Map<string, { clientId: string; scopes: string[] }>();
  const seen = { authorize: [] as URLSearchParams[], refreshes: 0, revoked: [] as string[], responses: [] as Record<string, any>[], asks: [] as Ask[], problems: [] as string[] };
  let base = '';

  const issue = (clientId: string, scopes: string[]) => {
    const a = `access-${randomUUID()}`, r = `refresh-${randomUUID()}`;
    access.set(a, Date.now() + 3600_000);
    refresh.set(r, { clientId, scopes });
    return { access_token: a, refresh_token: r, token_type: 'Bearer', expires_in: 3600, scope: scopes.join(' ') };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, base);
    const body = Buffer.concat(await Array.fromAsync(req as AsyncIterable<Buffer>)).toString('utf8');
    const json = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'x-request-id': 'req_test' }); res.end(JSON.stringify(value)); };
    const refuse = (status: number, code: string) => { seen.problems.push(code); json(status, { error: { code, message: 'private text that must not be shown' } }); };

    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });

    if (url.pathname === '/authorize') {
      const q = url.searchParams;
      seen.authorize.push(q);
      const fresh = q.get('client_id') === 'dynamic_agent_client', redirect = new URL(q.get('redirect_uri')!);
      const wrong = [
        fresh !== q.has('agent_name_hint') && 'agent_name_hint', !/^urn:uuid:[0-9a-f-]{36}$/.test(q.get('ext_agent_host_id') ?? '') && 'ext_agent_host_id',
        q.get('response_type') !== 'code' && 'response_type', (redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' || redirect.pathname !== '/auth/callback') && 'redirect_uri',
        q.get('resource') !== `${base}/v1` && 'resource', q.get('code_challenge_method') !== 'S256' && 'code_challenge_method', !q.get('state') && 'state', !q.get('nonce') && 'nonce',
        !['openid', 'profile', 'email', 'offline_access', 'resource.invoke', PLAN].every(s => q.get('scope')!.split(' ').includes(s)) && 'scope',
      ].filter(Boolean);
      if (wrong.length) return refuse(400, `bad_authorize_${wrong.join('_')}`);
      const code = randomUUID(), clientId = fresh ? `oaiapp_${randomUUID()}` : q.get('client_id')!;
      codes.set(code, { clientId, challenge: q.get('code_challenge')!, redirect: redirect.href, nonce: q.get('nonce')!, scopes: be.grant ?? q.get('scope')!.split(' ') });
      redirect.search = new URLSearchParams({ code, state: q.get('state')!, ...(fresh ? { client_id: clientId } : {}) }).toString();
      res.writeHead(302, { location: redirect.href });
      return res.end();
    }

    if (url.pathname === '/token') {
      const f = new URLSearchParams(body);
      if (f.get('resource') !== `${base}/v1`) return refuse(400, 'bad_resource');
      if (f.get('grant_type') === 'refresh_token') {
        seen.refreshes++;
        if (be.refreshError) return refuse(400, be.refreshError);
        const old = refresh.get(f.get('refresh_token')!);
        if (!old || old.clientId !== f.get('client_id')) return refuse(400, 'refresh_token_reused');
        refresh.delete(f.get('refresh_token')!);      // each one works once
        return json(200, issue(old.clientId, old.scopes));
      }
      const c = codes.get(f.get('code')!);
      codes.delete(f.get('code')!);
      if (!c || c.clientId !== f.get('client_id') || c.redirect !== f.get('redirect_uri') || createHash('sha256').update(f.get('code_verifier')!).digest('base64url') !== c.challenge) return refuse(400, 'invalid_grant');
      const now = Math.floor(Date.now() / 1000);
      const id = await new SignJWT({ iss: base, aud: c.clientId, sub: be.subject, email: 'made-up@example.com', nonce: c.nonce, iat: now, exp: now + 600, ...be.claims }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign((be.forge ? bad : good).privateKey);
      return json(200, { ...issue(c.clientId, c.scopes), id_token: id });
    }

    if (url.pathname === '/revoke') {
      const token = new URLSearchParams(body).get('token')!;
      if (be.revokeStatus === 200) { seen.revoked.push(token); refresh.delete(token); }
      res.writeHead(be.revokeStatus);
      return res.end();
    }

    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    if ((access.get(token) ?? 0) < Date.now()) return json(401, { detail: 'no' });

    if (url.pathname === '/v1/models') return json(200, { models: [{ slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' }, { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list' }, { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list' }] });

    if (url.pathname === '/v1/responses' && req.method === 'POST') {
      const r = JSON.parse(body);
      seen.responses.push(r);
      const extra = NOT_ALLOWED.filter(k => k in r);
      if (r.store !== false || r.stream !== true || !Array.isArray(r.input) || extra.length || 'tools' in r) return refuse(400, 'subscription_sharing_unsupported_capability');
      const sent = JSON.parse(r.input[0].content);
      const ask: Ask = { groups: [], ...sent, mode: sent.groups ? 'place' : /Split it into/.test(r.instructions) ? 'split' : 'organize' };
      seen.asks.push(ask);
      await new Promise(done => setTimeout(done, be.delayMs));
      const text = JSON.stringify(be.answer(ask));
      const events = be.stream?.(text) ?? [
        { type: 'response.created' }, { type: 'response.output_item.added', item: { type: 'reasoning' } }, { type: 'response.output_item.added', item: { type: 'message' } },
        ...(text.match(/[\s\S]{1,40}/g) ?? []).map(delta => ({ type: 'response.output_text.delta', delta })), { type: 'response.completed' },
      ];
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'req_test' });
      const bytes = Buffer.from(events.map(e => `event: ${(e as any).type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
      for (let i = 0; i < bytes.length; i += 1000) res.write(bytes.subarray(i, i + 1000));   // cuts through the middle of Chinese characters
      return res.end();
    }
    refuse(404, 'not_found');
  });
  await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const endpoints: Endpoints = { issuer: base, authorize: `${base}/authorize`, token: `${base}/token`, revoke: `${base}/revoke`, jwks: `${base}/jwks`, resource: `${base}/v1`, models: `${base}/v1/models`, responses: `${base}/v1/responses` };
  return { endpoints, behavior: be, seen, expireAccess: () => access.clear(), close: () => { server.closeAllConnections(); server.close(); } };
}
