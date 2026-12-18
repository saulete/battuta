/**
 * The demo's «Juntar» example (spec 6): a file of refactor-webhooks with a draft open
 * in Ficheros, and the session changing it on disk meanwhile. Merged with git's rule, their two
 * changes go in by themselves and the comment you both changed is a clash.
 *
 *   node scripts/demo.ts shot <folder> merge <out.png> [--mobile]
 *       puts the file back as it was, opens it in refactor-webhooks › Ficheros, pastes the draft,
 *       has the session change the file, waits for the notice and presses «Juntar»; the file is
 *       put back as committed after the shot. Take these last: each adds a turn to the session.
 */

/** Where the file is, in the session's worktree. */
export const RETRY_PATH = 'src/webhooks/retry.ts';

const base = `// Retries for webhooks: wait longer each time.
import { Queue } from './queue';

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 1000;

/** How long to wait before attempt n (1, 2, 3…): it doubles each time. */
export function delayFor(attempt: number): number {
  return BASE_DELAY_MS * 2 ** (attempt - 1);
}

export function shouldRetry(attempt: number, status: number): boolean {
  // 4xx errors are never retried.
  if (status >= 400 && status < 500) return false;
  return attempt < MAX_ATTEMPTS;
}
`;

export const RETRY = {
  /** The version on disk when Ficheros opens it. */
  base,
  /** Your draft: more attempts, and the comment on 4xx in your words. */
  mine: base.replace('MAX_ATTEMPTS = 5;', 'MAX_ATTEMPTS = 8;').replace('// 4xx errors are never retried.', '// Client errors are not retried, except 429 (too many requests).'),
  /** The session's version: the first comment, the same comment on 4xx, and a function at the end. */
  theirs: base.replace('// Retries for webhooks: wait', '// Retries for webhooks that fail: wait').replace('// 4xx errors are never retried.', "// 4xx errors are the caller's: never retried.")
    + '\n/** A little noise, so failed webhooks do not all come back at once. */\nexport const jitter = (ms: number) => ms + Math.round(Math.random() * ms * 0.1);\n',
  /** What the screenshot asks refactor-webhooks, so its turn writes `theirs` (the demo's fake script). */
  message: 'Explica mejor los comentarios de retry.ts y añade un poco de ruido a las esperas.',
};

/** That message in each language of the demo (`demo.ts build --lang`). */
export const RETRY_MESSAGE = { es: RETRY.message, en: 'Make the comments in retry.ts clearer and add a little noise to the waits.' } as const;

/**
 * The screenshot's steps (`scripts/screenshot.ts --eval`, in order), once the file is open:
 * 1. your draft pasted into the editor, as a person would (a paste, not CodeMirror's insides);
 * 2. the message to the session, with the page's own session, from the route's address; then the
 *    notice (the watch looks every 3 s), «Juntar», and the merge view in sight.
 */
export function mergeShotSteps(message: string): string[] {
  const wait = 'const wait = (ms) => new Promise((r) => setTimeout(r, ms));';
  const draft = `(async () => {
  ${wait}
  let c = null;
  for (let i = 0; i < 100 && !(c = document.querySelector('.editor-box .cm-content')); i++) await wait(100);
  if (!c) throw new Error('no editor');
  c.focus();
  // Select all from the keyboard, as a person would (⌘A on a Mac, Ctrl+A elsewhere).
  const mac = /Mac/.test(navigator.platform);
  c.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', keyCode: 65, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
  await wait(300);
  const data = new DataTransfer();
  data.setData('text/plain', ${JSON.stringify(RETRY.mine)});
  c.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  await wait(300);
})()`;
  const change = `(async () => {
  ${wait}
  // The watch takes its first look 3 s after the file opens: the change comes after it, with room.
  await wait(3500);
  const id = /session\\/([A-Za-z0-9_-]+)/.exec(location.hash)?.[1];
  await fetch('/api/sessions/' + id + '/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-battuta-session': localStorage.getItem('battuta.session') ?? '' }, body: JSON.stringify({ text: ${JSON.stringify(message)}, mode: 'now' }) });
  let merge = null;
  for (let i = 0; i < 200 && !(merge = document.querySelector('.files-conflict button:nth-of-type(2)')); i++) await wait(100);
  merge?.click();
  for (let i = 0; i < 50 && !document.querySelector('.files-merge-head'); i++) await wait(100);
  await wait(1000);
  document.querySelector('.files-merge-head')?.scrollIntoView({ block: 'nearest' });
})()`;
  return ['--eval', draft, '--eval', change];
}
