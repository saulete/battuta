import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { coordinatedFor, coordinatorsFor, groupsByProject, matchesPick } from '../../coordination.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button, Input } from '../../design/primitives.tsx';
import { projectName, sessions } from '../../sessions.ts';
import { go, t } from '../../store.ts';
import { setParent, type MenuView } from './shared.ts';

/**
 * A trial whose session is not in the lists: its draft and card are in that session, which is in
 * the trash (restoring it brings them back) or gone. Said, with the way to the trash, never «not found».
 */
export function TrialOwnerAway({ owner }: { owner: string }) {
  const tr = t.value;
  const [trashed, setTrashed] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void api.trash().then(
      (list) => { if (live) setTrashed(list.some((e) => e.sessionId === owner)); },
      () => { if (live) setTrashed(false); },
    );
    return () => { live = false; };
  }, [owner]);
  if (trashed === null) return null;
  return (
    <div class="bt-empty-pane" role="status">
      <p class="ds-meta">
        {tr(trashed ? 'builder.trial.ownerTrashed' : 'builder.trial.ownerGone')}
        {trashed ? (
          <>
            {' '}
            <Button variant="link" type="button" onClick={() => go('settings', 'trash')}>
              {tr('settings.trash')}
            </Button>
          </>
        ) : null}
      </p>
    </div>
  );
}

/** One session in the list to pick from: its name and, on the same line, a short state. */
interface PickEntry { label: string; run?: () => void; off?: boolean; state?: string }

export function SessionPick({
  s,
  view,
  back,
  close,
}: {
  s: SessionSummary;
  view: Exclude<MenuView, 'main'>;
  back: () => void;
  close: () => void;
}): VNode {
  const tr = t.value;
  const [q, setQ] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // Explicitly, not only `autoFocus`: the framework does not always honour it after a re-render.
  useEffect(() => { search.current?.focus(); }, []);
  const all = sessions.value;
  /** A session to pick, with a short state on the same line («ahora», «ya le responde»). */
  const pick = (x: SessionSummary): PickEntry =>
    view === 'reply-to'
      ? x.id === s.parentId
        ? { label: x.name, off: true, state: tr('life.current') }
        : { label: x.name, run: () => void setParent(s, x) }
      : (() => {
          if (x.parentId === s.id) return { label: x.name, off: true, state: tr('life.alreadyMine') };
          const boss = x.parentId ? all.find((y) => y.id === x.parentId) : undefined;
          return {
            label: x.name,
            ...(boss ? { state: tr('life.answersTo', { name: boss.name }) } : {}),
            run: () => void setParent(x, s, true),
          };
        })();

  const candidates = view === 'reply-to' ? coordinatorsFor(s, all) : coordinatedFor(s, all);
  const found = candidates.filter((x) => matchesPick(x.name, projectName(x.projectPath), q));
  const groups = groupsByProject(s.projectPath, found);
  const named = groups.length > 1 || (groups[0] !== undefined && groups[0].path !== s.projectPath);
  const title = tr(view === 'reply-to' ? 'life.replyToTitle' : 'life.coordinateTitle');
  const choose = (m: PickEntry) => {
    close();
    m.run?.();
  };
  const items = () => [...(list.current?.querySelectorAll<HTMLButtonElement>('.menu-item:not([disabled])') ?? [])];
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items()[0]?.focus();
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = groups.flatMap((g) => g.items.map(pick)).find((m) => !m.off);
      if (first) choose(first);
    }
  };

  return (
    <div class="pick-body">
      <span class="menu-info">{title}</span>
      <button type="button" class="menu-item" onClick={back}>
        {tr('life.back')}
      </button>
      {candidates.length === 0 ? (
        <>
          <span class="menu-sep" />
          <span class="menu-info">{tr('life.noCandidates')}</span>
        </>
      ) : (
        <>
          <label class="model-search pick-search">
            <DesignIcon name="search" size={13} />
            <span class="visually-hidden">{tr('life.pickSearch')}</span>
            <Input
              ref={search}
              type="search"
              value={q}
              autoFocus
              placeholder={tr('life.pickSearch')}
              onInput={(e) => setQ((e.target as HTMLInputElement).value)}
              onKeyDown={onKey}
            />
          </label>
          <span class="visually-hidden" role="status" aria-live="polite">
            {tr(found.length === 1 ? 'life.pickCountOne' : 'life.pickCount', { n: found.length })}
          </span>
          <div ref={list} class="pick-list" role="group" aria-label={title}>
            {groups.map((g) => (
              <div
                key={g.path}
                class="pick-group"
                role={named ? 'group' : undefined}
                aria-label={named ? projectName(g.path) : undefined}
              >
                {named ? <span class="menu-group">{projectName(g.path)}</span> : null}
                {g.items.map((x) => {
                  const m = pick(x);
                  return (
                    <button
                      key={x.id}
                      type="button"
                      class="menu-item"
                      disabled={m.off}
                      onClick={() => choose(m)}
                    >
                      {m.label}
                      {m.state ? <span class="menu-state">{m.state}</span> : null}
                    </button>
                  );
                })}
              </div>
            ))}
            {found.length === 0 ? <span class="menu-info">{tr('life.pickNone')}</span> : null}
          </div>
        </>
      )}
    </div>
  );
}
