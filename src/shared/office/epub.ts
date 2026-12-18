import type { Book } from './model.ts';
import { PackageError, joinPath, type Package } from './package.ts';
import { find, findAll, kid, kidsOf, parseXml, scanXml, textOf, type El } from './xml.ts';

/**
 * EPUB books (spec 6): the reading order of the package and a title for each
 * chapter, from the table of contents when it names it. The page shows each chapter in the
 * sandboxed page frame; `chapterText` gives its text without any DOM (search index).
 */
export const MAX_CHAPTERS = 2000;
export const MAX_CHAPTER = 8 * 1024 * 1024;

const strip = (p: string) => p.replace(/#.*$/, '');

/** Titles from the EPUB 3 navigation document or the EPUB 2 NCX, by chapter path. */
async function tocTitles(pkg: Package, opfPath: string, manifest: El[], spineToc: string | undefined): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const nav = manifest.find((i) => (i.attrs.properties ?? '').split(/\s+/).includes('nav'));
  if (nav?.attrs.href) {
    const path = joinPath(opfPath, nav.attrs.href);
    const got = await pkg.text(path, { max: MAX_CHAPTER });
    if (got) {
      try {
        const doc = parseXml(got.text);
        const toc = findAll(doc, 'h:nav').find((n) => (n.attrs['epub:type'] ?? '').includes('toc')) ?? find(doc, 'h:nav');
        for (const a of toc ? findAll(toc, 'h:a') : []) {
          const href = a.attrs.href;
          const t = textOf(a).replace(/\s+/g, ' ').trim();
          if (href && t && !out.has(strip(joinPath(path, href)))) out.set(strip(joinPath(path, href)), t);
        }
      } catch { /* no titles */ }
    }
  }
  if (!out.size) {
    const ncx = manifest.find((i) => i.attrs.id === spineToc) ?? manifest.find((i) => i.attrs['media-type'] === 'application/x-dtbncx+xml');
    if (ncx?.attrs.href) {
      const path = joinPath(opfPath, ncx.attrs.href);
      const got = await pkg.text(path, { max: MAX_CHAPTER });
      if (got) {
        try {
          for (const pt of findAll(parseXml(got.text), 'ncx:navPoint')) {
            const src = kid(pt, 'ncx:content')?.attrs.src;
            const label = textOf(kid(pt, 'ncx:navLabel') ?? pt).replace(/\s+/g, ' ').trim();
            if (src && label && !out.has(strip(joinPath(path, src)))) out.set(strip(joinPath(path, src)), label);
          }
        } catch { /* no titles */ }
      }
    }
  }
  return out;
}

export async function readEpub(pkg: Package): Promise<Book> {
  const container = await pkg.text('META-INF/container.xml', { max: 1024 * 1024 });
  const rootfile = container ? find(parseXml(container.text), 'ocf:rootfile')?.attrs['full-path'] : undefined;
  const opfPath = rootfile ? joinPath('', rootfile) : pkg.names().find((n) => n.toLowerCase().endsWith('.opf'));
  const opfText = opfPath ? await pkg.text(opfPath, { max: 8 * 1024 * 1024 }) : null;
  if (!opfPath || !opfText) throw new PackageError('not-office');
  const opf = parseXml(opfText.text);
  const manifest = kidsOf(kid(opf, 'opf:manifest'), 'opf:item');
  const byId = new Map(manifest.map((i) => [i.attrs.id ?? '', i]));
  const spine = kid(opf, 'opf:spine');
  const titles = await tocTitles(pkg, opfPath, manifest, spine?.attrs.toc);
  const chapters: Book['chapters'] = [];
  for (const ref of kidsOf(spine, 'opf:itemref')) {
    const item = byId.get(ref.attrs.idref ?? '');
    if (!item?.attrs.href || !/html|xml/.test(item.attrs['media-type'] ?? '')) continue;
    const path = joinPath(opfPath, item.attrs.href);
    if (!pkg.has(path)) continue;
    chapters.push({ path, title: titles.get(path) ?? '' });
    if (chapters.length >= MAX_CHAPTERS) break;
  }
  const meta = kid(opf, 'opf:metadata');
  return { title: meta ? textOf(kid(meta, 'dc:title') ?? { name: '', attrs: {}, kids: [] }).trim() : '', chapters };
}

const BLOCK = /^h:(p|div|h[1-6]|li|tr|br|blockquote|section|article|pre|dt|dd|figcaption|table)$/;

/** A chapter's text: what its body says, a line per block, without scripts or styles. */
export function chapterText(xhtml: string): string {
  let out = '';
  let skip = 0;
  let inBody = false;
  scanXml(xhtml, {
    open(name) {
      if (name === 'h:body') inBody = true;
      else if (name === 'h:script' || name === 'h:style') skip++;
      else if (BLOCK.test(name)) out += '\n';
    },
    close(name) { if (name === 'h:script' || name === 'h:style') skip--; },
    text(t) { if (inBody && !skip) out += t; },
  });
  return out.replace(/[ \t\r\f]+/g, ' ').replace(/ *\n[\s]*/g, '\n').trim();
}
