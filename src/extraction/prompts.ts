/**
 * Prompt construction.
 *
 * Pure string builders, so prompts are inspectable and testable without a provider.
 *
 * Both prompts are written to make the model's job small. Phase one asks only for the
 * variable schema; phase two receives that approved schema as a **closed vocabulary** and
 * asks only for rules expressed in it. Narrowing the task this way is what makes the output
 * validatable: a rule can be checked against declared variables, whereas a model inventing
 * variables while writing rules leaves nothing to check it against.
 */

import { domainOf } from '../core/ir/domain.js';
import type { PolicyDoc, VarDecl } from '../core/ir/types.js';
import type { Schema } from './ground.js';
import type { Segment } from './segment.js';

const FINITE_DOMAIN_RULES = `Every variable must have a finite, explicitly bounded domain. Use exactly these forms:
  { "kind": "bool" }
  { "kind": "enum", "values": ["a", "b", "c"] }        // non-empty, no duplicates
  { "kind": "int", "min": 0, "max": 100, "step": 1 }   // step > 0
  { "kind": "dayOffset", "min": 1, "max": 60 }         // whole days relative to an event

Do not propose unbounded numbers, free text, dates, money amounts, or any other
open-ended type. If a clause turns on an amount, model the threshold that matters
rather than the amount itself.`;

export function buildSchemaPrompt(doc: PolicyDoc, segments: readonly Segment[]): string {
  return `You are modelling a written policy as a decision system so it can be checked for contradictions.

TASK
Identify the variables that describe a scenario the policy makes decisions about, and the
decision fields the policy assigns outcomes to. Do not write any rules yet.

DOMAIN CONSTRAINTS
${FINITE_DOMAIN_RULES}

GUIDANCE
- Scenario variables are the facts a reader would need in order to apply the policy.
- Decision fields are what the policy determines: an outcome, an amount band, a deadline
  reference point. Model the *answer* the policy gives, not the reasoning it uses.
- Every variable and decision needs a "description": a short human phrase. Reports are
  rendered from these, so write them as a reader would say them, not as identifiers.
- Names must match /^[a-z][A-Za-z0-9_]*$/. A name may not be used for both a scenario
  variable and a decision field.
- Prefer few variables. Every variable multiplies the scenario space.

CLAUSE STRUCTURE
${formatSegments(segments)}

DOCUMENT
${doc.text}

RESPONSE
Reply with JSON only, no commentary:
{
  "vars":      [ { "name": "...", "type": { ... }, "description": "..." } ],
  "decisions": [ { "name": "...", "type": { ... }, "description": "..." } ]
}`;
}

export function buildRulesPrompt(
  doc: PolicyDoc,
  segments: readonly Segment[],
  schema: Schema,
): string {
  return `You are modelling a written policy as a decision system so it can be checked for contradictions.

TASK
Express each clause that makes a decision as a rule: a condition over the declared
variables, and the outcome it assigns.

VOCABULARY — this is closed. Do not introduce any name or value not listed here.
Scenario variables:
${formatDecls(schema.vars)}

Decision fields:
${formatDecls(schema.decisions)}

QUOTING — this is the strictest requirement
Every rule must carry a "quote" copied **character for character** from the document
below. It is checked against the source text and a rule whose quote cannot be found
verbatim is discarded. Do not correct spelling, normalise punctuation, expand dashes,
collapse whitespace, or paraphrase. Copy exactly, including any leading paragraph number.
Quote enough text to identify the clause's operative words, and no more.

Also set "claimedClause" to the clause label from the structure below. It is used only to
disambiguate a quote that appears in more than one place.

CONDITIONS
  { "node": "atom", "atom": { "var": "name", "op": "eq", "value": "x" } }
  { "node": "and",  "of": [ ... ] }
  { "node": "or",   "of": [ ... ] }
  { "node": "not",  "of": { ... } }
Operators: eq, neq, lt, lte, gt, gte, in. Use "in" only on enum variables, with an array.
Use lt/lte/gt/gte only on int and dayOffset variables.
There is no arithmetic, no comparison between two variables, and no reference from one
rule to another rule's outcome.

WHAT NOT TO DO
- Do not model a clause that assigns no outcome. Definitions, procedure, and scope
  provisions produce no rule. Omitting them is correct.
- Do not invent a priority between clauses. If two clauses conflict, express both
  faithfully and let the conflict stand — detecting it is the entire point.
- Do not merge two clauses into one rule. One clause, one rule.

CLAUSE STRUCTURE
${formatSegments(segments)}

DOCUMENT
${doc.text}

RESPONSE
Reply with JSON only, no commentary:
{
  "rules": [
    {
      "quote": "verbatim text from the document",
      "claimedClause": "label from the structure above",
      "when": { ... },
      "then": { "decisionField": "value" }
    }
  ]
}`;
}

function formatSegments(segments: readonly Segment[]): string {
  if (segments.length === 0) return '(the document has no numbered clauses)';
  return segments
    .map((s) => `${'  '.repeat(s.level - 1)}${s.label}: ${firstLine(s.text)}`)
    .join('\n');
}

function firstLine(text: string): string {
  const line = text.split('\n')[0] ?? '';
  return line.length > 100 ? `${line.slice(0, 100)}...` : line;
}

/**
 * Render declarations with their domains spelled out.
 *
 * Listing the permitted values explicitly, rather than only the type, measurably narrows
 * what a model can produce — it is much harder to invent a value when the legal set is on
 * the page.
 */
function formatDecls(decls: readonly VarDecl[]): string {
  return decls
    .map((d) => {
      const values = domainOf(d.type)
        .map((v) => JSON.stringify(v))
        .join(', ');
      const domain =
        d.type.kind === 'int' || d.type.kind === 'dayOffset'
          ? `${d.type.kind} ${d.type.min}..${d.type.max}`
          : `one of [${values}]`;
      return `  ${d.name} (${domain}) — ${d.description}`;
    })
    .join('\n');
}
