/**
 * «Pegar código o enlace» on the lock screen (spec 4): the one-time code of `battuta open --print`,
 * pasted as its whole link or alone. Only the code after `#c=` is taken; the rest of the link (the
 * file to open, the screen to land on) is left out and nothing is opened. What a paste often brings
 * along is forgiven: spaces, quotes or `<…>` around it, a full stop after it, words before the link,
 * a link without `http://`. A link of another Battuta (another address, port or protocol) and
 * anything that is not a code are refused here, before anything is sent. The code is what
 * `OpenCodes.issue` makes: 24 characters of base64url; 16 to 200 are taken, as the server's own
 * check allows up to 200.
 */
export type Pasted = { code: string } | { error: 'not-code' | 'other-battuta' };

const CODE = /^[A-Za-z0-9_-]{16,200}$/;
/** What a paste wraps a link or a code in, at either end. */
const EDGES = /^[\s"'“”‘’«»<(\[]+|[\s"'“”‘’«»>)\].,;:!?]+$/g;

export function codeFromPaste(input: string, origin: string): Pasted {
  const s = input.replace(EDGES, '');
  if (CODE.test(s)) return { code: s };
  // The link: the last word with `#c=` in it (words before it are left out).
  const word = s.split(/\s+/).filter((w) => w.includes('#c=')).at(-1)?.replace(EDGES, '');
  if (!word) return { error: 'not-code' };
  // `#c=<code>` alone: no address to tell another Battuta by.
  if (word.startsWith('#c=')) return codeOf(word);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word) && !/^https?:\/\//i.test(word)) return { error: 'not-code' };
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(word) ? word : `http://${word}`); } catch { return { error: 'not-code' }; }
  const got = codeOf(url.hash);
  if ('error' in got) return got;
  return url.origin === origin ? got : { error: 'other-battuta' };
}

function codeOf(hash: string): Pasted {
  const code = /^#c=([^&]*)(?:&|$)/.exec(hash)?.[1] ?? '';
  return CODE.test(code) ? { code } : { error: 'not-code' };
}

/** How the page loads again once signed in (a stand-in in tests: jsdom cannot reload). */
let reload = () => location.reload();
export function setReload(fn: () => void): void { reload = fn; }
export function reloadPage(): void { reload(); }
