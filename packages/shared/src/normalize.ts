/**
 * Canonical identity of a student name inside one survey.
 *
 * IMPORTANT: `submissions.name_norm` stores the output of this function and carries a UNIQUE
 * constraint. Any change to this function MUST ship with a migration that recomputes
 * `name_norm` for all rows and resolves collisions (see docs/MIGRATIONS.md).
 *
 * JavaScript has no Unicode case folding; `toLowerCase()` is the documented choice.
 */
export function normalizeName(input: string): string {
  return input.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** Display form of a name: NFKC, trimmed, inner whitespace collapsed (case preserved). */
export function cleanDisplayName(input: string): string {
  return input.normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

export const NAME_MIN = 1;
export const NAME_MAX = 100;

export function isValidName(input: string): boolean {
  const n = cleanDisplayName(input);
  // eslint-disable-next-line no-control-regex
  return n.length >= NAME_MIN && n.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/u.test(n);
}
