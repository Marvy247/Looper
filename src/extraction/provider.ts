/**
 * The provider boundary.
 *
 * One narrow interface, so the extraction pipeline can be exercised end to end without a
 * network or an API key. Everything above this line is deterministic and testable;
 * everything below it is a thin adapter per vendor.
 */

export type CompletionPurpose = 'schema' | 'rules';

export interface CompletionRequest {
  readonly purpose: CompletionPurpose;
  readonly prompt: string;
  /** Which independent pass this is, for rule proposal. Zero-based. */
  readonly passIndex: number;
}

export interface CompletionResponse {
  /** Parsed JSON. Structure is not trusted; see `protocol.ts`. */
  readonly json: unknown;
  readonly tokensIn?: number;
  readonly tokensOut?: number;
}

export interface CompletionProvider {
  readonly name: string;
  complete(request: CompletionRequest): Promise<CompletionResponse>;
}

/**
 * Thrown by an adapter when the provider signalled a rate limit.
 *
 * A distinct type because rate limits are the one failure worth retrying automatically;
 * everything else should surface immediately rather than being masked by repeated attempts.
 */
export class RateLimitError extends Error {
  readonly retryAfterMs: number | undefined;

  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

export interface RetryOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  /** Injected so tests do not actually wait. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Injected so tests can assert the user was told, rather than reading stderr. */
  readonly notify?: (message: string) => void;
}

const DEFAULTS = {
  maxAttempts: 5,
  baseDelayMs: 1000,
  maxDelayMs: 30_000,
};

/**
 * Wrap a provider so rate limits are retried with exponential backoff.
 *
 * The wait is always announced. A tool that silently pauses for thirty seconds is
 * indistinguishable from one that has hung, and a user who cannot tell will kill it
 * (requirement R8.3).
 *
 * Backoff is deterministic — no jitter. Jitter is the right choice for many concurrent
 * clients, but here it would make the retry path untestable, and extraction runs a handful
 * of sequential requests rather than a fleet.
 */
export function withRetry(provider: CompletionProvider, options: RetryOptions = {}): CompletionProvider {
  const maxAttempts = options.maxAttempts ?? DEFAULTS.maxAttempts;
  const baseDelayMs = options.baseDelayMs ?? DEFAULTS.baseDelayMs;
  const maxDelayMs = options.maxDelayMs ?? DEFAULTS.maxDelayMs;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const notify = options.notify ?? ((message: string) => process.stderr.write(`${message}\n`));

  return {
    name: provider.name,
    async complete(request: CompletionRequest): Promise<CompletionResponse> {
      let lastError: unknown;

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          return await provider.complete(request);
        } catch (cause) {
          if (!(cause instanceof RateLimitError)) throw cause;
          lastError = cause;

          const isLast = attempt === maxAttempts - 1;
          if (isLast) break;

          const backoff = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs);
          const delay = cause.retryAfterMs ?? backoff;
          notify(
            `loophole: rate limited by ${provider.name}; waiting ${Math.round(delay / 100) / 10}s ` +
              `before retry ${attempt + 2} of ${maxAttempts}`,
          );
          await sleep(delay);
        }
      }

      throw lastError instanceof Error
        ? new RateLimitError(`${provider.name} rate limited after ${maxAttempts} attempts: ${lastError.message}`)
        : new Error(`${provider.name} failed after ${maxAttempts} attempts`);
    },
  };
}
