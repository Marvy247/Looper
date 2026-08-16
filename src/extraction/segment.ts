/**
 * Clause segmentation.
 *
 * Deliberately deterministic and LLM-free. Segmentation drives coverage reporting —
 * which clauses of a policy were never modelled — and an audit that depended on the
 * thing it audits would be worthless.
 *
 * The unit of truth is the character span. A proposed rule is attributed to a clause
 * by where its quotation was actually found in the document, never by the clause label
 * a language model claimed. Labels can be wrong; found offsets cannot.
 */

export interface Segment {
  /** Composed label, e.g. "30(4)" or "30(2)(a)". */
  readonly label: string;
  /** 1 for top-level paragraphs, 2 for lettered items, 3 for roman sub-items. */
  readonly level: number;
  /** Exact character range, excluding trailing whitespace. */
  readonly span: { readonly start: number; readonly end: number };
  /** The raw text at `span`. */
  readonly text: string;
}

export interface SegmentOptions {
  /**
   * Prefix applied to bare `(n)` labels, e.g. "30" so that `(4)` reads as "30(4)".
   * Normally discovered from the document; supply it when the document does not
   * open with a numbered provision.
   */
  readonly labelPrefix?: string;
}

const ROMAN = new Set(['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x']);

interface Start {
  readonly offset: number;
  readonly level: number;
  readonly label: string;
}

/**
 * Segment a document into nested clauses.
 *
 * Each clause runs from its own label to the next label at the same or a higher level,
 * so a paragraph's span contains its lettered sub-items and any unlabelled
 * continuation text that belongs to it.
 */
export function segment(text: string, options: SegmentOptions = {}): readonly Segment[] {
  const starts = findStarts(text, options);

  return starts.map((start, i) => {
    let end = text.length;
    for (let j = i + 1; j < starts.length; j += 1) {
      const next = starts[j];
      if (next === undefined) continue;
      if (next.level <= start.level) {
        end = next.offset;
        break;
      }
    }
    // Exclude trailing whitespace so a span is exactly the clause.
    while (end > start.offset && /\s/.test(text.charAt(end - 1))) end -= 1;

    return {
      label: start.label,
      level: start.level,
      span: { start: start.offset, end },
      text: text.slice(start.offset, end),
    };
  });
}

function findStarts(text: string, options: SegmentOptions): readonly Start[] {
  const starts: Start[] = [];

  let prefix = options.labelPrefix ?? '';
  let currentLevel1 = '';
  let currentLevel2 = '';
  /** Next letter expected in the current lettered list, for roman disambiguation. */
  let expectedLetter = 'a';
  let lastLevel = 0;

  let offset = 0;
  for (const line of text.split('\n')) {
    const lineStart = offset;
    offset += line.length + 1; // +1 for the newline consumed by split

    // 1. Numbered provision opening a statutory instrument: "30.—(1) ..."
    const si = /^(\d+)\.\s*[—–-]\s*\((\d+)\)/.exec(line);
    if (si !== null) {
      const regulation = si[1] ?? '';
      const para = si[2] ?? '';
      prefix = regulation;
      currentLevel1 = `${prefix}(${para})`;
      currentLevel2 = '';
      expectedLetter = 'a';
      lastLevel = 1;
      starts.push({ offset: lineStart, level: 1, label: currentLevel1 });
      continue;
    }

    // 2. Bare numbered paragraph: "(2) ..."
    const numbered = /^\((\d+)\)/.exec(line);
    if (numbered !== null) {
      const para = numbered[1] ?? '';
      currentLevel1 = prefix === '' ? `(${para})` : `${prefix}(${para})`;
      currentLevel2 = '';
      expectedLetter = 'a';
      lastLevel = 1;
      starts.push({ offset: lineStart, level: 1, label: currentLevel1 });
      continue;
    }

    // 3. Lettered or roman item: "(a)" / "(ii)"
    const alpha = /^\(([a-z]+)\)/.exec(line);
    if (alpha !== null) {
      const token = alpha[1] ?? '';

      // Sequence-aware disambiguation: "(i)" is the ninth letter when it is the next
      // letter expected in an open lettered list, and a roman numeral otherwise. This
      // is what lets "(a)" followed by "(i)" nest correctly while "(h)" followed by
      // "(i)" stays flat.
      const isNextLetter = token === expectedLetter;
      const isRoman = ROMAN.has(token);

      if (!isNextLetter && isRoman && lastLevel >= 2) {
        const parent = currentLevel2 === '' ? currentLevel1 : currentLevel2;
        lastLevel = 3;
        starts.push({ offset: lineStart, level: 3, label: `${parent}(${token})` });
        continue;
      }

      currentLevel2 = `${currentLevel1}(${token})`;
      expectedLetter = nextLetter(token);
      lastLevel = 2;
      starts.push({ offset: lineStart, level: 2, label: currentLevel2 });
      continue;
    }

    // 4. Prose contract heading: "Clause 9." / "Section 4.2:"
    const named = /^(?:Clause|Section|Article|Paragraph)\s+(\d+(?:\.\d+)*)\s*[.:]?\s/i.exec(line);
    if (named !== null) {
      const number = named[1] ?? '';
      const level = number.split('.').length;
      if (level === 1) {
        currentLevel1 = number;
        currentLevel2 = '';
        expectedLetter = 'a';
      }
      lastLevel = level;
      starts.push({ offset: lineStart, level, label: number });
      continue;
    }

    // 5. Decimal clause number: "4.2 Refunds are issued ..."
    const decimal = /^(\d+(?:\.\d+)*)\s+\S/.exec(line);
    if (decimal !== null) {
      const number = decimal[1] ?? '';
      const level = number.split('.').length;
      if (level === 1) {
        currentLevel1 = number;
        currentLevel2 = '';
        expectedLetter = 'a';
      }
      lastLevel = level;
      starts.push({ offset: lineStart, level, label: number });
      continue;
    }

    // Unlabelled line: continuation of the enclosing clause. No new segment.
  }

  return starts;
}

function nextLetter(token: string): string {
  if (token.length !== 1) return 'a';
  const code = token.charCodeAt(0);
  return code >= 97 && code < 122 ? String.fromCharCode(code + 1) : 'a';
}

// --- coverage --------------------------------------------------------------

export interface CoverageReport {
  readonly segments: number;
  readonly covered: number;
  readonly unmodelled: readonly { readonly label: string; readonly text: string }[];
}

/** Two ranges overlap when each starts before the other ends. */
export function spansIntersect(
  a: { readonly start: number; readonly end: number },
  b: { readonly start: number; readonly end: number },
): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * The ranges of a clause that are its own — its span minus the spans of clauses
 * nested inside it.
 *
 * This distinction is load-bearing for coverage. Paragraph 30(4)'s operative words
 * ("the cancellation period ends ... 14 days after ... the last of the goods") sit in
 * its own lead-in, before its lettered items. Counting only leaf clauses would discard
 * exactly the text that carries the rule, while counting whole spans would mark a
 * paragraph covered merely because one of its sub-items was modelled. Own ranges give
 * the right answer to both.
 */
export function ownRanges(
  target: Segment,
  all: readonly Segment[],
): readonly { readonly start: number; readonly end: number }[] {
  const children = all
    .filter((s) => s !== target && s.level > target.level && contains(target, s))
    .sort((a, b) => a.span.start - b.span.start);

  const ranges: { start: number; end: number }[] = [];
  let cursor = target.span.start;

  for (const child of children) {
    if (child.span.start > cursor) ranges.push({ start: cursor, end: child.span.start });
    cursor = Math.max(cursor, child.span.end);
  }
  if (cursor < target.span.end) ranges.push({ start: cursor, end: target.span.end });

  return ranges;
}

/**
 * Which clauses no rule references.
 *
 * Attribution is by span intersection against a clause's own ranges. A rule's claimed
 * clause label is never consulted, so a mislabelled proposal is still attributed to the
 * clause its text genuinely came from — the property that makes this report trustworthy.
 *
 * Clauses whose entire span is occupied by their sub-items are not counted: there is no
 * text of their own to model, so reporting them as unmodelled would be noise.
 *
 * Known limitation: where a paragraph's sentence resumes *after* its sub-items, that
 * trailing text is absorbed into the last sub-item's span, so a rule quoting it is
 * attributed to the sub-item rather than the parent. Coverage is advisory, so this
 * misfiles a warning rather than affecting any finding.
 */
export function coverageReport(
  segments: readonly Segment[],
  ruleSpans: readonly { readonly start: number; readonly end: number }[],
): CoverageReport {
  const units = segments
    .map((s) => ({ segment: s, ranges: ownRanges(s, segments) }))
    .filter(({ segment: s, ranges }) =>
      ranges.some((r) => s.text.slice(r.start - s.span.start, r.end - s.span.start).trim() !== ''),
    );

  const unmodelled: { label: string; text: string }[] = [];
  let covered = 0;

  for (const { segment: s, ranges } of units) {
    const hit = ruleSpans.some((span) => ranges.some((range) => spansIntersect(range, span)));
    if (hit) covered += 1;
    else unmodelled.push({ label: s.label, text: s.text });
  }

  return { segments: units.length, covered, unmodelled };
}

function contains(outer: Segment, inner: Segment): boolean {
  return inner.span.start >= outer.span.start && inner.span.end <= outer.span.end;
}
