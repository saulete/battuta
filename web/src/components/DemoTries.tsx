import { useEffect, useState } from 'preact/hooks';
import { appState, go, t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { demoView, loadDemo } from '../demo-project.ts';
import { recipePrefill, recipeProject } from '../recipes.ts';
import { launchDraft } from '../launch-draft.ts';
import { isOn } from '../modules.ts';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';
import { DEMO_ROLES, DEMO_TRIES, type DemoTry } from '../../../src/shared/demo-tries.ts';
import { makeT, type Key } from '../../../src/shared/i18n/t.ts';
import type { ProjectView } from '../../../src/shared/api.ts';

/**
 * «Prueba esto»: on the demo project's page, above its sessions, six things to try with
 * its documents. A recipe opens its form with the file already in it; a message goes into the box
 * above, written and not sent: nothing runs or spends until the person confirms. In the demo's own
 * language, as its file names are. Shown only while the server finds each try's files (by role, so an
 * older demo with the English names has it too); «Cerrar» is this person's, until «Dejar como nuevo».
 */
export function DemoTries({ project }: { project: ProjectView }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => { void loadDemo().catch(() => {}); }, [project.id]);
  const v = demoView.value;
  if (!project.demo || !v || v.projectId !== project.id || !v.tries?.length) return null;
  const tr = makeT(v.lang ?? appState.value?.lang ?? 'es');
  const page = t.value;
  const recipes = isOn('recipes');
  const shown = v.tries.flatMap((f) => {
    const x = DEMO_TRIES.find((d) => d.id === f.id);
    return x && (!x.recipe || recipes) ? [{ x, files: f.files }] : [];
  });
  if (!shown.length) return null;

  const start = (x: DemoTry, files: string[]) => {
    if (!x.recipe) {
      const vars = Object.fromEntries(files.map((f, i) => [`file${i + 1}`, f]));
      launchDraft.value = { projectId: project.id, text: tr(`projects.demo.tries.${x.id}.prompt` as Key, vars) };
      return;
    }
    const values: Record<string, string> = { ...(x.recipe.values ?? {}) };
    for (const [f, key] of Object.entries(x.recipe.texts ?? {})) values[f] = tr(key);
    if (x.recipe.field) values[x.recipe.field] = files[0]!;
    const picked = x.recipe.field ? [] : files.map((path, i) => ({ path, folder: !!DEMO_ROLES[x.roles[i]!].folder }));
    recipePrefill.value = { name: x.recipe.name, values, picked, ...(x.recipe.indications ? { indications: tr(x.recipe.indications) } : {}) };
    recipeProject.value = project.path;
    go('recipes', x.recipe.name);
  };
  const close = () => {
    setBusy(true);
    void api.closeDemoTries()
      .then(() => loadDemo())
      // The card goes: focus to the box above, never left on nothing.
      .then(() => { document.querySelector<HTMLElement>('.project-launch textarea')?.focus(); })
      .catch(() => showToast(page('projects.demo.failed')))
      .finally(() => setBusy(false));
  };

  return (
    <section class="panel demo-tries" aria-labelledby="demo-tries-title" lang={v.lang}>
      <div class="demo-tries-head">
        <h2 class="h2" id="demo-tries-title">{tr('projects.demo.tries.title')}</h2>
        <Button variant="ghost" type="button" disabled={busy} ariaLabel={tr('projects.demo.tries.closeLabel')} ariaDescribedby="demo-tries-close-hint" onClick={close}>{tr('projects.demo.tries.close')}</Button>
      </div>
      <p class="meta">{tr('projects.demo.tries.intro')} <span id="demo-tries-close-hint">{tr('projects.demo.tries.closeHint')}</span></p>
      <ul class="demo-tries-list">
        {shown.map(({ x, files }) => (
          <li key={x.id}>
            <button type="button" class="demo-try" aria-labelledby={`demo-try-${x.id}`} aria-describedby={`demo-try-${x.id}-line`} onClick={() => start(x, files)}>
              <span class="demo-try-title" id={`demo-try-${x.id}`}>{tr(`projects.demo.tries.${x.id}.title` as Key)}</span>
              <span class="meta" id={`demo-try-${x.id}-line`}>{tr(`projects.demo.tries.${x.id}.line` as Key)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
