/**
 * The replay provider.
 *
 * Serves committed fixture responses instead of calling a model, so the entire extraction
 * pipeline — grounding, scoring, coverage, approvals — is covered by tests that need no
 * network and no API key. Only the thin per-vendor adapters sit outside that coverage.
 *
 * Requests are served by purpose and pass index rather than by matching prompt text.
 * Matching on prompts would make every fixture brittle against prompt wording changes,
 * which is not what these tests are protecting.
 */

import { err, ok, type Result } from '../core/ir/result.js';
import type { CompletionProvider, CompletionRequest, CompletionResponse } from './provider.js';

export interface ReplayFixture {
  /** Response for the schema-proposal request. */
  readonly schema: unknown;
  /** One response per rule-proposal pass, in order. */
  readonly rulePasses: readonly unknown[];
}

export interface ReplayError {
  readonly code: string;
  readonly message: string;
}

export function parseReplayFixture(json: string): Result<ReplayFixture, ReplayError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (cause) {
    return err({
      code: 'replay.invalidJson',
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return err({ code: 'replay.notAnObject', message: 'fixture is not an object' });
  }

  const record = parsed as Record<string, unknown>;
  if (!('schema' in record)) {
    return err({ code: 'replay.missingSchema', message: 'fixture has no "schema" response' });
  }
  if (!Array.isArray(record['rulePasses'])) {
    return err({ code: 'replay.missingPasses', message: '"rulePasses" must be an array' });
  }

  return ok({ schema: record['schema'], rulePasses: record['rulePasses'] });
}

/**
 * A provider that replays a fixture.
 *
 * Asking for a pass the fixture does not contain is an error rather than a silent empty
 * response: a test configured for three passes against a two-pass fixture would otherwise
 * quietly measure the wrong thing.
 */
export function replayProvider(fixture: ReplayFixture): CompletionProvider {
  return {
    name: 'replay',
    complete(request: CompletionRequest): Promise<CompletionResponse> {
      if (request.purpose === 'schema') {
        return Promise.resolve({ json: fixture.schema });
      }

      const pass = fixture.rulePasses[request.passIndex];
      if (pass === undefined) {
        return Promise.reject(
          new Error(
            `replay fixture has ${fixture.rulePasses.length} rule passes; pass ${request.passIndex} was requested`,
          ),
        );
      }
      return Promise.resolve({ json: pass });
    },
  };
}
