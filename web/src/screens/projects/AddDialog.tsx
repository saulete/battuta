import { useEffect, useRef, useState } from 'preact/hooks';
import { t, go, routeQuery } from '../../store.ts';
import { api, ApiError } from '../../api.ts';
import { loadProjects } from '../../sessions.ts';
import { CloneBox } from '../../components/CloneBox.tsx';
import { NewProjectBox } from '../../components/NewProjectBox.tsx';
import { FolderPicker } from '../../components/FolderPicker.tsx';
import { Button, Dialog, Field, Input, SegmentedControl } from '../../design/primitives.tsx';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { isOn } from '../../modules.ts';

type AddMode = 'folder' | 'clone' | 'new';

/** «Añadir un proyecto»: the three ways in one box, opened from Proyectos and its address. */
export function AddDialog({ onClose }: { onClose: () => void }) {
  const tr = t.value;
  const clone = isOn('vcs');
  const asked = routeQuery.value.get('mode');
  const [mode, setMode] = useState<AddMode>(asked === 'new' || asked === 'folder' ? asked : clone ? 'clone' : 'folder');
  const modes: [AddMode, Key][] = [
    ['folder', 'projects.modeFolder'],
    ...(clone ? [['clone', 'projects.modeClone'] as [AddMode, Key]] : []),
    ['new', 'projects.modeNew'],
  ];
  const [path, setPath] = useState('');
  const [err, setErr] = useState<Key | null>(null);
  const [notice, setNotice] = useState<Key | null>(null);
  const [picking, setPicking] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const closePicker = (to: 'browse' | 'add' = 'browse') => {
    setPicking(false);
    requestAnimationFrame(() => (to === 'add' ? document.getElementById('project-add') : document.getElementById('project-browse'))?.focus());
  };
  // Another box is another form: its first field takes the focus, as before.
  const firstMode = useRef(true);
  useEffect(() => {
    if (firstMode.current) { firstMode.current = false; return; }
    content.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [mode]);
  const add = async () => {
    setErr(null);
    setNotice(null);
    try {
      const p = await api.addProject(path.trim());
      await loadProjects();
      go('project', p.id);
    } catch (e) {
      setErr(
        e instanceof ApiError && e.status === 400
          ? e.message === 'forbidden'
            ? 'projects.forbidden'
            : 'projects.badFolder'
          : 'newSession.errorGeneric',
      );
    }
  };
  return (
    <Dialog
      class="add-dialog"
      title={tr('projects.addTitle')}
      closeLabel={tr('projects.closeDialog')}
      onClose={onClose}
      onBackdropClick={(e) => {
        if (e.detail > 1) return;
        if (mode === 'folder' && path.trim()) { setNotice('projects.pathNotAdded'); return; }
        onClose();
      }}
      initialFocus={() => content.current?.querySelector<HTMLInputElement>('input') ?? null}
      actions={mode === 'folder' ? <>
        <Button type="button" onClick={onClose}>{tr('common.cancel')}</Button>
        <Button variant="primary" id="project-add" type="button" disabled={!path.trim()} onClick={() => void add()}>{tr('projects.addAndOpen')}</Button>
      </> : undefined}
    >
      <div ref={content} class="ds-dialog-content">
        <SegmentedControl
          label={tr('projects.modeLabel')}
          value={mode}
          onChange={setMode}
          class="add-modes"
          options={modes.map(([value, label]) => ({ value, label: tr(label) }))}
        />
        {mode === 'new' ? (
          <NewProjectBox onCancel={onClose} />
        ) : mode === 'folder' ? (
          <>
            <Field
              class="add-folder-control"
              label={tr('projects.folder')}
              hint={tr('projects.folderHint')}
              error={err ? tr(err) : undefined}
            >
              <div class="add-folder-row">
                <Input
                  placeholder={tr('projects.addPath')}
                  value={path}
                  onInput={(e) => {
                    setPath((e.target as HTMLInputElement).value);
                    setNotice(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && path.trim()) void add();
                  }}
                />
                <Button icon="folder" id="project-browse" class="add-browse" type="button" onClick={() => setPicking(true)}>
                  {tr('projects.browse')}
                </Button>
              </div>
            </Field>
            {notice && <p class="meta add-notice" role="status">{tr(notice)}</p>}
          </>
        ) : (
          <CloneBox onDone={() => {}} onCancel={onClose} />
        )}
      </div>
      {picking && (
        <div onClick={(e) => e.stopPropagation()}>
          <FolderPicker
            start={path.trim() || null}
            onClose={closePicker}
            onPick={(p) => {
              setPath(p);
              setErr(null);
              setNotice(null);
              closePicker('add');
            }}
          />
        </div>
      )}
    </Dialog>
  );
}
