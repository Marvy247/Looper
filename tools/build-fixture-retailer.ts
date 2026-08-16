/**
 * Build the synthetic retailer returns fixture.
 *
 * A fictional policy (see ../examples/retailer-returns/NOTICE.md) modelling the everyday case: a
 * few short clauses written at different times that quietly disagree. Where the statutory fixtures
 * prove Loophole finds defects in text nobody wrote for its benefit, this one answers "what would
 * it find in my policy?".
 *
 * Each clause is transcribed on its own terms, exactly as with the legislation. No precedence is
 * asserted, because the policy states none — which is itself realistic: retailers rarely say which
 * of their clauses wins.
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

const EXAMPLE_DIR = join(projectRoot(), 'examples', 'retailer-returns');
const DOC_ID = 'northwind-returns';
const text = readFileSync(join(EXAMPLE_DIR, 'source', 'northwind-returns-policy.txt'), 'utf8');

function quote(clause: string, needle: string): SourceRef {
  const start = text.indexOf(needle);
  if (start === -1) throw new Error(`clause ${clause}: quote not found verbatim: ${needle}`);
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
  v(
    'itemCondition',
    { kind: 'enum', values: ['asDescribed', 'faulty'] },
    'the condition the item arrived in',
  ),
  v(
    'purchaseType',
    { kind: 'enum', values: ['regular', 'sale', 'finalSale', 'gift'] },
    'how the item was purchased',
  ),
  v('daysSinceDelivery', { kind: 'dayOffset', min: 1, max: 45 }, 'days since delivery'),
];

const decisions: readonly VarDecl[] = [
  v('returnAccepted', { kind: 'enum', values: ['yes', 'no'] }, 'whether the return is accepted'),
  v(
    'refundMethod',
    { kind: 'enum', values: ['originalPayment', 'storeCredit'] },
    'how the refund is issued',
  ),
  v(
    'returnPostagePaidBy',
    { kind: 'enum', values: ['customer', 'us'] },
    'who pays return postage',
  ),
];

const is = (name: string, value: string): Expr => ({
  node: 'atom',
  atom: { var: name, op: 'eq', value },
});
const day = (op: 'lte' | 'gt', value: number): Expr => ({
  node: 'atom',
  atom: { var: 'daysSinceDelivery', op, value },
});
const and = (...of: Expr[]): Expr => ({ node: 'and', of });

/** Unconditional. An empty conjunction is true — the right reading of an unqualified statement. */
const always: Expr = { node: 'and', of: [] };

const model: PolicyModel = {
  schemaVersion: SCHEMA_VERSION,
  docs: [
    {
      id: DOC_ID,
      title: 'Northwind Supply Co. returns policy (synthetic example)',
      text,
    },
  ],
  vars,
  decisions,
  rules: [
    {
      id: 'c2-1',
      when: and(is('itemCondition', 'asDescribed'), day('lte', 30)),
      then: { returnAccepted: 'yes' },
      source: quote(
        '2.1',
        '2.1 Items that are as described may be returned within 30 days of delivery.',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'c2-2',
      when: always,
      then: { refundMethod: 'originalPayment' },
      source: quote('2.2', '2.2 Refunds are issued to the original payment method.'),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'c2-3',
      when: is('itemCondition', 'asDescribed'),
      then: { returnPostagePaidBy: 'customer' },
      source: quote(
        '2.3',
        '2.3 Customers pay return postage on items returned under clause 2.1.',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'c3-2',
      when: and(is('purchaseType', 'sale'), day('gt', 14)),
      then: { returnAccepted: 'no' },
      source: quote(
        '3.2',
        '3.2 Sale items returned more than 14 days after delivery will not be accepted.',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'c4-1',
      when: and(is('itemCondition', 'faulty'), day('lte', 30)),
      then: { returnAccepted: 'yes' },
      source: quote('4.1', '4.1 Faulty items may be returned within 30 days of delivery.'),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'c4-2',
      when: is('itemCondition', 'faulty'),
      then: { returnPostagePaidBy: 'us' },
      source: quote('4.2', '4.2 We pay return postage on faulty items.'),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'c5-1',
      when: is('purchaseType', 'gift'),
      then: { refundMethod: 'storeCredit' },
      source: quote('5.1', '5.1 Purchases marked as a gift are refunded as store credit.'),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'c6-1',
      when: is('purchaseType', 'finalSale'),
      then: { returnAccepted: 'no' },
      source: quote('6.1', '6.1 Items marked final sale may not be returned.'),
      needsReview: false,
      confidence: 1,
    },
  ],
  // The policy states no priority between any of its clauses. Asserting one here would invent
  // authority the document never granted, and would suppress the collisions that follow.
  precedence: [],
};

// --- run -------------------------------------------------------------------

const validation = validateModel(model);
if (!validation.ok) {
  console.error('fixture failed validation:');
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

console.log('Model: Northwind Supply Co. returns policy (synthetic)');
console.log(`Scenario space: ${validation.value.spaceSize} assignments`);
console.log(`Clause coverage: ${coverage.covered} of ${coverage.segments}`);
console.log(`Unmodelled: ${coverage.unmodelled.map((u) => u.label).join(', ') || '(none)'}`);
console.log(
  `Rule pairs: ${report.stats.rulePairsTotal} total, ${report.stats.rulePairsSearched} searched`,
);
console.log(`Findings: ${report.findings.length}`);
for (const finding of report.findings) {
  console.log(
    `  ${finding.kind}${finding.decisionField === null ? '' : ` on "${finding.decisionField}"`}` +
      `${finding.ruleIds.length > 0 ? ` (${finding.ruleIds.join(' vs ')})` : ''}` +
      ` — ${finding.witnessCount} scenarios`,
  );
}

const outPath = join(EXAMPLE_DIR, 'northwind-returns.loophole.json');
writeFileSync(outPath, `${serialize(model)}\n`, 'utf8');
console.log(`\nWrote ${outPath}`);
console.log(`Model hash: ${hashModel(model)}`);
