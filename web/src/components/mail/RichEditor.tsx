import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { Button, IconButton, Input, useEscDismiss } from '../../design/primitives.tsx';
import { t } from '../../store.ts';
import { cleanMailHtml, safeLink } from './rich-text.ts';
import './rich-text.css';

/**
 * The basic editor of the mail module: bold, italic, both lists and a link, over a contentEditable
 * with no library. A paste is cleaned by DOMPurify before it is inserted, and a link only takes
 * http(s) or mailto; ⌘B, ⌘I and ⌘K do the same as the bar.
 */
export interface RichEditorProps {
  /** The HTML it shows, as the caller keeps it. */
  value: string;
  /** Every change, as the editor has it; the server cleans it again before it leaves. */
  onChange: (html: string) => void;
  label: string;
  placeholder?: string;
  readOnly?: boolean;
  autofocus?: boolean;
  /** The bar above the text: the compose window and the signature have it; a preview does not. */
  toolbar?: boolean;
  /** It is a form field (the signature in Ajustes): the text takes the design system's text area. */
  field?: boolean;
  /** The editor's own element, for a caller that puts the focus on it (the model wrote a draft). */
  editorRef?: { current: HTMLDivElement | null };
  class?: string;
}

const escapeText = (text: string): string => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
const escapeAttr = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function RichEditor({ value, onChange, label, placeholder, readOnly = false, autofocus = false, toolbar = false, field = false, editorRef, class: cls }: RichEditorProps): preact.JSX.Element {
  const tr = t.value;
  const linkId = useId();
  const area = useRef<HTMLDivElement>(null);
  const linkBox = useRef<HTMLDivElement>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [linkError, setLinkError] = useState<Key | null>(null);
  /** The person's selection when they asked for a link: the field takes the focus, not the text. */
  const linkRange = useRef<Range | null>(null);
  useEscDismiss(linkOpen, linkBox, () => setLinkOpen(false));

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    // The text is painted by the effect below, which also runs on mount: painting it here again
    // could land after the person has typed and empty what they wrote.
    if (autofocus) el.focus();
    // Only the first painting: later ones follow what the person writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    // The value the editor itself reported (what the person wrote) is already in the DOM; anything
    // else is a change from outside —the text a model wrote, a signature switched— and is adopted
    // even with the focus on it, which is where the model's text leaves it.
    if (value === reported.current) { shown.current = value; return; }
    // A render may still carry the value the caller had before the person wrote (another store
    // change landed in between): the person's text is newer, and the caller's own update is on its
    // way, so this one does not empty the editor.
    if (reported.current !== null && value === shown.current) return;
    shown.current = value;
    // What the person had written is no longer in the DOM: «Deshacer» may bring that very text back.
    reported.current = null;
    const next = cleanMailHtml(value);
    if (el.innerHTML !== next) el.innerHTML = next;
    drawn.current = el.innerHTML;
  }, [value]);

  const report = (): void => { if (!area.current) return; drawn.current = reported.current = area.current.innerHTML; onChange(area.current.innerHTML); };

  // The text is read by listening on the element itself: the browser, an IME and the tests all
  // deliver `input` to it, and a blur takes what an IME left.
  const latest = useRef(onChange);
  latest.current = onChange;
  /** The HTML the editor last gave its caller: what the person wrote, not a change from outside. */
  const reported = useRef<string | null>(null);
  /**
   * The text as last painted or reported. The focus leaving with nothing new says nothing: a text
   * from outside may be waiting to be painted, and the old one would take its place.
   */
  const drawn = useRef<string | null>(null);
  /** The value the caller last gave, to tell a late render of the old one from a change. */
  const shown = useRef(value);
  const wired = useRef<HTMLDivElement | null>(null);
  const wire = (el: HTMLDivElement | null): void => {
    area.current = el;
    if (editorRef) editorRef.current = el;
    if (!el || wired.current === el) return;
    wired.current = el;
    const read = (): void => {
      if (el.innerHTML === drawn.current) return;
      drawn.current = reported.current = el.innerHTML;
      latest.current(el.innerHTML);
    };
    for (const name of ['input', 'keyup', 'focusout']) el.addEventListener(name, read);
  };

  const run = (command: string): void => {
    if (readOnly) return;
    area.current?.focus();
    document.execCommand(command, false);
    report();
  };

  const openLink = (): void => {
    if (readOnly) return;
    const selection = window.getSelection();
    linkRange.current = selection && selection.rangeCount > 0 && !selection.isCollapsed
      ? selection.getRangeAt(0).cloneRange() : null;
    setLinkError(null);
    setLinkOpen(true);
  };

  const insertLink = (): void => {
    const href = safeLink(linkText);
    if (!href) { setLinkError('mail.linkBadUrl'); return; }
    const el = area.current;
    if (!el) return;
    el.focus();
    const range = linkRange.current;
    if (range && el.contains(range.commonAncestorContainer)) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.execCommand('createLink', false, href);
    } else {
      document.execCommand('insertHTML', false, `<a href="${escapeAttr(href)}">${escapeText(href)}</a>`);
    }
    linkRange.current = null;
    setLinkOpen(false);
    setLinkText('');
    report();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const key = e.key.toLowerCase();
    if (key === 'b') { e.preventDefault(); run('bold'); }
    else if (key === 'i') { e.preventDefault(); run('italic'); }
    else if (key === 'k') { e.preventDefault(); openLink(); }
  };

  const onPaste = (e: ClipboardEvent): void => {
    if (readOnly) return;
    e.preventDefault();
    const data = e.clipboardData;
    const html = data?.getData('text/html') ?? '';
    const text = data?.getData('text/plain') ?? '';
    const insert = html ? cleanMailHtml(html) : escapeText(text).replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
    document.execCommand('insertHTML', false, insert);
    report();
  };

  return (
    <div class={`bt-mail-rich${cls ? ` ${cls}` : ''}`}>
      {toolbar && !readOnly ? (
        <div class="bt-mail-rich-bar" onMouseDown={(e) => e.preventDefault()}>
          <IconButton icon="bold" size="sm" label={tr('mail.formatBold')} tip={`${tr('mail.formatBold')} (⌘B)`} onClick={() => run('bold')} />
          <IconButton icon="italic" size="sm" label={tr('mail.formatItalic')} tip={`${tr('mail.formatItalic')} (⌘I)`} onClick={() => run('italic')} />
          <IconButton icon="list" size="sm" label={tr('mail.formatList')} onClick={() => run('insertUnorderedList')} />
          <IconButton icon="list-ordered" size="sm" label={tr('mail.formatOrdered')} onClick={() => run('insertOrderedList')} />
          <IconButton icon="link" size="sm" label={tr('mail.formatLink')} tip={`${tr('mail.formatLink')} (⌘K)`} pressed={linkOpen} expanded={linkOpen} onClick={openLink} />
        </div>
      ) : null}
      {linkOpen ? (
        <div ref={linkBox} class="bt-mail-rich-link" role="group" aria-label={tr('mail.formatLink')}>
          <label class="visually-hidden" for={linkId}>{tr('mail.linkUrl')}</label>
          <Input
            id={linkId}
            size="sm"
            value={linkText}
            placeholder={tr('mail.linkPlaceholder')}
            aria-invalid={!!linkError}
            onInput={(e) => { setLinkText((e.currentTarget as HTMLInputElement).value); setLinkError(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); insertLink(); } }}
          />
          <Button size="sm" onClick={insertLink}>{tr('mail.linkInsert')}</Button>
          <Button size="sm" variant="ghost" onClick={() => setLinkOpen(false)}>{tr('common.cancel')}</Button>
          {linkError ? <span class="error" role="alert">{tr(linkError)}</span> : null}
        </div>
      ) : null}
      <div
        ref={wire}
        class={`bt-mail-rich-text${field ? ' ds-textarea' : ''}`}
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        aria-readonly={readOnly ? 'true' : undefined}
        contentEditable={!readOnly}
        data-placeholder={placeholder ?? ''}
        spellcheck
        onPaste={onPaste}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
