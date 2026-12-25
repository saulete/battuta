import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState, go, openSession, routeId, now } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { projects, projectsPending, loadProjects, projectCounts, sessions, shownExternal } from '../sessions.ts';
import { routinesView } from '../routines.ts';
import { SpaceOffer } from './FirstTime.tsx';
import { AddDialog } from './projects/AddDialog.tsx';
import { askForget, forgetProject } from './projects/forget.tsx';
import { FirstProjectCard, firstProjectCardShown } from './projects/FirstProjectCard.tsx';
import { RenameField } from '../components/RenameField.tsx';
import { ProjectMore, bringBack } from '../components/ProjectActions.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, EmptyNotice, Field, IconButton, Input, Page, Sheet } from '../design/primitives.tsx';
import { ago } from '../format.ts';
import { splitPath } from '../file-paths.ts';
import { showToast } from '../toast.ts';
import type { ExternalView, ForbiddenProjectsView, LooseFolderView, ProjectView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { assistantName } from '../assistants.ts';
import './projects-home.css';
import { officeKey } from '../modules.ts';

/** «hace 3 semanas», «hace 2 meses»: how long a quiet project has been quiet. */
function quietFor(lang: 'es' | 'en', at: number): string {
  const days = (now.value - at) / 864e5;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'always' });
  if (days < 14) return ago(lang, at, now.value);
  if (days < 30) return rtf.format(-Math.round(days / 7), 'week');
  if (days < 365) return rtf.format(-Math.round(days / 30), 'month');
  return rtf.format(-Math.round(days / 365), 'year');
}

const WEEK = 7 * 864e5;

/** Worth a card: starred, with open sessions or active this week (the same rule as the rail, spec 6). */
const isActive = (p: ProjectView) =>
  p.starred ||
  p.lastActivity > now.value - WEEK ||
  sessions.value.some((s) => s.status === 'open' && s.projectPath === p.path);

/** «4 abiertas · 1 te toca · 1 espera en el IDE · hoy» (spec 7). */
export function projectLine(p: ProjectView): string {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const c = projectCounts(p.path);
  const inside = (cwd: string) => cwd === p.path || cwd.startsWith(`${p.path}/`) || cwd.startsWith(`${p.path}\\`);
  const ide = shownExternal.value.filter((x) => x.status === 'waiting' && inside(x.cwd)).length;
  const parts: string[] = [];
  if (c.active) parts.push(tr(c.active === 1 ? 'rail.activeOne' : 'rail.activeN', { n: c.active }));
  else if (routinesView.value.routines.some((r) => r.projectPath === p.path)) parts.push(tr('rail.routinesOnly'));
  if (c.yourTurn) parts.push(tr(c.yourTurn === 1 ? 'projects.yourTurnOne' : 'projects.yourTurnMany', { n: c.yourTurn }));
  if (c.toSee) parts.push(tr('projects.toSeeN', { n: c.toSee }));
  if (ide) parts.push(tr(officeKey('projects.waitsIdeN', 'projects.waitsIdeNOffice'), { n: ide }));
  if (p.lastActivity) {
    parts.push(
      p.lastActivity > new Date(now.value).setHours(0, 0, 0, 0) ? tr('projects.today') : ago(lang, p.lastActivity, now.value),
    );
  }
  return parts.join(' · ');
}

/** «Cambiar el nombre» of a card or a row: its button, and the field while it is open. */
function useRename(id: string) {
  const [editing, setEditing] = useState(false);
  const back = useRef(false);
  useEffect(() => {
    if (!editing && back.current) {
      back.current = false;
      document.getElementById(`rename-${id}`)?.focus();
    }
  }, [editing, id]);
  return {
    editing,
    open: () => setEditing(true),
    done: (byKey: boolean) => {
      back.current = byKey;
      setEditing(false);
    },
  };
}

function RenameButton({ p, r, cls }: { p: ProjectView; r: ReturnType<typeof useRename>; cls: string }) {
  const tr = t.value;
  const label = tr('projects.renameOf', { name: p.name });
  return (
    <IconButton
      id={`rename-${p.id}`}
      icon="pencil"
      size="sm"
      class={cls}
      label={label}
      tip={tr('projects.rename')}
      onClick={(e) => {
        e.stopPropagation();
        r.open();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    />
  );
}

function ProjectCard({ p }: { p: ProjectView }) {
  const tr = t.value;
  const c = projectCounts(p.path);
  const r = useRename(p.id);
  const star = async (e: Event) => {
    e.stopPropagation();
    await api.updateProject(p.id, { starred: !p.starred });
    await loadProjects();
  };
  return (
    <div
      class={`panel pcard${p.exists ? '' : ' missing'}`}
      role="link"
      tabIndex={0}
      title={p.path}
      onClick={() => go('project', p.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') go('project', p.id);
      }}
    >
      <span class="pcard-head">
        <span class="pcard-titles">
          {r.editing ? <RenameField p={p} done={r.done} class="pcard-rename" /> : <span class="pcard-name">{p.name}</span>}
          {p.space && <DesignIcon name="home" size={13} class="space-mark" label={tr('projects.spaceMark')} />}
        </span>
        {c.yourTurn > 0 ? (
          <span class="badge" title={tr('projects.yourTurnN', { n: c.yourTurn })}>
            {c.yourTurn}
          </span>
        ) : c.toSee > 0 ? (
          <span class="count" title={tr('projects.toSeeN', { n: c.toSee })}>
            {c.toSee}
          </span>
        ) : null}
        {!r.editing && <RenameButton p={p} r={r} cls="pcard-act" />}
        {!p.space && (
          <IconButton
            icon="star"
            size="sm"
            class="star"
            pressed={p.starred}
            label={tr(p.starred ? 'projects.unstar' : 'projects.star')}
            onClick={(e) => void star(e)}
          />
        )}
        <ProjectMore p={p} cls="pcard-more" />
        {p.exists && (
          <button
            type="button"
            class="new-here phone-only"
            aria-label={tr('projects.newInProject', { name: p.name })}
            onClick={(e) => {
              e.stopPropagation();
              go('new', p.id);
            }}
          >
            <DesignIcon name="plus" size={16} />
          </button>
        )}
      </span>
      <span class="ds-meta meta">{p.exists ? projectLine(p) : tr(p.unreadable ? 'projects.unreadable' : 'projects.missing')}</span>
    </div>
  );
}

/** A quiet project: one row with its folder, when it was last used, its pencil and its «⋯». */
function QuietRow({ p }: { p: ProjectView }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const r = useRename(p.id);
  const folder = splitPath(p.path).name;
  const fresh = p.addedAt !== undefined && now.value - p.addedAt < 24 * 3600e3;
  const when = fresh ? tr('projects.recentlyAdded') : p.lastActivity ? quietFor(lang, p.lastActivity) : '';
  const meta = p.exists ? [folder, when].filter(Boolean).join(' · ') : tr(p.unreadable ? 'projects.unreadable' : 'projects.missing');
  return (
    <div class="quiet-row">
      {r.editing ? (
        <span class="quiet-name quiet-edit">
          <RenameField p={p} done={r.done} />
        </span>
      ) : (
        <button type="button" class="row-item quiet-name" onClick={() => go('project', p.id)} title={p.path}>
          <span class="name">{p.name}</span>
          <span class="meta">{meta}</span>
        </button>
      )}
      {!r.editing && <RenameButton p={p} r={r} cls="quiet-act" />}
      <ProjectMore p={p} cls="quiet-more" />
    </div>
  );
}

/**
 * One removed from Battuta: its name and folder, not openable, with «Devolver» and its «⋯».
 */
function RemovedRow({ p, inTrash }: { p: ProjectView; inTrash: Set<string> | null }) {
  const tr = t.value;
  const gone = !!p.deleted && !p.exists;
  const trashId = p.deleted?.trashId ?? null;
  const restorable = gone && trashId !== null && !!inTrash?.has(trashId);
  const where: Key | null = !gone
    ? null
    : p.deleted!.to === 'system-trash'
      ? 'projects.deletedSystem'
      : inTrash && !restorable
        ? 'projects.deletedGone'
        : 'projects.deletedBattuta';
  const restore = async () => {
    try {
      await api.restoreTrash(trashId!);
    } catch (e) {
      const why = e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined;
      showToast(
        tr(
          why === 'place-changed'
            ? 'trash.placeChanged'
            : why === 'forbidden'
              ? 'trash.placeForbidden'
              : why === 'exists'
                ? 'trash.takenNow'
                : 'projects.delWhy.other',
        ),
      );
      return;
    }
    await loadProjects();
    showToast(tr('projects.restoredToast', { name: p.name }));
  };
  return (
    <div class="quiet-row removed-row" role="listitem">
      <span class="quiet-name">
        <span class="name">{p.name}</span>{' '}
        <span class="meta mono" title={p.path}>
          {where ? tr(where) : p.exists ? p.path : tr(p.unreadable ? 'projects.unreadable' : 'projects.missing')}
        </span>
      </span>
      {restorable && (
        <Button variant="ghost" size="sm" onClick={() => void restore()}>
          {tr('projects.restore')}
        </Button>
      )}
      {(gone || (!p.exists && !p.unreadable)) && (
        <Button variant="ghost" size="sm" onClick={() => void (gone ? forgetProject(p) : askForget(p))}>
          {tr('projects.forget')}
        </Button>
      )}
      {p.exists && (
        <Button variant="ghost" size="sm" onClick={() => void bringBack(p)}>
          {tr('projects.bringBack')}
        </Button>
      )}
      {p.exists && <ProjectMore p={p} cls="quiet-more" />}
    </div>
  );
}

/** «Quitados · N» unfolded: its rows, and Battuta's trash asked once if a deleted one may be in it. */
function RemovedList({ list, label }: { list: ProjectView[]; label: string }) {
  const [inTrash, setInTrash] = useState<Set<string> | null>(null);
  const asks = list.some((p) => p.deleted?.trashId && !p.exists);
  useEffect(() => {
    if (!asks) return;
    let live = true;
    void api.trash().then((all) => {
      if (live) setInTrash(new Set(all.map((e) => e.id)));
    }, () => {});
    return () => {
      live = false;
    };
  }, [asks, list]);
  return (
    <Sheet elevated={false} padded={false} class="quiet-list">
      <div role="list" aria-label={label}>
        {list.map((p) => (
          <RemovedRow key={p.id} p={p} inTrash={inTrash} />
        ))}
      </div>
    </Sheet>
  );
}

function ForbiddenLine() {
  const tr = t.value;
  const [off, setOff] = useState<ForbiddenProjectsView | null>(null);
  const [open, setOpen] = useState(false);
  const list = projects.value;
  useEffect(() => {
    let live = true;
    void api.forbiddenProjects().then((v) => {
      if (live) setOff(v.count > 0 ? v : null);
    }, () => {});
    return () => {
      live = false;
    };
  }, [list]);
  if (!off) return null;
  return (
    <section class="mini-section forbidden-projects">
      <Button variant="link" class="hidden-link" type="button" ariaExpanded={open} onClick={() => setOpen(!open)}>
        {off.count === 1 ? tr('projects.forbiddenOne') : tr('projects.forbiddenMany', { n: off.count })}
      </Button>
      {open && (
        <Sheet elevated={false} padded={false} class="quiet-list">
          <div role="list" aria-label={tr('projects.forbiddenList')}>
            {off.projects.map((p) => (
              <div key={p.path} class="quiet-row" role="listitem">
                <span class="quiet-name">
                  <span class="name">{p.name}</span> <span class="meta">{p.path}</span>
                </span>
              </div>
            ))}
          </div>
        </Sheet>
      )}
    </section>
  );
}

function LooseLine() {
  const tr = t.value;
  const [folders, setFolders] = useState<LooseFolderView[]>([]);
  const [open, setOpen] = useState(false);
  const list = projects.value;
  const count = sessions.value.length;
  useEffect(() => {
    let live = true;
    void api.looseFolders().then((v) => {
      if (live) setFolders(v);
    }, () => {});
    return () => {
      live = false;
    };
  }, [list, count]);
  const claudeOff = appState.value?.claudeCode?.on === false;
  const shown = folders.filter((f) => f.sessions > 0 || !claudeOff);
  if (!shown.length) return null;
  return (
    <section class="mini-section loose-folders">
      <Button variant="link" class="hidden-link" type="button" ariaExpanded={open} onClick={() => setOpen(!open)}>
        {shown.length === 1 ? tr('projects.looseOne') : tr('projects.looseMany', { n: shown.length })}
      </Button>
      {open && (
        <Sheet elevated={false} padded={false} class="quiet-list">
          <div role="list" aria-label={tr('projects.looseList')}>
            {shown.map((f) => (
              <LooseFolder key={f.path} path={f.path} claudeOff={claudeOff} />
            ))}
          </div>
        </Sheet>
      )}
    </section>
  );
}

const LOOSE_ROWS = 8;

function LooseFolder({ path, claudeOff }: { path: string; claudeOff: boolean }) {
  const tr = t.value;
  const l = appState.value?.lang ?? 'es';
  const [outside, setOutside] = useState<ExternalView[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (claudeOff) {
      setOutside([]);
      return;
    }
    let live = true;
    void api.external(path).then((v) => {
      if (live) setOutside(v);
    }, () => {});
    return () => {
      live = false;
    };
  }, [path, claudeOff]);
  const rows = [
    ...sessions.value
      .filter((s) => s.projectPath === path)
      .map((s) => ({
        key: s.id,
        name: s.name,
        at: s.updatedAt,
        open: () => openSession(s.id),
        state: tr(
          s.status === 'open'
            ? 'projects.looseState.open'
            : s.status === 'archived'
              ? 'projects.looseState.archived'
              : 'projects.looseState.closed',
        ),
        who: assistantName(s),
      })),
    ...outside.map((x) => ({
      key: x.id,
      name: x.name,
      at: x.lastActivity,
      open: () => openSession(x.id, { outside: true }),
      state: tr(x.alive ? 'projects.looseState.outsideLive' : 'projects.looseState.outside'),
      who: assistantName({ assistant: 'claude-code' }),
    })),
  ].sort((a, b) => b.at - a.at);
  const visible = all ? rows : rows.slice(0, LOOSE_ROWS);
  return (
    <div class="quiet-row loose-folder" role="listitem">
      <span class="loose-path meta" title={path}>
        {path}
      </span>
      <ul class="loose-sessions">
        {visible.map((r) => (
          <li key={r.key}>
            <Button variant="link" class="loose-open" type="button" onClick={r.open}>
              {r.name}
            </Button>
            <span class="meta">
              {' '}
              · {r.state} · {r.who} · {ago(l, r.at, now.value)}
            </span>
          </li>
        ))}
        {rows.length === 0 && <li class="meta">{tr('projects.looseEmpty')}</li>}
        {!all && rows.length > LOOSE_ROWS && (
          <li>
            <Button variant="link" type="button" onClick={() => setAll(true)}>
              {tr('projects.looseMore', { n: rows.length - LOOSE_ROWS })}
            </Button>
          </li>
        )}
      </ul>
    </div>
  );
}

/** Proyectos (spec 6): cards of the active ones, the quiet ones in a list, the removed ones apart. */
export function Projects() {
  const tr = t.value;
  const [q, setQ] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const adding = routeId.value === 'add';
  const match = (p: ProjectView) =>
    !q || p.name.toLowerCase().includes(q.toLowerCase()) || p.path.toLowerCase().includes(q.toLowerCase());
  // An app's project is listed by its app, never by Proyectos.
  const visible = projects.value.filter((p) => !p.hidden && !p.app && match(p));
  const space = visible.find((p) => p.space);
  const active = visible.filter((p) => !p.space && isActive(p));
  const quiet = visible.filter((p) => !p.space && !isActive(p)).sort((a, b) => b.lastActivity - a.lastActivity);
  const hidden = projects.value.filter((p) => p.hidden && !p.app && match(p));
  const first = !projectsPending.value && firstProjectCardShown(visible, q);
  const spaceOffer = (
    <SpaceOffer
      onCreated={(p) => {
        void loadProjects()
          .catch(() => {})
          .then(() => go('project', p.id));
      }}
    />
  );
  return (
    <Page
      class="bt-projects-page"
      width="wide"
      title={tr('projects.title')}
      actions={<Button variant="primary" size="sm" icon="plus" onClick={() => go('projects', 'add')}>{tr('projects.addOrClone')}</Button>}
      tools={<Field label={tr('projects.searchLabel')} hideLabel class="grow projects-search-slot"><Input placeholder={tr('projects.search')} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} /></Field>}
    >
      {first ? (
        <div class={`pgrid ${space ? 'space-row with-first' : 'first-project-row'}`}>
          {spaceOffer}
          {space && <ProjectCard p={space} />}
          <FirstProjectCard />
        </div>
      ) : (
        <>
          {spaceOffer}
          {space && (
            <div class="pgrid space-row">
              <ProjectCard p={space} />
            </div>
          )}
        </>
      )}
      {active.length > 0 && (
        <section class="mini-section">
          <h2 class="h2">{tr('projects.activeWeek')}</h2>
          <div class="pgrid">
            {active.map((p) => (
              <ProjectCard key={p.id} p={p} />
            ))}
          </div>
        </section>
      )}
      {quiet.length > 0 && (
        <section class="mini-section">
          <h2 class="h2">{tr('projects.quietN', { n: quiet.length })}</h2>
          <Sheet elevated={false} padded={false} class="quiet-list">
            {quiet.map((p) => (
              <QuietRow key={p.id} p={p} />
            ))}
          </Sheet>
        </section>
      )}
      {visible.length === 0 && !hidden.length && projectsPending.value && (
        <EmptyNotice status>{tr('rail.loadingProjects')}</EmptyNotice>
      )}
      {visible.length === 0 && !hidden.length && !projectsPending.value && !first && (
        <EmptyNotice
          action={!q ? <Button variant="link" type="button" onClick={() => go('projects', 'add')}>{tr('projects.addOrClone')}</Button> : undefined}
        >
          {q ? tr('projects.noMatch') : tr('screen.projectsEmpty')}
        </EmptyNotice>
      )}
      {hidden.length > 0 && (
        <section class="mini-section">
          <Button variant="link" class="hidden-link removed-link" type="button" ariaExpanded={showHidden} onClick={() => setShowHidden(!showHidden)}
          >
            {tr('projects.removedN', { n: hidden.length })}
          </Button>
          {showHidden && <span class="meta">{tr('projects.removedHint')}</span>}
          {showHidden && <RemovedList list={hidden} label={tr('projects.removedN', { n: hidden.length })} />}
        </section>
      )}
      <ForbiddenLine />
      <LooseLine />
      {adding && <AddDialog onClose={() => go('projects')} />}
    </Page>
  );
}
