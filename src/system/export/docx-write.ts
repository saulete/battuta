import { zipFiles } from '../zip-write.ts';
import { imageInfo, type ImageInfo } from './image.ts';
import { isRemote, linkTarget, localImage, type Align, type WBlock, type WInline, type WPara, type WRun } from './markdown.ts';
import { contentTypes, esc, note, packageParts, part, rels, type Notes, type Part, type Rel } from './xml-write.ts';

/**
 * Word documents written by Battuta (spec 6), from the blocks of a Markdown document. Headings
 * use Word's own heading styles (`heading 1`…`heading 6`, with their outline level), so the
 * navigation pane, a table of contents and screen readers see real headings, not bold text.
 * Lists are Word lists, tables Word tables with a header row repeated on each page, pictures are
 * embedded. No macros (a plain `.docx`), and the only addresses outside the file are the links
 * the text had (http, https, mailto). A4 pages with 2.5 cm margins.
 */
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A4 in twentieths of a point, its margins, and the width left for the text. */
const PAGE = { w: 11906, h: 16838, margin: 1418 };
const TEXT_W = PAGE.w - 2 * PAGE.margin;
const TEXT_H = PAGE.h - 2 * PAGE.margin;
const EMU_PER_TWIP = 635;
const EMU_PER_PX = 9525;
const FONT = 'Calibri';
const MONO = 'Consolas';

const HEADING_SIZES = [36, 30, 26, 24, 22, 22];
const BULLETS = ['•', '◦', '▪'];

function headingStyle(n: number): string {
  return `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>`
    + `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${n === 1 ? 360 : 240}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/></w:pPr>`
    + `<w:rPr><w:b/><w:bCs/>${n > 4 ? '<w:i/><w:iCs/>' : ''}<w:color w:val="1F3864"/><w:sz w:val="${HEADING_SIZES[n - 1]}"/><w:szCs w:val="${HEADING_SIZES[n - 1]}"/></w:rPr></w:style>`;
}

const fonts = (f: string) => `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f}"/>`;
const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>`;

const STYLES = `<w:styles ${W_NS}>`
  + `<w:docDefaults><w:rPrDefault><w:rPr>${fonts(FONT)}<w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>`
  + '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
  + [1, 2, 3, 4, 5, 6].map(headingStyle).join('')
  + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:contextualSpacing/></w:pPr></w:style>'
  + `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr>${fonts(MONO)}<w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>`
  + '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="29"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFBFBF"/></w:pBdr><w:ind w:left="284"/></w:pPr><w:rPr><w:i/><w:iCs/><w:color w:val="404040"/></w:rPr></w:style>'
  + '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>'
  + '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>'
  + `<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr>${fonts(MONO)}<w:sz w:val="20"/><w:szCs w:val="20"/><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/></w:rPr></w:style>`
  + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
  + `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:pPr><w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders></w:tblPr></w:style>`
  + '</w:styles>';

/** Bullets (abstract 1) and numbers (abstract 2), nine levels each; each numbered list is its own `w:num`. */
function numbering(ordered: { id: number; start: number; depth: number }[]): string {
  const levels = (fmt: (l: number) => string) => Array.from({ length: 9 }, (_, l) => `<w:lvl w:ilvl="${l}">${fmt(l)}<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
  return `<w:numbering ${W_NS}>`
    + `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels((l) => `<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${BULLETS[l % 3]}"/>`)}</w:abstractNum>`
    + `<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="hybridMultilevel"/>${levels((l) => `<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${l + 1}."/>`)}</w:abstractNum>`
    + '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>'
    + ordered.map((o) => `<w:num w:numId="${o.id}"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="${o.depth}"><w:startOverride w:val="${o.start}"/></w:lvlOverride></w:num>`).join('')
    + '</w:numbering>';
}

interface Ctx {
  rels: Rel[];
  links: Map<string, string>;
  images: Map<string, Uint8Array>;
  media: Map<string, { rel: string; info: ImageInfo; name: string }>;
  parts: Part[];
  notes: Notes;
  drawings: number;
  /** A numbered list's own `w:num`, by its list id. */
  nums: Map<number, number>;
}

const nextRel = (ctx: Ctx) => `rId${ctx.rels.length + 1}`;

function textRuns(text: string, rpr: string): string {
  let out = '';
  // Tabs and line breaks are Word's own elements; the rest is text, spaces kept.
  for (const piece of text.split(/(\t|\n)/)) {
    if (!piece) continue;
    const inner = piece === '\t' ? '<w:tab/>' : piece === '\n' ? '<w:br/>' : `<w:t xml:space="preserve">${esc(piece)}</w:t>`;
    out += `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}${inner}</w:r>`;
  }
  return out;
}

function runProps(r: WRun, bold: boolean): string {
  const style = r.href ? '<w:rStyle w:val="Hyperlink"/>' : r.code ? '<w:rStyle w:val="CodeChar"/>' : '';
  return style + (r.href && r.code ? fonts(MONO) : '') + (r.b || bold ? '<w:b/><w:bCs/>' : '') + (r.i ? '<w:i/><w:iCs/>' : '') + (r.s ? '<w:strike/>' : '');
}

function picture(ctx: Ctx, href: string, alt: string): string {
  const missing = (code: 'image-missing' | 'image-remote' | 'image-unsupported') => {
    note(ctx.notes, code);
    return textRuns(`[${alt || href}]`, '<w:i/><w:iCs/>');
  };
  const ref = localImage(href);
  if (!ref) return missing(isRemote(href) ? 'image-remote' : /^data:/i.test(href.trim()) ? 'image-unsupported' : 'image-missing');
  let m = ctx.media.get(ref);
  if (!m) {
    const bytes = ctx.images.get(ref);
    if (!bytes) return missing('image-missing');
    const info = imageInfo(bytes);
    if (!info) return missing('image-unsupported');
    const name = `media/image${ctx.media.size + 1}.${info.ext}`;
    m = { rel: nextRel(ctx), info, name };
    ctx.rels.push({ id: m.rel, type: 'image', target: name });
    ctx.parts.push({ name: `word/${name}`, data: Buffer.from(bytes) });
    ctx.media.set(ref, m);
  }
  // Its size at 96 pixels per inch, made smaller to fit the page, never larger.
  let cx = m.info.w * EMU_PER_PX;
  let cy = m.info.h * EMU_PER_PX;
  const scale = Math.min(1, (TEXT_W * EMU_PER_TWIP) / cx, (TEXT_H * 0.9 * EMU_PER_TWIP) / cy);
  cx = Math.max(1, Math.round(cx * scale));
  cy = Math.max(1, Math.round(cy * scale));
  const id = ++ctx.drawings;
  const a = esc(alt);
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Picture ${id}" descr="${a}"/>`
    + '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>'
    + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}" descr="${a}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${m.rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

function inlines(ctx: Ctx, inl: WInline[], bold = false): string {
  let out = '';
  for (const x of inl) {
    if ('br' in x) out += '<w:r><w:br/></w:r>';
    else if ('img' in x) out += picture(ctx, x.img, x.alt);
    else if (x.href && linkTarget(x.href)) {
      // Checked again here: whatever builds the blocks, only a safe, parsed address leaves the file.
      const target = linkTarget(x.href)!;
      let id = ctx.links.get(target);
      if (!id) { id = nextRel(ctx); ctx.rels.push({ id, type: 'hyperlink', target, external: true }); ctx.links.set(target, id); }
      out += `<w:hyperlink r:id="${id}" w:history="1">${textRuns(x.text, runProps(x, bold))}</w:hyperlink>`;
    } else {
      // A link refused here is only its text, not styled as a link.
      const { href: _unused, ...plain } = x;
      out += textRuns(x.text, runProps(plain, bold));
    }
  }
  return out;
}

const JC: Record<Exclude<Align, null>, string> = { left: 'left', center: 'center', right: 'right' };

function paragraph(ctx: Ctx, p: WPara): string {
  let ppr = '';
  if (p.heading) ppr += `<w:pStyle w:val="Heading${p.heading}"/>`;
  else if (p.list) ppr += '<w:pStyle w:val="ListParagraph"/>';
  else if (p.style === 'code') ppr += '<w:pStyle w:val="Code"/>';
  else if (p.style === 'quote') ppr += '<w:pStyle w:val="Quote"/>';
  if (p.list) ppr += `<w:numPr><w:ilvl w:val="${p.list.depth}"/><w:numId w:val="${p.list.ordered ? ctx.nums.get(p.list.id) : 1}"/></w:numPr>`;
  if (p.rule) ppr += '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="A6A6A6"/></w:pBdr>';
  if (p.indent && !p.list) ppr += `<w:ind w:left="${720 * p.indent}"/>`;
  return `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${inlines(ctx, p.inl)}</w:p>`;
}

function table(ctx: Ctx, t: { align: Align[]; rows: WInline[][][] }): string {
  const cols = Math.max(1, t.rows[0]?.length ?? 1);
  const w = Math.floor(TEXT_W / cols);
  let out = '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>';
  out += `<w:tblGrid>${`<w:gridCol w:w="${w}"/>`.repeat(cols)}</w:tblGrid>`;
  t.rows.forEach((row, r) => {
    // The header row is repeated at the top of each page the table runs onto.
    out += `<w:tr>${r === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}`;
    for (let c = 0; c < cols; c++) {
      const a = t.align[c];
      out += `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${r === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' : ''}</w:tcPr>`
        + `<w:p>${a ? `<w:pPr><w:jc w:val="${JC[a]}"/></w:pPr>` : ''}${inlines(ctx, row[c] ?? [], r === 0)}</w:p></w:tc>`;
    }
    out += '</w:tr>';
  });
  return `${out}</w:tbl>`;
}

export function writeDocx(blocks: WBlock[], images: Map<string, Uint8Array>, o: { title?: string; when?: Date }): { data: Buffer; notes: Notes } {
  const ctx: Ctx = {
    rels: [{ id: 'rId1', type: 'styles', target: 'styles.xml' }, { id: 'rId2', type: 'numbering', target: 'numbering.xml' }],
    links: new Map(), images, media: new Map(), parts: [], notes: {}, drawings: 0, nums: new Map(),
  };
  const ordered: { id: number; start: number; depth: number }[] = [];
  for (const b of blocks) {
    if (b.kind === 'p' && b.list?.ordered && !ctx.nums.has(b.list.id)) {
      const numId = ordered.length + 2;
      ctx.nums.set(b.list.id, numId);
      ordered.push({ id: numId, start: b.list.start, depth: b.list.depth });
    }
  }
  const body: string[] = [];
  blocks.forEach((b, i) => {
    if (b.kind === 'p') body.push(paragraph(ctx, b));
    else {
      body.push(table(ctx, b));
      // Two tables in a row would become one: a paragraph keeps them apart.
      if (blocks[i + 1]?.kind === 'table') body.push('<w:p/>');
    }
  });
  const sect = `<w:sectPr><w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" w:bottom="${PAGE.margin}" w:left="${PAGE.margin}" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>`;
  const pkg = packageParts('word/document.xml', o);
  const exts = new Map([...ctx.media.values()].map((m) => [m.info.ext, m.info.type]));
  const files: Part[] = [
    contentTypes(Object.fromEntries(exts), {
      'word/document.xml': `${MAIN}.document.main+xml`,
      'word/styles.xml': `${MAIN}.styles+xml`,
      'word/numbering.xml': `${MAIN}.numbering+xml`,
      ...pkg.overrides,
    }),
    ...pkg.parts,
    { name: 'word/document.xml', data: Buffer.concat([part('', `<w:document ${W_NS}><w:body>`).data, Buffer.from(body.join('') + sect + '</w:body></w:document>', 'utf8')]) },
    rels('word/_rels/document.xml.rels', ctx.rels),
    part('word/styles.xml', STYLES),
    part('word/numbering.xml', numbering(ordered)),
    ...ctx.parts,
  ];
  return { data: zipFiles(files, o.when), notes: ctx.notes };
}
