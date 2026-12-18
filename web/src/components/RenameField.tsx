import { useEffect, useRef, useState } from 'preact/hooks';
import type { ProjectView } from '../../../src/shared/api.ts';
import { t } from '../store.ts';
import { api } from '../api.ts';
import { loadProjects } from '../sessions.ts';
import { showToast } from '../toast.ts';

/**
 * «Cambiar el nombre» (spec 6): the name Battuta shows, never the folder. Empty goes
 * back to the default name (package.json or the folder's), as the server does.
 */
export async function renameProject(p: ProjectView, value: string): Promise<void> {
  const v = value.trim();
  if (v === p.name) return;
  try { await api.updateProject(p.id, { name: v }); await loadProjects(); } catch { showToast(t.value('files.failed', { detail: '' })); }
}

/**
 * The name, edited in place: Intro saves, Esc leaves it as it was, leaving the field saves (as the
 * project's page does). Its keys and clicks stay in it: the card around it opens on Intro and click.
 * `done(byKey)`: whether it ended with a key, so whoever opened it can take the focus back.
 */
export function RenameField({ p, done, class: cls = '' }: { p: ProjectView; done: (byKey: boolean) => void; class?: string }) {
  const tr = t.value;
  const [name, setName] = useState(p.name);
  // Once only: Intro unmounts the field, and a browser may also send it a blur on the way out.
  const over = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const finish = (save: boolean, byKey: boolean) => {
    if (over.current) return;
    over.current = true;
    done(byKey);
    if (save) void renameProject(p, name);
  };
  return (
    <input ref={input} class={`input rename-input ${cls}`} value={name} maxLength={200} aria-label={tr('projects.renameOf', { name: p.name })}
      onInput={(e) => setName((e.target as HTMLInputElement).value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true, true); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false, true); }
      }}
      onBlur={() => finish(true, false)} />
  );
}
