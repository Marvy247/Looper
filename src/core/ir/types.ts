/**
 * The Rule IR: a finite-domain decision model.
 *
 * This module is the contract between the fuzzy extraction layer (prose -> IR)
 * and the exact analysis layer (IR -> findings). Nothing here depends on how a
 * model was produced, which is what allows committed models to be analyzed
 * offline with no API key.
 *
 * See .kiro/specs/rule-ir/design.md for the reasoning behind these shapes.
 */

/** Bumped only for breaking changes. Unknown versions fail closed on load. */
export type SchemaVersion = 1;
export const SCHEMA_VERSION: SchemaVersion = 1;

export type Literal = boolean | string | number;

/**
 * Variable types are restricted to finite, explicitly-bounded domains. This is
 * what makes exhaustive search tractable and is why no SMT backend is needed.
 *
 * `dayOffset` shares a domain shape with `int` but is kept distinct because it
 * renders differently in reports ("day 31 of the return window" rather than
 * "returnDay = 31"). Counterexample legibility is a product requirement, so the
 * distinction belongs in the type system.
 */
export type VarType =
  | { readonly kind: 'bool' }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'int'; readonly min: number; readonly max: number; readonly step: number }
  | { readonly kind: 'dayOffset'; readonly min: number; readonly max: number };

export interface VarDecl {
  /** Unique within a model. Must match /^[a-z][A-Za-z0-9_]*$/. */
  readonly name: string;
  readonly type: VarType;
  /** Human-facing phrasing, used when rendering scenarios. Required. */
  readonly description: string;
}

export type CompareOp = 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte' | 'in';

/**
 * An atomic comparison of one declared variable against a literal.
 *
 * There is deliberately no arithmetic on variables and no comparison between
 * two variables: keeping atoms unary is what makes evaluation a constant-time
 * lookup and keeps the language small enough for reliable extraction.
 */
export interface Atom {
  readonly var: string;
  readonly op: CompareOp;
  /** An array only when `op` is 'in'; a scalar otherwise. */
  readonly value: Literal | readonly Literal[];
}

export type Expr =
  | { readonly node: 'atom'; readonly atom: Atom }
  | { readonly node: 'and'; readonly of: readonly Expr[] }
  | { readonly node: 'or'; readonly of: readonly Expr[] }
  | { readonly node: 'not'; readonly of: Expr };

/**
 * A pointer back into the source document.
 *
 * `quote` is verbatim and is reproduced directly in reports. The validator
 * checks that it matches the referenced document text at `span`, which is what
 * mechanically guarantees a report's quoted text really came from the policy
 * rather than being paraphrased by the extractor.
 */
export interface SourceRef {
  readonly docId: string;
  /** Clause label as it appears in the document, e.g. "4.2". */
  readonly clause: string;
  readonly quote: string;
  readonly span: { readonly start: number; readonly end: number };
}

export interface Rule {
  /** Unique within a model, and stable across recompiles. */
  readonly id: string;
  readonly when: Expr;
  /** Decision field name -> literal outcome. */
  readonly then: Readonly<Record<string, Literal>>;
  readonly source: SourceRef;
  /** True when the extractor was unsure. Never suppresses a finding. */
  readonly needsReview: boolean;
  /** Extractor confidence in [0, 1]. Hand-authored rules use 1. */
  readonly confidence: number;
}

/**
 * An explicit, source-backed override: `winner` beats `loser`.
 *
 * Precedence must always cite the overriding language (e.g. "notwithstanding
 * Clause 4"). Loophole never infers priority from rule order, because doing so
 * would invent authority the document never granted and produce confident wrong
 * answers.
 */
export interface Precedence {
  readonly winner: string;
  readonly loser: string;
  readonly source: SourceRef;
}

export interface PolicyDoc {
  readonly id: string;
  readonly title: string;
  /** Full text, used to verify that every `SourceRef.quote` is genuine. */
  readonly text: string;
}

export interface PolicyModel {
  readonly schemaVersion: SchemaVersion;
  readonly docs: readonly PolicyDoc[];
  /** Scenario variables: the input space. */
  readonly vars: readonly VarDecl[];
  /**
   * Outcome fields. These reuse `VarDecl` rather than introducing a parallel
   * outcome type, which later lets code-extracted logic and policy-extracted
   * logic be treated as the same kind of object and diffed directly.
   */
  readonly decisions: readonly VarDecl[];
  readonly rules: readonly Rule[];
  readonly precedence: readonly Precedence[];
}

/**
 * A complete assignment of every declared scenario variable to a value in its
 * domain.
 *
 * Note: the enumerator in `domain.ts` reuses a single mutable object while
 * iterating, for performance. Callers that retain an assignment beyond the
 * current iteration step must clone it.
 */
export type Assignment = Record<string, Literal>;

export function cloneAssignment(a: Assignment): Assignment {
  return { ...a };
}
