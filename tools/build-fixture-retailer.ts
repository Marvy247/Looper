/**
 * Build the synthetic retailer returns fixtures — original and amended.
 *
 * A fictional policy (see ../examples/retailer-returns/NOTICE.md) modelling the everyday case: a few
 * short clauses written at different times that quietly disagree.
 *
 * Two variants ship, and the pair is the point. The original is what a real returns page looks like:
 * five collisions and a silence, none of them deliberate. The amended version is the same policy after
 * an author fixes it — adding "notwithstanding" language where clauses compete, and one clause to
 * close the silence. Loophole then reports the collisions as *resolved* rather than defects, which is
 * the workflow the tool exists to support: it should reward a fix, not just complain.
 *
 * Both are transcribed on their own terms. The amended version asserts precedence only where the
 * amended text actually grants it, quoting the overriding language.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeVerified } from '../src/core/analyzer/index.js';
import { hashModel, serialize } from '../src/core/ir/serialize.js';
import { SCHEMA_VERSION } from '../src/core/ir/types.js';
import type { Expr, PolicyModel, Precedence, Rule, SourceRef, VarDecl } from '../src/core/ir/types.js';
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

// --- shared schema ---------------------------------------------------------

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
  v('returnPostagePaidBy', { kind: 'enum', values: ['customer', 'us'] }, 'who pays return postage'),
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

// --- variant construction --------------------------------------------------

interface Variant {
  readonly docId: string;
  readonly title: string;
  readonly sourceFile: string;
  readonly outFile: string;
  /** Clause text as it appears in this variant, keyed by clause label. */
  readonly quotes: Readonly<Record<string, string>>;
  /** Overrides the amended text grants, as [winner, loser, clause holding the language]. */
  readonly overrides: readonly (readonly [string, string, string])[];
  /** Extra rules this variant adds. */
  readonly extraRules?: readonly { readonly id: string; readonly clause: string; readonly when: Expr; readonly then: Record<string, string> }[];
}

const ORIGINAL: Variant = {
  docId: 'northwind-returns',
  title: 'Northwind Supply Co. returns policy (synthetic example)',
  sourceFile: 'northwind-returns-policy.txt',
  outFile: 'northwind-returns.loophole.json',
  quotes: {
    '2.1': '2.1 Items that are as described may be returned within 30 days of delivery.',
    '2.2': '2.2 Refunds are issued to the original payment method.',
    '2.3': '2.3 Customers pay return postage on items returned under clause 2.1.',
    '3.2': '3.2 Sale items returned more than 14 days after delivery will not be accepted.',
    '4.1': '4.1 Faulty items may be returned within 30 days of delivery.',
    '4.2': '4.2 We pay return postage on faulty items.',
    '5.1': '5.1 Purchases marked as a gift are refunded as store credit.',
    '6.1': '6.1 Items marked final sale may not be returned.',
  },
  // The policy states no priority between any of its clauses. Asserting one here would invent
  // authority the document never granted, and would suppress the collisions this fixture shows.
  overrides: [],
};

const AMENDED: Variant = {
  docId: 'northwind-returns-amended',
  title: 'Northwind Supply Co. returns policy, amended (synthetic example)',
  sourceFile: 'northwind-returns-policy-amended.txt',
  outFile: 'northwind-returns-amended.loophole.json',
  quotes: {
    '2.1': '2.1 Items that are as described may be returned within 30 days of delivery.',
    '2.2': '2.2 Refunds are issued to the original payment method.',
    '2.3': '2.3 Customers pay return postage on items returned under clause 2.1.',
    '2.4': '2.4 No return is accepted more than 30 days after delivery.',
    '3.2':
      '3.2 Notwithstanding clause 2.1, sale items returned more than 14 days after delivery will not be accepted.',
    '4.1':
      '4.1 Notwithstanding clauses 3.2 and 6.1, faulty items may be returned within 30 days of delivery.',
    '4.2': '4.2 We pay return postage on faulty items.',
    '5.1': '5.1 Notwithstanding clause 2.2, purchases marked as a gift are refunded as store credit.',
    '6.1': '6.1 Notwithstanding clause 2.1, items marked final sale may not be returned.',
  },
  overrides: [
    ['c3-2', 'c2-1', '3.2'],
    ['c4-1', 'c3-2', '4.1'],
    ['c4-1', 'c6-1', '4.1'],
    ['c5-1', 'c2-2', '5.1'],
    ['c6-1', 'c2-1', '6.1'],
  ],
  // Clause 2.4 closes the silence after day 30 that the original leaves open.
  extraRules: [
    { id: 'c2-4', clause: '2.4', when: day('gt', 30), then: { returnAccepted: 'no' } },
  ],
};

function build(variant: Variant): PolicyModel {
  const text = readFileSync(join(EXAMPLE_DIR, 'source', variant.sourceFile), 'utf8');

  const quote = (clause: string): SourceRef => {
    const needle = variant.quotes[clause];
    if (needle === undefined) throw new Error(`${variant.docId}: no quote defined for ${clause}`);
    const start = text.indexOf(needle);
    if (start === -1) throw new Error(`${variant.docId} ${clause}: quote not found verbatim`);
    if (text.indexOf(needle, start + 1) !== -1) {
      throw new Error(`${variant.docId} ${clause}: quote is ambiguous`);
    }
    return { docId: variant.docId, clause, quote: needle, span: { start, end: start + needle.length } };
  };

  const rule = (id: string, clause: string, when: Expr, then: Record<string, string>): Rule => ({
    id,
    when,
    then,
    source: quote(clause),
    needsReview: false,
    confidence: 1,
  });

  const rules: Rule[] = [
    rule('c2-1', '2.1', and(is('itemCondition', 'asDescribed'), day('lte', 30)), {
      returnAccepted: 'yes',
    }),
    rule('c2-2', '2.2', always, { refundMethod: 'originalPayment' }),
    rule('c2-3', '2.3', is('itemCondition', 'asDescribed'), { returnPostagePaidBy: 'customer' }),
    rule('c3-2', '3.2', and(is('purchaseType', 'sale'), day('gt', 14)), { returnAccepted: 'no' }),
    rule('c4-1', '4.1', and(is('itemCondition', 'faulty'), day('lte', 30)), {
      returnAccepted: 'yes',
    }),
    rule('c4-2', '4.2', is('itemCondition', 'faulty'), { returnPostagePaidBy: 'us' }),
    rule('c5-1', '5.1', is('purchaseType', 'gift'), { refundMethod: 'storeCredit' }),
    rule('c6-1', '6.1', is('purchaseType', 'finalSale'), { returnAccepted: 'no' }),
  ];

  for (const extra of variant.extraRules ?? []) {
    rules.push(rule(extra.id, extra.clause, extra.when, extra.then));
  }

  const precedence: Precedence[] = variant.overrides.map(([winner, loser, clause]) => ({
    winner,
    loser,
    source: quote(clause),
  }));

  return {
    schemaVersion: SCHEMA_VERSION,
    docs: [{ id: variant.docId, title: variant.title, text }],
    vars,
    decisions,
    rules,
    precedence,
  };
}

// --- run -------------------------------------------------------------------

function report(variant: Variant): void {
  const model = build(variant);
  const text = model.docs[0]?.text ?? '';

  const validation = validateModel(model);
  if (!validation.ok) {
    console.error(`${variant.outFile} failed validation:`);
    for (const e of validation.error) console.error(`  [${e.code}] ${e.message}`);
    process.exit(1);
  }

  const { report: analysis, failures } = analyzeVerified(validation.value);
  if (failures.length > 0) {
    console.error('INTERNAL ERROR: findings failed independent verification:');
    for (const f of failures) console.error(`  ${f.reason}`);
    process.exit(2);
  }

  const coverage = coverageReport(
    segment(text),
    model.rules.map((r) => r.source.span),
  );

  const counts = { contradiction: 0, gap: 0, resolvedOverlap: 0 };
  for (const f of analysis.findings) counts[f.kind] += 1;

  console.log(`\n=== ${variant.title} ===`);
  console.log(`Scenario space: ${validation.value.spaceSize} assignments`);
  console.log(`Rules: ${model.rules.length}   Precedence: ${model.precedence.length}`);
  console.log(`Clause coverage: ${coverage.covered} of ${coverage.segments}`);
  console.log(
    `Findings: ${counts.contradiction} contradictions, ${counts.gap} gaps, ` +
      `${counts.resolvedOverlap} resolved overlaps`,
  );
  for (const f of analysis.findings) {
    console.log(
      `  ${f.kind}${f.decisionField === null ? '' : ` on "${f.decisionField}"`}` +
        `${f.ruleIds.length > 0 ? ` (${f.ruleIds.join(' vs ')})` : ''}`,
    );
  }

  const outPath = join(EXAMPLE_DIR, variant.outFile);
  writeFileSync(outPath, `${serialize(model)}\n`, 'utf8');
  console.log(`Wrote ${variant.outFile}   hash ${hashModel(model)}`);
}

report(ORIGINAL);
report(AMENDED);
