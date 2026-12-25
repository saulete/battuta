import type { ProjectView } from '../../../../src/shared/api.ts';
import { api, ApiError } from '../../api.ts';
import { askConfirm } from '../../confirm.ts';
import { isOn } from '../../modules.ts';
import { routinesView } from '../../routines.ts';
import { loadProjects } from '../../sessions.ts';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';

/** «Olvidar» of «Quitados»: out of the lists while its folder is not back; nothing is deleted. */
export async function forgetProject(p: ProjectView): Promise<void> {
  try {
    await api.updateProject(p.id, { forgotten: true });
  } catch (e) {
    showToast(t.value(e instanceof ApiError && e.status === 409 ? 'projects.forgetRefused' : 'projects.forgetFailed', { name: p.name }));
  }
  await loadProjects();
}

/** One question at a time: a second click while the tasks are read asks nothing more. */
let asking = false;

/**
 * Of a project Battuta did not delete, it asks first: its folder may only be away (a disk, the
 * cloud), and what keeps pointing at it (open tasks, active routines) is said.
 */
export async function askForget(p: ProjectView): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    const tr = t.value;
    const tasks = isOn('tasks') ? await api.tasks().then((v) => v.open.filter((x) => x.project === p.path).length, () => null) : 0;
    const routines = routinesView.value.routines.filter((r) => r.projectPath === p.path && !r.paused).length;
    const left: string[] = [];
    if (tasks === null) left.push(tr('projects.forgetTasksUnknown'));
    else if (tasks) left.push(tr(tasks === 1 ? 'projects.forgetTasksOne' : 'projects.forgetTasks', { n: tasks }));
    if (routines) left.push(tr(routines === 1 ? 'projects.forgetRoutinesOne' : 'projects.forgetRoutines', { n: routines }));
    askConfirm({
      title: tr('projects.forgetTitle', { name: p.name }),
      body: tr('projects.forgetWhere', { path: p.path }),
      action: tr('projects.forget'),
      onYes: () => forgetProject(p),
      detail: (
        <>
          <p>{tr('projects.forgetLoses')}</p>
          <p>{tr('projects.forgetKeeps')}</p>
          {left.length > 0 && <ul>{left.map((l) => <li key={l}>{l}</li>)}</ul>}
        </>
      ),
    });
  } finally {
    asking = false;
  }
}
