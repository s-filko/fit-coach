/**
 * The bot's side of the server API, as the live harness drives it (claude-runtime-r1 T10a): `/api/bot/user`,
 * `/api/bot/chat`, `/api/bot/chat/compact`, `/api/bot/chat/clear-context`, authenticated with `X-Api-Key`.
 */
import type { CoachApi, HttpOutcome } from './types';

/** Per-request ceiling: above the server's 420 s request timeout, so the server's own answer always arrives first. */
const REQUEST_TIMEOUT_MS = 450_000;

export function createHttpCoachApi(baseUrl: string, apiKey: string): CoachApi {
  async function post(
    path: string,
    body: Record<string, unknown>,
  ): Promise<{ status: number; json: unknown; latencyMs: number }> {
    const started = Date.now();
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      throw new Error(`${path} answered HTTP ${res.status} with a body that is not JSON: ${text.slice(0, 200)}`);
    }
    return { status: res.status, json, latencyMs: Date.now() - started };
  }

  const outcome = (r: { status: number; json: unknown; latencyMs: number }): HttpOutcome => {
    const body = (r.json ?? {}) as { data?: Record<string, unknown>; error?: { code?: unknown } };
    const out: HttpOutcome = { status: r.status, latencyMs: r.latencyMs };
    if (typeof body.data?.content === 'string') {
      out.content = body.data.content;
    }
    if (typeof body.data?.outcome === 'string') {
      out.outcome = body.data.outcome;
    }
    if (typeof body.error?.code === 'string') {
      out.errorCode = body.error.code;
    }
    return out;
  };

  return {
    async registerUser({ telegramId, firstName, languageCode, username }) {
      return outcome(
        await post('/api/bot/user', {
          provider: 'telegram',
          providerUserId: String(telegramId),
          firstName,
          languageCode,
          ...(username !== undefined ? { username } : {}),
        }),
      );
    },
    async chat(telegramId, message) {
      return outcome(await post('/api/bot/chat', { telegramId, message }));
    },
    async compact(telegramId) {
      return outcome(await post('/api/bot/chat/compact', { telegramId }));
    },
    async clearContext(telegramId) {
      return outcome(await post('/api/bot/chat/clear-context', { telegramId }));
    },
  };
}
