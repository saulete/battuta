import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView, SessionSummary } from '../../../src/shared/api.ts';
import { attention, stateFacts } from '../attention.ts';
import { Composer } from '../components/composer/Composer.tsx';
import { automateFor } from '../components/composer/launch.tsx';
import { EDITOR_ID } from './RecipeEditor.tsx';
import { isOn } from '../modules.ts';
import { canStartIn, proposedProject } from '../new-session.ts';
import { BannerBar, Button, ListRow, Page } from '../design/primitives.tsx';
import { ago } from '../format.ts';
import { aliveBelow, stateOf, stateVars, type StateDot } from '../session-order.ts';
import { projects, sessions } from '../sessions.ts';
import { appState, go, openSession, now, routeId, routeQuery, t } from '../store.ts';
import './projects-home.css';

/**
 * Clean `#/new(/:projectId)` screen using the launch `Composer`, with its project already chosen (the one
 * in the address, or `proposedProject`) and one click from another, link to la Guía, the last projects used, and the chosen project's recent sessions.
 */
export function NewSessionScreen(): VNode {
  const tr = t.value;
  const id = routeId.value ?? '';
  const old = id === 'routine' || id.startsWith('routine-');
  useEffect(() => {
    if (old) go('routines');
  }, [old]);

  const visibleProjects = projects.value
    .filter(canStartIn)
    .sort((a, b) => Number(!!b.space) - Number(!!a.space));
  const named = id && !old ? projects.value.find((p) => p.id === id) ?? null : null;
  // An app's project is not one to change here: its app opened this box for it.
  const fixed = named && !canStartIn(named) ? named : null;
  // What the box works in: what the person chose here, the project they come from, or the proposed one.
  const [chosen, setChosen] = useState<string>('');
  const [proposed, setProposed] = useState<string>('');
  useEffect(() => {
    setChosen('');
    setProposed('');
  }, [routeId.value]);
  const byId = (pid: string) => visibleProjects.find((p) => p.id === pid);
  const project = fixed ?? byId(chosen) ?? named ?? byId(proposed) ?? proposedProject();
  // Kept once shown: a session started meanwhile from another tab never changes the folder of who writes.
  useEffect(() => {
    if (project && !named && !chosen && project.id !== proposed) setProposed(project.id);
  }, [project?.id]);
  // `?automate=routine|recipe|skill`: the session is for one; its notice says what to tell, and the form is a click away.
  // With its module off, it is none: nothing would take its draft.
  const asked = automateFor(routeQuery.value.get('automate'));
  const moduleOf = { routine: 'routines', recipe: 'recipes', skill: 'library' } as const;
  const automate = asked && !isOn(moduleOf[asked]) ? null : asked;

  const hand = () => {
    if (automate === 'recipe') go('recipes', EDITOR_ID, undefined, { tab: 'edit' });
    else if (automate === 'routine') go('routines', 'new', undefined, { tab: 'edit' });
    else if (automate === 'skill') go('library', EDITOR_ID, undefined, { tab: 'edit' });
  };

  const openGuide = () => {
    go('your-turn', undefined, undefined, { guide: '1' });
  };

  return (
    <Page
      width="narrow"
      title={tr('rail.newSession')}
      subtitle={tr('launch.newSubtitle')}
      actions={
        /* It opens the Asistente: the AI rule, accent and ✦. */
        <Button variant="ghost" size="sm" ai onClick={openGuide}>
          {tr('inbox.guideCardTitle')}
        </Button>
      }
    >
      {automate ? (
        <BannerBar tone="accent" icon="automate" class="bt-new-automate">
          <div>{tr(automate === 'recipe' ? 'newSession.automateRecipeLine' : automate === 'skill' ? 'newSession.automateSkillLine' : 'newSession.automateLine')}</div>
          <div class="ds-meta">
            {tr('newSession.automateManualHint')}{' '}
            <Button variant="link" type="button" onClick={hand}>
              {tr('newSession.automateManual')}
            </Button>{' '}
            · {tr('newSession.automateManualCost')}
          </div>
        </BannerBar>
      ) : null}

      <Composer
        mode="launch"
        key={id || 'any'}
        project={project}
        fixedProject={!!fixed}
        onProjectChange={setChosen}
        autoFocus
        automate={automate}
      />

      {!fixed && visibleProjects.length > 1 ? (
        <div class="bt-new-recents">
          <span class="ds-meta">{tr('launch.recentProjects')}</span>
          {visibleProjects.slice(0, 5).map((p) => (
            <Button
              key={p.id}
              variant="link"
              active={project?.id === p.id}
              type="button"
              onClick={() => setChosen(p.id)}
            >
              {p.name}
            </Button>
          ))}
          <Button variant="link" type="button" onClick={() => go('projects', 'add')}>
            {tr('launch.addProject')}
          </Button>
        </div>
      ) : null}

      {project ? <RecentSessions project={project} /> : null}
    </Page>
  );
}

const DOT_CLASS: Record<StateDot, string> = {
  'dot-yours': 'bt-new-dot--yours',
  'dot-see': 'bt-new-dot--idle',
  'dot-running': 'bt-new-dot--running',
  'dot-starting': 'bt-new-dot--starting',
  'dot-stuck': 'bt-new-dot--stuck',
  'dot-orphan': 'bt-new-dot--orphan',
  'dot-waiting': 'bt-new-dot--idle',
  'dot-idle': 'bt-new-dot--idle',
  'dot-closed': '',
};

/**
 * «O sigue con una de {project}»: up to six of its sessions, open ones and the ones closed this week,
 * those waiting for you first, then the working ones, then the rest; routine runs left out.
 */
function RecentSessions({ project }: { project: ProjectView }): VNode | null {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const all = sessions.value;
  const below = aliveBelow(all);
  const att = attention(all, now.value);
  const weekAgo = now.value - 7 * 864e5;
  const views = new Map(all.map((s) => [s.id, stateOf(s, { ...stateFacts(s, below, att), now: now.value })]));
  const rank = (s: SessionSummary) => {
    const dot = views.get(s.id)!.dot;
    return dot === 'dot-yours' ? 0 : dot === 'dot-running' || dot === 'dot-starting' || dot === 'dot-stuck' ? 1 : dot === 'dot-closed' ? 3 : 2;
  };
  const list = all
    .filter(
      (s) =>
        s.projectPath === project.path &&
        s.origin !== 'routine' &&
        (s.status === 'open' || (s.status === 'closed' && (s.closedAt ?? s.updatedAt) >= weekAgo)),
    )
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
    .slice(0, 6);
  if (!list.length) return null;
  const sub = (s: SessionSummary): string => {
    const view = views.get(s.id)!;
    if (view.dot === 'dot-closed') return tr('launch.recentClosed');
    if (view.dot === 'dot-yours') {
      return `${tr('rail.state.yours')} · ${ago(lang, s.asks[0]?.createdAt ?? s.lastTurnAt ?? s.updatedAt, now.value)}`;
    }
    return tr(view.word, stateVars(view));
  };
  return (
    <section class="bt-new-recent" aria-label={tr('launch.recent', { project: project.name })}>
      <span class="ds-meta">{tr('launch.recent', { project: project.name })}</span>
      <div>
        {list.map((s) => {
          const dot = DOT_CLASS[views.get(s.id)!.dot];
          return (
            <ListRow
              key={s.id}
              leading={<span class={`bt-new-dot${dot ? ` ${dot}` : ''}`} aria-hidden="true" />}
              title={s.name}
              subtitle={sub(s)}
              onClick={() => openSession(s.id)}
            />
          );
        })}
      </div>
    </section>
  );
}
