import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openAICompatibleProvider } from '../src/extraction/providers/openai-compatible.js';
import { RateLimitError, withRetry } from '../src/extraction/provider.js';

/**
 * Adapter tests against a real local HTTP server.
 *
 * A stubbed `fetch` would verify the code calls what we told it to call; a real server verifies
 * the HTTP behaviour that actually breaks in practice — status handling, headers, timeouts, and
 * malformed bodies. No network access leaves the machine and no API key is involved.
 *
 * What these tests cannot establish is extraction *quality* against a real model. That remains
 * unmeasured and the README says so.
 */

interface Recorded {
  readonly path: string;
  readonly method: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: unknown;
}

let server: Server;
let baseUrl: string;
let recorded: Recorded[] = [];

/** Set per test to control the next response. */
let handler: (req: IncomingMessage, res: ServerResponse, body: unknown) => void;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
      recorded.push({
        path: req.url ?? '',
        method: req.method ?? '',
        headers: req.headers,
        body,
      });
      handler(req, res, body);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server has no port');
  baseUrl = `http://127.0.0.1:${address.port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err === undefined ? resolve() : reject(err))),
  );
});

function reply(res: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
}

function chatResponse(content: string, usage?: { prompt_tokens: number; completion_tokens: number }) {
  return {
    choices: [{ message: { role: 'assistant', content } }],
    ...(usage === undefined ? {} : { usage }),
  };
}

function provider(overrides: Partial<Parameters<typeof openAICompatibleProvider>[0]> = {}) {
  return openAICompatibleProvider({
    baseUrl,
    apiKey: 'test-key',
    model: 'test-model',
    ...overrides,
  });
}

const request = { purpose: 'rules' as const, prompt: 'MODEL THIS POLICY', passIndex: 0 };

describe('openAICompatibleProvider — request shape', () => {
  beforeAll(() => {
    recorded = [];
    handler = (_req, res) => reply(res, 200, chatResponse('{"rules":[]}'));
  });

  it('posts to /chat/completions under the given base URL', async () => {
    recorded = [];
    await provider().complete(request);
    expect(recorded[0]?.method).toBe('POST');
    expect(recorded[0]?.path).toBe('/v1/chat/completions');
  });

  it('tolerates a trailing slash on the base URL', async () => {
    recorded = [];
    await provider({ baseUrl: `${baseUrl}/` }).complete(request);
    expect(recorded[0]?.path).toBe('/v1/chat/completions');
  });

  it('sends the API key as a bearer token', async () => {
    recorded = [];
    await provider().complete(request);
    expect(recorded[0]?.headers['authorization']).toBe('Bearer test-key');
  });

  it('sends the prompt, the model, and a JSON response format', async () => {
    recorded = [];
    await provider().complete(request);
    const body = recorded[0]?.body as {
      model: string;
      temperature: number;
      response_format: { type: string };
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe('test-model');
    expect(body.response_format.type).toBe('json_object');
    expect(body.messages.at(-1)?.content).toBe('MODEL THIS POLICY');
  });

  it('defaults to temperature zero', async () => {
    // Self-consistency scoring measures agreement between passes. With a nonzero temperature it
    // would partly be measuring sampling noise instead of the model's reading of the document.
    recorded = [];
    await provider().complete(request);
    expect((recorded[0]?.body as { temperature: number }).temperature).toBe(0);
  });
});

describe('openAICompatibleProvider — responses', () => {
  it('returns the parsed JSON content', async () => {
    handler = (_req, res) => reply(res, 200, chatResponse('{"rules":[{"quote":"x"}]}'));
    const result = await provider().complete(request);
    expect(result.json).toEqual({ rules: [{ quote: 'x' }] });
  });

  it('reports token usage when the provider supplies it', async () => {
    handler = (_req, res) =>
      reply(res, 200, chatResponse('{"rules":[]}', { prompt_tokens: 1234, completion_tokens: 56 }));
    const result = await provider().complete(request);
    expect(result.tokensIn).toBe(1234);
    expect(result.tokensOut).toBe(56);
  });

  it('omits token usage when absent rather than reporting zero', async () => {
    handler = (_req, res) => reply(res, 200, chatResponse('{"rules":[]}'));
    const result = await provider().complete(request);
    expect(result.tokensIn).toBeUndefined();
    expect(result.tokensOut).toBeUndefined();
  });

  it('unwraps a markdown code fence', async () => {
    // Many compatible endpoints ignore response_format, and a fence is the most common reason an
    // otherwise correct answer fails to parse.
    handler = (_req, res) => reply(res, 200, chatResponse('```json\n{"rules":[]}\n```'));
    const result = await provider().complete(request);
    expect(result.json).toEqual({ rules: [] });
  });

  it('unwraps an unlabelled code fence', async () => {
    handler = (_req, res) => reply(res, 200, chatResponse('```\n{"rules":[]}\n```'));
    expect((await provider().complete(request)).json).toEqual({ rules: [] });
  });
});

describe('openAICompatibleProvider — failures', () => {
  it('throws RateLimitError on 429, honouring Retry-After in seconds', async () => {
    handler = (_req, res) => reply(res, 429, { error: 'slow down' }, { 'retry-after': '7' });
    await expect(provider().complete(request)).rejects.toBeInstanceOf(RateLimitError);

    try {
      await provider().complete(request);
    } catch (cause) {
      expect((cause as RateLimitError).retryAfterMs).toBe(7000);
    }
  });

  it('throws RateLimitError on 429 with no Retry-After', async () => {
    handler = (_req, res) => reply(res, 429, { error: 'slow down' });
    try {
      await provider().complete(request);
      expect.unreachable('should have thrown');
    } catch (cause) {
      expect(cause).toBeInstanceOf(RateLimitError);
      expect((cause as RateLimitError).retryAfterMs).toBeUndefined();
    }
  });

  it('surfaces a non-2xx status with a body snippet', async () => {
    handler = (_req, res) => reply(res, 400, { error: { message: 'model not found' } });
    await expect(provider().complete(request)).rejects.toThrow(/400/);
    await expect(provider().complete(request)).rejects.toThrow(/model not found/);
  });

  it('does not treat a 500 as retryable', async () => {
    // Only rate limits are retried; masking a server error behind repeated attempts would hide it.
    let calls = 0;
    handler = (_req, res) => {
      calls += 1;
      reply(res, 500, { error: 'boom' });
    };
    const wrapped = withRetry(provider(), { sleep: async () => {}, notify: () => {} });
    await expect(wrapped.complete(request)).rejects.toThrow(/500/);
    expect(calls).toBe(1);
  });

  it('retries a rate limit through withRetry and then succeeds', async () => {
    let calls = 0;
    handler = (_req, res) => {
      calls += 1;
      if (calls === 1) reply(res, 429, { error: 'slow down' }, { 'retry-after': '1' });
      else reply(res, 200, chatResponse('{"rules":[]}'));
    };
    const waits: number[] = [];
    const wrapped = withRetry(provider(), {
      sleep: async (ms) => {
        waits.push(ms);
      },
      notify: () => {},
    });

    const result = await wrapped.complete(request);
    expect(result.json).toEqual({ rules: [] });
    expect(calls).toBe(2);
    expect(waits).toEqual([1000]); // the server's Retry-After, not our backoff
  });

  it('reports content that is not JSON, with a snippet', async () => {
    handler = (_req, res) =>
      reply(res, 200, chatResponse('Certainly! Here is the model you asked for.'));
    await expect(provider().complete(request)).rejects.toThrow(/not JSON/);
    await expect(provider().complete(request)).rejects.toThrow(/Certainly/);
  });

  it('reports an empty or missing message', async () => {
    handler = (_req, res) => reply(res, 200, { choices: [] });
    await expect(provider().complete(request)).rejects.toThrow(/no message content/);

    handler = (_req, res) => reply(res, 200, chatResponse('   '));
    await expect(provider().complete(request)).rejects.toThrow(/no message content/);
  });

  it('times out rather than hanging', async () => {
    handler = (_req, res) => {
      // Never respond.
      setTimeout(() => reply(res, 200, chatResponse('{}')), 5000);
    };
    await expect(provider({ timeoutMs: 150 }).complete(request)).rejects.toThrow(/timed out/);
  });

  it('reports a connection failure clearly', async () => {
    const unreachable = openAICompatibleProvider({
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: 'k',
      model: 'm',
    });
    await expect(unreachable.complete(request)).rejects.toThrow(/request failed/);
  });
});
