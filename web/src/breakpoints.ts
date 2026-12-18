/** The width below which a session's right panel folds into the tab bar (spec 6). */
export const NARROW_MAX = 1099;
/** The two media queries that width means, written once. */
export const narrowQuery = `(max-width: ${NARROW_MAX}px)`;
export const wideQuery = `(min-width: ${NARROW_MAX + 1}px)`;
