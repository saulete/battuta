/**
 * «Imprimir» in the document viewer (spec 6): the document alone, on paper or saved as PDF from
 * the browser's own dialog. The document is put in a container of its own at the end of the body
 * and the print style sheet (`html.printing`) hides everything else, so no menu or panel of
 * Battuta reaches the paper. Nothing leaves the browser.
 *
 * The page is put back when the dialog closes (`afterprint`), not when `print()` comes back:
 * Safari on iOS comes back at once, with its dialog still open. If `afterprint` never comes, the
 * next touch or key on the page puts it back; a second print starts by putting the first one away.
 * The container is never shown on screen (`@media screen`), so a late clean-up shows nothing.
 */
export const PRINT_ROOT_ID = 'print-root';
/** How long to wait for pictures and diagrams before the dialog opens anyway, and the calm that says they are done (ms). */
export const PRINT_WAIT = { max: 5000, quiet: 200 };
/** The most lines of a text file that go to paper. */
export const PRINT_LINES = 20_000;

export interface PrintJob {
  /** The tab's title while printing: the browser offers it as the PDF's name. */
  title: string;
  /** Puts the document in the container; what it returns runs when the page is put back. */
  fill: (root: HTMLElement) => void | (() => void) | Promise<void | (() => void)>;
  /** The tab's title afterwards, worked out again (it may have changed meanwhile). */
  restoreTitle: () => string;
  /** Where focus goes back to when the dialog closes. */
  focus?: HTMLElement | null;
}

let putBack: ((quiet?: boolean) => void) | null = null;
/** A print being got ready (pictures loading): a second press meanwhile does nothing. */
let preparing = false;

export async function printDocument(job: PrintJob): Promise<void> {
  if (preparing) return;
  preparing = true;
  putBack?.(true);
  const root = document.createElement('div');
  root.id = PRINT_ROOT_ID;
  document.body.append(root);
  let dispose: void | (() => void);
  try {
    dispose = await job.fill(root);
    await waitForPictures(root);
  } catch (e) {
    root.remove();
    throw e;
  } finally {
    preparing = false;
  }
  const html = document.documentElement;
  let returned = false;
  /** `quiet`: put back by a touch or key, so focus stays where the person just pressed. */
  const back = (quiet = false) => {
    if (putBack !== back) return;
    putBack = null;
    window.removeEventListener('afterprint', closed);
    window.removeEventListener('pointerdown', touched, true);
    window.removeEventListener('keydown', touched, true);
    if (typeof dispose === 'function') dispose();
    root.remove();
    html.classList.remove('printing');
    document.title = job.restoreTitle();
    if (!quiet) job.focus?.focus();
  };
  const closed = () => back();
  // Only once print() has come back: before that, a touch is the dialog's own.
  const touched = () => { if (returned) back(true); };
  putBack = back;
  window.addEventListener('afterprint', closed);
  window.addEventListener('pointerdown', touched, true);
  window.addEventListener('keydown', touched, true);
  html.classList.add('printing');
  document.title = job.title;
  try { window.print(); } finally { returned = true; }
}

/**
 * A picture still on its way: an <img> loading, one of a Markdown document still being read from
 * its folder (`data-battuta-src`, no `src` yet), or one of a Word document being inflated.
 */
const waiting = (root: HTMLElement): Element[] => [
  ...[...root.querySelectorAll('img')].filter((img) => !img.complete || (img.hasAttribute('data-battuta-src') && !img.getAttribute('src'))),
  ...root.querySelectorAll('.o-img-wait'),
];

/** Pictures loaded (or failed) and nothing changing in `root` any more, or `PRINT_WAIT.max` gone by. */
export function waitForPictures(root: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    let calm: ReturnType<typeof setTimeout> | undefined;
    const watched = new Set<HTMLImageElement>();
    const observer = new MutationObserver(() => check());
    const done = () => {
      clearTimeout(limit);
      clearTimeout(calm);
      observer.disconnect();
      for (const img of watched) { img.removeEventListener('load', check); img.removeEventListener('error', check); }
      resolve();
    };
    const limit = setTimeout(done, PRINT_WAIT.max);
    function check() {
      clearTimeout(calm);
      const pending = waiting(root);
      for (const img of pending) {
        if (!(img instanceof HTMLImageElement) || watched.has(img)) continue;
        watched.add(img);
        img.addEventListener('load', check);
        img.addEventListener('error', check);
      }
      if (!pending.length) calm = setTimeout(done, PRINT_WAIT.quiet);
    }
    observer.observe(root, { subtree: true, childList: true, attributes: true });
    check();
  });
}
