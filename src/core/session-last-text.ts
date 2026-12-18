/** How much of the last answer is kept with the session: enough for a card, never a whole report. */
export const LAST_TEXT_MAX = 2000;

/** The last answer as it is kept: cut by characters (never inside one), with «…» when cut. */
export function keptLastText(text: string): string {
  const chars = [...text];
  return chars.length > LAST_TEXT_MAX ? `${chars.slice(0, LAST_TEXT_MAX).join('')}…` : text;
}

/** The last answer: whole in memory, cut where it is kept. */
export function setLastText(l: { lastText: string | null; record: { lastText?: string | null } }, text: string): void {
  l.lastText = text;
  l.record.lastText = keptLastText(text);
}
