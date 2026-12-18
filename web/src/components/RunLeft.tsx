import { useState } from 'preact/hooks';
import { t, openInFiles } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { sessions, projects } from '../sessions.ts';
import { runFileTarget } from '../run-files.ts';
import type { RoutineView, RunView } from '../../../src/shared/api.ts';

/** Opens a file a run left in the Files viewer, or null when it cannot be reached. */
export function runFileOpener(run: RunView, r: RoutineView | undefined, path: string): (() => void) | null {
  const to = runFileTarget(run, r, path, sessions.value.map((s) => s.id), projects.value);
  return to ? () => openInFiles(to.kind, to.id, { path: to.path }) : null;
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/**
 * «dejó informe-2026-11-04.md», each name opening the Files viewer. `max` names are shown, then
 * «y N más», which unfolds the rest in the row (the sixth is not left to a tooltip). `onOpen`, after a
 * name opened its file (Te toca: opening is seeing it). `onOpenFile`, where the caller opens it
 * somewhere else (the routine's canvas).
 */
export function RunLeft({ run, r, max = 1, lead = true, onOpen, onOpenFile }: { run: RunView; r: RoutineView | undefined; max?: number; lead?: boolean; onOpen?: () => void; onOpenFile?: (path: string) => void }) {
  const tr = t.value;
  const [all, setAll] = useState(false);
  const files = run.files ?? [];
  if (!files.length) return null;
  const shown = all ? files : files.slice(0, max);
  const rest = files.length - shown.length;
  return (
    <span class="run-left">
      {lead && <span class="run-left-lead">{tr('routines.left')}</span>}
      {shown.map((f, i) => {
        const open = onOpenFile ? () => onOpenFile(f.path) : runFileOpener(run, r, f.path);
        return (
          <span key={f.path} class="run-left-item">
            {i > 0 && <span aria-hidden="true">,</span>}
            {open
              ? <Button variant="link" class="mono run-left-file" type="button" data-run-doc={f.path} tip={`${f.path}\n${tr('routines.leftOpen', { path: f.path })}`} onClick={(e) => { e.stopPropagation(); open(); onOpen?.(); }}>{baseName(f.path)}</Button>
              : <span class="mono run-left-file off" title={tr('routines.leftOutside', { path: f.path })}>{baseName(f.path)}</span>}
          </span>
        );
      })}
      {rest > 0 && (
        <Button variant="link" class="meta run-left-more" type="button" tip={files.slice(shown.length).map((f) => f.path).join('\n')} ariaExpanded={false} onClick={(e) => { e.stopPropagation(); setAll(true); }}>
          {tr('routines.leftMore', { n: rest })}
        </Button>
      )}
      {run.filesPartial && <span class="meta" title={tr('routines.leftPartial')} aria-label={tr('routines.leftPartial')}>…</span>}
    </span>
  );
}
