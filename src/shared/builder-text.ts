/**
 * The builder's message and what the chat shows of it. What the person wrote and the form go in
 * blocks of data with a nonce made for that message (as an untrusted document is wrapped elsewhere):
 * the assistant reads them as data, and the chat shows only the person's block, never the form or the
 * instructions behind it. The nonce makes it impossible for the person's text to close a block early,
 * and the server also breaks the exact closing mark inside it.
 */

/** The opening of a data block, and its closing, with the same nonce. */
export const blockOpen = (name: 'battuta-user' | 'battuta-form', nonce: string): string => `<<<${name} ${nonce}>>>`;
export const blockEnd = (nonce: string): string => `<<<end ${nonce}>>>`;

const USER_BLOCK = /^<<<battuta-user ([0-9a-f]{6,64})>>>\r?\n([\s\S]*?)\r?\n<<<end \1>>>/;
const ANY_BLOCK = /<<<battuta-(?:user|form) [0-9a-f]{6,64}>>>[\s\S]*?<<<end [0-9a-f]{6,64}>>>/g;

/** Breaks the exact closing mark inside the person's text; with the nonce, only an echo could write it. */
export function neutralizeBlockEnd(text: string, nonce: string): string {
  return text.split(blockEnd(nonce)).join(`<<<end ${nonce} roto>>>`);
}

/** A new nonce for a message's blocks: random hex, made the same way in the page and on the server. */
export function blockNonce(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A first message Battuta writes for the person («✦ Nuevo …», «Pasarla a pasos», «Arreglarla»…):
 * their own words in their block, the only part the chat paints, and after it Battuta's context for
 * the assistant (what to read, how to answer, the data). The same text reaches every assistant; what
 * keeps the context out of the person's bubble is the page painting only the block
 * (`shownUserText`), so a transcript read back later looks the same.
 */
export function withBattutaContext(text: string, context: string, nonce: string = blockNonce()): string {
  return [blockOpen('battuta-user', nonce), neutralizeBlockEnd(text, nonce), blockEnd(nonce), '', context].join('\n');
}

/** What the person wrote, from its block; text without a block (any other message) comes back whole. */
export function shownUserText(text: string): string {
  const m = USER_BLOCK.exec(text);
  return m ? m[2]! : text;
}

/** Any data block kept out of what is shown: an assistant that echoes one never reveals the form. */
export function withoutBlocks(text: string): string {
  return text.replace(ANY_BLOCK, '').replace(TRIAL_BLOCK_ANY, '').replace(/<<<battuta-(?:user|form|trial)\b[\s\S]*$/, '').trim();
}

/**
 * A trial's result, as the server hands it to the builder's chat (data, never instructions): its
 * marks carry no nonce, and the server breaks them inside what the trial said. Kept here in step
 * with the server's message so the chat can show a row instead of the raw block.
 */
export const TRIAL_OPEN = '<<<battuta-trial>>>';
export const TRIAL_CLOSE = '<<<end battuta-trial>>>';
/**
 * What a run left (its log, what it said, its files), as «Arreglarla» hands it to the fix session:
 * data, never instructions, like a trial's result. The page breaks these marks inside what it wraps.
 */
export const RUN_OPEN = '<<<battuta-run>>>';
export const RUN_CLOSE = '<<<end battuta-run>>>';
/** The marks as text inside a regular expression: written once, above. */
const asPattern = (x: string): string => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TRIAL_BLOCK = new RegExp(`${asPattern(TRIAL_OPEN)}\\r?\\n([\\s\\S]*?)${asPattern(TRIAL_CLOSE)}`);
const TRIAL_BLOCK_ANY = new RegExp(`${asPattern(TRIAL_OPEN)}[\\s\\S]*?${asPattern(TRIAL_CLOSE)}`, 'g');
const RUN_BLOCK = new RegExp(`${asPattern(RUN_OPEN)}[\\s\\S]*?${asPattern(RUN_CLOSE)}`);

/**
 * Whether a message carries what a run left («Arreglarla»), as its own block. That block is data for
 * the assistant: the chat shows a row instead of its marks.
 */
export function hasRunBlock(text: string): boolean {
  return RUN_BLOCK.test(text) || text.includes(RUN_OPEN);
}

/** The state a trial's result message carries (`failed`, `denied`…), or null for any other text. */
export function trialResultOf(text: string): { status: string } | null {
  const m = TRIAL_BLOCK.exec(text);
  if (!m) return null;
  const status = /^estado: ([a-z-]+)\s*$/m.exec(m[1]!)?.[1];
  return { status: status ?? '' };
}
