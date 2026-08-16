/**
 * Validation: the single gate that decides whether a model is analyzable.
 *
 * Two properties matter here.
 *
 * First, **every** violation is reported, not just the first. A user repairing an
 * extracted model wants the whole list, not a one-at-a-time drip.
 *
 * Second, once validation passes, the analyzer is entitled to assume every
 * invariant below holds and never re-checks them (requirement R6.3). That is what
 * lets the evaluator be a tight recursive walk instead of a defensive one.
 */

import { domainOf, domainSize, spaceSize } from './domain.js';
import { findPrecedenceCycles, buildClosure, type PrecedenceClosure } from './precedence.js';
import { err, ok, type Result } from './result.js';
import {
  SCHEMA_VERSION,
  type Atom,
  type Expr,
  type Literal,
  type PolicyModel,
  type SourceRef,
  type VarDecl,
  type VarType,
} from './types.js';

export interface ValidationError {
  /** Stable machine-readable code, used in tests and tooling. */
  readonly code: string;
  readonly message: string;
  readonly ruleId?: string;
  readonly varName?: string;
}

export interface ValidatedModel {
  readonly model: PolicyModel;
  /** Precomputed override closure. Safe because validation rejects cycles. */
  readonly closure: PrecedenceClosure;
  /**
   * Exact size of the scenario space, or null when it exceeds
   * Number.MAX_SAFE_INTEGER. Null does not block analysis; it forces reports to
   * describe their coverage honestly.
   */
  readonly spaceSize: number | null;
}

const VAR_NAME = /^[a-z][A-Za-z0-9_]*$/;
const NUMERIC_KINDS = new Set<VarType['kind']>(['int', 'dayOffset']);

export function validateModel(
  model: PolicyModel,
): Result<ValidatedModel, readonly ValidationError[]> {
  const errors: ValidationError[] = [];
  const add = (e: ValidationError): void => {
    errors.push(e);
  };

  if (model.schemaVersion !== SCHEMA_VERSION) {
    add({
      code: 'schema.version',
      message: `unsupported schemaVersion ${String(model.schemaVersion)}, expected ${SCHEMA_VERSION}`,
    });
  }

  const docs = new Map<string, string>();
  for (const doc of model.docs) {
    if (docs.has(doc.id)) {
      add({ code: 'doc.duplicateId', message: `duplicate document id "${doc.id}"` });
    }
    docs.set(doc.id, doc.text);
  }

  // --- variables and decision fields -------------------------------------

  const vars = new Map<string, VarDecl>();
  checkDecls(model.vars, 'var', vars, add);

  const decisions = new Map<string, VarDecl>();
  checkDecls(model.decisions, 'decision', decisions, add);

  // A name used for both a scenario variable and a decision field would make
  // `when` and `then` ambiguous, so the two namespaces must stay disjoint.
  for (const name of decisions.keys()) {
    if (vars.has(name)) {
      add({
        code: 'decision.shadowsVariable',
        message: `"${name}" is declared as both a scenario variable and a decision field`,
        varName: name,
      });
    }
  }

  // --- rules --------------------------------------------------------------

  const ruleIds = new Set<string>();
  for (const rule of model.rules) {
    if (ruleIds.has(rule.id)) {
      add({ code: 'rule.duplicateId', message: `duplicate rule id "${rule.id}"`, ruleId: rule.id });
    }
    ruleIds.add(rule.id);

    checkExpr(rule.when, vars, rule.id, add);
    checkSource(rule.source, docs, `rule "${rule.id}"`, add, rule.id);

    if (Object.keys(rule.then).length === 0) {
      add({
        code: 'rule.emptyOutcome',
        message: `rule "${rule.id}" assigns no decision fields`,
        ruleId: rule.id,
      });
    }

    for (const [field, value] of Object.entries(rule.then)) {
      const decl = decisions.get(field);
      if (decl === undefined) {
        add({
          code: 'rule.unknownDecisionField',
          message: `rule "${rule.id}" assigns undeclared decision field "${field}"`,
          ruleId: rule.id,
          varName: field,
        });
        continue;
      }
      if (!inDomain(value, decl.type)) {
        add({
          code: 'rule.outcomeOutOfDomain',
          message: `rule "${rule.id}" assigns ${describe(value)} to "${field}", which is not in its domain`,
          ruleId: rule.id,
          varName: field,
        });
      }
    }

    if (!(rule.confidence >= 0 && rule.confidence <= 1)) {
      add({
        code: 'rule.confidenceRange',
        message: `rule "${rule.id}" has confidence ${rule.confidence}, expected 0..1`,
        ruleId: rule.id,
      });
    }
  }

  // --- precedence ---------------------------------------------------------

  for (const p of model.precedence) {
    if (!ruleIds.has(p.winner)) {
      add({
        code: 'precedence.unknownRule',
        message: `precedence references unknown winner "${p.winner}"`,
        ruleId: p.winner,
      });
    }
    if (!ruleIds.has(p.loser)) {
      add({
        code: 'precedence.unknownRule',
        message: `precedence references unknown loser "${p.loser}"`,
        ruleId: p.loser,
      });
    }
    if (p.winner === p.loser) {
      add({
        code: 'precedence.selfOverride',
        message: `rule "${p.winner}" cannot override itself`,
        ruleId: p.winner,
      });
    }
    // R4.5: precedence without supporting source text is not permitted, because
    // Loophole must never invent authority the document did not grant.
    checkSource(p.source, docs, `precedence ${p.winner} > ${p.loser}`, add);
  }

  for (const { cycle } of findPrecedenceCycles(model.precedence)) {
    add({
      code: 'precedence.cycle',
      message: `cyclic override: ${cycle.join(' > ')}`,
    });
  }

  if (errors.length > 0) return err(errors);

  const size = spaceSize(model.vars);
  return ok({
    model,
    closure: buildClosure(model.precedence),
    spaceSize: size.ok ? size.value : null,
  });
}

// --- helpers --------------------------------------------------------------

function checkDecls(
  decls: readonly VarDecl[],
  what: 'var' | 'decision',
  into: Map<string, VarDecl>,
  add: (e: ValidationError) => void,
): void {
  for (const decl of decls) {
    if (!VAR_NAME.test(decl.name)) {
      add({
        code: `${what}.badName`,
        message: `${what} name "${decl.name}" must match ${VAR_NAME.source}`,
        varName: decl.name,
      });
    }
    if (into.has(decl.name)) {
      add({
        code: `${what}.duplicateName`,
        message: `duplicate ${what} name "${decl.name}"`,
        varName: decl.name,
      });
    }
    if (decl.description.trim() === '') {
      // Descriptions are how scenarios are rendered in plain language, so an
      // empty one is a defect rather than a cosmetic omission.
      add({
        code: `${what}.missingDescription`,
        message: `${what} "${decl.name}" has no description`,
        varName: decl.name,
      });
    }
    checkType(decl, add, what);
    into.set(decl.name, decl);
  }
}

function checkType(decl: VarDecl, add: (e: ValidationError) => void, what: string): void {
  const t = decl.type;
  switch (t.kind) {
    case 'bool':
      return;
    case 'enum': {
      if (t.values.length === 0) {
        add({
          code: `${what}.emptyEnum`,
          message: `enum "${decl.name}" has no values`,
          varName: decl.name,
        });
      }
      if (new Set(t.values).size !== t.values.length) {
        add({
          code: `${what}.duplicateEnumValue`,
          message: `enum "${decl.name}" has duplicate values`,
          varName: decl.name,
        });
      }
      return;
    }
    case 'int': {
      if (t.step <= 0) {
        add({
          code: `${what}.badStep`,
          message: `int "${decl.name}" has step ${t.step}, expected > 0`,
          varName: decl.name,
        });
      }
      if (t.min > t.max) {
        add({
          code: `${what}.badRange`,
          message: `int "${decl.name}" has min ${t.min} > max ${t.max}`,
          varName: decl.name,
        });
      }
      return;
    }
    case 'dayOffset': {
      if (t.min > t.max) {
        add({
          code: `${what}.badRange`,
          message: `dayOffset "${decl.name}" has min ${t.min} > max ${t.max}`,
          varName: decl.name,
        });
      }
      return;
    }
  }
}

function checkExpr(
  expr: Expr,
  vars: Map<string, VarDecl>,
  ruleId: string,
  add: (e: ValidationError) => void,
): void {
  switch (expr.node) {
    case 'atom':
      checkAtom(expr.atom, vars, ruleId, add);
      return;
    case 'and':
    case 'or':
      for (const sub of expr.of) checkExpr(sub, vars, ruleId, add);
      return;
    case 'not':
      checkExpr(expr.of, vars, ruleId, add);
      return;
    default: {
      // Unreachable in typed code, but a validated model may have come from untrusted
      // JSON. Without this, an unrecognised node would pass through the walk untouched
      // and the analyzer would silently treat the rule as never firing.
      const node = (expr as { readonly node?: unknown }).node;
      add({
        code: 'expr.unknownNode',
        message: `rule "${ruleId}" contains an unknown expression node ${JSON.stringify(node)}`,
        ruleId,
      });
      return;
    }
  }
}

function checkAtom(
  atom: Atom,
  vars: Map<string, VarDecl>,
  ruleId: string,
  add: (e: ValidationError) => void,
): void {
  const decl = vars.get(atom.var);
  if (decl === undefined) {
    add({
      code: 'atom.unknownVariable',
      message: `rule "${ruleId}" references undeclared variable "${atom.var}"`,
      ruleId,
      varName: atom.var,
    });
    return;
  }

  const isArray = Array.isArray(atom.value);

  if (atom.op === 'in') {
    if (!isArray) {
      add({
        code: 'atom.inRequiresArray',
        message: `rule "${ruleId}": 'in' on "${atom.var}" requires an array literal`,
        ruleId,
        varName: atom.var,
      });
      return;
    }
    if (decl.type.kind !== 'enum') {
      add({
        code: 'atom.inRequiresEnum',
        message: `rule "${ruleId}": 'in' is only supported on enum variables, "${atom.var}" is ${decl.type.kind}`,
        ruleId,
        varName: atom.var,
      });
      return;
    }
    for (const v of atom.value as readonly Literal[]) {
      if (!inDomain(v, decl.type)) {
        add({
          code: 'atom.literalOutOfDomain',
          message: `rule "${ruleId}": ${describe(v)} is not in the domain of "${atom.var}"`,
          ruleId,
          varName: atom.var,
        });
      }
    }
    return;
  }

  if (isArray) {
    add({
      code: 'atom.arrayRequiresIn',
      message: `rule "${ruleId}": '${atom.op}' on "${atom.var}" requires a scalar literal`,
      ruleId,
      varName: atom.var,
    });
    return;
  }

  const value = atom.value as Literal;

  if (atom.op === 'eq' || atom.op === 'neq') {
    if (!inDomain(value, decl.type)) {
      add({
        code: 'atom.literalOutOfDomain',
        message: `rule "${ruleId}": ${describe(value)} is not in the domain of "${atom.var}"`,
        ruleId,
        varName: atom.var,
      });
    }
    return;
  }

  // Ordering operators.
  if (!NUMERIC_KINDS.has(decl.type.kind)) {
    add({
      code: 'atom.orderingRequiresNumeric',
      message: `rule "${ruleId}": '${atom.op}' requires a numeric variable, "${atom.var}" is ${decl.type.kind}`,
      ruleId,
      varName: atom.var,
    });
    return;
  }
  if (typeof value !== 'number') {
    add({
      code: 'atom.orderingRequiresNumber',
      message: `rule "${ruleId}": '${atom.op}' on "${atom.var}" requires a number, got ${describe(value)}`,
      ruleId,
      varName: atom.var,
    });
  }
  // Deliberately no domain-membership check for ordering operators. `day > 30`
  // is meaningful even when 30 sits outside the modelled window, and boundary
  // thresholds in real policies routinely fall just outside it.
}

/**
 * Verify a source reference points at the text it claims to quote.
 *
 * This is the mechanism behind the product's central credibility claim: a report
 * can quote policy text verbatim because the quote is checked against the source
 * document at its recorded span. Without it, an extractor paraphrase could be
 * presented to a reader as the policy's own words.
 */
function checkSource(
  source: SourceRef,
  docs: Map<string, string>,
  context: string,
  add: (e: ValidationError) => void,
  ruleId?: string,
): void {
  const base = ruleId === undefined ? {} : { ruleId };

  const text = docs.get(source.docId);
  if (text === undefined) {
    add({
      ...base,
      code: 'source.unknownDoc',
      message: `${context} references unknown document "${source.docId}"`,
    });
    return;
  }

  if (source.quote.trim() === '') {
    add({ ...base, code: 'source.emptyQuote', message: `${context} has an empty quote` });
    return;
  }

  const { start, end } = source.span;
  if (start < 0 || end <= start || end > text.length) {
    add({
      ...base,
      code: 'source.badSpan',
      message: `${context} has span [${start}, ${end}) outside document "${source.docId}" of length ${text.length}`,
    });
    return;
  }

  if (text.slice(start, end) !== source.quote) {
    add({
      ...base,
      code: 'source.quoteMismatch',
      message: `${context} quote does not match document "${source.docId}" at [${start}, ${end})`,
    });
  }
}

function inDomain(value: Literal, type: VarType): boolean {
  switch (type.kind) {
    case 'bool':
      return typeof value === 'boolean';
    case 'enum':
      return typeof value === 'string' && type.values.includes(value);
    case 'int':
    case 'dayOffset': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (domainSize(type) === 0) return false;
      return domainOf(type).includes(value);
    }
  }
}

function describe(value: Literal): string {
  return typeof value === 'string' ? `"${value}"` : String(value);
}
