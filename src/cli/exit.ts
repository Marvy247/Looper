/** Exit codes, chosen so `loophole check` works directly as a CI gate. */
export const EXIT = {
  /** No contradictions, no gaps. */
  CLEAN: 0,
  /** Findings present. */
  FINDINGS: 1,
  /** Bad input: unreadable, unparseable, or failed validation. */
  BAD_INPUT: 2,
  /** A finding failed independent re-verification — a bug in Loophole. */
  INTERNAL: 3,
  /** The user declined to proceed. */
  DECLINED: 4,
} as const;
