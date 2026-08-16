/**
 * An adapter for any OpenAI-compatible chat completions endpoint.
 *
 * Deliberately the thinnest possible layer: build a request, check the status, parse the JSON,
 * map errors. Everything that decides anything — grounding, scoring, approval — sits above this
 * and is provider-agnostic, which is why this file can afford to be dull.
 *
 * Compatible with OpenAI, Azure OpenAI, Together, Groq, OpenRouter, vLLM, Ollama's compatible
 * endpoint, and anything else exposing `/chat/completions`. The base URL and model are supplied
 * by the caller rather than hardcoded: model names change, and a stale default would fail with a
 * confusing error months from now.
 */

import { RateLimitError, type CompletionProvider, type CompletionRequest, type CompletionResponse } from '../provider.js';

export interface OpenAICompatibleOptions {
  /** Endpoint root, e.g. https://api.openai.com/v1 — no trailing slash required. */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /** Request timeout in milliseconds. Extraction prompts are large; the default is generous. */
  readonly timeoutMs?: number;
  /**
   * Sampling temperature. Defaults to 0, because self-consistency scoring measures agreement
   * between independent passes — and with a nonzero temperature it would partly be measuring
   * sampling noise instead of the model's actual reading of the document.
   */
  readonly temperature?: number;
  /** Injected for testing. Defaults to the global fetch. */
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 120_000;

interface ChatResponse {
  readonly choices?: readonly { readonly message?: { readonly content?: unknown } }[];
  readonly usage?: {
    readonly prompt_tokens?: unknown;
    readonly completion_tokens?: unknown;
  };
}

export function openAICompatibleProvider(options: OpenAICompatibleOptions): CompletionProvider {
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    name: `openai-compatible(${options.model})`,

    async complete(request: CompletionRequest): Promise<CompletionResponse> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let response: Response;
      try {
        response = await doFetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${options.apiKey}`,
          },
          body: JSON.stringify({
            model: options.model,
            temperature: options.temperature ?? 0,
            // Ask for JSON explicitly where supported. `protocol.ts` validates the structure
            // regardless, so this is an accuracy improvement rather than something relied upon.
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'system',
                content:
                  'You model written policies as decision systems. Reply with JSON only, matching the requested shape exactly. Never paraphrase quoted text.',
              },
              { role: 'user', content: request.prompt },
            ],
          }),
          signal: controller.signal,
        });
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') {
          throw new Error(`request timed out after ${timeoutMs}ms`);
        }
        throw new Error(`request failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      } finally {
        clearTimeout(timer);
      }

      if (response.status === 429) {
        // The one status worth retrying. `Retry-After` is honoured over our own backoff when the
        // server bothers to send it.
        throw new RateLimitError(
          `${options.model} rate limited`,
          parseRetryAfter(response.headers.get('retry-after')),
        );
      }

      if (!response.ok) {
        const body = await safeText(response);
        throw new Error(
          `provider returned ${response.status} ${response.statusText}${body === '' ? '' : `: ${truncate(body)}`}`,
        );
      }

      const payload = (await response.json()) as ChatResponse;
      const content = payload.choices?.[0]?.message?.content;

      if (typeof content !== 'string' || content.trim() === '') {
        throw new Error('provider returned no message content');
      }

      let json: unknown;
      try {
        json = JSON.parse(stripCodeFence(content));
      } catch {
        // Reported with a snippet, because "invalid JSON" alone is useless when debugging a
        // model that wrapped its answer in prose.
        throw new Error(`provider returned content that is not JSON: ${truncate(content)}`);
      }

      const tokensIn = asCount(payload.usage?.prompt_tokens);
      const tokensOut = asCount(payload.usage?.completion_tokens);

      return {
        json,
        ...(tokensIn === undefined ? {} : { tokensIn }),
        ...(tokensOut === undefined ? {} : { tokensOut }),
      };
    },
  };
}

/**
 * Strip a markdown code fence if the model wrapped its JSON in one.
 *
 * Not strictly necessary with `response_format`, but many compatible endpoints ignore that
 * field, and a fence is the single most common reason an otherwise correct answer fails to
 * parse. Tolerating it costs three lines and avoids discarding good output.
 */
function stripCodeFence(content: string): string {
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?\s*```\s*$/.exec(content);
  return fenced?.[1] ?? content;
}

/** `Retry-After` may be seconds or an HTTP date. */
function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;

  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);

  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());

  return undefined;
}

function asCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).trim();
  } catch {
    return '';
  }
}

function truncate(text: string, limit = 300): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit)}...`;
}
