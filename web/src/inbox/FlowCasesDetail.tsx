import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { FlowCardView, FlowFieldView, FlowOutputView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api, ApiError } from '../api.ts';
import { BannerBar, Button, EmptyNotice, Field, Sheet, TextArea } from '../design/primitives.tsx';
import { dropFlowCard, loadFlowCards } from '../flows-cards.ts';
import { hasBlockingOverlay, isTypingEvent } from '../list-keys.ts';
import { MediaView } from '../panels/FileViews.tsx';
import { projectName } from '../sessions.ts';
import { useIsMobile } from '../shell/WorkspaceSplit.tsx';
import { showToast } from '../toast.ts';
import { norm } from '../text-match.ts';
import { t } from '../store.ts';
import { lettersOn } from '../ui-prefs.ts';
import '../screens/workspace.css';
import './flows.css';

/**
 * «Te toca» › a flow routine's waiting cases (spec 6, «El estado guardado de un flujo»): the invoices
 * one by one, each field with the words it was copied from, the invoice itself beside them on a
 * computer, the outputs and an optional comment. Everything that comes from a document, the AI or a
 * script is painted as text (Preact escapes it): no Markdown, no HTML, no links to press. The file is
 * shown only while its bytes are still the ones the card was reviewed from.
 */

const AI_CODES = new Set([
  'no-model', 'no-text', 'too-long', 'partial-text', 'unreadable', 'encrypted', 'too-big', 'unsupported-file', 'no-facts',
  'instructions', 'bad-answer', 'budget', 'limited', 'closed', 'no-key', 'no-engine', 'provider', 'timeout', 'busy',
]);

/** Any value of a card as text: an object is shown as its JSON, never interpreted. */
function textOf(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try { return JSON.stringify(v); } catch { return String(v); }
}

const isNote = (f: FlowFieldView): boolean => ['nota', 'note'].some((n) => norm(f.nombre).startsWith(n));
/** The sentence that says why the case is here («La factura dice 240 €; el pedido, 216 €»): the field named exactly `Motivo`. */
const isReason = (f: FlowFieldView): boolean => ['motivo', 'reason'].includes(norm(f.nombre).trim());

/** «0142 · Imprenta Sol» when the flow names those fields; the file's name otherwise. */
function titleOf(card: FlowCardView): string {
  const pick = (names: RegExp) => card.fields.find((f) => names.test(norm(f.nombre)))?.valor;
  const number = pick(/^(numero|number|n[ºo]\.?|no\.?)$/);
  const provider = pick(/^(proveedor|supplier)$/);
  const parts = [number, provider]
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .map((v) => String(v).trim())
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : card.name;
}

const outputLabel = (tr: (key: Key) => string, o: FlowOutputView): string => o.texto.trim() || tr('flows.cards.chooseOne');

/** The words of a failed case: a connector that may have changed something, its AI code, or the office sentence. */
function failureText(failure: { code?: string; error: string } | null | undefined): string {
  const tr = t.value;
  if (failure?.code === 'unsure') {
    const said = /^unsure: ([\w-]{1,40})$/.exec(failure.error);
    if (said) return tr('flows.register.failure.unsure', { connector: said[1]! });
  }
  return failure?.code && AI_CODES.has(failure.code) ? tr(`flows.aiStep.error.${failure.code}` as Key) : tr('flows.cards.unreviewedWhy');
}

type Pdf =
  | { kind: 'loading' }
  | { kind: 'ready'; blob: Blob }
  | { kind: 'changed' }
  | { kind: 'missing' }
  | { kind: 'too-big' }
  | { kind: 'not-pdf' }
  /** The case has no document of its own (a row of a list, a client): nothing is shown for it. */
  | { kind: 'none' }
  | { kind: 'failed'; detail: string };

function pdfProblem(pdf: Pdf): VNode | null {
  const tr = t.value;
  if (pdf.kind === 'changed') return <BannerBar tone="amber" role="alert">{tr('flows.cards.fileChanged')}</BannerBar>;
  if (pdf.kind === 'missing') return <BannerBar tone="amber">{tr('flows.cards.fileMissing')}</BannerBar>;
  if (pdf.kind === 'too-big') return <BannerBar tone="amber">{tr('flows.cards.fileTooBig')}</BannerBar>;
  if (pdf.kind === 'not-pdf') return <BannerBar tone="amber">{tr('flows.cards.fileNotPdf')}</BannerBar>;
  if (pdf.kind === 'failed') return <BannerBar tone="red" role="alert">{tr('flows.cards.fileFailed', { detail: pdf.detail })}</BannerBar>;
  return null;
}

function openPdf(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener,noreferrer');
  // The tab has read it long before this; the URL is not kept.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export interface FlowCasesDetailProps {
  initial: FlowCardView[];
  onDone?: () => void;
  /** «Cerrar», with no card left to decide: back to the list (without it, `onDone`). */
  onClose?: () => void;
  /** One card was decided: the run's register reads again (Ejecuciones); Te toca does not need it. */
  onDecided?: (id: string) => void;
  /** Inside a sheet of another screen: no page padding, background nor its own scroll. */
  embedded?: boolean;
  /** The J/K and 1–8 keys: Te toca's sheet takes them. Ejecuciones passes `false`, so a key never decides a card of a run the person is not looking at. */
  keys?: boolean;
}

export function FlowCasesDetail({ initial, onDone, onClose = onDone, onDecided, embedded = false, keys = true }: FlowCasesDetailProps): VNode {
  const tr = t.value;
  const isMobile = useIsMobile();
  const outer = embedded ? 'bt-turn-detail flow-cases-embedded' : 'bt-turn-detail';
  const [items, setItems] = useState<FlowCardView[]>(initial);
  const [at, setAt] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [pdf, setPdf] = useState<Pdf>({ kind: 'loading' });
  const cardRef = useRef<HTMLElement | null>(null);
  const pendingFocus = useRef(false);
  const card = items.length ? items[Math.min(at, items.length - 1)] : undefined;
  const title = card ? titleOf(card) : '';

  // The focus after a card leaves or J/K moves: the next card reads from its heading, never the body.
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    cardRef.current?.focus();
  }, [at, items.length]);

  // A new card starts with an empty comment: it belongs to the card it was written on.
  useEffect(() => { setComment(''); }, [card?.id]);

  // The file as it was reviewed: the server reads it again and says when it is no longer the same.
  useEffect(() => {
    const ac = new AbortController();
    setPdf({ kind: 'loading' });
    if (!card) return () => ac.abort();
    void api.cardFile(card.id, ac.signal).then(
      (blob) => { if (!ac.signal.aborted) setPdf({ kind: 'ready', blob }); },
      (e) => {
        if (ac.signal.aborted) return;
        if (e instanceof ApiError && e.status === 409) setPdf({ kind: 'changed' });
        else if (e instanceof ApiError && e.status === 404) setPdf({ kind: (e.body as { error?: unknown } | null)?.error === 'no-file' ? 'none' : 'missing' });
        else if (e instanceof ApiError && e.status === 413) setPdf({ kind: 'too-big' });
        else if (e instanceof ApiError && e.status === 415) setPdf({ kind: 'not-pdf' });
        else setPdf({ kind: 'failed', detail: e instanceof ApiError ? e.message : '' });
      },
    );
    return () => ac.abort();
  }, [card?.id, card?.caseKey]);

  const errorCode = (e: unknown): string => {
    if (!(e instanceof ApiError) || !e.body || typeof e.body !== 'object') return '';
    return String((e.body as { error?: unknown }).error ?? '');
  };

  const decide = async (salida: string, label: string): Promise<void> => {
    if (!card || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.decide(card.id, { salida, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      dropFlowCard(card.id);
      void loadFlowCards();
      onDecided?.(card.id);
      setAnnouncement(tr('flows.cards.saved', { name: title, salida: label }));
      const next = items.filter((c) => c.id !== card.id);
      if (!next.length) { onDone?.(); return; }
      setItems(next);
      setAt(Math.min(at, next.length - 1));
      pendingFocus.current = true;
    } catch (e) {
      const code = errorCode(e);
      if (code === 'already-decided') {
        // Another tab answered it: it leaves this list too, and the person reads why.
        dropFlowCard(card.id);
        void loadFlowCards();
        onDecided?.(card.id);
        setError(tr('flows.cards.alreadyDecided'));
        const next = items.filter((c) => c.id !== card.id);
        setItems(next);
        setAt(next.length ? Math.min(at, next.length - 1) : 0);
        if (next.length) pendingFocus.current = true;
      } else if (code === 'changed-elsewhere') {
        setError(tr('flows.cards.changedElsewhere'));
      } else {
        setError(tr('flows.cards.failed', { detail: e instanceof ApiError ? e.message : '' }));
      }
    } finally {
      setBusy(false);
    }
  };
  const decideRef = useRef(decide);
  decideRef.current = decide;

  const copyNote = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(tr('flows.cards.noteCopied'));
    } catch {
      showToast(text);
    }
  };

  // J/K move through the invoices and 1–8 choose an output, as in Te toca. It takes them before the
  // list's own handler, which would otherwise move to another row behind the open sheet.
  const hotkeys = useRef({ card, items, at, busy });
  hotkeys.current = { card, items, at, busy };
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      const s = hotkeys.current;
      if (!s.card || s.busy) return;
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (hasBlockingOverlay() || isTypingEvent(e) || !lettersOn()) return;
      const k = e.key.toLowerCase();
      const j = k === 'j';
      const kk = k === 'k';
      const n = /^[1-9]$/.test(k) ? Number(k) : 0;
      if (!j && !kk && !n) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (j || kk) {
        const next = Math.max(0, Math.min(s.items.length - 1, s.at + (j ? 1 : -1)));
        if (next !== s.at) { pendingFocus.current = true; setAt(next); }
        return;
      }
      const salida = s.card.salidas.find((x, i) => i === n - 1 || (s.card!.kind === 'unreviewed' && x.id === 'a_mano' && n === 1));
      if (salida) void decideRef.current(salida.id, outputLabel(t.value, salida));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [keys]);

  if (!card) {
    return (
      <div class={outer}>
        <div class="bt-turn-detail-inner flow-cases-inner">
          <Sheet title={tr('flows.cards.emptyTitle')}>
            {error ? <BannerBar tone="amber" role="alert">{error}</BannerBar> : null}
            <EmptyNotice>{tr('flows.cards.empty')}</EmptyNotice>
            <div class="bt-turn-actions">
              <Button variant="primary" size="sm" onClick={() => onClose?.()}>{tr('flows.cards.close')}</Button>
            </div>
          </Sheet>
        </div>
      </div>
    );
  }

  const note = card.fields.find(isNote);
  // Only the first «Motivo» goes on top; any other field stays in the list, so nothing is lost.
  const reason = card.fields.find(isReason);
  const reasonText = reason && reason.valor != null ? textOf(reason.valor).trim() : '';
  const facts = card.fields.filter((f) => f !== reason && !isNote(f));
  const where = card.projectPath ? projectName(card.projectPath) : card.routineName ?? '';
  // The keys are said only where there is a keyboard and they are on; inside Ejecuciones the run
  // already says where the case is and its cards are its own, so there is no count or hint there.
  const jk = !isMobile && lettersOn() ? tr('flows.cards.jk') : '';
  const subtitle = embedded
    ? where
    : [where, tr('flows.cards.position', { n: at + 1, total: items.length }), jk].filter(Boolean).join(' · ');
  const noteText = note ? textOf(note.valor) : '';

  return (
    <div class={outer}>
      <div class="bt-turn-detail-inner flow-cases-inner">
        <Sheet title={title} subtitle={subtitle}>
          <div class="flow-case-body">
            {/* An answer that runs a connector's tool after the click is said on top; «sends nothing» is a line at the foot. */}
            {card.salidas.some((o) => o.tools?.length) ? <BannerBar tone="amber" icon="info">{tr('flows.cards.changesOutside')}</BannerBar> : null}
            {error ? <BannerBar tone="amber" role="alert">{error}</BannerBar> : null}
            {card.kind === 'unreviewed' ? (
              <BannerBar tone="red" role="alert">
                <b>{tr('flows.cards.unreviewed')}</b> {failureText(card.failure)}
              </BannerBar>
            ) : null}

            <div class={`flow-case-split${pdf.kind === 'none' ? ' flow-case-split--one' : ''}`}>
              <div class="flow-case-main">
                <article class="flow-case" tabIndex={-1} ref={cardRef} aria-label={title}>
                  {reasonText ? <p class="flow-case-reason">{reasonText}</p> : null}
                  {facts.length ? (
                    <dl class="flow-case-facts">
                      {facts.map((f, i) => (
                        <div class="flow-case-fact" key={`${f.nombre}-${i}`}>
                          <dt>{f.nombre}</dt>
                          <dd>
                            <span class="flow-case-value">{textOf(f.valor)}</span>
                            {f.cita ? <span class="flow-case-quote">«{f.cita}»</span> : null}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}
                  {facts.some((f) => f.cita) ? <p class="ds-meta">{tr('flows.cards.quotesNote')}</p> : null}

                  {note ? (
                    <div class="flow-case-note">
                      <p class="ds-meta">{tr('flows.cards.noteFromAi')}</p>
                      <p class="flow-case-note-text">{noteText}</p>
                      <div class="bt-turn-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void copyNote(noteText)}
                        >
                          {tr('flows.cards.copyNote')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </article>
              </div>

              {pdf.kind === 'none' ? null : <div class="flow-case-aside">
                <figure class="flow-case-pdf" aria-label={tr('flows.cards.fileTitle')}>
                  {pdf.kind === 'loading' ? <p class="ds-meta" aria-busy="true">{tr('flows.cards.loadingFile')}</p> : null}
                  {pdf.kind === 'ready' ? (
                    isMobile ? (
                      <Button variant="secondary" onClick={() => openPdf(pdf.blob)}>{tr('flows.cards.openFile')}</Button>
                    ) : (
                      <MediaView kind="pdf" name={card.name} version={`${card.id}:${card.caseKey}`} load={async () => pdf.blob} />
                    )
                  ) : null}
                  {pdfProblem(pdf)}
                  <figcaption class="flow-case-pdf-caption">
                    <span class="ds-meta">{card.name}</span>
                    {pdf.kind === 'ready' && !isMobile ? (
                      <Button variant="ghost" size="sm" onClick={() => openPdf(pdf.blob)}>{tr('flows.cards.openTab')}</Button>
                    ) : null}
                  </figcaption>
                </figure>
              </div>}
            </div>

            {/* The comment first: choosing saves at once and moves to the next invoice. */}
            <Field label={tr('flows.cards.comment')} hint={tr('flows.cards.commentHint')}>
              <TextArea
                value={comment}
                rows={2}
                maxLength={4000}
                disabled={busy}
                onInput={(e) => setComment((e.target as HTMLTextAreaElement).value)}
              />
            </Field>
            {/* What each choice lets run beyond this computer, before the person chooses. */}
            {card.salidas.filter((o) => o.tools?.length).map((o) => (
              <p key={`tools-${o.id}`} class="ds-meta">{tr('flows.cards.toolsOn', { choice: outputLabel(tr, o), tools: o.tools!.join(', ') })}</p>
            ))}
            <div class="flow-case-decide" role="group" aria-label={tr('flows.cards.decide')}>
              {card.salidas.map((o, i) => (
                <Button
                  key={o.id}
                  variant={i === 0 ? 'primary' : 'secondary'}
                  disabled={busy}
                  onClick={() => void decide(o.id, outputLabel(tr, o))}
                >
                  {card.kind === 'unreviewed' && o.id === 'a_mano' ? tr('flows.cards.reviewByHand') : outputLabel(tr, o)}
                </Button>
              ))}
            </div>

            <p class="ds-meta">{card.salidas.some((o) => o.tools?.length) ? '' : `${tr('flows.cards.noSend')} `}{tr('flows.cards.nextHint')}</p>
            <p class="sr-only" role="status">{announcement}</p>
          </div>
        </Sheet>
      </div>
    </div>
  );
}
