/**
 * Explicit states for a value that could not be computed, or whose input is
 * absent. An analysis reports one of these, with its reason, in place of the
 * value; it never substitutes a plausible default.
 */

/** The value could not be computed from the data given (e.g. no decay to fit). */
export interface NotMeasurable {
  status: 'not_measurable';
  reason: string;
}

/** The data needed to make the statement is missing (e.g. no phase data). */
export interface CannotAssess {
  status: 'cannot_assess';
  reason: string;
}
