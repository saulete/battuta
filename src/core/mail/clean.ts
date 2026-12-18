/**
 * The texts of a message as the data store takes them: no NUL nor other control character (a line
 * break and a tab stay where `lines` allows them), a lone surrogate turned into U+FFFD, and a cut that
 * counts code points, so an emoji is never split in two. A message's own bytes are untrusted: this is
 * what keeps one odd message from failing a whole pass.
 */
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const ALL_CONTROLS = /[\u0000-\u001f\u007f]/g;

export function cleanMailText(value: string, o: { lines?: boolean; max?: number } = {}): string {
  let s = typeof value === 'string' ? value : String(value ?? '');
  s = s.toWellFormed();
  s = o.lines ? s.replace(CONTROLS, '') : s.replace(ALL_CONTROLS, ' ');
  return o.max === undefined ? s : cutCodePoints(s, o.max);
}

/** The first `max` code points of a well-formed text: a pair is kept whole or left out. */
export function cutCodePoints(s: string, max: number): string {
  if (s.length <= max) return s;
  let points = 0;
  let at = 0;
  while (at < s.length && points < max) {
    const code = s.codePointAt(at)!;
    at += code > 0xffff ? 2 : 1;
    points++;
  }
  return s.slice(0, at);
}

/** An optional text: null stays null. */
export function cleanOptional(value: string | null | undefined, o: { lines?: boolean; max?: number } = {}): string | null {
  return value === null || value === undefined ? null : cleanMailText(value, o);
}
