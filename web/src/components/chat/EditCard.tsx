import { useState } from 'preact/hooks';
import { t } from '../../store.ts';
import { isOn } from '../../modules.ts';
import { toolTag } from '../../tool-tag.ts';
import { relativeTo } from '../../format.ts';
import { changeOfView, fileOf, viewOf } from '../../../../src/shared/tool-view.ts';
import { Button, IconButton, StatusBadge } from '../../design/primitives.tsx';
import type { Tool } from './chat-types.ts';
import { openPath } from './chat-shared.ts';

/** The file a tool call reads or changes, from its neutral view. */
const fileOfItem = (item: Tool) => fileOf(viewOf(item));

/** Lines added and removed by a change to a file (spec 6: «sus +/−»), from its neutral view. */
export function changeOf(item: Tool): { before: string; after: string; added: number; removed: number } | null {
  return changeOfView(viewOf(item));
}

/** A change line by line, as the mockup draws it: removed lines red, added lines green. */
export function Diff({ before, after, max = 60 }: { before: string; after: string; max?: number }) {
  const cut = (s: string) => s.split('\n').slice(0, max);
  return (
    <div class="diff-lines mono">
      {before && cut(before).map((l, i) => <span key={`-${i}`} class="dl del">- {l}</span>)}
      {cut(after).map((l, i) => <span key={`+${i}`} class="dl add">+ {l}</span>)}
    </div>
  );
}

export const Plus = ({ added, removed }: { added: number; removed: number }) => (
  <>
    {added > 0 && <span class="mono n-add">+{added}</span>}
    {removed > 0 && <span class="mono n-del">−{removed}</span>}
  </>
);

/** An Edit or MultiEdit: its file, +/− and the change, open while short (mockup). */
export function EditCard({ item, cwd, sessionId }: { item: Tool; cwd: string; sessionId: string }) {
  const tr = t.value;
  const ch = changeOf(item)!;
  const file = fileOfItem(item);
  // Without the development tools (Office) the code waits to be asked for.
  const [open, setOpen] = useState(isOn('vcs') && ch.added + ch.removed <= 16);
  return (
    <div class={`panel edit-card${item.result?.isError ? ' error' : ''}`} data-tool-id={item.id}>
      <div class="edit-head">
        <IconButton icon={open ? 'chevron-down' : 'chevron-right'} size="sm" label={tr('session.toggleChange')} expanded={open} onClick={() => setOpen(!open)} />
        <span class="mono tool-tag">{toolTag(item)}</span>
        {file ? <Button variant="link" class="mono path" type="button" tip={tr('session.openInFiles')} onClick={() => openPath(file, cwd, sessionId, { before: ch.before, after: ch.after })}>{relativeTo(cwd, file)}</Button> : <span class="path" />}
        {item.running && <StatusBadge tone="accent">{tr('session.toolRunning')}</StatusBadge>}
        {item.result?.isError && <StatusBadge tone="red">{tr('session.toolError')}</StatusBadge>}
        <Plus added={ch.added} removed={ch.removed} />
      </div>
      {open && <Diff before={ch.before} after={ch.after} />}
      {item.result?.isError && <pre class="tool-out mono">{item.result.text.slice(0, 4000)}</pre>}
    </div>
  );
}
