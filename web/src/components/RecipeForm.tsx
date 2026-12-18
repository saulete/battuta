import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { api } from '../api.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, Field, IconButton, Input, Select, TextArea } from '../design/primitives.tsx';
import { AttachList, addAttachments } from './Attachments.tsx';
import type { RecipeFieldView } from '../../../src/shared/api.ts';

/** A file or folder of the project picked as an attachment: its path from the project. */
export interface Picked { path: string; folder: boolean }

/** The required fields left empty, by id (the server checks the same; this only says it before). */
export const missingFields = (fields: RecipeFieldView[], values: Record<string, string>): string[] => fields.filter((f) => f.required && !values[f.id]?.trim()).map((f) => f.id);

/**
 * A recipe's own fields: text, or one of a list. All of a recipe's are required (it
 * asks only for what it always needs); `missing` marks the ones to fill after a try.
 */
export function RecipeFields({ fields, values, onChange, missing = [], errors = {}, idPrefix }: {
  fields: RecipeFieldView[]; values: Record<string, string>; onChange: (v: Record<string, string>) => void; missing?: string[]; errors?: Record<string, string>; idPrefix: string;
}) {
  const tr = t.value;
  if (!fields.length) return null;
  const set = (id: string, v: string) => onChange({ ...values, [id]: v });
  return (
    <div class="rc-fields">
      {fields.map((f) => {
        const id = `${idPrefix}-${f.id}`;
        const bad = missing.includes(f.id) || !!errors[f.id];
        const said = errors[f.id] ?? tr('recipes.fieldMissing');
        return (
          <Field key={f.id} id={id} label={<>{f.title}{f.required && <span class="rc-req" aria-label={tr('recipes.required')} title={tr('recipes.required')}> *</span>}</>} error={bad ? said : undefined} hint={f.description}>
            {f.options ? (
              <Select value={values[f.id] ?? ''} onChange={(e) => set(f.id, (e.target as HTMLSelectElement).value)}>
                <option value="" disabled>{tr('recipes.choose')}</option>
                {f.options.map((o, i) => <option key={o} value={o}>{f.optionLabels?.[i] ?? o}</option>)}
              </Select>
            ) : (
              <Input value={values[f.id] ?? ''} onInput={(e) => set(f.id, (e.target as HTMLInputElement).value)} />
            )}
          </Field>
        );
      })}
    </div>
  );
}

/**
 * «Adjuntos»: files uploaded as in the chat (same limits) and, picked from the
 * project, files and folders. A routine's recipe takes only the project's (`upload` off). The
 * Library's ask box uses it for its example, with its own words and files only.
 */
export function RecipeAttachments({ projectId, projectName, files, onFiles, picked, onPicked, upload, required, bad, label, hint, filesOnly }: {
  projectId: string | null; projectName: string; files: File[]; onFiles: (f: File[]) => void; picked: Picked[]; onPicked: (p: Picked[]) => void; upload: boolean; required: boolean; bad?: boolean;
  label?: string; hint?: string; filesOnly?: boolean;
}) {
  const tr = t.value;
  const input = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  return (
    <div class={`rc-attach${bad ? ' bad' : ''}`}>
      <span class="rc-label">{label ?? tr('recipes.attachments')}{required && <span class="rc-req" aria-label={tr('recipes.required')} title={tr('recipes.required')}> *</span>}</span>
      <span class="meta">{hint ?? (required ? tr('recipes.attachRequired') : tr('recipes.attachmentsHint'))}</span>
      {upload && <AttachList files={files} onRemove={(i) => onFiles(files.filter((_, j) => j !== i))} />}
      {picked.length > 0 && (
        <div class="attach-list">
          {picked.map((p) => (
            <span key={p.path} class="attach-chip"><DesignIcon name={p.folder ? 'folder' : 'paperclip'} size={12} /><span class="ellipsis mono">{p.path}{p.folder ? '/' : ''}</span>
              <IconButton icon="close" size="sm" label={tr('recipes.removeAttachment', { name: p.path })} onClick={() => onPicked(picked.filter((x) => x.path !== p.path))} />
            </span>
          ))}
        </div>
      )}
      <div class="rc-attach-tools">
        {upload && <Button type="button" onClick={() => input.current?.click()}><DesignIcon name="paperclip" size={14} />{tr('recipes.upload')}</Button>}
        {projectId && <Button type="button" ariaExpanded={picking} onClick={() => setPicking(!picking)}><DesignIcon name="folder" size={14} />{tr('recipes.pickProject')}</Button>}
        <input ref={input} type="file" multiple hidden onChange={(e) => { onFiles(addAttachments(files, (e.target as HTMLInputElement).files)); (e.target as HTMLInputElement).value = ''; }} />
      </div>
      {picking && projectId && <ProjectPicker projectId={projectId} projectName={projectName} picked={picked} filesOnly={filesOnly} onPick={(p) => onPicked(picked.some((x) => x.path === p.path) ? picked : [...picked, p])} onClose={() => setPicking(false)} />}
    </div>
  );
}

/** Files and folders of the project, one folder at a time, through the Files panel's own listing (its checks). */
export function ProjectPicker({ projectId, projectName, picked, onPick, onClose, filesOnly }: {
  projectId: string; projectName: string; picked: Picked[]; onPick: (p: Picked) => void; onClose: () => void;
  /** Only files may be added (a recipe's attachments). */ filesOnly?: boolean;
}) {
  const tr = t.value;
  const [path, setPath] = useState('');
  // Another project: its own top folder, never the last one's path.
  useEffect(() => { setPath(''); }, [projectId]);
  const [entries, setEntries] = useState<{ name: string; path: string; kind: 'dir' | 'file' }[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    setEntries(null);
    setFailed(false);
    void api.panel.list('project', projectId, path).then((x) => { if (!gone) setEntries(x.entries); }, () => { if (!gone) setFailed(true); });
    return () => { gone = true; };
  }, [projectId, path]);
  const up = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const has = (p: string) => picked.some((x) => x.path === p);
  return (
    <div class="panel rc-picker" role="group" aria-label={tr('recipes.pickTitle', { project: projectName })}>
      <div class="rc-picker-head">
        <span class="mono ellipsis grow">{projectName}{path ? `/${path}` : ''}</span>
        {path && <Button variant="ghost" type="button" onClick={() => setPath(up)}>{tr('recipes.pickUp')}</Button>}
        {path && !filesOnly && <Button type="button" disabled={has(path)} onClick={() => onPick({ path, folder: true })}>{tr('recipes.pickAddFolder')}</Button>}
        <Button variant="ghost" type="button" onClick={onClose}>{tr('recipes.pickDone')}</Button>
      </div>
      {failed && <span class="meta">{tr('recipes.pickFailed')}</span>}
      {entries && !entries.length && <span class="meta">{tr('recipes.pickEmpty')}</span>}
      {entries && (
        <ul class="rc-picker-list">
          {entries.map((e) => (
            <li key={e.path}>
              {e.kind === 'dir'
                ? <Button variant="link" class="rc-entry" type="button" onClick={() => setPath(e.path)}><DesignIcon name="folder" size={13} />{e.name}</Button>
                : <span class="rc-entry"><DesignIcon name="paperclip" size={13} />{e.name}</span>}
              {(e.kind === 'dir' ? !filesOnly : true) && <Button variant="ghost" class="rc-add" type="button" disabled={has(e.path)} onClick={() => onPick({ path: e.path, folder: e.kind === 'dir' })}>{tr('recipes.pickAdd')}</Button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** «Indicaciones para esta vez»: free text, optional, never kept for the next time. */
export function RecipeIndications({ value, onChange, id, autoFocus }: { value: string; onChange: (v: string) => void; id: string; autoFocus?: boolean }) {
  const tr = t.value;
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);
  return (
    <Field id={id} label={tr('recipes.indications')}>
      <TextArea ref={ref} class="rc-indications" rows={3} value={value} placeholder={tr('recipes.indicationsHint')} onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)} />
    </Field>
  );
}
