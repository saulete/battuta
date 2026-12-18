import { useMemo, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { entriesOf, kindOf, parseJson, shown } from '../lib/formats/tree.ts';

/**
 * JSON and XML as trees that fold (spec 6). Everything is shown as text (Preact escapes it);
 * the XML is read by the browser's own parser into a document that never runs or loads anything,
 * and only its names and texts are copied out.
 */
const STEP = 200;
/** «Abrir todo» only when the tree is small enough to draw whole. */
const OPEN_ALL_MAX = 5000;

function More({ left, onMore }: { left: number; onMore: () => void }) {
  return <Button variant="link" class="tree-more" onClick={onMore}>{t.value('files.moreItems', { n: String(left) })}</Button>;
}

function JsonNode({ name, value, depth, openTo, index }: { name: string | null; value: unknown; depth: number; openTo: number; index: boolean }) {
  const k = kindOf(value);
  const [open, setOpen] = useState(depth < openTo);
  const [limit, setLimit] = useState(STEP);
  const label = name === null ? null : <span class={index ? 'tk tk-index' : 'tk'}>{index ? name : JSON.stringify(name)}</span>;
  if (k !== 'object' && k !== 'array') {
    return <div class="tn">{label}{label && <span class="tp">: </span>}<span class={`tv tv-${k}`}>{shown(value)}</span></div>;
  }
  const items = entriesOf(value);
  return (
    <div class="tn">
      <button type="button" class="tt" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="tw" aria-hidden="true">{open ? '▾' : '▸'}</span>{label}{label && <span class="tp">: </span>}
        <span class="meta">{k === 'array' ? `[${items.length}]` : `{${items.length}}`}</span>
      </button>
      {open && (
        <div class="tc">
          {items.slice(0, limit).map(([key, v]) => <JsonNode key={key} name={key} value={v} depth={depth + 1} openTo={openTo} index={k === 'array'} />)}
          {items.length > limit && <More left={items.length - limit} onMore={() => setLimit(limit * 5)} />}
        </div>
      )}
    </div>
  );
}

function TreeTools({ canOpenAll, onOpenAll, onCloseAll }: { canOpenAll: boolean; onOpenAll: () => void; onCloseAll: () => void }) {
  const tr = t.value;
  return (
    <p class="meta tiny view-note tree-tools">
      {canOpenAll && <Button variant="link" onClick={onOpenAll}>{tr('files.expandAll')}</Button>}
      <Button variant="link" onClick={onCloseAll}>{tr('files.collapseAll')}</Button>
    </p>
  );
}

export function JsonTree({ text }: { text: string }) {
  const tr = t.value;
  const parsed = useMemo(() => parseJson(text), [text]);
  // Remounting with another depth opens or closes everything at once.
  const [openTo, setOpenTo] = useState(2);
  if ('error' in parsed) return <p class="file-notice">{tr('files.invalidJson', { detail: parsed.error })}</p>;
  return (
    <div class="tree-view mono">
      <TreeTools canOpenAll={parsed.nodes <= OPEN_ALL_MAX} onOpenAll={() => setOpenTo(Infinity)} onCloseAll={() => setOpenTo(openTo === 1 ? 0.5 : 1)} />
      <JsonNode key={String(openTo)} name={null} value={parsed.value} depth={0} openTo={openTo} index={false} />
    </div>
  );
}

/** An XML node as plain data: nothing of the parsed document is kept or put in the page. */
type XNode = { kind: 'el'; name: string; attrs: [string, string][]; children: XNode[] } | { kind: 'text' | 'cdata' | 'comment'; text: string };

function toData(n: Node, count: { n: number }): XNode | null {
  count.n++;
  if (n.nodeType === Node.ELEMENT_NODE) {
    const el = n as Element;
    const children: XNode[] = [];
    for (const c of Array.from(el.childNodes)) { const d = toData(c, count); if (d) children.push(d); }
    return { kind: 'el', name: el.tagName, attrs: Array.from(el.attributes, (a) => [a.name, a.value] as [string, string]), children };
  }
  if (n.nodeType === Node.CDATA_SECTION_NODE) return { kind: 'cdata', text: n.nodeValue ?? '' };
  if (n.nodeType === Node.TEXT_NODE) { const s = (n.nodeValue ?? '').trim(); return s ? { kind: 'text', text: s } : null; }
  if (n.nodeType === Node.COMMENT_NODE) return { kind: 'comment', text: (n.nodeValue ?? '').trim() };
  return null;
}

function Tag({ x }: { x: Extract<XNode, { kind: 'el' }> }) {
  return <><span class="tk">{`<${x.name}`}</span>{x.attrs.map(([k, v]) => <span key={k}> <span class="ta">{k}</span>=<span class="tv tv-string">{`"${v}"`}</span></span>)}<span class="tk">{'>'}</span></>;
}

function XmlNode({ x, depth, openTo }: { x: XNode; depth: number; openTo: number }) {
  const [open, setOpen] = useState(depth < openTo);
  const [limit, setLimit] = useState(STEP);
  if (x.kind === 'comment') return <div class="tn tv-comment">{`<!-- ${x.text} -->`}</div>;
  if (x.kind !== 'el') return <div class="tn tv-text">{x.text}</div>;
  const only = x.children.length === 1 && x.children[0]!.kind !== 'el' ? x.children[0]! : null;
  // An element with only a short text inside fits on one line, opening and closing tag included.
  if (!x.children.length || (only && 'text' in only && only.text.length <= 120 && !only.text.includes('\n'))) {
    return <div class="tn"><Tag x={x} />{only && 'text' in only && <span class="tv-text">{only.text}</span>}<span class="tk">{`</${x.name}>`}</span></div>;
  }
  return (
    <div class="tn">
      <button type="button" class="tt" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="tw" aria-hidden="true">{open ? '▾' : '▸'}</span><Tag x={x} />{!open && <span class="meta"> … {x.children.length}</span>}
      </button>
      {open && (
        <div class="tc">
          {x.children.slice(0, limit).map((c, i) => <XmlNode key={i} x={c} depth={depth + 1} openTo={openTo} />)}
          {x.children.length > limit && <More left={x.children.length - limit} onMore={() => setLimit(limit * 5)} />}
        </div>
      )}
    </div>
  );
}

export function XmlTree({ text }: { text: string }) {
  const tr = t.value;
  const parsed = useMemo((): { error: string } | { nodes: XNode[]; count: number } => {
    const doc = new DOMParser().parseFromString(text.replace(/^﻿/, ''), 'application/xml');
    const err = doc.getElementsByTagName('parsererror')[0];
    if (err) return { error: (err.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) };
    const count = { n: 0 };
    const nodes = Array.from(doc.childNodes).map((c) => toData(c, count)).filter((d): d is XNode => !!d);
    return { nodes, count: count.n };
  }, [text]);
  const [openTo, setOpenTo] = useState(3);
  if ('error' in parsed) return <p class="file-notice">{tr('files.invalidXml', { detail: parsed.error })}</p>;
  return (
    <div class="tree-view mono">
      <TreeTools canOpenAll={parsed.count <= OPEN_ALL_MAX} onOpenAll={() => setOpenTo(Infinity)} onCloseAll={() => setOpenTo(openTo === 1 ? 0.5 : 1)} />
      {parsed.nodes.map((x, i) => <XmlNode key={`${openTo}-${i}`} x={x} depth={0} openTo={openTo} />)}
    </div>
  );
}
