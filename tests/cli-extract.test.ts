import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * CLI tests for `extract` and `approve`.
 *
 * These run the built binary the way a user would, which is the only way to cover the
 * disclosure, the confirmation prompt, exit codes, and the review loop's handling of piped
 * input — a path that broke in a way no unit test would have caught.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'dist', 'src', 'cli', 'main.js');
const DOCUMENT = join(ROOT, 'examples', 'uk-consumer-refunds', 'source', 'ccr-2013-reg-30.txt');
const REPLAY = join(ROOT, 'tests', 'fixtures', 'replay-ccr-reg-30.json');

interface Run {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(args: readonly string[], input = '', env: Record<string, string> = {}): Run {
  try {
    const stdout = execFileSync('node', [CLI, ...args], {
      encoding: 'utf8',
      input,
      // Deliberately no LOOPHOLE_API_KEY unless a test adds one.
      env: { PATH: process.env['PATH'] ?? '', NO_COLOR: '1', ...env },
    });
    return { status: 0, stdout, stderr: '' };
  } catch (cause) {
    const e = cause as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

let workspace: string;
beforeAll(() => {
  workspace = mkdtempSync(join(tmpdir(), 'loophole-cli-'));
});

describe('loophole extract — disclosure', () => {
  it('states exactly what will be transmitted before sending anything', () => {
    const out = join(workspace, 'disclosed.loophole.json');
    const run = runCli(
      ['extract', DOCUMENT, '--provider', 'replay', '--fixture', REPLAY, '--out', out, '--yes'],
    );
    expect(run.stdout).toContain('Extraction will transmit the following:');
    expect(run.stdout).toContain('ccr-2013-reg-30.txt');
    expect(run.stdout).toContain('1,798 characters');
    expect(run.stdout).toContain('Requests   4 (1 schema + 3 rule passes)');
    expect(run.stdout).toContain('only the document text and the extraction instructions');
  });

  it('still prints the disclosure when confirmation is skipped with --yes', () => {
    // A scripted run must leave the same record as an interactive one.
    const out = join(workspace, 'yes.loophole.json');
    const run = runCli(
      ['extract', DOCUMENT, '--provider', 'replay', '--fixture', REPLAY, '--out', out, '--yes'],
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Extraction will transmit the following:');
    expect(run.stdout).not.toContain('Proceed?');
  });

  it('transmits nothing and exits 4 when the user declines', () => {
    const out = join(workspace, 'declined.loophole.json');
    const run = runCli(
      ['extract', DOCUMENT, '--provider', 'replay', '--fixture', REPLAY, '--out', out],
      'n\n',
    );
    expect(run.status).toBe(4);
    expect(run.stdout).toContain('Aborted. Nothing was transmitted.');
    expect(run.stdout).not.toContain('Extracted');
  });
});

describe('loophole extract — no API key', () => {
  it('explains that extraction needs a key and analysis does not', () => {
    const run = runCli(['extract', DOCUMENT, '--provider', 'openai', '--yes']);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('extraction requires an API key');
    expect(run.stderr).toContain('LOOPHOLE_API_KEY');
    // The distinction that matters: a judge or CI user needs neither.
    expect(run.stderr).toContain('Analysing an existing model needs no key and no network');
    expect(run.stderr).toContain('loophole check');
  });

  it('names the replay provider as the offline alternative', () => {
    const run = runCli(['extract', DOCUMENT, '--provider', 'openai', '--yes']);
    expect(run.stderr).toContain('--provider replay');
  });

  it('lists the available providers when given an unknown one', () => {
    const run = runCli(['extract', DOCUMENT, '--provider', 'claude', '--yes']);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('unknown provider "claude"');
    expect(run.stderr).toContain('replay');
    expect(run.stderr).toContain('openai');
  });

  it('requires a model for the openai provider rather than assuming one', () => {
    // No default model name: they change, and a stale default would fail confusingly later.
    const run = runCli(['extract', DOCUMENT, '--provider', 'openai', '--yes'], '', {
      LOOPHOLE_API_KEY: 'test-key-not-used',
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('--model is required');
    expect(run.stderr).toContain('LOOPHOLE_MODEL');
  });

  it('accepts the model from the environment as well as the flag', () => {
    // Points at a closed port, so this reaches provider construction and then fails on connect —
    // which proves the model was accepted and the provider was built.
    const run = runCli(
      ['extract', DOCUMENT, '--provider', 'openai', '--base-url', 'http://127.0.0.1:1/v1', '--yes'],
      '',
      { LOOPHOLE_API_KEY: 'k', LOOPHOLE_MODEL: 'env-model' },
    );
    expect(run.stdout).toContain('openai-compatible(env-model)');
    expect(run.stderr).toContain('extraction failed');
  });

  it('requires a fixture for the replay provider', () => {
    const run = runCli(['extract', DOCUMENT, '--provider', 'replay', '--yes']);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('--fixture');
  });
});

describe('loophole extract — output', () => {
  const out = () => join(workspace, 'extracted.loophole.json');

  it('writes a model and reports what happened', () => {
    const run = runCli(
      ['extract', DOCUMENT, '--provider', 'replay', '--fixture', REPLAY, '--out', out(), '--yes'],
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Extracted 3 rules from 3 passes');
    expect(run.stdout).toContain('1 confirmed by every pass, 2 need review');
    expect(run.stdout).toContain('Coverage     2 of 16 clauses modelled');
  });

  it('reports the grounding rejection rather than hiding it', () => {
    const run = runCli(
      ['extract', DOCUMENT, '--provider', 'replay', '--fixture', REPLAY, '--out', out(), '--yes'],
    );
    expect(run.stdout).toContain('Rejected     1 proposals could not be grounded');
    expect(run.stdout).toContain('quoteNotFound');
  });

  it('tells the user the model is unreviewed and how to review it', () => {
    const run = runCli(
      ['extract', DOCUMENT, '--provider', 'replay', '--fixture', REPLAY, '--out', out(), '--yes'],
    );
    expect(run.stdout).toContain('This model is UNREVIEWED');
    expect(run.stdout).toContain('loophole approve');
  });

  it('writes a model that check can analyse', () => {
    runCli(['extract', DOCUMENT, '--provider', 'replay', '--fixture', REPLAY, '--out', out(), '--yes']);
    const check = runCli(['check', out()]);
    expect([0, 1]).toContain(check.status);
    expect(check.stdout).toContain('Loophole — policy consistency report');
  });

  it('honours --passes', () => {
    const single = join(workspace, 'one-pass.loophole.json');
    const run = runCli(
      [
        'extract', DOCUMENT,
        '--provider', 'replay', '--fixture', REPLAY,
        '--out', single, '--passes', '1', '--yes',
      ],
    );
    expect(run.stdout).toContain('from 1 passes');
    // A single pass provides no agreement evidence, so nothing may be reported as confirmed.
    expect(run.stdout).toContain('0 confirmed by every pass');
  });

  it('rejects a non-numeric pass count', () => {
    const run = runCli(['extract', DOCUMENT, '--passes', 'many', '--yes']);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('--passes must be a positive integer');
  });
});

describe('loophole check — unreviewed models', () => {
  const extracted = () => join(workspace, 'unreviewed.loophole.json');

  beforeAll(() => {
    runCli([
      'extract', DOCUMENT,
      '--provider', 'replay', '--fixture', REPLAY,
      '--out', extracted(), '--yes',
    ]);
  });

  it('warns prominently, before any finding', () => {
    const run = runCli(['check', extracted()]);
    expect(run.stdout).toContain('appears to have been extracted');
    expect(run.stdout).toContain('only as reliable as the rules they came from');

    // The warning must precede the findings it qualifies.
    const warning = run.stdout.indexOf('appears to have been extracted');
    const findings = run.stdout.indexOf('SEARCH');
    expect(warning).toBeLessThan(findings);
  });
});

describe('loophole approve', () => {
  const model = () => join(workspace, 'review.loophole.json');

  beforeAll(() => {
    runCli([
      'extract', DOCUMENT,
      '--provider', 'replay', '--fixture', REPLAY,
      '--out', model(), '--yes',
    ]);
  });

  it('reports status without prompting, exiting 1 while incomplete', () => {
    const run = runCli(['approve', model(), '--status']);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('not fully reviewed');
    expect(run.stdout).toContain('3 unreviewed');
    expect(run.stdout).not.toContain('[a]ccept');
  });

  it('shows each rule beside the words it came from', () => {
    const run = runCli(['approve', model()], 'q\n');
    expect(run.stdout).toContain('The clause says:');
    expect(run.stdout).toContain('If the contract is a sales contract');
    expect(run.stdout).toContain('The rule claims:');
  });

  it('records every piped decision, not just the first', () => {
    // Regression: one readline interface per prompt discarded buffered stdin, so only the
    // first answer was ever read and no sidecar was written.
    const target = join(workspace, 'piped.loophole.json');
    runCli([
      'extract', DOCUMENT,
      '--provider', 'replay', '--fixture', REPLAY,
      '--out', target, '--yes',
    ]);

    const run = runCli(['approve', target], 'a\na\nr\nmisreads the clause\n');
    expect(run.stdout).toContain('Recorded 3 decision(s)');

    const sidecar = target.replace('.loophole.json', '.approvals.json');
    const recorded = JSON.parse(readFileSync(sidecar, 'utf8')) as {
      records: { decision: string; reason?: string }[];
    };
    expect(recorded.records).toHaveLength(3);
    expect(recorded.records.filter((r) => r.decision === 'accept')).toHaveLength(2);
    expect(recorded.records.filter((r) => r.decision === 'reject')).toHaveLength(1);
    expect(recorded.records.find((r) => r.decision === 'reject')?.reason).toBe(
      'misreads the clause',
    );
  });

  it('refuses a rejection with no reason and leaves the rule unreviewed', () => {
    const target = join(workspace, 'noreason.loophole.json');
    runCli([
      'extract', DOCUMENT,
      '--provider', 'replay', '--fixture', REPLAY,
      '--out', target, '--yes',
    ]);

    const run = runCli(['approve', target], 'r\n\nq\n');
    expect(run.stderr).toContain('requires a reason');
    expect(run.stdout).toContain('No decisions recorded');
  });

  it('stops at q without recording anything', () => {
    const target = join(workspace, 'quit.loophole.json');
    runCli([
      'extract', DOCUMENT,
      '--provider', 'replay', '--fixture', REPLAY,
      '--out', target, '--yes',
    ]);
    const run = runCli(['approve', target], 'q\n');
    expect(run.stdout).toContain('No decisions recorded');
  });

  it('carries approvals forward and invalidates them when the document changes', () => {
    const target = join(workspace, 'amend.loophole.json');
    runCli([
      'extract', DOCUMENT,
      '--provider', 'replay', '--fixture', REPLAY,
      '--out', target, '--yes',
    ]);
    runCli(['approve', target], 'a\na\na\n');
    expect(runCli(['approve', target, '--status']).status).toBe(0);

    // Amend the embedded document, exactly as a policy revision would.
    const model = JSON.parse(readFileSync(target, 'utf8')) as {
      docs: { text: string }[];
    };
    const doc = model.docs[0];
    if (doc !== undefined) doc.text = `${doc.text}\n(7) This paragraph is new.`;
    writeFileSync(target, JSON.stringify(model), 'utf8');

    const after = runCli(['approve', target, '--status']);
    expect(after.status).toBe(1);
    expect(after.stdout).toContain('stale');
    expect(after.stdout).toContain('no longer apply');
  });
});
