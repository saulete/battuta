import { useId, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { t } from '../store.ts';
import { api } from '../api.ts';
import { projects } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { Button, Checkbox, Sheet } from '../design/primitives.tsx';
import type { StatusAction } from '../status-actions.ts';
import type { Line } from '../status-lines.ts';

/**
 * How Estado is laid out: what fails first with its button, then what is worth doing although nothing
 * fails, what is fine but says something to know, what can be turned on, and what is fine folded under
 * its names (`groupLines`). Every line is in one of them, never left out.
 */

export interface RowProps { line: Line; /** Its amber dot and its button in front: it fails, or it is recommended. */ marked?: boolean; /** Its terminal is open below the list. */ open: boolean; onAct: (l: Line, a: StatusAction) => void; children?: ComponentChildren }

export function StatusRow({ line: l, marked = false, open, onAct, children }: RowProps) {
  const tr = t.value;
  const many = (l.each?.length ?? 0) > 1;
  return (
    <div class="st-row">
      <span class={`dot ${l.tone === 'ok' ? 'dot-ok' : l.tone === 'warn' && marked ? 'dot-yours' : 'dot-idle'}`} aria-hidden="true" />
      <span class="st-grow">
        <span class="st-name">{l.name}</span>
        {l.fix && <span class="meta ds-meta st-fix">{l.fix}</span>}
        {many && <Each list={l.each!} />}
      </span>
      {!many && <span class={`meta ds-meta${l.key === 'data' ? ' mono ds-mono' : ''}`}>{l.detail}</span>}
      {l.action && (l.action.kind === 'link'
        ? <a class={`ds-btn${marked ? ' ds-btn--primary' : ''} ds-btn--sm st-act`} href={l.action.href} target="_blank" rel="noopener noreferrer">{tr(l.action.label)}</a>
        : <Button variant={marked ? 'primary' : 'secondary'} size="sm" class="st-act" type="button" ariaExpanded={l.action.kind === 'terminal' ? open : undefined} onClick={() => onAct(l, l.action!)}>{tr(l.action.label)}</Button>)}
      {children}
    </div>
  );
}

/** Where each one is, one per line, when asked for. */
function Each({ list }: { list: string[] }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <span><Button variant="link" size="sm" type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>{tr(open ? 'status.othersHide' : 'status.othersShow')}</Button></span>
      {open && <ul class="st-each" id={id}>{list.map((x, i) => <li key={i}>{x}</li>)}</ul>}
    </>
  );
}

/** One group of lines in its sheet; `fold` for the ones that ask nothing, with their names in sight. */
export function StatusGroup({ cls, title, lines, fold = false, row }: { cls: string; title: string; lines: Line[]; fold?: boolean; row: (l: Line) => ComponentChildren }) {
  const [open, setOpen] = useState(false);
  if (!lines.length) return null;
  return (
    <Sheet
      class={cls}
      elevated={false}
      padded={false}
      title={title}
      subtitle={fold ? lines.map((l) => l.name).join(' · ') : undefined}
      fold={fold ? { open, onToggle: () => setOpen((o) => !o) } : undefined}
    >
      <div class="st-list">{lines.map(row)}</div>
    </Sheet>
  );
}

/** Every folder where the assistants have worked, to take out what is not a project: the same list as Proyectos. */
export function StatusProjects() {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const list = [...projects.value].sort((a, b) => Number(a.hidden) - Number(b.hidden) || b.lastActivity - a.lastActivity);
  if (!list.length) return null;
  const toggle = async (id: string, hidden: boolean) => { try { await api.updateProject(id, { hidden }); } catch { showToast(tr('files.failed', { detail: '' })); } };
  return (
    <Sheet class="st-projects" elevated={false} padded={false} title={tr('status.yourProjectsN', { n: list.length })} subtitle={`${tr('status.yourProjectsHint')} ${tr('status.yourProjectsAlso')}`} fold={{ open, onToggle: () => setOpen((o) => !o) }}>
      <div class="st-list">
        {list.map((p) => (
          <label key={p.id} class="st-row st-check">
            <Checkbox checked={!p.hidden} onChange={(e) => void toggle(p.id, !(e.target as HTMLInputElement).checked)} />
            <span class="st-grow st-proj"><span class="mono ds-mono">{p.path}</span><span class="meta ds-meta ds-num">{tr(p.transcripts === 1 ? 'status.projectOne' : 'status.projectN', { name: p.name, n: p.transcripts })}</span></span>
          </label>
        ))}
      </div>
    </Sheet>
  );
}
