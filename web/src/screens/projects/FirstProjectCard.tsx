import { useEffect } from 'preact/hooks';
import { go, t } from '../../store.ts';
import { isOn } from '../../modules.ts';
import { Button, Sheet } from '../../design/primitives.tsx';
import { DesignIcon, type IconName } from '../../design/Icon.tsx';
import { loadDemo } from '../../demo-project.ts';
import { DemoProjectCreate } from '../../components/DemoProjectCard.tsx';
import type { ProjectView } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import './first-project-card.css';

/**
 * While the list has no project of the person's own, the card takes the empty notice's place.
 * Mi Espacio and the demo are already Battuta's; a search hides it, because it is not a result.
 */
export const firstProjectCardShown = (visible: readonly ProjectView[], q: string): boolean =>
  !q && visible.every((p) => p.space || p.demo);

const ADVANTAGES = (office: boolean): { icon: IconName; title: Key; line: Key }[] => office
  ? [
      { icon: 'projects', title: 'projects.first.together', line: 'projects.first.togetherLineOffice' },
      { icon: 'sparkles', title: 'projects.first.knowsOffice', line: 'projects.first.knowsLineOffice' },
      { icon: 'folder', title: 'projects.first.apart', line: 'projects.first.apartLineOffice' },
    ]
  : [
      { icon: 'projects', title: 'projects.first.together', line: 'projects.first.togetherLine' },
      { icon: 'sparkles', title: 'projects.first.knows', line: 'projects.first.knowsLine' },
      { icon: 'folder', title: 'projects.first.apart', line: 'projects.first.apartLine' },
    ];

/**
 * «Crea tu primer proyecto»: what a project is, three plain advantages and the three ways to start
 * one. «Crear» and «Usar una carpeta» open the add box in its New and Folder modes; the demo's own
 * action only appears while the example is available.
 */
export function FirstProjectCard() {
  const tr = t.value;
  // The Oficina profile, as the rest of the interface reads it: no git.
  const office = !isOn('vcs');
  useEffect(() => { void loadDemo().catch(() => {}); }, []);
  return (
    <Sheet
      class="first-project-card"
      title={tr('projects.first.title')}
      subtitle={tr(office ? 'projects.first.leadOffice' : 'projects.first.lead')}
    >
      <div class="first-project-body">
        <ul class="first-project-list">
          {ADVANTAGES(office).map(({ icon, title, line }) => (
            <li key={title} class="first-project-item">
              <span class="first-project-icon"><DesignIcon name={icon} size={15} /></span>
              <span><strong>{tr(title)}.</strong> {tr(line)}</span>
            </li>
          ))}
        </ul>
        <div class="first-project-actions">
          <Button variant="primary" type="button" onClick={() => go('projects', 'add', undefined, { mode: 'new' })}>
            {tr('projects.first.create')}
          </Button>
          <Button type="button" onClick={() => go('projects', 'add', undefined, { mode: 'folder' })}>
            {tr('projects.first.useFolder')}
          </Button>
          <DemoProjectCreate place="projects" open variant="link" class="first-project-demo" label={tr('projects.first.tryDemo')} />
        </div>
      </div>
    </Sheet>
  );
}
