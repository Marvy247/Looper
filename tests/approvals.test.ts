import { describe, expect, it } from 'vitest';

import {
  applyApprovals,
  approvalStatus,
  emptyApprovals,
  hashDocument,
  hashRule,
  parseApprovals,
  recordDecision,
  serializeApprovals,
  type ApprovalFile,
} from '../src/extraction/approvals.js';
import { serialize } from '../src/core/ir/serialize.js';
import { validateModel } from '../src/core/ir/validate.js';
import type { PolicyModel, Rule } from '../src/core/ir/types.js';
import { validBaseline } from './helpers/model.js';

const AT = '2026-08-15T12:00:00.000Z';

function baseline(): { model: PolicyModel; text: string } {
  const { model } = validBaseline();
  const doc = model.docs[0];
  if (doc === undefined) throw new Error('fixture has no document');
  return { model, text: doc.text };
}

function acceptAll(model: PolicyModel, text: string, at = AT): ApprovalFile {
  let file = emptyApprovals();
  for (const rule of model.rules) {
    const result = recordDecision(file, {
      rule,
      documentText: text,
      decision: 'accept',
      recordedAt: at,
    });
    expect(result.ok).toBe(true);
    if (result.ok) file = result.value;
  }
  return file;
}

describe('hashRule', () => {
  const { model } = baseline();
  const rule = model.rules[0];

  it('is stable for the same rule', () => {
    expect(rule).toBeDefined();
    if (rule === undefined) return;
    expect(hashRule(rule)).toBe(hashRule(rule));
  });

  it('ignores id, confidence and needsReview', () => {
    // Those describe how a rule was produced, not what it asserts. Re-running extraction
    // with a different number of passes must not invalidate a human's review.
    expect(rule).toBeDefined();
    if (rule === undefined) return;

    const rescored: Rule = { ...rule, id: 'different', confidence: 0.5, needsReview: true };
    expect(hashRule(rescored)).toBe(hashRule(rule));
  });

  it('changes when the condition changes', () => {
    expect(rule).toBeDefined();
    if (rule === undefined) return;

    const edited: Rule = {
      ...rule,
      when: { node: 'atom', atom: { var: 'damaged', op: 'eq', value: true } },
    };
    expect(hashRule(edited)).not.toBe(hashRule(rule));
  });

  it('changes when the outcome changes', () => {
    expect(rule).toBeDefined();
    if (rule === undefined) return;
    expect(hashRule({ ...rule, then: { refund: 'deny' } })).not.toBe(hashRule(rule));
  });

  it('changes when the quoted text or its span changes', () => {
    expect(rule).toBeDefined();
    if (rule === undefined) return;

    const moved: Rule = {
      ...rule,
      source: { ...rule.source, span: { start: rule.source.span.start + 1, end: rule.source.span.end } },
    };
    expect(hashRule(moved)).not.toBe(hashRule(rule));
  });
});

describe('recordDecision', () => {
  const { model, text } = baseline();
  const rule = model.rules[0];

  it('records an acceptance without requiring a reason', () => {
    expect(rule).toBeDefined();
    if (rule === undefined) return;

    const result = recordDecision(emptyApprovals(), {
      rule,
      documentText: text,
      decision: 'accept',
      recordedAt: AT,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.records).toHaveLength(1);
  });

  it('requires a reason for rejection', () => {
    expect(rule).toBeDefined();
    if (rule === undefined) return;

    const result = recordDecision(emptyApprovals(), {
      rule,
      documentText: text,
      decision: 'reject',
      recordedAt: AT,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('approval.reasonRequired');
  });

  it('requires a reason for accept-with-edit, and rejects whitespace', () => {
    expect(rule).toBeDefined();
    if (rule === undefined) return;

    const result = recordDecision(emptyApprovals(), {
      rule,
      documentText: text,
      decision: 'acceptWithEdit',
      reason: '   ',
      recordedAt: AT,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('approval.reasonRequired');
  });

  it('supersedes an earlier decision for the same rule and document', () => {
    expect(rule).toBeDefined();
    if (rule === undefined) return;

    const first = recordDecision(emptyApprovals(), {
      rule,
      documentText: text,
      decision: 'accept',
      recordedAt: AT,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = recordDecision(first.value, {
      rule,
      documentText: text,
      decision: 'reject',
      reason: 'misreads the clause',
      recordedAt: '2026-08-15T13:00:00.000Z',
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    expect(second.value.records).toHaveLength(1);
    expect(second.value.records[0]?.decision).toBe('reject');
  });
});

describe('approvalStatus', () => {
  const { model, text } = baseline();

  it('reports an unreviewed model as unapproved, naming every rule', () => {
    const status = approvalStatus(model, emptyApprovals());
    expect(status.approved).toBe(false);
    expect(status.missing).toEqual(model.rules.map((r) => r.id));
    expect(status.stale).toEqual([]);
  });

  it('reports a fully accepted model as approved', () => {
    const status = approvalStatus(model, acceptAll(model, text));
    expect(status).toEqual({ approved: true, missing: [], stale: [], rejected: [] });
  });

  it('reports a partially reviewed model as unapproved', () => {
    const first = model.rules[0];
    expect(first).toBeDefined();
    if (first === undefined) return;

    const result = recordDecision(emptyApprovals(), {
      rule: first,
      documentText: text,
      decision: 'accept',
      recordedAt: AT,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const status = approvalStatus(model, result.value);
    expect(status.approved).toBe(false);
    expect(status.missing).toEqual(['r9']);
  });

  it('separates rejected rules from unreviewed ones', () => {
    const first = model.rules[0];
    expect(first).toBeDefined();
    if (first === undefined) return;

    let file = acceptAll(model, text);
    const rejected = recordDecision(file, {
      rule: first,
      documentText: text,
      decision: 'reject',
      reason: 'the clause does not say this',
      recordedAt: AT,
    });
    expect(rejected.ok).toBe(true);
    if (!rejected.ok) return;
    file = rejected.value;

    const status = approvalStatus(model, file);
    expect(status.approved).toBe(false);
    expect(status.rejected).toEqual(['r4']);
    expect(status.missing).toEqual([]);
  });
});

describe('approvalStatus — document amendment invalidates approvals', () => {
  // The most important behaviour in this spec. A model that looks reviewed but was signed
  // off against text that no longer exists is the worst outcome available here.

  it('marks every approval stale when the source document is amended', () => {
    const { model, text } = baseline();
    const file = acceptAll(model, text);
    expect(approvalStatus(model, file).approved).toBe(true);

    // Amend the document. Spans still line up, so nothing else would notice.
    const amendedDoc = model.docs[0];
    expect(amendedDoc).toBeDefined();
    if (amendedDoc === undefined) return;

    const amended: PolicyModel = {
      ...model,
      docs: [{ ...amendedDoc, text: `${text}\n\nClause 12. Sale items are final.` }],
    };

    const status = approvalStatus(amended, file);
    expect(status.approved).toBe(false);
    expect(status.stale).toEqual(model.rules.map((r) => r.id));
    // Stale, not missing: these were reviewed, and then the ground moved.
    expect(status.missing).toEqual([]);
  });

  it('distinguishes a stale approval from one that never existed', () => {
    const { model, text } = baseline();
    const first = model.rules[0];
    expect(first).toBeDefined();
    if (first === undefined) return;

    const recorded = recordDecision(emptyApprovals(), {
      rule: first,
      documentText: text,
      decision: 'accept',
      recordedAt: AT,
    });
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) return;

    const doc = model.docs[0];
    if (doc === undefined) return;
    const amended: PolicyModel = { ...model, docs: [{ ...doc, text: `${text} amended` }] };

    const status = approvalStatus(amended, recorded.value);
    expect(status.stale).toEqual(['r4']); // reviewed, then invalidated
    expect(status.missing).toEqual(['r9']); // never reviewed
  });

  it('invalidates only the affected document when a model spans several', () => {
    const { model, text } = baseline();
    const doc = model.docs[0];
    if (doc === undefined) return;

    const second = { id: 'other', title: 'Other terms', text: 'Clause 1. Gift cards are final.' };
    const rule = model.rules[0];
    if (rule === undefined) return;

    const twoDocs: PolicyModel = {
      ...model,
      docs: [doc, second],
      rules: [
        ...model.rules,
        {
          ...rule,
          id: 'other1',
          source: {
            docId: 'other',
            clause: '1',
            quote: 'Clause 1. Gift cards are final.',
            span: { start: 0, end: second.text.length },
          },
        },
      ],
    };
    expect(validateModel(twoDocs).ok).toBe(true);

    let file = acceptAll(twoDocs, text);
    const other = twoDocs.rules.find((r) => r.id === 'other1');
    if (other === undefined) return;
    const recorded = recordDecision(file, {
      rule: other,
      documentText: second.text,
      decision: 'accept',
      recordedAt: AT,
    });
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) return;
    file = recorded.value;
    expect(approvalStatus(twoDocs, file).approved).toBe(true);

    // Amend only the first document.
    const amended: PolicyModel = {
      ...twoDocs,
      docs: [{ ...doc, text: `${text} amended` }, second],
    };
    const status = approvalStatus(amended, file);
    expect([...status.stale].sort()).toEqual(['r4', 'r9']);
    expect(status.stale).not.toContain('other1');
  });

  it('does not invalidate approvals when only confidence changes', () => {
    const { model, text } = baseline();
    const file = acceptAll(model, text);

    const rescored: PolicyModel = {
      ...model,
      rules: model.rules.map((r) => ({ ...r, confidence: 0.5, needsReview: true })),
    };
    expect(approvalStatus(rescored, file).approved).toBe(true);
  });

  it('invalidates only the edited rule when one rule is changed', () => {
    const { model, text } = baseline();
    const file = acceptAll(model, text);

    const edited: PolicyModel = {
      ...model,
      rules: model.rules.map((r) =>
        r.id === 'r9'
          ? { ...r, then: { refund: 'grant' } } // outcome flipped
          : r,
      ),
    };

    const status = approvalStatus(edited, file);
    expect(status.missing).toEqual(['r9']);
    expect(status.stale).toEqual([]);
  });
});

describe('applyApprovals', () => {
  const { model, text } = baseline();

  it('leaves a model untouched when nothing was rejected', () => {
    expect(applyApprovals(model, acceptAll(model, text))).toBe(model);
  });

  it('removes rejected rules', () => {
    let file = acceptAll(model, text);
    const first = model.rules[0];
    if (first === undefined) return;

    const rejected = recordDecision(file, {
      rule: first,
      documentText: text,
      decision: 'reject',
      reason: 'not supported by the clause',
      recordedAt: AT,
    });
    expect(rejected.ok).toBe(true);
    if (!rejected.ok) return;
    file = rejected.value;

    const applied = applyApprovals(model, file);
    expect(applied.rules.map((r) => r.id)).toEqual(['r9']);
    expect(validateModel(applied).ok).toBe(true);
  });

  it('drops precedence entries that referenced a rejected rule', () => {
    const doc = model.docs[0];
    const first = model.rules[0];
    if (doc === undefined || first === undefined) return;

    const withPrecedence: PolicyModel = {
      ...model,
      precedence: [{ winner: 'r9', loser: 'r4', source: first.source }],
    };

    let file = acceptAll(withPrecedence, text);
    const rejected = recordDecision(file, {
      rule: first,
      documentText: text,
      decision: 'reject',
      reason: 'not supported by the clause',
      recordedAt: AT,
    });
    if (!rejected.ok) return;
    file = rejected.value;

    const applied = applyApprovals(withPrecedence, file);
    expect(applied.precedence).toEqual([]);
    // Leaving a dangling precedence entry would fail validation.
    expect(validateModel(applied).ok).toBe(true);
  });
});

describe('approvals persistence', () => {
  const { model, text } = baseline();

  it('round-trips', () => {
    const file = acceptAll(model, text);
    const parsed = parseApprovals(serializeApprovals(file));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(approvalStatus(model, parsed.value).approved).toBe(true);
  });

  it('is byte-stable regardless of the order decisions were recorded', () => {
    const forwards = acceptAll(model, text);
    const backwards = (() => {
      let file = emptyApprovals();
      for (const rule of [...model.rules].reverse()) {
        const result = recordDecision(file, {
          rule,
          documentText: text,
          decision: 'accept',
          recordedAt: AT,
        });
        if (result.ok) file = result.value;
      }
      return file;
    })();

    expect(serializeApprovals(forwards)).toBe(serializeApprovals(backwards));
  });

  it('never changes the model’s bytes', () => {
    // Approvals live beside the model precisely so this holds.
    const before = serialize(model);
    const file = acceptAll(model, text);
    applyApprovals(model, file);
    expect(serialize(model)).toBe(before);
    expect(serializeApprovals(file)).not.toContain('"vars"');
  });

  it('rejects a malformed or unsupported file', () => {
    expect(parseApprovals('{ not json').ok).toBe(false);
    expect(parseApprovals('[]').ok).toBe(false);
    expect(parseApprovals(JSON.stringify({ version: 99, records: [] })).ok).toBe(false);
    expect(parseApprovals(JSON.stringify({ version: 1 })).ok).toBe(false);
  });

  it('rejects a record with an unrecognised decision', () => {
    const bad = JSON.stringify({
      version: 1,
      records: [
        { ruleHash: 'a', documentHash: 'b', decision: 'maybe', recordedAt: AT },
      ],
    });
    const parsed = parseApprovals(bad);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.code).toBe('approval.badRecord');
  });
});

describe('hashDocument', () => {
  it('changes on any edit, including whitespace', () => {
    expect(hashDocument('abc')).toBe(hashDocument('abc'));
    expect(hashDocument('abc')).not.toBe(hashDocument('abc '));
    expect(hashDocument('abc')).not.toBe(hashDocument('abd'));
  });
});
