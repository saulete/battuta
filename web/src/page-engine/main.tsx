// The installed apps' templates first: a page of theirs is checked and drawn by them.
import './installed.ts';
import type { PageFile, PageWarning } from '../../../src/shared/pages/types.ts';
import { PAGE_DATA_ID, type PageLook } from '../../../src/shared/pages/single-file.ts';
import { checkedPage, drawNotPage, drawPage } from './guarded.tsx';
import './page.css';

/**
 * The page engine, inside its closed box (`/page-frame`, spec 6 «Páginas»). Its page comes one of two
 * ways: written into the document (a downloaded file, opened from the disk), or from Battuta's page,
 * which frames the box and hands it the page by message once the box says it is ready. Only the
 * window that framed it is listened to; the box asks nothing of anyone and has no network.
 */

const root = document.getElementById('page-root')!;
let current: { page: PageFile; warnings: PageWarning[]; look: PageLook } | null = null;
/** The sources Battuta could not bring up to date, said by Battuta's page once it has tried. */
let problems: Record<string, { error: string }> = {};

function apply(look: PageLook): void {
  const html = document.documentElement;
  html.lang = look.lang;
  html.dataset.skin = look.skin;
  if (look.theme === 'system') delete html.dataset.theme;
  else html.dataset.theme = look.theme;
}

function draw(): void {
  if (!current) return;
  apply(current.look);
  document.title = current.page.recipe.title;
  drawPage(root, { page: current.page, warnings: current.warnings, lang: current.look.lang, problems });
}

function show(file: unknown, look: PageLook): void {
  const checked = checkedPage(file);
  if (!checked) {
    current = null;
    apply(look);
    drawNotPage(root, look.lang);
    return;
  }
  current = { ...checked, look };
  draw();
}

/** Only ids and codes: the box draws its own words for them. */
function sanitized(v: object): Record<string, { error: string }> {
  const out: Record<string, { error: string }> = {};
  for (const [id, p] of Object.entries(v).slice(0, 20)) {
    const error = (p as { error?: unknown })?.error;
    if (typeof error === 'string' && /^[a-z-]{1,40}$/.test(error)) out[id] = { error };
  }
  return out;
}

const kept = document.getElementById(PAGE_DATA_ID);
if (kept) {
  const { page, look } = JSON.parse(kept.textContent ?? '{}') as { page: unknown; look: PageLook };
  show(page, look);
} else if (window.parent !== window) {
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window.parent) return;
    const m = e.data as { battutaPage?: string; page?: unknown; look?: PageLook; problems?: unknown };
    if (m?.problems && typeof m.problems === 'object') problems = sanitized(m.problems);
    if (m?.battutaPage === 'show' && m.look) show(m.page, m.look);
    else if (m?.battutaPage === 'problems') draw();
    else if (m?.battutaPage === 'look' && m.look && current) { current = { ...current, look: m.look }; draw(); }
  });
  // The box has an origin of its own (no `allow-same-origin`): its parent's cannot be named.
  window.parent.postMessage({ battutaPage: 'ready' }, '*');
}
