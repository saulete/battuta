import { api } from './api.ts';
import { t } from './store.ts';
import { assetRefsOf, bundleKindOf } from '../../src/shared/doc-assets.ts';
import type { CopyBundle } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/**
 * The pieces of a document's copy in the viewer of Entregables (spec 6): each read from the copy's
 * own pieces by the path the document writes, never from the project; an HTML page's pictures and
 * style sheets put inside it (its frame loads nothing by itself); and what could not be kept, said
 * with why. A copy from before pieces were kept has none: what it names is said missing too.
 */
const WHY: Record<CopyBundle['missing'][number]['why'] | 'before', Key> = {
  outside: 'deliverables.pieceOutside', forbidden: 'deliverables.pieceForbidden', 'not-found': 'deliverables.pieceNotFound',
  type: 'deliverables.pieceType', secret: 'deliverables.pieceSecret', 'too-big': 'deliverables.pieceTooBig',
  'too-many': 'deliverables.pieceTooMany', total: 'deliverables.pieceTotal', space: 'deliverables.pieceSpace', 'not-followed': 'deliverables.pieceNotFollowed', 'too-long': 'deliverables.pieceTooLong',
  failed: 'deliverables.pieceFailed', before: 'deliverables.pieceBefore',
};

/**
 * What the viewer says of a copy's pieces: those it lacks, with why ('' when it lacks none), and that
 * a download is the document alone ('' when it carries no piece).
 */
export async function piecesNotes(id: string, path: string, text: string | null): Promise<{ lacking: string; download: string }> {
  const none = { lacking: '', download: '' };
  const kind = bundleKindOf(path);
  if (!kind || text === null) return none;
  const refs = assetRefsOf(text, kind);
  if (!refs.length) return none;
  let bundle: CopyBundle | null;
  try { bundle = (await api.deliverableBundle(id)).bundle; } catch { return none; }
  // An index that cannot be read: said as such, never as a copy from before pieces.
  if (bundle?.unreadable) return { lacking: t.value('deliverables.piecesUnreadable'), download: '' };
  const missing: { ref: string; type: 'image' | 'style' | null; why: keyof typeof WHY }[] = bundle ? bundle.missing : refs.map((r) => ({ ...r, why: 'before' as const }));
  const tr = t.value;
  const kept = bundle?.items.length ?? 0;
  const download = kept === 1 ? tr('deliverables.pieceNotInDownload') : kept ? tr('deliverables.piecesNotInDownload', { n: kept }) : '';
  if (!missing.length) return { lacking: '', download };
  const n = missing.length;
  const all = (type: 'image' | 'style') => missing.every((m) => m.type === type);
  const head = n === 1 ? tr(all('style') ? 'deliverables.pieceMissingStyle' : 'deliverables.pieceMissingImage')
    : tr(all('image') ? 'deliverables.imagesMissing' : all('style') ? 'deliverables.stylesMissing' : 'deliverables.piecesMissing', { n });
  // The limits the pieces were kept within, as configured (never fixed numbers in the words).
  const lim = bundle?.limits;
  const mb = (n: number) => String(Math.round(n / (1024 * 1024)));
  const vars = lim ? { n: lim.items, mb: mb(lim.item), total: mb(lim.total) } : { n: 30, mb: '10', total: '50' };
  return { lacking: `${head}: ${missing.map((m) => `${m.ref} (${tr(WHY[m.why], vars)})`).join('; ')}`, download };
}

/** A blob as a `data:` address, for a page's frame (which loads nothing else). */
async function dataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(bin)}`;
}

/**
 * An HTML copy with its pieces inside: each `<img src>` of its own as a `data:` picture, each local
 * `<link rel="stylesheet">` as a `<style>` with its text. A piece not kept stays as it was (the frame
 * shows nothing for it; the viewer says why). Its scripts are left alone: the frame never runs them.
 */
/** The most of pieces put inside one page (its frame holds them all in its own text). */
export const PAGE_PIECES_MAX = 20 * 1024 * 1024;

export async function pageWithPieces(id: string, html: string): Promise<string> {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let room = PAGE_PIECES_MAX;
  /** A piece only while the page has room for it: past it, it stays out (the viewer already says what lacks). */
  const take = async (r: string): Promise<Blob | null> => {
    const blob = await api.deliverableAsset(id, r);
    if (blob.size > room) return null;
    room -= blob.size;
    return blob;
  };
  const ref = (raw: string | null) => (raw === null ? null : assetRefsOf(`<img src="${raw.replace(/"/g, '&quot;')}">`, 'html')[0]?.ref ?? null);
  await Promise.all([
    ...[...doc.querySelectorAll('img[src]')].map(async (img) => {
      const r = ref(img.getAttribute('src'));
      if (!r) return;
      try { const b = await take(r); if (b) img.setAttribute('src', await dataUrl(b)); } catch { /* not kept: said by the viewer */ }
    }),
    ...[...doc.querySelectorAll('link[rel~="stylesheet" i][href]')].map(async (link) => {
      const r = ref(link.getAttribute('href'));
      if (!r) return;
      try {
        const b = await take(r);
        if (!b) return;
        const style = doc.createElement('style');
        style.textContent = await b.text();
        link.replaceWith(style);
      } catch { /* not kept: said by the viewer */ }
    }),
  ]);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}
