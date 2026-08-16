/**
 * Hand-authored control model for CCR 2013 reg. 34 (reimbursement by the trader).
 *
 * This is the **control** for validating extraction. Comparing an extracted model against a
 * hand-authored one is the only way to distinguish "the extractor works" from "the extractor
 * produced something plausible".
 *
 * Reg. 34 was chosen deliberately as a contrast to reg. 30. Where reg. 30 has paragraphs that
 * collide with nothing resolving them, reg. 34(1) says "subject to paragraph (10)" — genuine,
 * quotable overriding language. A well-drafted provision should come back clean, and a tool
 * that cannot tell the two apart is worthless.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeVerified } from '../src/core/analyzer/index.js';
import { hashModel, serialize } from '../src/core/ir/serialize.js';
import { SCHEMA_VERSION } from '../src/core/ir/types.js';
import type { Expr, PolicyModel, SourceRef, VarDecl } from '../src/core/ir/types.js';
import { validateModel } from '../src/core/ir/validate.js';
import { coverageReport, segment } from '../src/extraction/segment.js';

function projectRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('could not locate project root');
}

const EXAMPLE_DIR = join(projectRoot(), 'examples', 'uk-consumer-refunds');
const DOC_ID = 'ccr-2013-reg-34';
const text = readFileSync(join(EXAMPLE_DIR, 'source', 'ccr-2013-reg-34.txt'), 'utf8');

function quote(clause: string, needle: string): SourceRef {
  const start = text.indexOf(needle);
  if (start === -1) throw new Error(`clause ${clause}: quote not found verbatim: ${needle.slice(0, 60)}…`);
  if (text.indexOf(needle, start + 1) !== -1) {
    throw new Error(`clause ${clause}: quote is ambiguous (appears more than once)`);
  }
  return { docId: DOC_ID, clause, quote: needle, span: { start, end: start + needle.length } };
}

const v = (name: string, type: VarDecl['type'], description: string): VarDecl => ({
  name,
  type,
  description,
});

const vars: readonly VarDecl[] = [
  v('contractType', { kind: 'enum', values: ['sales', 'other'] }, 'the kind of contract'),
  v('traderOfferedCollection', { kind: 'bool' }, 'the trader offered to collect the goods'),
  v(
    'consumerChoseEnhancedDelivery',
    { kind: 'bool' },
    'the consumer chose delivery costing more than the cheapest common kind',
  ),
  v(
    'handlingBeyondNecessary',
    { kind: 'bool' },
    'the goods were handled beyond what is necessary to establish their nature',
  ),
  v(
    'cancellationInfoProvided',
    { kind: 'bool' },
    'the trader provided the required information on the right to cancel',
  ),
];

const decisions: readonly VarDecl[] = [
  v(
    'goodsRefund',
    { kind: 'enum', values: ['full', 'reducedByDiminishedValue'] },
    'what the trader must reimburse for the goods',
  ),
  v(
    'deliveryRefund',
    { kind: 'enum', values: ['full', 'cappedAtCheapest'] },
    'what the trader must reimburse for delivery',
  ),
  v(
    'deadlineRunsFrom',
    { kind: 'enum', values: ['goodsBackOrEvidenceOfReturn', 'informedOfDecision'] },
    'the event the 14-day reimbursement deadline is measured from',
  ),
  v('feeOnRefund', { kind: 'enum', values: ['prohibited'] }, 'whether a fee may be charged'),
];

const is = (name: string, value: string | boolean): Expr => ({
  node: 'atom',
  atom: { var: name, op: 'eq', value },
});
const and = (...of: Expr[]): Expr => ({ node: 'and', of });
const not = (of: Expr): Expr => ({ node: 'not', of });

/** An unconditional rule. An empty conjunction is true, which is the correct reading of a
 *  paragraph that states a duty without qualifying it. */
const always: Expr = { node: 'and', of: [] };

const salesAndNoCollection = and(is('contractType', 'sales'), is('traderOfferedCollection', false));

const model: PolicyModel = {
  schemaVersion: SCHEMA_VERSION,
  docs: [
    {
      id: DOC_ID,
      title:
        'The Consumer Contracts (Information, Cancellation and Additional Charges) Regulations 2013, reg. 34',
      text,
    },
  ],
  vars,
  decisions,
  rules: [
    {
      id: 'reg34-1',
      when: always,
      then: { goodsRefund: 'full' },
      source: quote(
        '34(1)',
        'The trader must reimburse all payments, other than payments for delivery, received from the consumer, subject to paragraph (10).',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'reg34-2',
      when: is('consumerChoseEnhancedDelivery', false),
      then: { deliveryRefund: 'full' },
      source: quote(
        '34(2)',
        'unless the consumer expressly chose a kind of delivery costing more than the least expensive common and generally acceptable kind of delivery offered by the trader.',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'reg34-3',
      when: is('consumerChoseEnhancedDelivery', true),
      then: { deliveryRefund: 'cappedAtCheapest' },
      source: quote(
        '34(3)',
        '(3) In that case, the trader must reimburse any payment for delivery received from the consumer up to the amount',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'reg34-5',
      when: salesAndNoCollection,
      then: { deadlineRunsFrom: 'goodsBackOrEvidenceOfReturn' },
      source: quote(
        '34(5)',
        '(5) If the contract is a sales contract and the trader has not offered to collect the goods, the time is the end of 14 days after—',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'reg34-6',
      when: not(salesAndNoCollection),
      then: { deadlineRunsFrom: 'informedOfDecision' },
      source: quote(
        '34(6)',
        "(6) Otherwise, the time is the end of 14 days after the day on which the trader is informed of the consumer's decision",
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'reg34-8',
      when: always,
      then: { feeOnRefund: 'prohibited' },
      source: quote(
        '34(8)',
        '(8) The trader must not impose any fee on the consumer in respect of the reimbursement.',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      // Paragraph (9) read together with its carve-out in (11): the deduction is unavailable
      // where the trader failed to give the cancellation information.
      id: 'reg34-9',
      when: and(
        is('contractType', 'sales'),
        is('handlingBeyondNecessary', true),
        is('cancellationInfoProvided', true),
      ),
      then: { goodsRefund: 'reducedByDiminishedValue' },
      source: quote(
        '34(9)',
        'the trader may recover that amount from the consumer, up to the contract price.',
      ),
      needsReview: false,
      confidence: 1,
    },
  ],
  // Genuine, quotable overriding language — unlike reg. 30, which states none between its
  // competing paragraphs.
  precedence: [
    {
      winner: 'reg34-9',
      loser: 'reg34-1',
      source: quote('34(1) override', 'subject to paragraph (10)'),
    },
  ],
};

// --- run -------------------------------------------------------------------

const validation = validateModel(model);
if (!validation.ok) {
  console.error('control model failed validation:');
  for (const e of validation.error) console.error(`  [${e.code}] ${e.message}`);
  process.exit(1);
}

const { report, failures } = analyzeVerified(validation.value);
if (failures.length > 0) {
  console.error('INTERNAL ERROR: findings failed independent verification:');
  for (const f of failures) console.error(`  ${f.reason}`);
  process.exit(2);
}

const segments = segment(text);
const coverage = coverageReport(
  segments,
  model.rules.map((r) => r.source.span),
);

console.log(`Model: reg. 34 (hand-authored control)`);
console.log(`Scenario space: ${validation.value.spaceSize} assignments`);
console.log(
  `Rule pairs: ${report.stats.rulePairsTotal} total, ${report.stats.rulePairsSearched} searched, ` +
    `${report.stats.rulePairsResolvedByPrecedence} resolved by precedence`,
);
console.log(`Clause coverage: ${coverage.covered} of ${coverage.segments}`);
console.log(`Unmodelled: ${coverage.unmodelled.map((u) => u.label).join(', ') || '(none)'}`);
console.log(`Findings: ${report.findings.length}`);
for (const finding of report.findings) {
  const label = finding.kind.toUpperCase();
  console.log(
    `  ${label}${finding.decisionField === null ? '' : ` on "${finding.decisionField}"`}` +
      `${finding.ruleIds.length > 0 ? ` (${finding.ruleIds.join(' vs ')})` : ''}` +
      ` — ${finding.witnessCount} of ${validation.value.spaceSize} scenarios`,
  );
}

const outPath = join(EXAMPLE_DIR, 'ccr-reg-34.loophole.json');
writeFileSync(outPath, `${serialize(model)}\n`, 'utf8');
console.log(`\nWrote ${outPath}`);
console.log(`Model hash: ${hashModel(model)}`);
