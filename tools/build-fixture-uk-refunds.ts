/**
 * Build the UK consumer refund fixture from the real statutory text, then analyze
 * it.
 *
 * This is the project's go/no-go: the model is a faithful transcription of four
 * paragraphs of the Consumer Contracts Regulations 2013, with no contradiction
 * planted. Whatever the engine reports is either a genuine property of the
 * drafting or a modelling error on our part — and either way it gets written down.
 *
 * Deliberately hand-authored rather than LLM-extracted. The search engine has to
 * be proven before the extractor exists, or extraction quality could mask or
 * manufacture a finding.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeVerified } from '../src/core/analyzer/index.js';
import type { Finding } from '../src/core/analyzer/findings.js';
import { serialize, hashModel } from '../src/core/ir/serialize.js';
import type { Expr, PolicyModel, SourceRef, VarDecl } from '../src/core/ir/types.js';
import { SCHEMA_VERSION } from '../src/core/ir/types.js';
import { validateModel } from '../src/core/ir/validate.js';

/**
 * Locate the project root by walking up for package.json, so this works whether
 * it runs from source or from the compiled output in dist/.
 */
function projectRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('could not locate project root');
}

const EXAMPLE_DIR = join(projectRoot(), 'examples', 'uk-consumer-refunds');
const DOC_ID = 'ccr-2013-reg-30';

const text = readFileSync(join(EXAMPLE_DIR, 'source', 'ccr-2013-reg-30.txt'), 'utf8');

/**
 * Locate a verbatim quotation in the source document.
 *
 * Throws if the text is not found exactly. That strictness is the point: the
 * validator independently re-checks every quote against its span, so a fixture
 * built on a paraphrase must fail loudly here rather than produce a report that
 * misquotes legislation.
 */
function quote(clause: string, needle: string): SourceRef {
  const start = text.indexOf(needle);
  if (start === -1) {
    throw new Error(`quote for clause ${clause} not found verbatim in source: ${needle.slice(0, 60)}…`);
  }
  if (text.indexOf(needle, start + 1) !== -1) {
    throw new Error(`quote for clause ${clause} is ambiguous (appears more than once)`);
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
    'contractType',
    { kind: 'enum', values: ['service', 'digitalContentNonTangible', 'sales'] },
    'the kind of contract',
  ),
  v('reg31Applies', { kind: 'bool' }, 'regulation 31 (extended period) applies'),
  v(
    'multipleGoodsDifferentDays',
    { kind: 'bool' },
    'multiple goods ordered in one order, some delivered on different days',
  ),
  v(
    'multipleLotsOrPieces',
    { kind: 'bool' },
    'goods consist of multiple lots or pieces delivered on different days',
  ),
  v(
    'regularDeliveryDefinedPeriod',
    { kind: 'bool' },
    'regular delivery of goods during a defined period of more than one day',
  ),
];

const decisions: readonly VarDecl[] = [
  v(
    'periodRunsFrom',
    {
      kind: 'enum',
      values: [
        'contractEntered',
        'goodsPossession',
        'lastGoodsPossession',
        'lastLotPossession',
        'firstGoodsPossession',
      ],
    },
    'the event the 14-day cancellation period is measured from',
  ),
];

const and = (...of: Expr[]): Expr => ({ node: 'and', of });
const not = (of: Expr): Expr => ({ node: 'not', of });
const is = (name: string, value: string | boolean): Expr => ({
  node: 'atom',
  atom: { var: name, op: 'eq', value },
});

const isSales = is('contractType', 'sales');
const reg31No = is('reg31Applies', false);

const model: PolicyModel = {
  schemaVersion: SCHEMA_VERSION,
  docs: [
    {
      id: DOC_ID,
      title:
        'The Consumer Contracts (Information, Cancellation and Additional Charges) Regulations 2013, reg. 30',
      text,
    },
  ],
  vars,
  decisions,
  rules: [
    {
      id: 'reg30-2',
      when: and(
        { node: 'atom', atom: { var: 'contractType', op: 'in', value: ['service', 'digitalContentNonTangible'] } },
        reg31No,
      ),
      then: { periodRunsFrom: 'contractEntered' },
      source: quote(
        '30(2)',
        'the cancellation period ends at the end of 14 days after the day on which the contract is entered into.',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      // Paragraph (3) is the only one that excludes the others, and it says so
      // explicitly: "and none of paragraphs (4) to (6) applies".
      id: 'reg30-3',
      when: and(
        isSales,
        reg31No,
        not(is('multipleGoodsDifferentDays', true)),
        not(is('multipleLotsOrPieces', true)),
        not(is('regularDeliveryDefinedPeriod', true)),
      ),
      then: { periodRunsFrom: 'goodsPossession' },
      source: quote(
        '30(3)',
        '(3) If the contract is a sales contract and none of paragraphs (4) to (6) applies, the cancellation period ends at the end of 14 days after the day on which the goods come into the physical possession of—',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'reg30-4',
      when: and(isSales, reg31No, is('multipleGoodsDifferentDays', true)),
      then: { periodRunsFrom: 'lastGoodsPossession' },
      source: quote(
        '30(4)',
        '(4) If the contract is a sales contract under which multiple goods are ordered by the consumer in one order but some are delivered on different days, the cancellation period ends at the end of 14 days after the day on which the last of the goods come into the physical possession of—',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'reg30-5',
      when: and(isSales, reg31No, is('multipleLotsOrPieces', true)),
      then: { periodRunsFrom: 'lastLotPossession' },
      source: quote(
        '30(5)',
        '(5) If the contract is a sales contract under which goods consisting of multiple lots or pieces of something are delivered on different days, the cancellation period ends at the end of 14 days after the day on which the last of the lots or pieces come into the physical possession of—',
      ),
      needsReview: false,
      confidence: 1,
    },
    {
      id: 'reg30-6',
      when: and(isSales, reg31No, is('regularDeliveryDefinedPeriod', true)),
      then: { periodRunsFrom: 'firstGoodsPossession' },
      source: quote(
        '30(6)',
        '(6) If the contract is a sales contract for regular delivery of goods during a defined period of more than one day, the cancellation period ends at the end of 14 days after the day on which the first of the goods come into the physical possession of—',
      ),
      needsReview: false,
      confidence: 1,
    },
  ],
  // Paragraphs (4), (5) and (6) contain no language subordinating any of them to
  // another, so no precedence is asserted. Inventing one here would be exactly the
  // failure mode requirement R4.5 exists to prevent.
  precedence: [],
};

// --- run ------------------------------------------------------------------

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

const describeValue = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

function renderScenario(finding: Finding): string {
  if (finding.scenario.length === 0) return 'any scenario';
  const byName = new Map(vars.map((d) => [d.name, d]));
  return finding.scenario
    .map((c) => {
      const label = byName.get(c.var)?.description ?? c.var;
      switch (c.kind) {
        case 'eq':
          return `${label} = ${describeValue(c.value)}`;
        case 'oneOf':
          return `${label} in {${c.values.map(describeValue).join(', ')}}`;
        case 'range':
          return `${label} = ${c.min}..${c.max}`;
      }
    })
    .join('\n      ');
}

console.log(`Model: ${model.docs[0]?.title ?? DOC_ID}`);
console.log(`Scenario space: ${validation.value.spaceSize} assignments`);
console.log(
  `Rule pairs: ${report.stats.rulePairsTotal} total, ` +
    `${report.stats.rulePairsSearched} searched, ` +
    `${report.stats.rulePairsWithoutConflictFields} skipped (cannot disagree), ` +
    `${report.stats.rulePairsResolvedByPrecedence} resolved by precedence`,
);
console.log(`Assignments evaluated: ${report.stats.assignmentsEvaluated}`);
console.log(
  `Contradiction search: ${report.stats.contradictionSearchComplete ? 'EXHAUSTIVE' : 'partial'}; ` +
    `gap search: ${report.stats.gapSearchComplete ? 'EXHAUSTIVE' : 'partial'} ` +
    `(${(report.stats.gapFractionExplored * 100).toFixed(1)}% explored)`,
);
console.log(`Findings: ${report.findings.length}\n`);

for (const finding of report.findings) {
  const label =
    finding.kind === 'contradiction'
      ? 'CONTRADICTION'
      : finding.kind === 'gap'
        ? 'GAP'
        : 'RESOLVED OVERLAP';
  console.log(`${label}${finding.decisionField === null ? '' : ` on "${finding.decisionField}"`}`);
  if (finding.ruleIds.length > 0) console.log(`  rules: ${finding.ruleIds.join(' vs ')}`);
  console.log(`  scenario: ${renderScenario(finding)}`);
  console.log(`  witnesses: ${finding.witnessCount} of ${validation.value.spaceSize}`);
  for (const q of finding.quotes) {
    console.log(`  ${q.clause}: "${q.quote.slice(0, 150)}${q.quote.length > 150 ? '…' : ''}"`);
  }
  console.log();
}

const outPath = join(EXAMPLE_DIR, 'ccr-reg-30.loophole.json');
writeFileSync(outPath, `${serialize(model)}\n`, 'utf8');
console.log(`Compiled model written to ${outPath}`);
console.log(`Model hash: ${hashModel(model)}`);
