import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, test } from 'node:test';
import { Auth } from '../src/host/auth.ts';
import { readMessages, writeMessage } from '../src/host/messaging.ts';
import { serve } from '../src/host/serve.ts';
import { Store } from '../src/host/store.ts';
import { fakeOpenAI } from './fake-openai.ts';
import type { Behavior } from './fake-openai.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0)) await f(); });

/** A helper wired to the fake OpenAI, spoken to the way Chrome does. `visit` plays the person in the browser. */
async function start(behavior: Partial<Behavior> = {}, visit: (url: string) => unknown = url => fetch(url)) {
  const ai = await fakeOpenAI(behavior);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tab-keeper-test-'));
  const input = new PassThrough(), output = new PassThrough();
  const all: any[] = [], waiting = new Map<number, (m: any) => void>();
  void serve({ endpoints: ai.endpoints, dir, version: '1', input, output });
  void (async () => {
    for await (const m of readMessages(output) as AsyncGenerator<any>) {
      all.push(m);
      if (m.event === 'open-url') visit(m.url); else waiting.get(m.id)?.(m);
    }
  })();
  let id = 0;
  const call = (type: string, args: object = {}) => new Promise<any>(resolve => { waiting.set(++id, resolve); writeMessage(input, { id, type, ...args }); });
  cleanup.push(() => input.end(), ai.close, () => fs.rm(dir, { recursive: true, force: true }));
  return { ai, dir, call, all, saved: async () => JSON.parse(await fs.readFile(path.join(dir, 'sign-in.json'), 'utf8')) };
}
const tabs = [{ id: 1, title: '东京酒店 👨‍👩‍👧', site: 'booking.com' }, { id: 2, title: '成田机场到市区', site: 'example.jp' }, { id: 3, title: 'Cat video', site: 'youtube.com' }];
const ask = { model: null, request: { mode: 'organize', tabs, groups: [], style: { by: 'task', size: 'normal', language: 'en', rules: '' } } };
const good = () => ({ existing: [], groups: [{ name: '东京旅行', ids: [1, 2] }], other: [3] });

test('signs in, groups tabs, and keeps every token away from the extension', async () => {
  const s = await start({ answer: good });
  assert.deepEqual((await s.call('status')).result, { version: '1', signedIn: false, planEnabled: false, email: null });
  const status = (await s.call('signIn', { newAccount: false })).result;
  assert.deepEqual(status, { version: '1', signedIn: true, planEnabled: true, email: 'made-up@example.com' });

  const { result } = await s.call('group', ask);
  assert.deepEqual(result, { model: 'gpt-6.1-sol', grouping: good() });
  const sent = s.ai.seen.responses[0]!;
  assert.deepEqual(Object.keys(sent).sort(), ['input', 'instructions', 'model', 'reasoning', 'store', 'stream', 'text']);
  assert.deepEqual(JSON.parse(sent.input[0].content), { tabs });
  assert.deepEqual(s.ai.seen.problems, []);

  const file = await s.saved();
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(s.dir, 'sign-in.json'))).mode & 0o777, 0o600);   // Windows keeps the user's own folder private instead
  assert.deepEqual((await fs.readdir(s.dir)), ['sign-in.json']);   // no temporary files left behind
  const toExtension = JSON.stringify(s.all);
  for (const secret of [file.account.tokens.access, file.account.tokens.refresh]) assert.ok(secret && !toExtension.includes(secret));
});

test('a later sign-in reuses the registration and the host id', async () => {
  const s = await start();
  await s.call('signIn', { newAccount: false });
  const first = await s.saved();
  assert.equal((await s.call('signOut')).result.revoked, true);
  assert.deepEqual(s.ai.seen.revoked, [first.account.tokens.refresh]);
  assert.equal((await s.saved()).account.tokens, null);
  await s.call('signIn', { newAccount: false });
  const [a, b] = s.ai.seen.authorize;
  assert.equal(a!.get('client_id'), 'dynamic_agent_client');
  assert.equal(b!.get('client_id'), first.account.clientId);
  assert.equal(b!.get('login_hint'), 'made-up@example.com');
  assert.equal(b!.get('ext_agent_host_id'), a!.get('ext_agent_host_id'));
  for (const k of ['state', 'nonce', 'code_challenge']) assert.notEqual(a!.get(k), b!.get(k));
});

test('another person cannot take over a saved account', async () => {
  const s = await start();
  await s.call('signIn', { newAccount: false });
  const before = await s.saved();
  s.ai.behavior.subject = 'user-2';
  assert.equal((await s.call('signIn', { newAccount: false })).error, 'wrong-account');
  assert.deepEqual(await s.saved(), before);
  assert.equal((await s.call('signIn', { newAccount: true })).ok, true);
  assert.equal((await s.saved()).account.subject, 'user-2');
});

for (const [name, change] of Object.entries<Partial<Behavior>>({
  'signed with another key': { forge: true },
  'for another app': { claims: { aud: 'oaiapp_other' } },
  'from another issuer': { claims: { iss: 'https://evil.example' } },
  'for another sign-in attempt': { claims: { nonce: 'old' } },
  'already expired': { claims: { exp: 1000 } },
})) {
  test(`refuses an ID token ${name}`, async () => {
    const s = await start(change);
    const r = await s.call('signIn', { newAccount: false });
    assert.deepEqual([r.ok, r.error, r.detail], [false, 'rejected', 'id_token']);
    assert.equal((await s.saved()).account, null);
  });
}

test('ignores a callback that does not know the secret state, then accepts the real one', async () => {
  const statuses: number[] = [];
  const s = await start({}, async url => {
    const back = new URL(new URL(url).searchParams.get('redirect_uri')!);
    for (const q of ['?code=x&state=wrong&client_id=oaiapp_evil', '?error=access_denied', '']) statuses.push((await fetch(back.href + q)).status);
    await fetch(url);
  });
  assert.equal((await s.call('signIn', { newAccount: false })).ok, true);
  assert.deepEqual(statuses, [404, 404, 404]);
});

test('reports a declined sign-in', async () => {
  const s = await start({}, url => { const q = new URL(url).searchParams; return fetch(`${q.get('redirect_uri')}?error=access_denied&state=${q.get('state')}`); });
  assert.equal((await s.call('signIn', { newAccount: false })).error, 'declined');
});

test('does not use the plan when the person did not allow it, and asks again when they choose to', async () => {
  const s = await start({ grant: ['openid', 'email', 'offline_access'], answer: good });
  const { result } = await s.call('signIn', { newAccount: false });
  assert.deepEqual([result.signedIn, result.planEnabled], [true, false]);
  assert.equal((await s.call('group', ask)).error, 'plan-not-enabled');
  assert.equal(s.ai.seen.responses.length, 0);
  s.ai.behavior.grant = null;
  assert.equal((await s.call('signIn', { newAccount: false })).result.planEnabled, true);
  assert.equal(s.ai.seen.authorize[1]!.get('prompt'), 'consent');
});

test('two helpers that need a new token at the same moment refresh only once', async () => {
  const s = await start();
  await s.call('signIn', { newAccount: false });
  const file = path.join(s.dir, 'sign-in.json'), saved = await s.saved();
  saved.account.tokens.expiresAt = Date.now();
  await fs.writeFile(file, JSON.stringify(saved));
  const auths = Array.from({ length: 5 }, () => new Auth(s.ai.endpoints, new Store(s.dir), '1'));
  const got = await Promise.all(auths.map(a => a.accessToken()));
  assert.equal(new Set(got).size, 1);
  assert.equal(s.ai.seen.refreshes, 1);
});

test('renews a token the server refuses, once', async () => {
  const s = await start({ answer: good });
  await s.call('signIn', { newAccount: false });
  s.ai.expireAccess();
  assert.equal((await s.call('group', ask)).ok, true);
  assert.equal(s.ai.seen.refreshes, 1);
});

test('a dead session asks for a new sign-in; a server fault does not', async () => {
  const s = await start({ refreshError: 'refresh_token_expired' });
  await s.call('signIn', { newAccount: false });
  s.ai.expireAccess();
  assert.equal((await s.call('models')).error, 'not-signed-in');
  assert.equal((await s.saved()).account.tokens, null);
  assert.ok((await s.saved()).account.clientId);

  await s.call('signIn', { newAccount: false });
  s.ai.expireAccess();
  s.ai.behavior.refreshError = 'server_busy';
  assert.equal((await s.call('models')).error, 'rejected');
  assert.ok((await s.saved()).account.tokens);
});

test('says so when the sign-out was not confirmed', async () => {
  const s = await start({ revokeStatus: 400 });
  await s.call('signIn', { newAccount: false });
  assert.equal((await s.call('signOut')).result.revoked, false);
  assert.equal((await s.saved()).account.tokens, null);
});

const text = { type: 'response.output_text.delta', delta: JSON.stringify(good()) };
for (const [name, stream, error] of [
  ['stops at the usage limit', () => [{ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } }], 'usage-limit'],
  ['treats a failed response as a failure', () => [text, { type: 'response.failed', response: { error: { code: 'server_error' } } }], 'unavailable'],
  ['does not trust a stream that ends early', () => [text], 'offline'],
  ['does not trust an incomplete answer', () => [text, { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }], 'bad-answer'],
  ['refuses an answer that tries to call a tool', () => [{ type: 'response.output_item.added', item: { type: 'function_call' } }, text, { type: 'response.completed' }], 'bad-answer'],
  ['refuses an answer that is not JSON', () => [{ type: 'response.output_text.delta', delta: 'Sure! Here you go' }, { type: 'response.completed' }], 'bad-answer'],
] as const) {
  test(name, async () => {
    const s = await start({ stream: stream as () => object[] });
    await s.call('signIn', { newAccount: false });
    const r = await s.call('group', ask);
    assert.deepEqual([r.ok, r.error], [false, error]);
    assert.ok(!JSON.stringify(r).includes('private text'));
  });
}

test('only answers the few requests it knows', async () => {
  const s = await start();
  await s.call('signIn', { newAccount: false });
  for (const [type, args] of [['run', { command: 'ls' }], ['group', { model: null, request: { ...ask.request, prompt: 'write a poem' } }], ['group', { model: null, request: { ...ask.request, mode: 'chat' } }], ['group', {}]] as const) {
    assert.equal((await s.call(type, args)).error, 'rejected');
  }
  assert.equal(s.ai.seen.responses.length, 0);
});

test('reads messages that arrive in pieces and counts bytes, not characters', async () => {
  const wire = new PassThrough(), out = new PassThrough();
  const messages = [{ a: '标签页 👨‍👩‍👧' }, { b: 'é' }, {}];
  for (const m of messages) writeMessage(wire, m);
  wire.end();
  for (const byte of Buffer.concat(await Array.fromAsync(wire as AsyncIterable<Buffer>))) out.write(Buffer.from([byte]));
  out.end();
  assert.deepEqual(await Array.fromAsync(readMessages(out)), messages);
});
