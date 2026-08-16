#!/usr/bin/env node
/**
 * The Loophole CLI.
 *
 * Three commands. `check` is the default, works offline with no key, and is the only one a
 * judge or a CI job needs. `extract` and `approve` exist for producing and reviewing models.
 */

import { createInterface } from 'node:readline';

import { runApprove } from './approve.js';
import { runCheck, type Writer } from './check.js';
import { runExtract } from './extract.js';
import { EXIT } from './exit.js';

const USAGE = `Loophole — prove where a policy contradicts itself or says nothing.

Usage:
  loophole check <model.loophole.json> [options]     Analyse a model (default command)
  loophole extract <document> [options]              Compile a document into a model
  loophole approve <model.loophole.json> [--status]  Review extracted rules

check options:
  --json              Emit the machine-readable report instead of prose
  --full-quotes       Print quoted clauses in full rather than trimmed
  --gap-budget <n>    Maximum assignments to evaluate during gap search

extract options:
  --passes <n>        Independent extraction passes (default 3; more than one is
                      required for any confidence signal at all)
  --provider <name>   replay (offline, needs --fixture) or openai (any
                      OpenAI-compatible /chat/completions endpoint)
  --fixture <file>    Fixture file, required by the replay provider
  --model <name>      Model name, required by the openai provider
  --base-url <url>    Endpoint root (default https://api.openai.com/v1)
  --out <file>        Where to write the model (default <document>.loophole.json)
  --yes               Skip the confirmation prompt; the disclosure is still printed

  The openai provider reads LOOPHOLE_API_KEY, and accepts LOOPHOLE_MODEL and
  LOOPHOLE_BASE_URL as alternatives to the flags.

approve options:
  --status            Report review status and exit without prompting

Exit codes:
  0  clean - no contradictions, no gaps (or a fully reviewed model)
  1  findings present, or review incomplete
  2  bad input
  3  internal error - a finding failed independent re-verification
  4  declined at the confirmation prompt

check runs entirely offline and needs no API key. extract is the only command that
can reach a network.`;

interface Parsed {
  readonly command: 'check' | 'extract' | 'approve' | 'help';
  readonly target: string | null;
  readonly flags: ReadonlyMap<string, string | true>;
  readonly error?: string;
}

const VALUED_FLAGS = new Set(['gap-budget', 'passes', 'provider', 'fixture', 'out', 'base-url', 'model']);
const BARE_FLAGS = new Set(['json', 'full-quotes', 'yes', 'status', 'help', 'h']);

function parse(argv: readonly string[]): Parsed {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;

    if (!arg.startsWith('-')) {
      positional.push(arg);
      continue;
    }

    const name = arg.replace(/^--?/, '');
    if (BARE_FLAGS.has(name)) {
      flags.set(name, true);
      continue;
    }
    if (VALUED_FLAGS.has(name)) {
      const value = argv[i + 1];
      i += 1;
      if (value === undefined || value.startsWith('-')) {
        return { command: 'help', target: null, flags, error: `--${name} requires a value` };
      }
      flags.set(name, value);
      continue;
    }
    return { command: 'help', target: null, flags, error: `unknown option "${arg}"` };
  }

  if (flags.has('help') || flags.has('h')) return { command: 'help', target: null, flags };

  const first = positional[0];
  if (first === undefined) {
    return { command: 'help', target: null, flags, error: 'no command or file given' };
  }

  // A bare path means `check`, which keeps the simplest invocation the shortest one.
  if (first === 'check' || first === 'extract' || first === 'approve') {
    const target = positional[1];
    if (target === undefined) {
      return { command: 'help', target: null, flags, error: `${first} requires a file argument` };
    }
    if (positional.length > 2) {
      return { command: 'help', target: null, flags, error: `unexpected argument "${positional[2]}"` };
    }
    return { command: first, target, flags };
  }

  if (positional.length > 1) {
    return { command: 'help', target: null, flags, error: `unexpected argument "${positional[1]}"` };
  }
  return { command: 'check', target: first, flags };
}

function positiveInteger(value: string | true | undefined, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (value === true) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

async function main(argv: readonly string[]): Promise<number> {
  const out: Writer = (text) => process.stdout.write(text);
  const errOut: Writer = (text) => process.stderr.write(text);

  const parsed = parse(argv);

  if (parsed.command === 'help') {
    if (parsed.error !== undefined) {
      errOut(`loophole: ${parsed.error}\n\n${USAGE}\n`);
      return EXIT.BAD_INPUT;
    }
    out(`${USAGE}\n`);
    return EXIT.CLEAN;
  }

  const target = parsed.target;
  if (target === null) {
    errOut(`loophole: no file given\n\n${USAGE}\n`);
    return EXIT.BAD_INPUT;
  }

  if (parsed.command === 'check') {
    const gapBudget = positiveInteger(parsed.flags.get('gap-budget'), 0);
    if (gapBudget === null) {
      errOut('loophole: --gap-budget must be a positive integer\n');
      return EXIT.BAD_INPUT;
    }
    return runCheck(
      {
        modelPath: target,
        json: parsed.flags.get('json') === true,
        fullQuotes: parsed.flags.get('full-quotes') === true,
        gapBudget: gapBudget === 0 ? undefined : gapBudget,
      },
      out,
      errOut,
    );
  }

  if (parsed.command === 'extract') {
    const passes = positiveInteger(parsed.flags.get('passes'), 3);
    if (passes === null) {
      errOut('loophole: --passes must be a positive integer\n');
      return EXIT.BAD_INPUT;
    }
    const provider = parsed.flags.get('provider');
    const fixture = parsed.flags.get('fixture');
    const outPath = parsed.flags.get('out');
    const baseUrl = parsed.flags.get('base-url');
    const model = parsed.flags.get('model');

    return runExtract(
      {
        documentPath: target,
        outPath: typeof outPath === 'string' ? outPath : undefined,
        passes,
        provider: typeof provider === 'string' ? provider : 'replay',
        fixturePath: typeof fixture === 'string' ? fixture : undefined,
        baseUrl: typeof baseUrl === 'string' ? baseUrl : undefined,
        model: typeof model === 'string' ? model : undefined,
        assumeYes: parsed.flags.get('yes') === true,
      },
      out,
      errOut,
      ask,
    );
  }

  return runApprove(
    { modelPath: target, statusOnly: parsed.flags.get('status') === true },
    out,
    errOut,
    question,
  );
}

/**
 * Read a line from stdin, using one shared reader for the whole process.
 *
 * A fresh `createInterface` per prompt looks equivalent but is not: on piped input the first
 * interface buffers a chunk of stdin and closing it discards the remainder, so every answer
 * after the first is silently lost. That failure is invisible interactively and only shows up
 * when the review loop is scripted — which is exactly how it is tested.
 */
let sharedLines: AsyncIterator<string> | null = null;

function lineReader(): AsyncIterator<string> {
  if (sharedLines === null) {
    sharedLines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  }
  return sharedLines;
}

async function question(text: string): Promise<string> {
  process.stdout.write(text);
  const result = await lineReader().next();
  return typeof result.value === 'string' ? result.value : '';
}

async function ask(text: string): Promise<boolean> {
  const answer = (await question(text)).trim().toLowerCase();
  return answer === 'y' || answer === 'yes';
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((cause: unknown) => {
    process.stderr.write(`loophole: ${cause instanceof Error ? cause.stack : String(cause)}\n`);
    process.exit(EXIT.INTERNAL);
  });
