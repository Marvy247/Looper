/**
 * `loophole extract` — compile a policy document into a model.
 *
 * The only command that can reach a network, and the only one that costs money. Both facts
 * are stated to the user before anything is transmitted.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

import { serialize } from '../core/ir/serialize.js';
import { extract, type SchemaDecision } from '../extraction/extract.js';
import type { Schema } from '../extraction/ground.js';
import { parseReplayFixture, replayProvider } from '../extraction/replay.js';
import { openAICompatibleProvider } from '../extraction/providers/openai-compatible.js';
import { withRetry, type CompletionProvider } from '../extraction/provider.js';
import { EXIT } from './exit.js';
import type { Writer } from './check.js';

export interface ExtractCliOptions {
  readonly documentPath: string;
  readonly outPath: string | undefined;
  readonly passes: number;
  readonly provider: string;
  readonly fixturePath: string | undefined;
  readonly baseUrl: string | undefined;
  readonly model: string | undefined;
  readonly assumeYes: boolean;
}

/** Rough token estimate. Deliberately conservative: four characters per token understates. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

/**
 * Resolve the provider named on the command line.
 *
 * Two are supported: `replay`, which serves committed fixtures offline, and `openai`, which is a
 * generic adapter for any OpenAI-compatible `/chat/completions` endpoint. The base URL and model
 * must be supplied rather than defaulted to a specific model name, because model names change
 * and a stale default would fail confusingly months from now.
 */
function resolveProvider(
  options: ExtractCliOptions,
  errOut: Writer,
): CompletionProvider | number {
  if (options.provider === 'replay') {
    if (options.fixturePath === undefined) {
      errOut('loophole: --provider replay requires --fixture <file>\n');
      return EXIT.BAD_INPUT;
    }
    let raw: string;
    try {
      raw = readFileSync(options.fixturePath, 'utf8');
    } catch (cause) {
      errOut(`loophole: cannot read fixture ${options.fixturePath}: ${message(cause)}\n`);
      return EXIT.BAD_INPUT;
    }
    const fixture = parseReplayFixture(raw);
    if (!fixture.ok) {
      errOut(`loophole: fixture is unusable: ${fixture.error.message}\n`);
      return EXIT.BAD_INPUT;
    }
    return replayProvider(fixture.value);
  }

  if (options.provider !== 'openai') {
    errOut(
      `loophole: unknown provider "${options.provider}".\n` +
        '  Available:\n' +
        '    replay  offline, serves a committed fixture (requires --fixture)\n' +
        '    openai  any OpenAI-compatible /chat/completions endpoint\n',
    );
    return EXIT.BAD_INPUT;
  }

  const apiKey = process.env['LOOPHOLE_API_KEY'];
  if (apiKey === undefined || apiKey.trim() === '') {
    errOut(
      'loophole: extraction requires an API key, and none is configured.\n' +
        '  Set LOOPHOLE_API_KEY to extract a model from a document.\n' +
        '\n' +
        '  Analysing an existing model needs no key and no network:\n' +
        '      loophole check <model.loophole.json>\n' +
        '\n' +
        '  To exercise extraction offline, use the bundled replay provider:\n' +
        '      loophole extract <document> --provider replay --fixture <fixture.json>\n',
    );
    return EXIT.BAD_INPUT;
  }

  const model = options.model ?? process.env['LOOPHOLE_MODEL'];
  if (model === undefined || model.trim() === '') {
    errOut(
      'loophole: --model is required for the openai provider (or set LOOPHOLE_MODEL).\n' +
        '  No default is assumed: model names change, and a stale default fails confusingly.\n',
    );
    return EXIT.BAD_INPUT;
  }

  return openAICompatibleProvider({
    baseUrl: options.baseUrl ?? process.env['LOOPHOLE_BASE_URL'] ?? DEFAULT_BASE_URL,
    apiKey,
    model,
  });
}

export async function runExtract(
  options: ExtractCliOptions,
  out: Writer,
  errOut: Writer,
  confirm: (prompt: string) => Promise<boolean>,
): Promise<number> {
  let text: string;
  try {
    text = readFileSync(options.documentPath, 'utf8');
  } catch (cause) {
    errOut(`loophole: cannot read ${options.documentPath}: ${message(cause)}\n`);
    return EXIT.BAD_INPUT;
  }

  const provider = resolveProvider(options, errOut);
  if (typeof provider === 'number') return provider;

  // Requirement R7.1 and R7.2: state what will be transmitted, every time. With --yes the
  // confirmation is skipped but the disclosure is still printed, so a scripted run leaves the
  // same record as an interactive one.
  const tokens = estimateTokens(text);
  out('Extraction will transmit the following:\n');
  out(`  Document   ${options.documentPath}\n`);
  out(`  Size       ${text.length.toLocaleString('en-US')} characters (~${tokens.toLocaleString('en-US')} tokens)\n`);
  out(`  Provider   ${provider.name}\n`);
  out(`  Requests   ${options.passes + 1} (1 schema + ${options.passes} rule passes)\n`);
  out(
    `  Cost       scales with document size and pass count; ~${(tokens * (options.passes + 1)).toLocaleString('en-US')} input tokens total\n`,
  );
  out('  Nothing else is sent: only the document text and the extraction instructions.\n');
  out('\n');

  if (!options.assumeYes) {
    const proceed = await confirm('Proceed? [y/N] ');
    if (!proceed) {
      out('Aborted. Nothing was transmitted.\n');
      return EXIT.DECLINED;
    }
  }

  const docId = basename(options.documentPath).replace(/\.[^.]+$/, '');

  // The schema gate. Non-interactive here by design: a schema shown and instantly accepted
  // would be a review in name only, so `extract` writes the proposal out and the human reviews
  // it with `loophole approve` before the model is used.
  const decideSchema = (proposed: Schema): SchemaDecision => {
    out('\nProposed schema:\n');
    for (const v of proposed.vars) out(`  var       ${v.name} — ${v.description}\n`);
    for (const d of proposed.decisions) out(`  decision  ${d.name} — ${d.description}\n`);
    out('\n');
    return { kind: 'accept' };
  };

  const result = await extract(text, docId, docId, {
    provider: withRetry(provider, { notify: (m) => errOut(`${m}\n`) }),
    passes: options.passes,
    decideSchema,
  });

  if (!result.ok) {
    errOut(`loophole: extraction failed: ${result.error.message}\n`);
    for (const detail of result.error.details ?? []) {
      errOut(`  ${detail.path}: ${detail.message}\n`);
    }
    return EXIT.BAD_INPUT;
  }

  const { model, rejections, coverage, passes, usage, proposedPrecedence } = result.value;

  out(`Extracted ${model.rules.length} rules from ${passes} passes.\n`);
  // "Confirmed" means agreed by every pass — deliberately not `confidence === 1`, which with a
  // single pass is arithmetically 1 while providing no agreement evidence whatsoever. Reporting
  // those as unanimous would be the exact overclaim the product steering forbids.
  out(
    `  Confidence   ${model.rules.filter((r) => !r.needsReview).length} confirmed by every pass, ` +
      `${model.rules.filter((r) => r.needsReview).length} need review\n`,
  );
  out(`  Coverage     ${coverage.covered} of ${coverage.segments} clauses modelled\n`);
  if (coverage.unmodelled.length > 0) {
    out(`  Unmodelled   ${coverage.unmodelled.map((u) => u.label).join(', ')}\n`);
  }
  if (rejections.length > 0) {
    out(`  Rejected     ${rejections.length} proposals could not be grounded:\n`);
    for (const rejection of rejections) {
      out(`                 [${rejection.code}] ${rejection.message}\n`);
    }
  }
  if (proposedPrecedence.length > 0) {
    out(
      `  Precedence   ${proposedPrecedence.length} override(s) proposed; each requires approval and is NOT in the model\n`,
    );
  }
  if (usage.in > 0 || usage.out > 0) {
    out(`  Tokens       ${usage.in.toLocaleString('en-US')} in, ${usage.out.toLocaleString('en-US')} out\n`);
  }

  const outPath = options.outPath ?? `${docId}.loophole.json`;
  try {
    writeFileSync(outPath, `${serialize(model)}\n`, 'utf8');
  } catch (cause) {
    errOut(`loophole: cannot write ${outPath}: ${message(cause)}\n`);
    return EXIT.BAD_INPUT;
  }

  out(`\nWrote ${outPath}\n`);
  out('This model is UNREVIEWED. Review it before relying on any finding:\n');
  out(`    loophole approve ${outPath}\n`);
  return EXIT.CLEAN;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
