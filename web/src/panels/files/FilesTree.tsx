import { useEffect, useState } from 'preact/hooks';
import { api, ApiError } from '../../api.ts';
import { appState, t } from '../../store.ts';
import { FileIcon } from '../../components/FileIcon.tsx';
import { IconButton } from '../../design/primitives.tsx';
import { isOn } from '../../modules.ts';

export const folderEmptyHintKey = (): 'files.folderEmptyHintOffice' | 'files.folderEmptyHint' =>
  isOn('terminal') ? 'files.folderEmptyHint' : 'files.folderEmptyHintOffice';

/** A file's mark in the tree, from git: M changed, A new, D deleted (the mockup's legend). */
export type Marks = Map<string, 'M' | 'A' | 'D'>;

export function marksOf(files: { path: string; index: string; worktree: string; untracked: boolean }[]): Marks {
  const m: Marks = new Map();
  for (const f of files) m.set(f.path.replace(/\/$/, ''), f.untracked || f.index === 'A' ? 'A' : f.worktree === 'D' || f.index === 'D' ? 'D' : 'M');
  return m;
}

/** An answer of the server saying the system does not let Battuta read there. */
export const isDenied = (e: unknown) => e instanceof ApiError && e.status === 403 && e.message === 'denied';
/** Why, in words: on a Mac, its privacy settings; elsewhere, the folder's permissions. */
export const deniedText = () => t.value(appState.value?.unreadable?.mac ? 'files.deniedMac' : 'files.denied');

type Entry = { name: string; path: string; kind: 'dir' | 'file'; size: number; ignored?: boolean };

interface TreeProps {
  kind: string; id: string; path: string; depth: number;
  writable: boolean;
  onOpen: (p: string) => void;
  selected: string | null;
  refresh: number;
  hidden: boolean;
  marks: Marks;
  /** The root's answer: its folder is the person's home. */
  onHome?: (home: boolean) => void;
  /** The root's answer: nothing to list, empty or because it failed. */
  onNoFiles?: (none: boolean) => void;
  onPickUpload: (dir: string) => void;
  onDropUpload: (dir: string, files: FileList | null) => void;
}

/** A drag from outside carries files; a drag inside the page (text, a row) never uploads. */
const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') === true;

function Tree({ kind, id, path, depth, writable, onOpen, selected, refresh, hidden, marks, onHome, onNoFiles, onPickUpload, onDropUpload }: TreeProps) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  /** Nothing in the folder at all, even what is never shown (`.git`, hidden names): the server's `empty`. */
  const [empty, setEmpty] = useState(false);
  /** The listing failed for a reason without words of its own (a permission has `denied`). */
  const [failed, setFailed] = useState(false);
  // Folders with changes start open, so what the session touched is in sight (mockup).
  const [open, setOpen] = useState<Record<string, boolean>>({});
  /** The folder a file is being dragged over: its highlight says where the drop will land. */
  const [over, setOver] = useState<string | null>(null);
  /** The system does not let Battuta read this folder (403 `denied`, a Mac's Escritorio or Documentos without permission). */
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    void api.panel.list(kind, id, path, hidden).then(
      (r) => {
        setDenied(false); setFailed(false); setEntries(r.entries); setEmpty(r.empty);
        if (depth === 0) { onHome?.(r.home === true); onNoFiles?.(r.entries.length === 0); }
      },
      (e: unknown) => {
        setDenied(isDenied(e)); setFailed(!isDenied(e)); setEntries([]); setEmpty(false);
        if (depth === 0) onNoFiles?.(true);
      },
    );
  }, [kind, id, path, refresh, hidden]);
  if (denied) return <p class="meta tiny tree-denied" role="note" style={{ paddingLeft: `${8 + depth * 14}px` }}>{deniedText()}</p>;
  if (!entries) return null;
  // A folder with nothing in it says so, and how to start. Only when it really
  // has nothing: with `.git` or hidden names alone it says there is nothing to show, and a listing
  // that failed says that, never «empty».
  if (depth === 0 && entries.length === 0) return (
    <div class="tree-empty" role="note">
      {failed ? <span class="meta">{t.value('files.listFailed')}</span> : empty ? (
        <>
          <span class="meta">{t.value('files.folderEmpty')}</span>
          <span class="meta tiny">{t.value(folderEmptyHintKey())}</span>
        </>
      ) : <span class="meta">{t.value('files.nothingToShow')}</span>}
    </div>
  );
  const changedInside = (dir: string) => [...marks.keys()].some((p) => p.startsWith(`${dir}/`));
  return (
    <ul class="tree" role={depth === 0 ? 'tree' : 'group'}>
      {entries.map((e) => {
        // The open file's folders open too (a file opened from the chat or «Ficheros que escribió»).
        const isOpen = open[e.path] ?? (e.kind === 'dir' && (changedInside(e.path) || !!selected?.startsWith(`${e.path}/`)));
        const mark = marks.get(e.path);
        const drop = e.kind === 'dir' && writable ? {
          // No `stopPropagation` here: the root hears it and turns its own highlight off.
          onDragOver: (ev: DragEvent) => { if (!hasFiles(ev)) return; ev.preventDefault(); if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy'; setOver(e.path); },
          onDragLeave: (ev: DragEvent) => { if (!(ev.currentTarget as HTMLElement).contains(ev.relatedTarget as Node | null)) setOver((p) => (p === e.path ? null : p)); },
          onDrop: (ev: DragEvent) => { if (!hasFiles(ev)) return; ev.preventDefault(); ev.stopPropagation(); setOver(null); onDropUpload(e.path, ev.dataTransfer?.files ?? null); },
        } : {};
        return (
          <li key={e.path} role="treeitem" aria-expanded={e.kind === 'dir' ? isOpen : undefined} {...drop}>
            <div class={`tree-line${over === e.path ? ' drop' : ''}`}>
              {/* What git ignores, in grey and said in words too (the legend, its title, a screen reader): never by colour alone. */}
              <button type="button" class={`tree-row${selected === e.path ? ' on' : ''}${e.ignored ? ' ignored' : ''}`} style={{ paddingLeft: `${8 + depth * 14}px` }}
                {...(e.ignored ? { title: t.value('files.ignored') } : {})}
                onClick={() => (e.kind === 'dir' ? setOpen({ ...open, [e.path]: !isOpen }) : onOpen(e.path))}>
                <FileIcon name={e.name} folder={e.kind === 'dir'} class="tree-icon" />
                <span class="mono tree-name">{e.kind === 'dir' ? `${e.name}/` : e.name}{e.ignored && <span class="sr-only">{` (${t.value('files.ignored')})`}</span>}</span>
                {mark && <span class={`mono mark ${mark === 'A' ? 'm-add' : mark === 'D' ? 'm-del' : 'm-mod'}`}>{mark}</span>}
              </button>
              {e.kind === 'dir' && writable && (
                <IconButton size="sm" icon="upload" class="tree-upload" label={t.value('files.uploadHereName', { name: e.name })}
                  onClick={() => onPickUpload(e.path)} />
              )}
            </div>
            {e.kind === 'dir' && isOpen && <Tree kind={kind} id={id} path={e.path} depth={depth + 1} writable={writable} onOpen={onOpen} selected={selected} refresh={refresh} hidden={hidden} marks={marks} onPickUpload={onPickUpload} onDropUpload={onDropUpload} />}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The tree, and the root as one more place to drop files on. Dragging is only the shortcut: every
 * folder has its own «Subir aquí» button, with the keyboard and the phone's file picker behind it.
 */
export function FilesTree(props: Omit<TreeProps, 'path' | 'depth'>) {
  const [over, setOver] = useState(false);
  const drop = props.writable ? {
    onDragOver: (ev: DragEvent) => {
      if (!hasFiles(ev)) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
      // Over a row, that row says where it lands; the root's outline waits outside it.
      setOver(!(ev.target as Element | null)?.closest('li[role="treeitem"]'));
    },
    onDragLeave: (ev: DragEvent) => { if (!(ev.currentTarget as HTMLElement).contains(ev.relatedTarget as Node | null)) setOver(false); },
    onDrop: (ev: DragEvent) => { if (!hasFiles(ev)) return; ev.preventDefault(); setOver(false); props.onDropUpload('', ev.dataTransfer?.files ?? null); },
  } : {};
  return (
    <div class={`tree-root${over ? ' drop' : ''}`} {...drop}>
      <Tree {...props} path="" depth={0} />
    </div>
  );
}
