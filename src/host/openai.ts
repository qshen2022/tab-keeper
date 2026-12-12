// Calls the Responses API with the person's ChatGPT plan. No tools are offered, so a hostile tab title has nothing to misuse.
// https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference
import { checkAnswer } from '../shared/grouping.ts';
import type { Grouping, GroupingRequest } from '../shared/grouping.ts';
import { TabKeeperError } from '../shared/protocol.ts';
import type { Model } from '../shared/protocol.ts';
import type { Auth } from './auth.ts';
import type { Endpoints } from './endpoints.ts';
import { errorCode, lostConnection, request } from './http.ts';
import { ANSWER_SCHEMA, input, instructions } from './prompt.ts';

const PREFERRED_MODEL = 'gpt-6.1-sol';   // the one our accuracy tests used
const MODELS_MS = 30_000;
const GROUPING_MS = 180_000;

export class OpenAI {
  private readonly at: Endpoints;
  private readonly auth: Auth;
  constructor(at: Endpoints, auth: Auth) {
    this.at = at;
    this.auth = auth;
  }

  async models(cancel?: AbortSignal): Promise<Model[]> {
    const r = await this.send(this.at.models, {}, MODELS_MS, cancel);
    const body = await r.json().catch(() => null) as { models?: unknown } | null;
    if (!Array.isArray(body?.models)) throw new TabKeeperError('unavailable', 'model_list');
    return body.models.flatMap(m => m?.visibility === 'list' && typeof m.slug === 'string' ? [{ slug: m.slug, name: typeof m.display_name === 'string' ? m.display_name : m.slug }] : []);
  }

  async group(wanted: string | null, ask: GroupingRequest, cancel?: AbortSignal): Promise<{ grouping: Grouping; model: string }> {
    const models = (await this.models(cancel)).map(m => m.slug);
    const model = [wanted, PREFERRED_MODEL].find(m => m && models.includes(m)) ?? models[0];
    if (!model) throw new TabKeeperError('not-eligible', 'no_models');
    const timeout = AbortSignal.timeout(GROUPING_MS);
    const stop = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    try {
      const r = await this.send(this.at.responses, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({
          model,
          instructions: instructions(ask.mode, ask.style),
          input: [{ role: 'user', content: input(ask) }],
          reasoning: { effort: 'low' },
          text: { format: { type: 'json_schema', name: 'grouping', strict: true, schema: ANSWER_SCHEMA } },
          store: false,
          stream: true,
        }),
      }, GROUPING_MS, stop);
      const checked = checkAnswer(parse(await readText(r)), ask);
      if (!checked.ok) throw new TabKeeperError('bad-answer', checked.why);
      return { grouping: checked.value, model };
    } catch (e) {
      if (e instanceof TabKeeperError && e.code !== 'cancelled') throw e;
      throw lostConnection(timeout, cancel);
    }
  }

  private async send(url: string, init: RequestInit, timeoutMs: number, cancel?: AbortSignal): Promise<Response> {
    let token = await this.auth.accessToken();
    for (let retried = false; ; retried = true) {
      const r = await request(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } }, timeoutMs, cancel);
      if (r.ok) return r;
      const code = errorCode(await r.json().catch(() => null));
      if (r.status !== 401 || retried) throw explain(code, r.status, r.headers.get('x-request-id'));
      token = await this.auth.accessToken(token);
    }
  }
}

function explain(code: string, status: number, requestId: string | null): TabKeeperError {
  const id = requestId && /^[\w-]{1,80}$/.test(requestId) ? requestId : '';
  const detail = [code || `http_${status}`, id].filter(Boolean).join(' ');
  if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429) return new TabKeeperError('usage-limit', detail);
  if (code === 'subscription_sharing_user_not_eligible') return new TabKeeperError('not-eligible', detail);
  if (status >= 500) return new TabKeeperError('unavailable', detail);
  return new TabKeeperError('rejected', detail);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new TabKeeperError('bad-answer', 'not JSON');
  }
}

type StreamEvent = {
  type?: string; delta?: string; code?: string;
  item?: { type?: string };
  response?: { error?: { code?: string } | null; incomplete_details?: { reason?: string } | null };
};

/** Collects the answer. Only a stream that ends with response.completed counts. */
async function readText(r: Response): Promise<string> {
  let text = '';
  for await (const event of events(r)) {
    switch (event.type) {
      case 'response.output_text.delta':
        text += event.delta ?? '';
        break;
      case 'response.output_item.added':
        if (event.item?.type !== 'message' && event.item?.type !== 'reasoning') throw new TabKeeperError('bad-answer', 'unexpected output');
        break;
      case 'response.completed':
        return text;
      case 'response.incomplete':
        throw new TabKeeperError('bad-answer', errorCode({ error: event.response?.incomplete_details?.reason }) || 'incomplete');
      case 'response.failed':
        throw explain(errorCode({ error: event.response?.error?.code }), 503, r.headers.get('x-request-id'));
      case 'error':
        throw explain(errorCode({ error: event.code }), 503, r.headers.get('x-request-id'));
    }
  }
  throw new TabKeeperError('offline', 'stream ended early');
}

async function* events(r: Response): AsyncGenerator<StreamEvent> {
  if (!r.body) return;
  let buffer = '', data = '';
  for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith('data:')) data += line.slice(5).trim();
      else if (line === '' && data) {
        if (data !== '[DONE]') yield parse(data) as StreamEvent;
        data = '';
      }
    }
  }
}
