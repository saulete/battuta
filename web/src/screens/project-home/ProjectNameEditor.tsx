import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView } from '../../../../src/shared/api.ts';
import { renameProject } from '../../components/RenameField.tsx';
import { t } from '../../store.ts';
import { Input } from '../../design/primitives.tsx';

/** The project's name in its head: a button that becomes a field, saved on Enter or on leaving it. */
export function ProjectNameEditor({ p, editSignal }: { p: ProjectView; editSignal: number }): VNode {
  const tr = t.value;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.name);

  useEffect(() => {
    if (editSignal) {
      setName(p.name);
      setEditing(true);
    }
  }, [editSignal]);

  const save = async () => {
    setEditing(false);
    await renameProject(p, name);
  };

  if (editing) {
    return (
      <Input
        class="bt-project-name-input"
        value={name}
        autoFocus
        aria-label={tr('projects.rename')}
        onInput={(e) => setName((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
          if (e.key === 'Escape') {
            e.stopPropagation();
            setEditing(false);
          }
        }}
        onBlur={() => void save()}
      />
    );
  }

  return (
    <span class="bt-project-name">
      <button
        type="button"
        class="bt-project-name-btn"
        title={tr('projects.rename')}
        onClick={() => {
          setName(p.name);
          setEditing(true);
        }}
      >
        {p.name}
      </button>
    </span>
  );
}
