import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

import { deserialize } from '../src/core/ir/serialize.js';
import { validateModel } from '../src/core/ir/validate.js';

/**
 * End-to-end extraction through the real HTTP provider.
 *
 * The replay provider proves the pipeline; this proves the *wiring*. A local server stands in for
 * a vendor endpoint, so the whole chain — CLI flags, key handling, HTTP, JSON parsing, grounding,
 * scoring, model assembly — is exercised exactly as it would be against a live API.
 *
 * What it does not establish is extraction quality with a real model. That is unmeasured, and the
 * README says so.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'dist', 'src', 'cli', 'main.js');
const DOCUMENT = join(ROOT, 'examples', 'uk-consumer-refunds', 'source', 'ccr-2013-reg-30.txt');

const SCHEMA_REPLY = {
  vars: [
    {
      name: 'contractType',
      type: { kind: 'enum', values: ['service', 'sales'] },
      description: 'the kind of contract',
    },
    {
      name: 'multipleGoodsDifferentDays',
      type: { kind: 'bool' },
      description: 'multiple goods ordered in one order, delivered on different days',
    },
    {
      name: 'regularDeliveryDefinedPeriod',
      type: { kind: 'bool' },
      description: 'regular delivery during a defined period of more than one day',
    },
  ],
  decisions: [
    {
      name: 'periodRunsFrom',
      type: { kind: 'enum', values: ['lastGoodsPossession', 'firstGoodsPossession'] },
      description: 'the event the 14-day cancellation period is measured from',
    },
  ],
};

const QUOTE_4 =
  '(4) If the contract is a sales contract under which multiple goods are ordered by the consumer in one order but some are delivered on different days, the cancellation period ends at the end of 14 days after the day on which the last of the goods come into the physical possession of—';
const QUOTE_6 =
  '(6) If the contract is a sales contract for regular delivery of goods during a defined period of more than one day, the cancellation period ends at the end of 14 days after the day on which the first of the goods come into the physical possession of—';

const sales = { node: 'atom', atom: { var: 'contractType', op: 'eq', value: 'sales' } };

const RULES_REPLY = {
  rules: [
    {
      quote: QUOTE_4,
      claimedClause: '30(4)',
      when: {
        node: 'and',
        of: [
          sales,
          { node: 'atom', atom: { var: 'multipleGoodsDifferentDays', op: 'eq', value: true } },
        ],
      },
      then: { periodRunsFrom: 'lastGoodsPossession' },
    },
    {
      quote: QUOTE_6,
      claimedClause: '30(6)',
      when: {
        node: 'and',
        of: [
          sales,
          { node: 'atom', atom: { var: 'regularDeliveryDefinedPeriod', op: 'eq', value: true } },
        ],
      },
      then: { periodRunsFrom: 'firstGoodsPossession' },
    },
  ],
};

let server: Server;
let baseUrl: string;
let requestCount = 0;
let authHeaders: (string | undefined)[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      requestCount += 1;
      authHeaders.push(req.headers['authorization']);

      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: { content: string }[];
      };
      const prompt = body.messages.at(-1)?.content ?? '';

      // The schema prompt is the one that explicitly defers rule writing.
      const isSchema = prompt.includes('Do not write any rules yet');
      const payload = isSchema ? SCHEMA_REPLY : RULES_REPLY;

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: JSON.stringify(payload) } }],
          usage: { prompt_tokens: 400, completion_tokens: 120 },
        }),
      );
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

interface Run {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Run the CLI asynchronously.
 *
 * `execFileSync` cannot be used here: it blocks this process's event loop, and the stand-in
 * endpoint is an HTTP server running in this same process. The server would never accept the
 * connection, so the child would wait on HTTP while the parent waited on the child — a deadlock
 * that presents as a test timeout with zero requests received.
 */
async function runCli(args: readonly string[]): Promise<Run> {
  const env = {
    PATH: process.env['PATH'] ?? '',
    NO_COLOR: '1',
    LOOPHOLE_API_KEY: 'test-key-abc',
  };

  try {
    const { stdout, stderr } = await execFileAsync('node', [CLI, ...args], { env });
    return { status: 0, stdout, stderr };
  } catch (cause) {
    const e = cause as { code?: number; stdout?: string; stderr?: string };
    return { status: e.code ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

describe('extraction end to end over HTTP', () => {
  let workspace: string;
  let outPath: string;
  let run: Run;

  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), 'loophole-http-'));
    outPath = join(workspace, 'http.loophole.json');
    requestCount = 0;
    authHeaders = [];

    run = await runCli([
      'extract', DOCUMENT,
      '--provider', 'openai',
      '--model', 'test-model',
      '--base-url', baseUrl,
      '--passes', '3',
      '--out', outPath,
      '--yes',
    ]);
  });

  it('succeeds', () => {
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });

  it('makes one schema request plus one per pass', () => {
    expect(requestCount).toBe(4);
  });

  it('sends the configured API key on every request', () => {
    expect(authHeaders).toHaveLength(4);
    for (const header of authHeaders) expect(header).toBe('Bearer test-key-abc');
  });

  it('names the provider and model in the disclosure', () => {
    expect(run.stdout).toContain('Provider   openai-compatible(test-model)');
    expect(run.stdout).toContain('Requests   4 (1 schema + 3 rule passes)');
  });

  it('reports the token usage the provider returned, including the schema request', () => {
    // 4 requests x 400 in / 120 out. Reported, not estimated — and the schema request counts,
    // because a run that discloses cost beforehand must report it accurately afterwards.
    expect(run.stdout).toContain('1,600 in');
    expect(run.stdout).toContain('480 out');
  });

  it('writes a model that validates', () => {
    const parsed = deserialize(readFileSync(outPath, 'utf8'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(validateModel(parsed.value).ok).toBe(true);
    expect(parsed.value.rules).toHaveLength(2);
  });

  it('grounds every rule in verbatim source text', () => {
    const text = readFileSync(DOCUMENT, 'utf8');
    const parsed = deserialize(readFileSync(outPath, 'utf8'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    for (const rule of parsed.value.rules) {
      const { start, end } = rule.source.span;
      expect(text.slice(start, end)).toBe(rule.source.quote);
    }
  });

  it('marks rules confirmed, since all three passes agreed', () => {
    expect(run.stdout).toContain('2 confirmed by every pass, 0 need review');
  });

  it('produces a model whose contradiction check finds the real collision', async () => {
    // The same reg. 30 (4)-vs-(6) contradiction the hand-authored fixture finds, arrived at
    // through the full HTTP extraction path.
    const check = await runCli(['check', outPath]);
    expect(check.status).toBe(1);
    expect(check.stdout).toContain('CONTRADICTIONS (1)');
    expect(check.stdout).toContain('the last of the goods');
    expect(check.stdout).toContain('the first of the goods');
  });
});
