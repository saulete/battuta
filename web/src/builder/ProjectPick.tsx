import { t } from '../store.ts';
import { Field, Select } from '../design/primitives.tsx';
import { projects } from '../sessions.ts';
import type { ProjectView } from '../../../src/shared/api.ts';

/** The projects a builder offers: the ones that exist, newest first (the same as «Nueva rutina»). */
export const formProjects = (): ProjectView[] =>
  projects.value.filter((p) => p.exists && !p.hidden).sort((a, b) => b.lastActivity - a.lastActivity);

/**
 * Where a builder's conversation runs (spec 6, every builder type): above «Montármela» and above the
 * form, so the project is chosen before talking and the proposal only belongs to it. `fixed` shows
 * its name as text (a routine that exists moves from its own form, not here); `onNew` is the way to a conversation in
 * another project once the current one started.
 */
export function ProjectPick({ projects: list, value, onChange }: {
  projects: ProjectView[];
  value: string;
  onChange?: (path: string) => void;
}) {
  const tr = t.value;
  const project = list.find((p) => p.path === value);
  return (
    <section class="panel builder-project" aria-label={tr('builder.project')}>
      <Field label={tr('builder.project')}>
        <Select value={value} onChange={(e) => onChange?.((e.target as HTMLSelectElement).value)}>
          {list.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
          {!project && value && <option value={value}>{value}</option>}
        </Select>
      </Field>
    </section>
  );
}
