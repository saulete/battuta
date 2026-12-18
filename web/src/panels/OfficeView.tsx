import { Fragment, render, type ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { BannerBar, Button, EmptyNotice, PageTabs, Select } from '../design/primitives.tsx';
import { api, ApiError, type FileOpened } from '../api.ts';
import { pictureType } from '../lib/formats/mail.ts';
import { PageFrame, sizeLabel, type Loader } from './FileViews.tsx';
import { SHAPE, officeFormat, openPackage, readDocx, readEpub, readOdp, readOds, readOdt, readPptx, readRtf, readXlsx, type OfficeFormat, type Package } from '../../../src/shared/office/index.ts';
import { blocksText, type Block, type Table, type Book, type Deck, type Doc, type Inline, type SheetPage, type Workbook } from '../../../src/shared/office/model.ts';
import { joinPath } from '../../../src/shared/office/package.ts';
import { MAX_CHAPTER } from '../../../src/shared/office/epub.ts';
import { chapterPage } from '../lib/formats/epub-page.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/**
 * Word, Excel, PowerPoint, LibreOffice, epub and RTF in Ficheros (spec 6), with
 * Battuta's own readers (`src/shared/office`): content, not layout. Loaded only when one opens.
 *
 * The bytes come from `fs/raw`, as «Descargar»; everything is read here, in memory, with caps.
 * Every text is painted by Preact (escaped); pictures only from a blob: of a checked raster type;
 * a book's chapters only in the sandboxed page frame, with their pictures as data: URLs.
 */
const MAX_FILE = 50 * 1024 * 1024;
const MAX_IMAGE = 16 * 1024 * 1024;
const BLOCK_STEP = 1000;
const ROW_STEP = 500;
const SLIDE_STEP = 30;

type Loaded =
  | { shape: 'doc'; doc: Doc; pkg: Package | null }
  | { shape: 'sheet'; wb: Workbook }
  | { shape: 'deck'; deck: Deck; pkg: Package }
  | { shape: 'book'; book: Book; pkg: Package };

/** Why a document could not be read, in words (the readers' and the package's error codes). */
const FAILED: Record<string, Key> = {
  'too-big': 'files.officeErrTooBig', 'too-many': 'files.officeErrTooBig', 'too-deep': 'files.officeErrTooBig',
  corrupt: 'files.officeErrCorrupt', malformed: 'files.officeErrCorrupt', empty: 'files.officeErrCorrupt', unsupported: 'files.officeErrCorrupt',
  encrypted: 'files.officeErrEncrypted', 'not-office': 'files.officeErrNotOffice', 'not-rtf': 'files.officeErrNotOffice',
};

async function load(format: OfficeFormat, bytes: Uint8Array): Promise<Loaded> {
  if (format === 'rtf') return { shape: 'doc', doc: readRtf(new TextDecoder('latin1').decode(bytes)), pkg: null };
  const pkg = openPackage(bytes);
  switch (SHAPE[format]) {
    case 'doc': return { shape: 'doc', doc: format === 'docx' ? await readDocx(pkg) : await readOdt(pkg), pkg };
    case 'sheet': return { shape: 'sheet', wb: format === 'xlsx' ? await readXlsx(pkg) : await readOds(pkg) };
    case 'deck': return { shape: 'deck', deck: format === 'pptx' ? await readPptx(pkg) : await readOdp(pkg), pkg };
    default: return { shape: 'book', book: await readEpub(pkg), pkg };
  }
}

/** Puts a whole document in the print view; what it returns takes it away. */
export type PrintFill = (root: HTMLElement) => () => void;

/**
 * `bytes`: where the document comes from when it is not the file on disk (a version kept by Historial).
 * `onPrintable`: told how to print it once a text document is read (null when there is none).
 */
export function OfficeView({ kind, id, file, bytes, onPrintable }: { kind: string; id: string; file: FileOpened; bytes?: Loader; onPrintable?: (fill: PrintFill | null) => void }) {
  const tr = t.value;
  const format = officeFormat(file.path);
  const [got, setGot] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    setGot(null); setFailed(null);
    if (!format || file.size > MAX_FILE) return;
    const ac = new AbortController();
    void (bytes ? bytes(ac.signal) : api.panel.download(kind, id, file.path, ac.signal))
      .then((b) => b.arrayBuffer())
      .then((buf) => load(format, new Uint8Array(buf)))
      .then((l) => { if (!ac.signal.aborted) setGot(l); }, (e) => { if (!ac.signal.aborted) setFailed(e instanceof ApiError ? e.message : e instanceof Error ? e.message : ''); });
    return () => ac.abort();
  }, [file.path, file.etag]);
  // A text document can go to paper whole («Imprimir», spec 6): drawn again, every block, in the print view.
  useEffect(() => {
    if (!onPrintable || got?.shape !== 'doc') return;
    const { doc, pkg } = got;
    onPrintable((root) => { render(<DocView doc={doc} pkg={pkg} all />, root); return () => render(null, root); });
    return () => onPrintable(null);
  }, [got]);
  if (!format) return null;
  if (file.size > MAX_FILE) return <EmptyNotice>{tr('files.tooBig', { size: sizeLabel(file.size) })}</EmptyNotice>;
  if (failed !== null) return <BannerBar tone="red" role="alert">{FAILED[failed] ? tr(FAILED[failed]!) : tr('files.viewFailed', { detail: failed })}</BannerBar>;
  if (!got) return <p class="meta files-empty">{tr('files.loading')}</p>;
  if (got.shape === 'doc') return <DocView doc={got.doc} pkg={got.pkg} />;
  if (got.shape === 'sheet') return <SheetView wb={got.wb} version={file.etag} />;
  if (got.shape === 'deck') return <DeckView deck={got.deck} pkg={got.pkg} />;
  return <BookView book={got.book} pkg={got.pkg} />;
}

/** A picture of the document: its bytes, checked to be PNG, JPEG, GIF or WebP, from a blob:. */
/**
 * The document's pictures, each part inflated once and shown from one blob: however many times
 * the document uses it (a thousand references to one big picture cost one). Freed with the view.
 */
interface Pictures { url(path: string): Promise<string | null>; dispose(): void }
function pictures(pkg: Package | null): Pictures {
  const made = new Map<string, Promise<string | null>>();
  const urls: string[] = [];
  let gone = false;
  return {
    url(path) {
      let p = made.get(path);
      if (!p) {
        p = pkg ? pkg.bytes(path, { max: MAX_IMAGE }).then((b) => {
          const type = b ? pictureType(b.data) : null;
          if (!b || !type || gone) return null;
          const u = URL.createObjectURL(new Blob([b.data as Uint8Array<ArrayBuffer>], { type }));
          urls.push(u);
          return u;
        }, () => null) : Promise.resolve(null);
        made.set(path, p);
      }
      return p;
    },
    dispose() { gone = true; for (const u of urls) URL.revokeObjectURL(u); urls.length = 0; made.clear(); },
  };
}

/** The pictures of a package while the view is on screen. */
function usePictures(pkg: Package | null): Pictures {
  const pics = useMemo(() => pictures(pkg), [pkg]);
  useEffect(() => () => pics.dispose(), [pics]);
  return pics;
}

function Picture({ pics, path, alt }: { pics: Pictures; path: string; alt: string }) {
  const tr = t.value;
  const [url, setUrl] = useState<string | null>(null);
  const [none, setNone] = useState(false);
  useEffect(() => {
    let live = true;
    setUrl(null); setNone(false);
    void pics.url(path).then((u) => { if (!live) return; if (u) setUrl(u); else setNone(true); });
    return () => { live = false; };
  }, [pics, path]);
  if (none) return <span class="o-gap">{tr('files.officeImageNot', { name: alt || path.split('/').pop() || '' })}</span>;
  return url ? <img class="o-img" src={url} alt={alt} /> : <span class="o-img-wait" />;
}

const GAP: Record<'chart' | 'diagram' | 'object', Key> = { chart: 'files.officeChart', diagram: 'files.officeDiagram', object: 'files.officeObject' };

function Inlines({ inl, pics }: { inl: Inline[]; pics: Pictures }) {
  const tr = t.value;
  return (
    <>
      {inl.map((x, i) => {
        if ('br' in x) return <br key={i} />;
        if ('img' in x) return <Picture key={i} pics={pics} path={x.img} alt={x.alt} />;
        if ('gap' in x) return <span key={i} class="o-gap">{tr(GAP[x.gap])}</span>;
        let node: ComponentChildren = x.text;
        if (x.sup) node = <sup>{node}</sup>;
        if (x.sub) node = <sub>{node}</sub>;
        if (x.s) node = <s>{node}</s>;
        if (x.u) node = <u>{node}</u>;
        if (x.i) node = <em>{node}</em>;
        if (x.b) node = <strong>{node}</strong>;
        // Only web and mail links come out of the readers; they open in another tab, without us.
        if (x.href) node = <a href={x.href} target="_blank" rel="noopener noreferrer">{node}</a>;
        return <Fragment key={i}>{node}</Fragment>;
      })}
    </>
  );
}

/** A table of the document, painted in pages of rows (a table is one block, and can be huge). */
function TableBlock({ rows, pics }: { rows: Table['rows']; pics: Pictures }) {
  const tr = t.value;
  const [limit, setLimit] = useState(ROW_STEP);
  return (
    <div class="o-table-wrap">
      <table class="o-table">
        <tbody>{rows.slice(0, limit).map((r, ri) => <tr key={ri}>{r.map((c, ci) => <td key={ci} colSpan={c.span}><Blocks blocks={c.blocks} pics={pics} /></td>)}</tr>)}</tbody>
      </table>
      {rows.length > limit && <Button variant="link" class="more-rows" onClick={() => setLimit(limit * 4)}>{tr('files.moreRows')}</Button>}
    </div>
  );
}

function Blocks({ blocks, pics }: { blocks: Block[]; pics: Pictures }) {
  return (
    <>
      {blocks.map((b, i) => {
        if (b.kind === 'table') return <TableBlock key={i} rows={b.rows} pics={pics} />;
        const empty = !b.inl.length;
        const body = <Inlines inl={b.inl} pics={pics} />;
        if (b.heading) {
          const H = `h${Math.min(6, Math.max(1, b.heading))}` as 'h1';
          return <H key={i}>{body}</H>;
        }
        if (b.marker !== undefined || b.depth) {
          return <p key={i} class="o-li" style={{ paddingLeft: `${1.6 * ((b.depth ?? 0) + 1)}em` }}>{b.marker && <span class="o-mark">{b.marker}</span>}{body}</p>;
        }
        return <p key={i} class={empty ? 'o-empty' : undefined}>{body}</p>;
      })}
    </>
  );
}

/** A text document; `all`: for paper, every block (the reader's own caps already apply). */
export function DocView({ doc, pkg, all = false }: { doc: Doc; pkg: Package | null; all?: boolean }) {
  const tr = t.value;
  const pics = usePictures(pkg);
  const [shown, setLimit] = useState(BLOCK_STEP);
  const limit = all ? Infinity : shown;
  const empty = useMemo(() => !doc.blocks.length || (!blocksText(doc.blocks).trim() && !doc.blocks.some((b) => b.kind === 'p' && b.inl.some((x) => 'img' in x))), [doc]);
  if (empty) return <EmptyNotice>{tr('files.noText')}</EmptyNotice>;
  return (
    <article class="doc office-doc">
      {doc.cut && <p class="file-notice">{tr('files.officeCut')}</p>}
      <Blocks blocks={doc.blocks.slice(0, limit)} pics={pics} />
      {doc.blocks.length > limit && <Button variant="link" class="more-rows" onClick={() => setLimit(limit * 4)}>{tr('files.moreBlocks')}</Button>}
    </article>
  );
}

const colName = (i: number) => { let s = ''; let n = i + 1; while (n > 0) { n--; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); } return s; };

/** One sheet at a time, as a table with Excel's column letters and row numbers; «Ver más filas». */
function SheetView({ wb, version }: { wb: Workbook; version: string }) {
  const tr = t.value;
  const first = Math.max(0, wb.sheets.findIndex((s) => !s.hidden));
  const [sheet, setSheet] = useState(first);
  const [limit, setLimit] = useState(ROW_STEP);
  const [page, setPage] = useState<SheetPage | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => { setSheet(first); setLimit(ROW_STEP); }, [version]);
  useEffect(() => {
    let live = true;
    setFailed(null);
    void wb.read(sheet, limit).then((p) => { if (live) setPage(p); }, (e) => { if (live) setFailed(e instanceof Error ? e.message : ''); });
    return () => { live = false; };
  }, [wb, sheet, limit]);
  const cols = page ? Array.from({ length: page.cols }, (_, i) => i) : [];
  return (
    <div class="table-view office-sheet">
      {wb.sheets.length > 1 && (
        <PageTabs
          label={tr('files.officeSheets')}
          value={String(sheet)}
          onChange={(next) => { setSheet(Number(next)); setLimit(ROW_STEP); setPage(null); }}
          idPrefix="office-sheet-tab"
          panelPrefix="office-sheet-panel"
          options={wb.sheets.map((s, i) => ({
            value: String(i),
            label: `${s.name || tr('files.officeSheetN', { n: String(i + 1) })}${s.hidden ? ` · ${tr('files.officeHidden')}` : ''}`,
          }))}
        />
      )}
      <div {...(wb.sheets.length > 1 ? { role: 'tabpanel' as const, id: `office-sheet-panel-${sheet}`, 'aria-labelledby': `office-sheet-tab-${sheet}` } : {})}>
      {failed !== null ? <BannerBar tone="red" role="alert">{FAILED[failed] ? tr(FAILED[failed]!) : tr('files.viewFailed', { detail: failed })}</BannerBar>
        : !page ? <p class="meta files-empty">{tr('files.loading')}</p>
        : !page.rows.length ? <EmptyNotice>{tr('files.officeEmptySheet')}</EmptyNotice>
        : (
          <>
            <p class="meta tiny view-note">
              {page.total && page.total > page.rows.length ? tr('files.officeRowsOf', { rows: String(page.rows.length), total: String(page.total) }) : tr('files.officeRows', { rows: page.more ? `${page.rows.length}+` : String(page.rows.length) })}
              {page.wide && ` · ${tr('files.moreCols', { n: '100' })}`}
              {` · ${tr('files.officeStored')}`}
            </p>
            {page.cut && <p class="file-notice">{tr('files.officeSheetCut')}</p>}
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th class="rn" aria-hidden="true" />{cols.map((i) => <th key={i} class="o-col">{colName(i)}</th>)}</tr></thead>
                <tbody>
                  {page.rows.map((r) => (
                    <tr key={r.n}>
                      <td class="rn mono">{r.n}</td>
                      {cols.map((i) => { const c = r.cells[i]; return <td key={i} class={c?.num ? 'num' : undefined}>{c ? (c.bool ? tr(c.v === 'TRUE' ? 'files.officeTrue' : 'files.officeFalse') : c.v) : ''}</td>; })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {page.more && !page.cut && <Button variant="link" class="more-rows" onClick={() => setLimit(limit * 4)}>{tr('files.moreRows')}</Button>}
          </>
        )}
      </div>
    </div>
  );
}

function DeckView({ deck, pkg }: { deck: Deck; pkg: Package }) {
  const tr = t.value;
  const pics = usePictures(pkg);
  const [limit, setLimit] = useState(SLIDE_STEP);
  if (!deck.slides.length) return <EmptyNotice>{tr('files.noText')}</EmptyNotice>;
  return (
    <div class="doc office-doc office-deck">
      {deck.slides.slice(0, limit).map((s, i) => (
        <section key={i} class="o-slide" aria-label={tr('files.officeSlide', { n: String(i + 1), total: String(deck.total) })}>
          <p class="meta tiny o-slide-n">{tr('files.officeSlide', { n: String(i + 1), total: String(deck.total) })}{s.hidden && ` · ${tr('files.officeHidden')}`}</p>
          {s.title && <h2>{s.title}</h2>}
          <Blocks blocks={s.blocks} pics={pics} />
          {!s.title && !s.blocks.length && <p class="meta">{tr('files.noText')}</p>}
        </section>
      ))}
      {deck.slides.length > limit && <Button variant="link" class="more-rows" onClick={() => setLimit(limit * 4)}>{tr('files.moreSlides')}</Button>}
      {deck.total > deck.slides.length && <p class="meta">{tr('files.officeMoreSlides', { n: String(deck.slides.length), total: String(deck.total) })}</p>}
    </div>
  );
}

const MAX_CHAPTER_MEDIA = 24 * 1024 * 1024;
const MAX_CSS = 1024 * 1024;

const toBase64 = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };

/** A chapter for the sandboxed frame (`lib/formats/epub-page.ts`), with its parts from the package. */
async function bookPage(pkg: Package, path: string, title: string): Promise<string> {
  const got = await pkg.text(path, { max: MAX_CHAPTER });
  if (!got) throw new Error('not-found');
  const inside = (ref: string) => !/^[a-z][a-z0-9+.-]*:/i.test(ref);
  let spent = 0;
  return chapterPage(got.text, title, {
    async css(href) { return inside(href) ? (await pkg.text(joinPath(path, href), { max: MAX_CSS }))?.text ?? null : null; },
    async picture(ref) {
      if (!inside(ref) || spent > MAX_CHAPTER_MEDIA) return null;
      const b = await pkg.bytes(joinPath(path, ref), { max: MAX_IMAGE });
      const type = b ? pictureType(b.data) : null;
      if (!b || !type) return null;
      spent += b.data.length;
      return `data:${type};base64,${toBase64(b.data)}`;
    },
  });
}

function BookView({ book, pkg }: { book: Book; pkg: Package }) {
  const tr = t.value;
  const [at, setAt] = useState(0);
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const chapter = book.chapters[at];
  const label = (i: number) => book.chapters[i]?.title || tr('files.officeChapterN', { n: String(i + 1) });
  useEffect(() => {
    let live = true;
    setHtml(null); setFailed(false);
    if (!chapter) return;
    void bookPage(pkg.fresh(), chapter.path, label(at)).then((h) => { if (live) setHtml(h); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [pkg, at]);
  const options = useMemo(() => book.chapters.map((_, i) => label(i)), [book, tr]);
  if (!book.chapters.length) return <EmptyNotice>{tr('files.noText')}</EmptyNotice>;
  return (
    <div class="office-book">
      <div class="o-book-bar">
        {book.title && <strong class="o-book-title">{book.title}</strong>}
        <Select class="o-chapters" aria-label={tr('files.officeChapters')} value={String(at)} onChange={(e) => setAt(Number((e.target as HTMLSelectElement).value))}>
          {options.map((o, i) => <option key={i} value={String(i)}>{o}</option>)}
        </Select>
        <Button disabled={at === 0} onClick={() => setAt(at - 1)}>{tr('files.officePrev')}</Button>
        <Button disabled={at >= book.chapters.length - 1} onClick={() => setAt(at + 1)}>{tr('files.officeNext')}</Button>
      </div>
      {failed ? <BannerBar tone="red" role="alert">{tr('files.officeErrCorrupt')}</BannerBar>
        : html === null ? <p class="meta files-empty">{tr('files.loading')}</p>
        : <PageFrame html={html} title={label(at)} note={tr('files.officeBookNote')} />}
    </div>
  );
}
