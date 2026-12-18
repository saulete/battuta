import { t, route } from './store.ts';
import { api } from './api.ts';
import { projects, sessionById } from './sessions.ts';
import { relativeTo } from './format.ts';
import { openChatPath } from './open-path.ts';
import { showToast } from './toast.ts';
import { openDeliverable } from './open-deliverable.ts';
import { hrefRef, linkable, type PathRef } from '../../src/shared/path-refs.ts';
import type { LinkedAnswer } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/**
 * The files an answer names (spec 6, «Enlaces del chat»). One a card of the same turn showed opens what
 * the card opens, its copy. Otherwise a document or a picture opens the original
 * while it is there, wherever it was when the answer named it, and the copy Battuta kept at the end of
 * that turn once it is gone, saying so; with neither, the chat says it, with why when it is known.
 * Code and anything else opens in Ficheros at once, as before. Without an answer from the server
 * (Entregables off, the network), or when the server cannot tell (outside the session's folder and its
 * project, a place never shown), the link opens as before: in the project that holds it, by Ficheros'
 * own rules, or the chat says where it is.
 */
const WHY: Record<NonNullable<LinkedAnswer['why']>, Key> = { 'too-big': 'session.linkedWhyTooBig', secret: 'session.linkedWhySecret', limit: 'session.linkedWhyLimit', budget: 'session.linkedWhyBudget' };
const gone = (a: LinkedAnswer) => `${t.value('session.linkedGone')}${a.why ? ` ${t.value(WHY[a.why])}` : ''}`;
/** Only a session of Battuta keeps copies; a session outside it opens as before. */
const asks = (path: string) => route.value !== 'outside' && linkable(path);

/** The path of a click opened as the chat always did: from the session's folder, in Ficheros. */
function openAsBefore(ref: PathRef, cwd: string, sessionId: string): void {
  const abs = ref.path.startsWith('/') ? ref.path : `${cwd.replace(/[\\/]+$/, '')}/${ref.path}`;
  openChatPath(abs, cwd, sessionId, undefined, ref);
}

/** A click on a path of an answer (`linkPaths`). `msg`: the answer's message (its item's id before `#`). */
export async function openNamed(ref: PathRef, msg: string, cwd: string, sessionId: string, asBefore: (ref: PathRef) => void = (r) => openAsBefore(r, cwd, sessionId)): Promise<void> {
  if (!asks(ref.path)) { asBefore(ref); return; }
  let a: LinkedAnswer;
  try { a = await api.linkedFile({ sessionId, msg, ref: ref.path }); } catch { asBefore(ref); return; }
  const view = (c: NonNullable<LinkedAnswer['copy']>) => openDeliverable({ ...c, sessionId, name: c.downloadName, rel: c.downloadName, kept: true }, { chat: sessionId });
  // Shown with a card in the same turn: what the card opens, its copy (the viewer offers the original).
  if (a.card && a.copy) { view(a.copy); return; }
  if (a.exists && a.at) { openChatPath(a.at, cwd, sessionId, undefined, ref); return; }
  // Not this answer's to tell: as the chat always opened it, never «it no longer exists».
  if (a.reason === 'outside' || a.reason === 'forbidden') { asBefore(ref); return; }
  if (a.copy) {
    view(a.copy);
    showToast(t.value('session.linkedCopy'));
    return;
  }
  if (a.inTrash) { showToast(t.value('session.shownCopyInTrash')); return; }
  if (a.reason === 'ambiguous') { showToast(t.value('session.linkedSeveral', { path: ref.path, places: (a.places ?? []).join(' · ') })); return; }
  showToast(a.reason === 'not-found' ? t.value('session.linkedNotFound', { path: ref.path }) : gone(a));
}

/**
 * The panel a picture of an answer is read from, by itself, without a click: the session's folder, else
 * its own project, never another project of the person's.
 */
function panelOf(abs: string, cwd: string, sessionId: string): { kind: string; id: string; path: string } | null {
  const rel = relativeTo(cwd, abs);
  if (rel !== abs) return { kind: route.value === 'outside' ? 'outside' : 'session', id: sessionId, path: rel };
  const own = sessionById(sessionId)?.projectPath;
  const p = own ? projects.value.find((x) => x.exists && x.path === own) : undefined;
  const inProject = p ? relativeTo(p.path, abs) : abs;
  return p && inProject !== abs ? { kind: 'project', id: p.id, path: inProject } : null;
}

/**
 * The pictures of a finished answer (their address held in `data-battuta-src` by the sanitiser): each
 * read with the session when it comes into view, from the original while it is there, else from its
 * copy; a picture that cannot be read becomes its name, with why when it is known. One question and one
 * read per picture of the answer, however many times it appears. What to undo when the answer goes.
 */
export function drawPictures(root: HTMLElement, msg: string, cwd: string, sessionId: string): () => void {
  const urls: string[] = [];
  let live = true;
  const answers = new Map<string, Promise<LinkedAnswer | null>>();
  const reads = new Map<string, Promise<string>>();
  const answerOf = (ref: string) => {
    let p = answers.get(ref);
    if (!p) { p = api.linkedFile({ sessionId, msg, ref }).catch(() => null); answers.set(ref, p); }
    return p;
  };
  const read = (kind: string, id: string, path: string) => {
    const k = `${kind}\n${id}\n${path}`;
    let p = reads.get(k);
    if (!p) {
      p = api.panel.view(kind, id, path).then((blob) => {
        if (!blob.type.startsWith('image/')) throw new Error('not a picture');
        const url = URL.createObjectURL(blob);
        urls.push(url);
        return url;
      });
      reads.set(k, p);
    }
    return p;
  };
  const missing = (img: HTMLImageElement, a?: LinkedAnswer | null) => {
    if (!live || !img.isConnected) return;
    const span = document.createElement('span');
    span.className = 'doc-img-missing';
    span.textContent = [img.alt || img.dataset.battutaSrc || '', a?.inTrash ? t.value('session.shownCopyInTrash') : a && !a.exists && !a.copy && !a.reason ? gone(a) : ''].filter(Boolean).join(' · ');
    if (a?.reason === 'not-found') span.title = t.value('session.linkedNotFound', { path: img.dataset.battutaSrc ?? '' });
    img.replaceWith(span);
  };
  const show = async (img: HTMLImageElement, kind: string, id: string, path: string) => {
    const url = await read(kind, id, path);
    if (live) img.src = url;
  };
  const asNow = (path: string) => (path.startsWith('/') ? path : `${cwd.replace(/[\\/]+$/, '')}/${path}`);
  const draw = async (img: HTMLImageElement, ref: PathRef) => {
    if (!asks(ref.path)) {
      const p = panelOf(asNow(ref.path), cwd, sessionId);
      try { if (p) await show(img, p.kind, p.id, p.path); else missing(img); } catch { missing(img); }
      return;
    }
    const a = await answerOf(ref.path);
    // Shown with a card in the same turn: the picture the card shows, its copy.
    if (a?.card && a.copy) { try { await show(img, 'deliverable', a.copy.open.id, a.copy.open.path); } catch { missing(img, a); } return; }
    const at = a ? (a.exists || a.reason === 'outside' || a.reason === 'forbidden' ? a.at : null) : asNow(ref.path);
    const p = at ? panelOf(at, cwd, sessionId) : null;
    try {
      if (p) await show(img, p.kind, p.id, p.path);
      else if (a?.copy) await show(img, 'deliverable', a.copy.open.id, a.copy.open.path);
      else missing(img, a);
    } catch {
      // The original did not read after all: its copy, if there is one.
      try { if (p && a?.copy) await show(img, 'deliverable', a.copy.open.id, a.copy.open.path); else missing(img, a); } catch { missing(img, a); }
    }
  };
  const pending = new Map<Element, () => void>();
  // Read when it comes into view; at once where the page cannot tell (no IntersectionObserver).
  const seen = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      seen?.unobserve(e.target);
      const run = pending.get(e.target);
      pending.delete(e.target);
      run?.();
    }
  }, { rootMargin: '400px' });
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>('img[data-battuta-src]'))) {
    const ref = hrefRef(img.dataset.battutaSrc ?? '');
    if (!ref) continue;
    const run = () => { void draw(img, ref); };
    if (seen) { pending.set(img, run); seen.observe(img); } else run();
  }
  return () => { live = false; seen?.disconnect(); for (const u of urls) URL.revokeObjectURL(u); };
}
