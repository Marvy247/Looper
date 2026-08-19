import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * CLI integration tests.
 *
 * These run the compiled binary the way a judge would, which is the only way to
 * cover argument parsing, exit codes, and the offline guarantee end to end.
 *
 * `npm run verify` builds before testing, so dist/ is present. When it is not, the
 * suite fails loudly rather than skipping: a silently skipped integration test is
 * worse than no test, because it reports success while covering nothing.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'dist', 'src', 'cli', 'main.js');
const FIXTURE = join(ROOT, 'examples', 'uk-consumer-refunds', 'ccr-reg-30.loophole.json');

interface Run {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(args: readonly string[]): Run {
  try {
    const stdout = execFileSync('node', [CLI, ...args], {
      encoding: 'utf8',
      // No network, and deliberately no API key in the environment: the default
      // path must work without either.
      env: { PATH: process.env['PATH'] ?? '', NO_COLOR: '1' },
    });
    return { status: 0, stdout, stderr: '' };
  } catch (cause) {
    const e = cause as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

describe('CLI', () => {
  it('is built before these tests run', () => {
    expect(
      existsSync(CLI),
      'dist/src/cli/main.js is missing — run `npm run build` (or `npm run verify`) first',
    ).toBe(true);
  });

  it('analyzes the committed fixture with no API key and no network', () => {
    const run = runCli([FIXTURE]);
    expect(run.stdout).toContain('CONTRADICTIONS (3)');
    expect(run.stdout).toContain('30(4) says periodRunsFrom = lastGoodsPossession');
    expect(run.stdout).toContain('30(6) says periodRunsFrom = firstGoodsPossession');
    expect(run.stdout).toContain('4 of 4 findings independently re-verified');
  });

  it('exits 1 when findings are present, so it works as a CI gate', () => {
    expect(runCli([FIXTURE]).status).toBe(1);
  });

  it('exits 0 for a policy whose collisions are all resolved by its own text', () => {
    // A resolved overlap is the document working correctly, not a defect. Failing a CI gate on it
    // would make a well-drafted policy indistinguishable from a broken one.
    const amended = join(
      ROOT,
      'examples',
      'retailer-returns',
      'northwind-returns-amended.loophole.json',
    );
    const run = runCli([amended]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('RESOLVED OVERLAPS (5)');
    expect(run.stdout).not.toContain('CONTRADICTIONS');

    // And the same policy before amendment fails the gate.
    const broken = join(ROOT, 'examples', 'retailer-returns', 'northwind-returns.loophole.json');
    expect(runCli([broken]).status).toBe(1);
  });

  it('exits 0 for the well-drafted statutory provision', () => {
    const reg34 = join(ROOT, 'examples', 'uk-consumer-refunds', 'ccr-reg-34.loophole.json');
    expect(runCli([reg34]).status).toBe(0);
  });

  it('exits 2 on a missing file, naming the path', () => {
    const run = runCli(['does-not-exist.json']);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('does-not-exist.json');
  });

  it('exits 2 on an unknown option and shows usage', () => {
    const run = runCli([FIXTURE, '--nope']);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('unknown option "--nope"');
    expect(run.stderr).toContain('Usage:');
  });

  it('rejects a non-numeric gap budget', () => {
    const run = runCli([FIXTURE, '--gap-budget', 'lots']);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('positive integer');
  });

  it('prints usage and exits 0 for --help', () => {
    const run = runCli(['--help']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('check runs entirely offline and needs no API key');
    expect(run.stdout).toContain('loophole extract');
    expect(run.stdout).toContain('loophole approve');
  });

  it('accepts an explicit check subcommand as well as a bare path', () => {
    const bare = runCli([FIXTURE]);
    const explicit = runCli(['check', FIXTURE]);
    expect(explicit.status).toBe(bare.status);
    expect(explicit.stdout).toBe(bare.stdout);
  });

  it('reports clause coverage beside search completeness', () => {
    // An exhaustive search of a partial model is not an exhaustive search of the policy, so
    // the two figures have to appear together.
    const run = runCli([FIXTURE]);
    expect(run.stdout).toContain('Clause coverage 5 of 16 clauses modelled');
    expect(run.stdout).toContain('not over the policy');
    expect(run.stdout).toContain('unmodelled: 30(1)');
  });

  it('does not accuse a hand-authored model of being unreviewed', () => {
    // Every rule carries full confidence and there is no approvals sidecar, so no claim about
    // review state is made at all. Warning here would be noise.
    const run = runCli([FIXTURE]);
    expect(run.stdout).not.toContain('not fully reviewed');
    expect(run.stdout).not.toContain('appears to have been extracted');
  });

  it('emits a machine-readable report with --json', () => {
    const run = runCli([FIXTURE, '--json']);
    const parsed = JSON.parse(run.stdout) as {
      findings: unknown[];
      stats: { contradictionSearchComplete: boolean };
    };
    expect(parsed.findings).toHaveLength(4);
    expect(parsed.stats.contradictionSearchComplete).toBe(true);
  });

  it('prints untrimmed clauses with --full-quotes', () => {
    const trimmed = runCli([FIXTURE]).stdout;
    const full = runCli([FIXTURE, '--full-quotes']).stdout;
    expect(trimmed).toContain('...');
    expect(full).toContain('the last of the goods come into the physical possession of');
    expect(full.length).toBeGreaterThan(trimmed.length);
  });

  it('produces byte-identical output across runs', () => {
    expect(runCli([FIXTURE]).stdout).toBe(runCli([FIXTURE]).stdout);
  });
});
