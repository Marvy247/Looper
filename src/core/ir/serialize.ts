/**
 * Canonical serialization.
 *
 * Compiled models are committed to the repository so that the analyzer runs
 * offline with no API key. That makes byte-stability a real requirement rather
 * than a nicety: identical models must produce identical files, or every
 * recompile creates review noise and the determinism claim becomes unverifiable.
 *
 * Canonical form means keys sorted lexicographically at every level, collections
 * left in declaration order (their order is semantic), and numbers written
 * without exponent notation.
 */

import { createHash } from 'node:crypto';
import { err, ok, type Result } from './result.js';
import { SCHEMA_VERSION, type PolicyModel } from './types.js';

export interface SerializationError {
  readonly code: string;
  readonly message: string;
  /** JSON path to the offending value, e.g. `rules[2].when.of[0]`. */
  readonly path?: string;
}

// --- writing --------------------------------------------------------------

export function serialize(model: PolicyModel): string {
  return canonicalize(model);
}

export function hashModel(model: PolicyModel): string {
  return createHash('sha256').update(serialize(model), 'utf8').digest('hex');
}

/**
 * Canonical JSON for any value.
 *
 * Exported because canonical form is useful beyond whole models: extraction compares
 * proposed rules across passes by canonicalizing them, which turns "did two passes agree?"
 * into an exact byte comparison rather than a structural walk.
 */
export function canonicalize(value: unknown): string {
  return canonicalStringify(value);
}

function canonicalStringify(value: unknown): string {
  if (value === null) return 'null';

  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      return formatNumber(value);
    case 'string':
      return JSON.stringify(value);
    case 'object':
      break;
    default:
      throw new Error(`cannot serialize value of type ${typeof value}`);
  }

  if (Array.isArray(value)) {
    // Array order is semantic (declaration order, odometer order) and is
    // deliberately preserved rather than sorted.
    return `[${value.map(canonicalStringify).join(',')}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
}

/**
 * Write a number without exponent notation.
 *
 * `String(1e-7)` yields "1e-7", which is valid JSON but means the same model can
 * serialize differently depending on how a value was computed. Expanding to plain
 * decimal keeps the output canonical.
 */
function formatNumber(n: number): string {
  if (!Number.isFinite(n)) {
    throw new Error(`cannot serialize non-finite number ${String(n)}`);
  }
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return String(n);

  const s = String(n);
  if (!/[eE]/.test(s)) return s;

  const m = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(s);
  if (m === null) {
    throw new Error(`cannot canonicalize number ${s}`);
  }
  const sign = m[1] ?? '';
  const intPart = m[2] ?? '0';
  const fracPart = m[3] ?? '';
  const exponent = Number(m[4] ?? '0');

  const digits = intPart + fracPart;
  const pointAt = intPart.length + exponent;

  if (pointAt <= 0) return `${sign}0.${'0'.repeat(-pointAt)}${digits}`;
  if (pointAt >= digits.length) return `${sign}${digits}${'0'.repeat(pointAt - digits.length)}`;
  return `${sign}${digits.slice(0, pointAt)}.${digits.slice(pointAt)}`;
}

// --- reading --------------------------------------------------------------

/**
 * Parse a serialized model, checking structure only.
 *
 * This is a distinct concern from `validateModel`, which checks semantics. The
 * split exists because a corrupt or truncated file should produce a clear message
 * rather than a stack trace from deep inside the evaluator: semantic validation
 * is entitled to assume the shape is right, so something has to establish that.
 *
 * Fails closed on an unknown schema version — never a partial or best-effort load.
 */
export function deserialize(json: string): Result<PolicyModel, readonly SerializationError[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (cause) {
    return err([
      {
        code: 'parse.invalidJson',
        message: `not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      },
    ]);
  }

  const errors: SerializationError[] = [];
  const add = (code: string, message: string, path?: string): void => {
    errors.push(path === undefined ? { code, message } : { code, message, path });
  };

  if (!isRecord(parsed)) {
    return err([{ code: 'parse.notAnObject', message: 'top level value is not an object' }]);
  }

  if (parsed['schemaVersion'] !== SCHEMA_VERSION) {
    // Checked before anything else and returned immediately: a different version
    // may legitimately have a different shape, so reporting shape errors against
    // it would be misleading.
    return err([
      {
        code: 'parse.unsupportedVersion',
        message: `unsupported schemaVersion ${JSON.stringify(parsed['schemaVersion'])}, expected ${SCHEMA_VERSION}`,
        path: 'schemaVersion',
      },
    ]);
  }

  for (const key of ['docs', 'vars', 'decisions', 'rules', 'precedence'] as const) {
    if (!Array.isArray(parsed[key])) add('parse.missingArray', `"${key}" must be an array`, key);
  }
  if (errors.length > 0) return err(errors);

  const rules = parsed['rules'] as readonly unknown[];
  rules.forEach((rule, i) => {
    const path = `rules[${i}]`;
    if (!isRecord(rule)) {
      add('parse.badRule', 'rule must be an object', path);
      return;
    }
    if (typeof rule['id'] !== 'string') add('parse.badRule', 'rule.id must be a string', `${path}.id`);
    if (!isRecord(rule['then'])) add('parse.badRule', 'rule.then must be an object', `${path}.then`);
    if (!isRecord(rule['source'])) {
      add('parse.badRule', 'rule.source must be an object', `${path}.source`);
    }
    checkExprShape(rule['when'], `${path}.when`, add);
  });

  if (errors.length > 0) return err(errors);
  return ok(parsed as unknown as PolicyModel);
}

function checkExprShape(
  expr: unknown,
  path: string,
  add: (code: string, message: string, path?: string) => void,
): void {
  if (!isRecord(expr)) {
    add('parse.badExpr', 'expression must be an object', path);
    return;
  }

  switch (expr['node']) {
    case 'atom': {
      const atom = expr['atom'];
      if (!isRecord(atom)) {
        add('parse.badExpr', 'atom must be an object', `${path}.atom`);
        return;
      }
      if (typeof atom['var'] !== 'string') {
        add('parse.badExpr', 'atom.var must be a string', `${path}.atom.var`);
      }
      if (typeof atom['op'] !== 'string') {
        add('parse.badExpr', 'atom.op must be a string', `${path}.atom.op`);
      }
      return;
    }
    case 'and':
    case 'or': {
      const of = expr['of'];
      if (!Array.isArray(of)) {
        add('parse.badExpr', `${String(expr['node'])}.of must be an array`, `${path}.of`);
        return;
      }
      of.forEach((sub, i) => checkExprShape(sub, `${path}.of[${i}]`, add));
      return;
    }
    case 'not':
      checkExprShape(expr['of'], `${path}.of`, add);
      return;
    default:
      add('parse.badExpr', `unknown expression node ${JSON.stringify(expr['node'])}`, path);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
