import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { api } from '../api.ts';
import { t } from '../store.ts';
import { Dialog, Button, Field, SegmentedControl, TextArea } from '../design/primitives.tsx';
import { DESCRIPTION_MAX, type ProjectView } from '../../../src/shared/api.ts';

/**
 * A project's description in Markdown: at the top of its page, and edited from its «⋯».
 * Kept by Battuta for this person, never in the project's folder. Mi Espacio and the demo have their
 * own text, in the page's language, until the person writes one (an emptied one stays empty). Shown
 * with the chat's Markdown module and sanitiser; pictures and diagrams are not drawn here.
 */

/** The longest description, as the server takes it. */
export { DESCRIPTION_MAX };
/** Bumped after a save: the page's description reads itself again. */
const saved = signal(0);
/** The project whose description dialog is open. */
export const describing = signal<string | null>(null);

let md: ((s: string) => string) | null = null;
const mdReady = import('../lib/markdown.ts').then((m) => { md = m.renderMarkdown; }).catch(() => {});

function useMarkdown(): ((s: string) => string) | null {
  const [, ready] = useState(!!md);
  useEffect(() => { void mdReady.then(() => ready(true)); }, []);
  return md;
}

/** What the page shows: the one written, or Mi Espacio's and the demo's own when none was. */
function shown(p: ProjectView, written: string | null): string {
  const tr = t.value;
  if (written !== null) return written;
  return p.space ? tr('projects.description.space') : p.demo ? tr('projects.description.demo') : '';
}

function Rendered({ text, id }: { text: string; id?: string }) {
  const render = useMarkdown();
  if (!render) return <span id={id} class="project-description-text">{text}</span>;
  return <span id={id} class="project-description-text md" dangerouslySetInnerHTML={{ __html: render(text) }} />;
}

/** The description written for the project: undefined while it is read, null when none could be. */
function useWritten(p: ProjectView): string | null | undefined {
  const [written, setWritten] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void api.projectDescription(p.id).then((d) => { if (live) setWritten(d); }, () => { if (live) setWritten(null); });
    return () => { live = false; };
  }, [p.id, saved.value]);
  return written;
}

/**
 * The description in the page's head: grey, two lines at most, «Editar» on hover or focus (always
 * shown on a phone, which has no hover); with none written, an invitation to write one.
 */
export function ProjectDescription({ p }: { p: ProjectView }) {
  const tr = t.value;
  const written = useWritten(p);
  if (written === undefined) return <span class="bt-project-head-desc" aria-hidden="true" />;
  const text = shown(p, written);
  const open = () => { describing.value = p.id; };
  if (!text.trim()) {
    return (
      <span class="bt-project-head-desc is-empty">
        <button type="button" class="bt-project-desc-add" aria-haspopup="dialog" onClick={open}>{tr('projects.head.addDescription')}</button>
      </span>
    );
  }
  return (
    <span class="bt-project-head-desc">
      <span class="bt-project-desc-text" role="group" aria-label={tr('projects.description.label')}><Rendered text={text} /></span>
      <button type="button" class="bt-project-desc-edit" aria-haspopup="dialog" aria-label={tr('projects.head.editDescription')} onClick={open}>{tr('projects.head.edit')}</button>
    </span>
  );
}

/** «Descripción…»: a labelled text box, its preview, and «Guardar». Esc or «Cancelar» discard. */
export function DescriptionDialog({ p }: { p: ProjectView }) {
  const tr = t.value;
  const open = describing.value === p.id;
  const [text, setText] = useState('');
  /** What it opened with, and whether it was a text of its own: saving it untouched writes nothing. */
  const [start, setStart] = useState<{ text: string; own: boolean } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!open) return;
    setPreview(false); setFailed(false); setLoadFailed(false); setStart(null); setText('');
    // Never over what was typed, never another project's: only this opening's answer counts.
    let live = true;
    void api.projectDescription(p.id).then((d) => {
      if (!live) return;
      const first = shown(p, d);
      setStart({ text: first, own: d !== null });
      setText(first);
      requestAnimationFrame(() => area.current?.focus());
    }, () => { if (live) setLoadFailed(true); });
    return () => { live = false; };
  }, [open, p.id]);
  if (!open) return null;
  const over = text.length > DESCRIPTION_MAX;
  const save = async () => {
    if (over || busy || !start) return;
    // Mi Espacio's or the demo's own text, untouched: nothing to keep (it follows the language).
    if (!start.own && text === start.text) { describing.value = null; return; }
    setBusy(true); setFailed(false);
    try {
      await api.updateProject(p.id, { description: text });
      saved.value++;
      describing.value = null;
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <Dialog
      class="description-dialog"
      title={tr('projects.description.title', { name: p.name })}
      onClose={() => { describing.value = null; }}
      actions={<>
        <Button type="button" onClick={() => { describing.value = null; }}>{tr('life.cancel')}</Button>
        <Button variant="primary" type="button" disabled={over || busy || !start} onClick={() => void save()}>{tr('projects.description.save')}</Button>
      </>}
    >
      <SegmentedControl
        label={tr('projects.description.view')}
        value={preview ? 'preview' : 'write'}
        onChange={(next) => setPreview(next === 'preview')}
        options={[
          { value: 'write', label: tr('projects.description.write') },
          { value: 'preview', label: tr('projects.description.preview') },
        ]}
      />
      {loadFailed && <p class="error" role="alert">{tr('projects.description.loadFailed')}</p>}
      {!start && !loadFailed && <p class="meta" role="status">{tr('projects.description.loading')}</p>}
      {start && (preview
        ? <div class="panel description-preview">{text.trim() ? <Rendered text={text} /> : <span class="meta">{tr('projects.description.empty')}</span>}</div>
        : (
          <Field label={<>{tr('projects.description.label')} <span class="meta">{tr(over ? 'projects.description.tooLong' : 'projects.description.count', { n: text.length, max: DESCRIPTION_MAX })}</span></>}
            error={over ? tr('projects.description.overLimit') : undefined}>
            <TextArea ref={area} rows={10} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
          </Field>
        ))}
      {failed && <p class="error" role="alert">{tr('projects.description.failed')}</p>}
    </Dialog>
  );
}
