/**
 * The wire protocol: structural validation of whatever a provider returns.
 *
 * Provider output is untrusted input. It arrives as parsed JSON of unknown shape and must
 * be checked completely before it reaches any typed code, because a `PolicyModel` whose
 * expression tree contains an unrecognised node would satisfy the type system only by
 * assertion, not in fact.
 *
 * Errors are accumulated with JSON paths, so a malformed response points at the field that
 * was wrong rather than failing opaquely.
 */

import { err, ok, type Result } from '../core/ir/result.js';
import type { Expr, Literal, VarDecl, VarType } from '../core/ir/types.js';
import type { ProposedRule, Schema } from './ground.js';

export interface ProtocolError {
  readonly code: string;
  readonly message: string;
  readonly path: string;
}

type Collect = (code: string, message: string, path: string) => void;

export function parseSchemaResponse(json: unknown): Result<Schema, readonly ProtocolError[]> {
  const errors: ProtocolError[] = [];
  const add: Collect = (code, message, path) => errors.push({ code, message, path });

  if (!isRecord(json)) {
    return err([{ code: 'protocol.notAnObject', message: 'response is not an object', path: '' }]);
  }

  const vars = checkDecls(json['vars'], 'vars', add);
  const decisions = checkDecls(json['decisions'], 'decisions', add);

  if (errors.length > 0) return err(errors);
  if (vars.length === 0) {
    return err([
      { code: 'protocol.emptySchema', message: 'schema declares no variables', path: 'vars' },
    ]);
  }
  if (decisions.length === 0) {
    return err([
      {
        code: 'protocol.emptySchema',
        message: 'schema declares no decision fields',
        path: 'decisions',
      },
    ]);
  }

  return ok({ vars, decisions });
}

export function parseRulesResponse(
  json: unknown,
): Result<readonly ProposedRule[], readonly ProtocolError[]> {
  const errors: ProtocolError[] = [];
  const add: Collect = (code, message, path) => errors.push({ code, message, path });

  if (!isRecord(json)) {
    return err([{ code: 'protocol.notAnObject', message: 'response is not an object', path: '' }]);
  }

  const raw = json['rules'];
  if (!Array.isArray(raw)) {
    return err([{ code: 'protocol.missingRules', message: '"rules" must be an array', path: 'rules' }]);
  }

  const proposals: ProposedRule[] = [];

  raw.forEach((entry, i) => {
    const path = `rules[${i}]`;
    if (!isRecord(entry)) {
      add('protocol.badRule', 'rule must be an object', path);
      return;
    }

    const quote = entry['quote'];
    if (typeof quote !== 'string' || quote.trim() === '') {
      add('protocol.badRule', 'quote must be a non-empty string', `${path}.quote`);
    }

    const when = checkExpr(entry['when'], `${path}.when`, add);
    const then = checkOutcome(entry['then'], `${path}.then`, add);

    const claimed = entry['claimedClause'];
    if (claimed !== undefined && typeof claimed !== 'string') {
      add('protocol.badRule', 'claimedClause must be a string when present', `${path}.claimedClause`);
    }

    if (typeof quote === 'string' && when !== null && then !== null) {
      proposals.push(
        typeof claimed === 'string' ? { quote, when, then, claimedClause: claimed } : { quote, when, then },
      );
    }
  });

  if (errors.length > 0) return err(errors);
  return ok(proposals);
}

// --- declarations ----------------------------------------------------------

function checkDecls(value: unknown, path: string, add: Collect): readonly VarDecl[] {
  if (!Array.isArray(value)) {
    add('protocol.badSchema', `"${path}" must be an array`, path);
    return [];
  }

  const decls: VarDecl[] = [];

  value.forEach((entry, i) => {
    const at = `${path}[${i}]`;
    if (!isRecord(entry)) {
      add('protocol.badSchema', 'declaration must be an object', at);
      return;
    }

    const name = entry['name'];
    const description = entry['description'];
    if (typeof name !== 'string') add('protocol.badSchema', 'name must be a string', `${at}.name`);
    if (typeof description !== 'string') {
      add('protocol.badSchema', 'description must be a string', `${at}.description`);
    }

    const type = checkVarType(entry['type'], `${at}.type`, add);
    if (typeof name === 'string' && typeof description === 'string' && type !== null) {
      decls.push({ name, description, type });
    }
  });

  return decls;
}

function checkVarType(value: unknown, path: string, add: Collect): VarType | null {
  if (!isRecord(value)) {
    add('protocol.badType', 'type must be an object', path);
    return null;
  }

  switch (value['kind']) {
    case 'bool':
      return { kind: 'bool' };

    case 'enum': {
      const values = value['values'];
      if (!Array.isArray(values) || values.some((v) => typeof v !== 'string')) {
        add('protocol.badType', 'enum values must be an array of strings', `${path}.values`);
        return null;
      }
      // Domains that can never be valid are rejected here rather than deferred to model
      // validation. This is the boundary a human reviews, so a problem caught now is a
      // problem caught with context, instead of a confusing failure several steps later.
      if (values.length === 0) {
        add('protocol.badType', 'enum must have at least one value', `${path}.values`);
        return null;
      }
      if (new Set(values).size !== values.length) {
        add('protocol.badType', 'enum values must be unique', `${path}.values`);
        return null;
      }
      return { kind: 'enum', values: values as readonly string[] };
    }

    case 'int': {
      const min = value['min'];
      const max = value['max'];
      const step = value['step'];
      if (!isFiniteNumber(min) || !isFiniteNumber(max) || !isFiniteNumber(step)) {
        add('protocol.badType', 'int requires finite min, max and step', path);
        return null;
      }
      if (step <= 0) {
        add('protocol.badType', `int step must be greater than zero, got ${step}`, `${path}.step`);
        return null;
      }
      if (min > max) {
        add('protocol.badType', `int min ${min} exceeds max ${max}`, path);
        return null;
      }
      return { kind: 'int', min, max, step };
    }

    case 'dayOffset': {
      const min = value['min'];
      const max = value['max'];
      if (!isFiniteNumber(min) || !isFiniteNumber(max)) {
        add('protocol.badType', 'dayOffset requires finite min and max', path);
        return null;
      }
      if (min > max) {
        add('protocol.badType', `dayOffset min ${min} exceeds max ${max}`, path);
        return null;
      }
      return { kind: 'dayOffset', min, max };
    }

    default:
      add(
        'protocol.unknownType',
        `unknown variable kind ${JSON.stringify(value['kind'])}; only finite domains are supported`,
        `${path}.kind`,
      );
      return null;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// --- expressions -----------------------------------------------------------

const OPS = new Set(['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in']);

/**
 * Validate an expression tree completely.
 *
 * An unrecognised node must be an error here. The IR validator walks expressions with a
 * switch over known node kinds, so a tree containing something else would pass through it
 * untouched — and this is the boundary where such a tree could arrive.
 */
function checkExpr(value: unknown, path: string, add: Collect): Expr | null {
  if (!isRecord(value)) {
    add('protocol.badExpr', 'expression must be an object', path);
    return null;
  }

  switch (value['node']) {
    case 'atom': {
      const atom = value['atom'];
      if (!isRecord(atom)) {
        add('protocol.badExpr', 'atom must be an object', `${path}.atom`);
        return null;
      }

      const varName = atom['var'];
      const op = atom['op'];
      if (typeof varName !== 'string') {
        add('protocol.badExpr', 'atom.var must be a string', `${path}.atom.var`);
      }
      if (typeof op !== 'string' || !OPS.has(op)) {
        add('protocol.badExpr', `unknown operator ${JSON.stringify(op)}`, `${path}.atom.op`);
      }

      const literal = atom['value'];
      const literalOk = Array.isArray(literal)
        ? literal.every(isLiteral)
        : isLiteral(literal);
      if (!literalOk) {
        add('protocol.badExpr', 'atom.value must be a literal or array of literals', `${path}.atom.value`);
      }

      if (typeof varName !== 'string' || typeof op !== 'string' || !OPS.has(op) || !literalOk) {
        return null;
      }
      return {
        node: 'atom',
        atom: { var: varName, op: op as 'eq', value: literal as Literal | readonly Literal[] },
      };
    }

    case 'and':
    case 'or': {
      const node = value['node'] === 'and' ? 'and' : 'or';
      const of = value['of'];
      if (!Array.isArray(of)) {
        add('protocol.badExpr', `${node}.of must be an array`, `${path}.of`);
        return null;
      }
      const children = of.map((sub, i) => checkExpr(sub, `${path}.of[${i}]`, add));
      if (children.some((c) => c === null)) return null;
      return { node, of: children as readonly Expr[] };
    }

    case 'not': {
      const inner = checkExpr(value['of'], `${path}.of`, add);
      return inner === null ? null : { node: 'not', of: inner };
    }

    default:
      add(
        'protocol.unknownExprNode',
        `unknown expression node ${JSON.stringify(value['node'])}`,
        path,
      );
      return null;
  }
}

function checkOutcome(
  value: unknown,
  path: string,
  add: Collect,
): Readonly<Record<string, Literal>> | null {
  if (!isRecord(value)) {
    add('protocol.badOutcome', 'then must be an object', path);
    return null;
  }

  const out: Record<string, Literal> = {};
  let ok = true;

  for (const [field, literal] of Object.entries(value)) {
    if (!isLiteral(literal)) {
      add('protocol.badOutcome', `${field} must be a boolean, string or number`, `${path}.${field}`);
      ok = false;
      continue;
    }
    out[field] = literal;
  }

  return ok ? out : null;
}

function isLiteral(value: unknown): value is Literal {
  return (
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

/**
 * A proposed override between two clauses.
 *
 * Clauses are referenced by label rather than by rule id, because ids are assigned by us
 * after scoring and a model has no way to know them. `overridingQuote` must be the verbatim
 * language that grants the override — "notwithstanding paragraph (4)" and the like. Without
 * it there is no proposal, because inferring priority is exactly what Loophole must not do.
 */
export interface ProposedPrecedence {
  readonly winnerClause: string;
  readonly loserClause: string;
  readonly overridingQuote: string;
  readonly claimedClause?: string;
}

/**
 * Read the optional `precedence` array from a rules response.
 *
 * Kept separate from `parseRulesResponse` so the two concerns stay independent: a response
 * with unusable precedence still yields usable rules, and precedence follows a different
 * approval path regardless of how it arrived.
 */
export function parsePrecedenceResponse(
  json: unknown,
): Result<readonly ProposedPrecedence[], readonly ProtocolError[]> {
  if (!isRecord(json)) {
    return err([{ code: 'protocol.notAnObject', message: 'response is not an object', path: '' }]);
  }

  const raw = json['precedence'];
  if (raw === undefined) return ok([]); // absence is normal and not an error
  if (!Array.isArray(raw)) {
    return err([
      { code: 'protocol.badPrecedence', message: '"precedence" must be an array', path: 'precedence' },
    ]);
  }

  const errors: ProtocolError[] = [];
  const out: ProposedPrecedence[] = [];

  raw.forEach((entry, i) => {
    const path = `precedence[${i}]`;
    if (!isRecord(entry)) {
      errors.push({ code: 'protocol.badPrecedence', message: 'entry must be an object', path });
      return;
    }

    const winnerClause = entry['winnerClause'];
    const loserClause = entry['loserClause'];
    const overridingQuote = entry['overridingQuote'];
    const claimed = entry['claimedClause'];

    for (const [field, value] of [
      ['winnerClause', winnerClause],
      ['loserClause', loserClause],
      ['overridingQuote', overridingQuote],
    ] as const) {
      if (typeof value !== 'string' || value.trim() === '') {
        errors.push({
          code: 'protocol.badPrecedence',
          message: `${field} must be a non-empty string`,
          path: `${path}.${field}`,
        });
      }
    }
    if (claimed !== undefined && typeof claimed !== 'string') {
      errors.push({
        code: 'protocol.badPrecedence',
        message: 'claimedClause must be a string when present',
        path: `${path}.claimedClause`,
      });
    }

    if (
      typeof winnerClause === 'string' &&
      typeof loserClause === 'string' &&
      typeof overridingQuote === 'string'
    ) {
      out.push(
        typeof claimed === 'string'
          ? { winnerClause, loserClause, overridingQuote, claimedClause: claimed }
          : { winnerClause, loserClause, overridingQuote },
      );
    }
  });

  if (errors.length > 0) return err(errors);
  return ok(out);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
