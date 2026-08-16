/**
 * Compare an extracted model of reg. 34 against the hand-authored control.
 *
 * This is the go/no-go for extraction. The control is what a careful human produced from the
 * same text; the comparison is the only way to distinguish "the extractor works" from "the
 * extractor produced something plausible".
 *
 * What this validates and what it does not, stated plainly: the replay fixture is
 * hand-written, so this measures Loophole's **defences** — grounding, scoring, coverage — and
 * not any provider's accuracy. The fixture is seeded with the failure modes language models
 * actually exhibit, and every one of them must be caught.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeVerified } from '../src/core/analyzer/index.js';
import { deserialize } from '../src/core/ir/serialize.js';
import { validateModel } from '../src/core/ir/validate.js';
import type { PolicyModel, Rule } from '../src/core/ir/types.js';
import { proposeRules, proposeSchema } from '../src/extraction/extract.js';
import { parseReplayFixture, replayProvider } from '../src/extraction/replay.js';
import { segment } from '../src/extraction/segment.js';

function projectRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('could not locate project root');
}

const ROOT = projectRoot();
const EXAMPLE_DIR = join(ROOT, 'examples', 'uk-consumer-refunds');
const text = readFileSync(join(EXAMPLE_DIR, 'source', 'ccr-2013-reg-34.txt'), 'utf8');

/** Identity of a rule for comparison: which clause, and what it decides. */
function signature(rule: Rule): string {
  const outcome = Object.entries(rule.then)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([field, value]) => `${field}=${String(value)}`)
    .join(',');
  return `${rule.source.clause} -> ${outcome}`;
}

function loadControl(): PolicyModel {
  const parsed = deserialize(readFileSync(join(EXAMPLE_DIR, 'ccr-reg-34.loophole.json'), 'utf8'));
  if (!parsed.ok) throw new Error('control model failed to parse; run build-fixture-reg34 first');
  return parsed.value;
}

async function main(): Promise<void> {
  const control = loadControl();
  const doc = control.docs[0];
  if (doc === undefined) throw new Error('control has no document');

  const fixtureRaw = readFileSync(
    join(ROOT, 'tests', 'fixtures', 'replay-ccr-reg-34-adversarial.json'),
    'utf8',
  );
  const fixture = parseReplayFixture(fixtureRaw);
  if (!fixture.ok) throw new Error(`fixture unusable: ${fixture.error.message}`);

  const segments = segment(text);
  const provider = replayProvider(fixture.value);

  const schema = await proposeSchema(doc, segments, provider);
  if (!schema.ok) throw new Error(`schema phase failed: ${schema.error.message}`);

  const extracted = await proposeRules(doc, segments, schema.value.schema, provider, { passes: 3 });
  if (!extracted.ok) throw new Error(`rule phase failed: ${extracted.error.message}`);

  const result = extracted.value;

  console.log('=== SCHEMA ===');
  const controlVars = control.vars.map((v) => v.name).sort();
  const extractedVars = result.model.vars.map((v) => v.name).sort();
  console.log(`control vars:   ${controlVars.join(', ')}`);
  console.log(`extracted vars: ${extractedVars.join(', ')}`);
  console.log(
    `schema identical: ${JSON.stringify(controlVars) === JSON.stringify(extractedVars) ? 'YES' : 'NO'}`,
  );

  console.log('\n=== GROUNDING REJECTIONS ===');
  console.log(`${result.rejections.length} proposals rejected:`);
  for (const rejection of result.rejections) {
    console.log(`  [${rejection.code}] ${rejection.message}`);
    if (rejection.quote !== '') console.log(`      quote: "${rejection.quote.slice(0, 90)}"`);
  }

  console.log('\n=== RULES ===');
  const controlSigs = new Set(control.rules.map(signature));
  const extractedSigs = new Set(result.model.rules.map(signature));

  console.log(`control:   ${control.rules.length} rules`);
  console.log(`extracted: ${result.model.rules.length} rules`);

  const reproduced = [...controlSigs].filter((s) => extractedSigs.has(s));
  const missed = [...controlSigs].filter((s) => !extractedSigs.has(s));
  const extra = [...extractedSigs].filter((s) => !controlSigs.has(s));

  console.log(`\nreproduced (${reproduced.length}/${controlSigs.size}):`);
  for (const s of reproduced.sort()) console.log(`  + ${s}`);
  if (missed.length > 0) {
    console.log(`\nmissed (${missed.length}):`);
    for (const s of missed.sort()) console.log(`  - ${s}`);
  }
  if (extra.length > 0) {
    console.log(`\nnot in control (${extra.length}):`);
    for (const s of extra.sort()) console.log(`  ? ${s}`);
  }

  console.log('\nconfidence:');
  for (const rule of result.model.rules) {
    console.log(
      `  ${rule.id.padEnd(10)} ${(rule.confidence * 100).toFixed(0)}%${rule.needsReview ? ' (needs review)' : ''}  ${signature(rule)}`,
    );
  }

  console.log('\n=== PRECEDENCE ===');
  console.log(`control asserts:   ${control.precedence.length}`);
  console.log(`extracted proposes: ${result.proposedPrecedence.length} (awaiting approval)`);
  for (const p of result.proposedPrecedence) {
    console.log(
      `  ${p.precedence.winner} overrides ${p.precedence.loser} — "${p.precedence.source.quote}" (${p.passCount} passes)`,
    );
  }
  console.log(`in emitted model:   ${result.model.precedence.length}`);

  console.log('\n=== COVERAGE ===');
  console.log(`extracted: ${result.coverage.covered} of ${result.coverage.segments} clauses`);
  console.log(`unmodelled: ${result.coverage.unmodelled.map((u) => u.label).join(', ')}`);

  console.log('\n=== ANALYSIS ===');
  const validation = validateModel(result.model);
  if (!validation.ok) {
    console.log(`extracted model FAILED validation: ${validation.error.map((e) => e.code).join(', ')}`);
    process.exit(1);
  }
  console.log('extracted model validates: YES');

  const { report, failures } = analyzeVerified(validation.value);
  console.log(`verification failures: ${failures.length}`);
  console.log(`findings: ${report.findings.length}`);
  for (const finding of report.findings) {
    console.log(
      `  ${finding.kind}${finding.decisionField === null ? '' : ` on "${finding.decisionField}"`}` +
        `${finding.ruleIds.length > 0 ? ` (${finding.ruleIds.join(' vs ')})` : ''}`,
    );
  }

  const controlValidation = validateModel(control);
  if (controlValidation.ok) {
    const controlReport = analyzeVerified(controlValidation.value).report;
    console.log(`\ncontrol findings: ${controlReport.findings.length}`);
    for (const finding of controlReport.findings) {
      console.log(
        `  ${finding.kind}${finding.decisionField === null ? '' : ` on "${finding.decisionField}"`}` +
          `${finding.ruleIds.length > 0 ? ` (${finding.ruleIds.join(' vs ')})` : ''}`,
      );
    }
  }
}

void main();
