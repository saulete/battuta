/**
 * The licences a package may carry to be part of Battuta or of a connector it installs (spec 9):
 * `scripts/check-licenses.ts` checks Battuta's own production dependencies against this list, and
 * the tests check every package of the connectors' closed trees (`src/mcp/npm-lock.ts`).
 *
 * OFL-1.1: the Inter, Source Serif 4 and IBM Plex Mono fonts, bundled because the page loads nothing
 * from outside (spec 2).
 */
export const ALLOWED_LICENSES: ReadonlySet<string> = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'BlueOak-1.0.0', 'MIT-0', 'Unlicense', 'CC0-1.0', 'OFL-1.1']);

/** An SPDX expression is allowed when one side of each `OR` is, and every part of an `AND` is. */
export function licenseAllowed(expression: string): boolean {
  const e = expression.replace(/[()]/g, ' ').trim();
  if (!e) return false;
  return e.split(/\s+OR\s+/).some((side) => side.split(/\s+AND\s+/).every((part) => ALLOWED_LICENSES.has(part.trim())));
}
