import { t } from '../store.ts';
import { ClosableTabs, IconButton, Select } from '../design/primitives.tsx';
import { splitPath, shortDir } from '../file-paths.ts';

/**
 * The open files of Ficheros: the strip of tabs that close (`ClosableTabs`, the Terminal's too),
 * each with a dot while it has changes not saved. On a phone (no tabs there), a list of the open files.
 */
export function FileTabs({ tabs, active, unsaved, tabId, view, onOpen, onClose }: {
  tabs: string[]; active: string | null; unsaved: (path: string) => boolean; tabId: (path: string) => string; /** The id of the view the tabs label. */ view: string;
  onOpen: (path: string) => void; onClose: (path: string) => void;
}) {
  const tr = t.value;
  // Two files of the same name say their folder too.
  const names = tabs.map((p) => splitPath(p).name);
  const label = (p: string, i: number) => { const { dir, name } = splitPath(p); return { name, dir: dir && names.filter((n) => n === names[i]).length > 1 ? shortDir(dir, 1) : '' }; };
  const shown = active !== null && tabs.includes(active) ? active : null;
  const phone = (
    <div class="ftabs-phone">
      <label class="ftabs-pick">
        <span class="visually-hidden">{tr('files.openTabs')}</span>
        <Select aria-label={tr('files.openTabs')} value={shown ?? ''} onChange={(e) => { const p = (e.target as HTMLSelectElement).value; if (p) onOpen(p); }}>
          {!shown && <option value="" disabled>{tr('files.openTabs')}</option>}
          {tabs.map((p, i) => { const { name, dir } = label(p, i); return <option key={p} value={p}>{`${name}${dir ? ` · ${dir}` : ''}${unsaved(p) ? ` · ${tr('files.unsavedMark')}` : ''}`}</option>; })}
        </Select>
      </label>
      {shown && <IconButton icon="close" label={tr('files.closeTab', { name: splitPath(shown).name })} onClick={() => onClose(shown)} />}
    </div>
  );
  return (
    <ClosableTabs
      class="ftabs-band"
      label={tr('files.openTabs')}
      keysHint={tr('files.tabKeys')}
      tabs={tabs.map((p, i) => {
        const { name, dir } = label(p, i);
        return { key: p, name, ...(dir ? { sub: dir } : {}), title: p, dirty: unsaved(p), dirtyLabel: tr('files.unsavedMark'), closeLabel: tr('files.closeTab', { name }) };
      })}
      active={shown}
      tabId={tabId}
      controls={() => view}
      onOpen={onOpen}
      onClose={onClose}
      trailing={phone}
    />
  );
}
