import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ProjectView } from '../../../src/shared/api.ts';
import { INACTIVE_DAYS_DEFAULT, inactiveSessions } from '../../../src/shared/session-archive.ts';
import { api, ApiError } from '../api.ts';
import { openTrialSession } from '../automation.ts';
import { canWrite, cardWord, roomCounts, roomProjects, roomTeams, roomTiles, type RoomTeam, type RoomTile } from '../control-room.ts';
import { Button, Input } from '../design/primitives.tsx';
import { doingText } from '../doing.ts';
import { elapsed, money } from '../format.ts';
import { askDetail, linesOf, type RoomLine } from '../room-lines.ts';
import { roomTails, unwatchRoom, watchRoom } from '../room-tails.ts';
import { appState, go, now, t } from '../store.ts';
import { placeName, sessions } from '../sessions.ts';
import { stopTeam, teamOn } from '../team.ts';
import { showToast } from '../toast.ts';
import { toolTitle } from '../tool-tag.ts';
import { answerAsk, askPhrase, planOf, questionsOf } from './AskCard.tsx';
import { InactiveArchiveButton } from './InactiveArchive.tsx';
import type { OpenStop } from './SessionsColumn.tsx';

/**
 * The short box of a tile: a message to the session through the route its own box uses
 * (`api.sendMessage`, «ahora», the box's default), which also answers in words what it waits for.
 * It fails as that box does: in its words, keeping what was written.
 */
function TileBox({ tile }: { tile: RoomTile }): VNode {
  const tr = t.value;
  const [value, setValue] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const asks = tile.card?.kind === 'ask';
  const send = async (e: Event) => {
    e.preventDefault();
    const text = value.trim();
    if (!text || sending) return;
    setSending(true);
    setFailed(null);
    try {
      const got = await api.sendMessage(tile.id, text, 'now');
      setValue('');
      if (got && typeof got === 'object' && got.notSaved) showToast(tr('session.queuedNotSaved'));
    } catch (err) {
      setFailed(err instanceof ApiError && err.message === 'stopping' ? 'stopping' : '');
    } finally {
      setSending(false);
    }
  };
  return (
    <form class="bt-room-box" onSubmit={(e) => void send(e)}>
      <Input
        class="bt-room-box-input"
        type="text"
        value={value}
        placeholder={tr(asks ? 'sessions.room.answerOwn' : 'sessions.room.write')}
        aria-label={tr('sessions.room.writeTo', { name: tile.name })}
        onInput={(e) => setValue((e.target as HTMLInputElement).value)}
      />
      <Button type="submit" variant="ghost" size="sm" icon="send" class="bt-room-send" ariaLabel={tr('sessions.room.send')} disabled={sending || !value.trim()} />
      {failed !== null ? (
        <p class="ds-meta bt-room-box-error" role="alert">{failed === 'stopping' ? tr('session.stoppingNew') : tr('session.sendFailed')}</p>
      ) : null}
    </form>
  );
}

/**
 * What a tile that waits asks, short, to answer there (the «sesiones en vivo» mockup): a permission in
 * a sentence with what it works on and «Permitir una vez · Denegar · Ver el chat» («Permitir siempre»
 * small, when the tool has a rule); one single-choice question as a row of its options; a plan's first
 * lines with «Construir». Anything longer opens the chat; the box below always answers in words.
 */
function RoomAsk({ tile, open, onDone }: { tile: RoomTile; open: () => void; onDone: () => void }): VNode | null {
  const tr = t.value;
  const card = tile.card;
  if (card?.kind !== 'ask') return null;
  const { ask, session } = card;
  const reply = (a: Parameters<typeof answerAsk>[2]) => void answerAsk(session.id, ask, a, onDone);
  const seeChat = <Button variant="ghost" size="sm" onClick={open}>{tr('sessions.room.seeChat')}</Button>;
  if (ask.ask === 'permission') {
    const detail = askDetail(ask, session.cwd);
    return (
      <div class="bt-room-ask">
        <p class="bt-room-ask-what"><strong>{tr('ask.kind.permission')}:</strong> {askPhrase(ask, session.cwd)}</p>
        {detail ? <p class="bt-room-ask-code mono">{detail}</p> : null}
        <div class="bt-room-ask-actions">
          <Button variant="primary" size="sm" onClick={() => reply({ kind: 'permission', decision: 'allow' })}>{tr('ask.allowOnce')}</Button>
          <Button variant="secondary" size="sm" onClick={() => reply({ kind: 'permission', decision: 'deny' })}>{tr('ask.deny')}</Button>
          {seeChat}
          {ask.rule ? (
            <Button variant="link" size="sm" tip={tr('ask.alwaysRule', { rule: ask.rule })} onClick={() => reply({ kind: 'permission', decision: 'always' })}>{tr('sessions.room.allowAlways')}</Button>
          ) : null}
        </div>
      </div>
    );
  }
  if (ask.ask === 'question') {
    const questions = questionsOf(ask);
    const q = questions[0];
    const compact = questions.length === 1 && q && !q.multiSelect && (q.options ?? []).length > 0 && (q.options ?? []).length <= 6;
    return (
      <div class="bt-room-ask">
        <p class="bt-room-ask-what"><strong>{tr('ask.kind.question')}:</strong> {q?.question ?? askPhrase(ask, session.cwd)}</p>
        <div class="bt-room-ask-actions">
          {compact ? (q!.options ?? []).map((o) => (
            <Button key={o.label} variant="secondary" size="sm" tip={o.description} onClick={() => reply({ kind: 'question', answers: { [q!.question]: [o.label] } })}>{o.label}</Button>
          )) : null}
          {seeChat}
        </div>
      </div>
    );
  }
  const plan = planOf(ask).split('\n').filter((l) => l.trim()).slice(0, 3);
  return (
    <div class="bt-room-ask">
      <p class="bt-room-ask-what"><strong>{tr('ask.kind.plan')}:</strong></p>
      <p class="bt-room-ask-plan">{plan.join(' · ')}</p>
      <div class="bt-room-ask-actions">
        <Button variant="primary" size="sm" onClick={() => reply({ kind: 'plan', decision: 'build' })}>{tr('ask.build')}</Button>
        {seeChat}
      </div>
    </div>
  );
}

/** The last things a tile's session did, one per line, the newest last; until its tail arrives, what it does now. */
function RoomLines({ tile }: { tile: RoomTile }): VNode | null {
  const tr = t.value;
  const s = tile.session;
  const tail = roomTails.value[tile.id];
  let lines: RoomLine[] = tail ? linesOf(tail, s?.cwd ?? tile.projectPath) : [];
  if (!lines.length) {
    // Before its tail (or for a session with nothing yet): what it does now, in one line.
    if (tile.kind === 'outside') lines = [{ key: 'now', tag: tr('sessions.room.line.session'), text: tile.outsideWord ? tr(tile.outsideWord) : '', tone: 'ink' }];
    else if (s && !tile.idle) lines = [{ key: 'now', tag: s.activity ? toolTitle(s.activity.name, s.activity.name) : tr('sessions.room.line.thinks'), text: s.state === 'orphan' ? tr('running.orphanMeta') : doingText(s), tone: 'ink' }];
  }
  if (!lines.length) return null;
  return (
    <ol class="bt-room-lines" aria-label={tr('sessions.room.lines')}>
      {lines.map((l) => (
        <li key={l.key} class={`bt-room-line is-${l.tone}`}>
          <span class="bt-room-line-tag">{l.tag}</span>{l.text ? <span class="bt-room-line-text"> {l.text}</span> : null}
        </li>
      ))}
    </ol>
  );
}

/** Where a tile sits: alone, or in a team (its level, and the team's project to leave the tile's out when it is the same). */
interface Place { depth: number; teamProject: string | null }

/**
 * One tile: what the session is and how it goes; the one that waits, its question to answer there.
 * `level`: its title's heading level, under the room's (h3) or a team's (h4), or in the phone's strip (h2).
 */
export function RoomTileView({ tile, onOpen, level = 3, place = { depth: 0, teamProject: null } }: { tile: RoomTile; onOpen: OpenStop; level?: 2 | 3 | 4 | 5; place?: Place }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const nameRef = useRef<HTMLButtonElement>(null);
  const s = tile.session;
  const time = tile.since ? elapsed(lang, Math.max(0, now.value - tile.since)) : '';
  // An idle head of its team says it waits for those below it, as its row in the column does; one
  // that ended and is yours to read says when, in the column's own words («te toca»).
  const timeText = tile.idle ? (tile.answering ? tr('rail.state.waitingBelow', { n: tile.answering }) : tr('rail.state.idle'))
    : tile.waits && time ? tr('sessions.room.waitsFor', { time })
      : tile.done && time ? tr('sessions.room.doneFor', { time })
        : s?.state === 'orphan' ? tr('rail.state.orphan') : time;
  const tone = tile.waits ? 'amber' : tile.idle || tile.done ? 'neutral' : 'accent';
  const pulse = !tile.waits && (s?.state === 'running' || s?.state === 'starting' || tile.kind === 'outside');
  // In a team its coordinator is the team's title: a child says whom it answers to only deeper down,
  // and its project only when it is another.
  const sub = [
    place.teamProject !== tile.projectPath ? tile.projectName : '',
    tile.answersTo && (place.teamProject === null || place.depth > 1) ? tr('team.createdBy', { name: tile.answersTo }) : '',
    tile.answering ? tr(tile.answering === 1 ? 'sessions.room.answeringOne' : 'sessions.room.answeringN', { n: tile.answering }) : '',
  ].filter(Boolean).join(' · ');
  const open = () => (tile.trial && s ? openTrialSession(s) : onOpen(tile.kind, tile.id));
  const Title = level === 2 ? 'h2' : level === 5 ? 'h5' : level === 4 ? 'h4' : 'h3';
  return (
    <article class={`bt-room-tile${tile.waits ? ' is-waiting' : ''}`} aria-labelledby={`bt-room-${tile.key}`}>
      <header class="bt-room-tile-head">
        <span class={`bt-room-dot bt-inbox-dot bt-inbox-dot--${tone}${pulse ? ' is-ring' : ''}`} aria-hidden="true" />
        <Title class="bt-room-tile-title" id={`bt-room-${tile.key}`}>
          {place.depth > 0 ? <span class="bt-room-tile-level" aria-hidden="true">↳ </span> : null}
          <button ref={nameRef} type="button" class="bt-room-tile-name" aria-label={tr('sessions.room.openSession', { name: tile.name })} onClick={open}>{tile.name}</button>
        </Title>
        {timeText ? <span class="ds-meta ds-tnum bt-room-tile-time">{timeText}</span> : null}
      </header>
      {sub ? <p class="ds-meta bt-room-tile-sub">{sub}</p> : null}
      {tile.answering > 0 && teamOn(tile.id) ? <Button variant="link" size="sm" tip={tr('team.stopNote')} onClick={() => void stopTeam(tile.id)}>{tr('team.stop')}</Button> : null}
      {/* The batch is the person's, like archiving one: the team's switch is not asked. */}
      {sessions.value.some((x) => x.parentId === tile.id) ? (
        <InactiveArchiveButton parents={[tile.id]} variant="link" tip={tr('inactive.daughtersTip')} />
      ) : null}
      {tile.waits && tile.card?.kind === 'ask' ? (
        // Answered, the question goes: the keyboard stays on this tile, never on the page.
        <RoomAsk tile={tile} open={open} onDone={() => nameRef.current?.focus()} />
      ) : tile.waits ? (
        <div class="bt-room-ask"><p class="bt-room-ask-what"><strong>{tile.outsideWord ? tr(tile.outsideWord) : tr(cardWord(tile.card, tile.cap))}</strong></p></div>
      ) : null}
      {!(tile.waits && tile.card?.kind === 'ask') ? <RoomLines tile={tile} /> : null}
      {s && !tile.trial ? (
        <footer class="bt-room-tile-foot">
          {/* Only where the session can be written to: not finishing outside Battuta, nor open there too. */}
          {canWrite(tile) ? <TileBox tile={tile} /> : <span class="bt-room-box-none" />}
          {s.totalCostUsd > 0 ? <span class="ds-meta ds-tnum bt-room-cost">{money(lang, s.totalCostUsd)}</span> : null}
        </footer>
      ) : null}
    </article>
  );
}

/** «× project»: back to every project, with the keyboard on the room's title (the chip is gone). */
function ProjectChip({ project }: { project: ProjectView }): VNode {
  const tr = t.value;
  const clear = () => {
    go('sessions');
    requestAnimationFrame(() => (document.querySelector('.bt-room-title, .bt-room-strip-head') as HTMLElement | null)?.focus());
  };
  return (
    <button type="button" class="bt-room-chip" aria-label={tr('sessions.room.allProjects', { name: placeName(project) })} onClick={clear}>
      <span aria-hidden="true">×</span> {placeName(project)}
    </button>
  );
}

/** While on screen, `owner` follows the tails of these tiles' sessions (room-tails.ts). */
function useRoomTails(tiles: readonly RoomTile[]): void {
  const owner = useRef(Symbol('room-owner'));
  const ids = tiles.filter((x) => x.kind === 'session').map((x) => x.id);
  const outside = tiles.filter((x) => x.kind === 'outside').map((x) => x.id);
  const key = `${ids.join(',')}|${outside.join(',')}`;
  useEffect(() => { watchRoom(ids, outside, owner.current); }, [key]);
  useEffect(() => () => unwatchRoom(owner.current), []);
}

/** A count on the room's head: a dot of its colour and its words, as the mockup's chips. */
const Count = ({ tone, children }: { tone: 'amber' | 'neutral' | 'accent'; children: string }) => (
  <span class="bt-room-count"><span class={`bt-inbox-dot bt-inbox-dot--${tone}`} aria-hidden="true" />{children}</span>
);

/** What waits (amber), what ended and is yours to read (grey) and what works (accent). */
function Counts({ waiting, done, working }: { waiting: number; done: number; working: number }): VNode {
  const tr = t.value;
  return (
    <>
      {waiting > 0 ? <Count tone="amber">{tr(waiting === 1 ? 'sessions.waitingOne' : 'sessions.waitingN', { n: waiting })}</Count> : null}
      {done > 0 ? <Count tone="neutral">{tr(done === 1 ? 'sessions.room.doneOne' : 'sessions.room.doneN', { n: done })}</Count> : null}
      {working > 0 ? <Count tone="accent">{tr(working === 1 ? 'sessions.room.workingOne' : 'sessions.room.workingN', { n: working })}</Count> : null}
    </>
  );
}

/**
 * A team: its coordinator's tile heads the tree, its children indented under it. When that tile is
 * not in this column (the coordinator is of another project), the team says its name in a title, which
 * opens the coordinator's session.
 */
function TeamView({ team, onOpen, level = 3, teamProject }: { team: RoomTeam; onOpen: OpenStop; level?: 3 | 4; teamProject?: string }): VNode {
  const tr = t.value;
  const head = team.coordinator!;
  const roots = nest(team.members);
  const shown = roots.some((n) => n.tile.id === head.id);
  const Title = level === 3 ? 'h3' : 'h4';
  return (
    <li class="bt-room-team">
      {shown ? null : (
        <Title class="bt-room-group-title">
          <button type="button" class="bt-room-group-name" aria-label={tr('sessions.room.openSession', { name: head.name })} onClick={() => onOpen('session', head.id)}>{head.name}</button>
          {' · '}{tr('sessions.room.groupRest')}
        </Title>
      )}
      <RoomNodes nodes={roots} level={shown ? level : (level === 3 ? 4 : 5)} teamProject={teamProject ?? head.projectPath} onOpen={onOpen} />
    </li>
  );
}

interface RoomNode { tile: RoomTile; depth: number; kids: RoomNode[] }

/** The members in tree order, into nested nodes: each under the one before it with a lower depth. */
function nest(members: readonly { tile: RoomTile; depth: number }[]): RoomNode[] {
  const roots: RoomNode[] = [];
  const stack: RoomNode[] = [];
  for (const m of members) {
    const node: RoomNode = { tile: m.tile, depth: m.depth, kids: [] };
    while (stack.length && stack[stack.length - 1]!.depth >= m.depth) stack.pop();
    (stack.length ? stack[stack.length - 1]!.kids : roots).push(node);
    stack.push(node);
  }
  return roots;
}

/** A list of tiles, each with its children indented under it, as the room's tree. */
function RoomNodes({ nodes, level, teamProject, onOpen, nested = false }: { nodes: RoomNode[]; level: 3 | 4 | 5; teamProject: string; onOpen: OpenStop; nested?: boolean }): VNode {
  return (
    <ul class={nested ? 'bt-room-kids' : 'bt-room-children'} role="list">
      {nodes.map((n) => (
        <li key={n.tile.key}>
          <RoomTileView tile={n.tile} onOpen={onOpen} level={level} place={{ depth: n.depth, teamProject }} />
          {n.kids.length ? <RoomNodes nodes={n.kids} level={level} teamProject={teamProject} onOpen={onOpen} nested /> : null}
        </li>
      ))}
    </ul>
  );
}

/** A column's teams, one after another: the room's stack, inside a project or alone. */
function RoomStack({ tiles, level, teamProject, onOpen }: { tiles: readonly RoomTile[]; level: 3 | 4; teamProject: string; onOpen: OpenStop }): VNode {
  return (
    <ul class="bt-room-stack" role="list">
      {roomTeams(tiles).map((team) => team.coordinator
        ? <TeamView key={team.coordinator.id} team={team} onOpen={onOpen} level={level} teamProject={teamProject} />
        : <li key={team.members[0]!.tile.key}><RoomTileView tile={team.members[0]!.tile} onOpen={onOpen} level={level} place={{ depth: 0, teamProject }} /></li>)}
    </ul>
  );
}

/**
 * The control room (issue 189), Sesiones with nothing chosen: the board, a column per project in
 * the room's order (the project where something waits goes first), each with its own teams: a
 * coordinator and those that answer to it, each at its level, and a loose session alone. A project
 * chosen shows only its column, without its head, with «× project» back to all and a link to its page.
 */
export function ControlRoom({ project, onOpen }: { project: ProjectView | null; onOpen: OpenStop }): VNode {
  const tr = t.value;
  const tiles = roomTiles(project?.path ?? null);
  useRoomTails(tiles);
  const n = roomCounts(tiles);
  const columns = roomProjects(tiles);
  const coordinators = roomTeams(tiles).flatMap((team) => (team.coordinator ? [team.coordinator.id] : []));
  return (
    <section class="bt-room" aria-labelledby="bt-room-title">
      <header class="bt-room-head">
        <h2 class="ds-col-title bt-room-title" id="bt-room-title" tabIndex={-1}>{tr('sessions.room.title')}</h2>
        {project ? <ProjectChip project={project} /> : null}
        <span class="bt-room-counts"><Counts waiting={n.waiting} done={n.done} working={n.working} /></span>
        {coordinators.length ? <InactiveArchiveButton parents={coordinators} variant="link" tip={tr('inactive.daughtersTip')} /> : null}
        {project ? (
          <a class="ds-btn ds-btn--link ds-btn--sm bt-room-open-project" href={`#/project/${encodeURIComponent(project.id)}`}>{tr('sessions.room.openProject')} ↗</a>
        ) : null}
      </header>
      {tiles.length === 0 ? (
        <p class="ds-meta bt-room-empty">{project ? tr('sessions.room.emptyProject', { name: placeName(project) }) : tr('sessions.room.empty')}</p>
      ) : project ? (
        <RoomStack tiles={tiles} level={3} teamProject={project.path} onOpen={onOpen} />
      ) : (
        <div class="bt-room-board">
          {columns.map((col, i) => (
            <section class="bt-room-col" aria-labelledby={`bt-room-col-${i}`}>
              <header class="bt-room-col-head">
                <h3 class="bt-room-col-title" id={`bt-room-col-${i}`}>{col.name}</h3>
                <span class="bt-room-col-counts"><Counts waiting={col.counts.waiting} done={col.counts.done} working={col.counts.working} /></span>
              </header>
              <RoomStack tiles={col.tiles} level={4} teamProject={col.path} onOpen={onOpen} />
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

/** On a phone, the room as a strip that is swiped, above the column; with a project chosen, only it. */
export function RoomStrip({ project, onOpen }: { project: ProjectView | null; onOpen: OpenStop }): VNode | null {
  const tr = t.value;
  const tiles = roomTiles(project?.path ?? null);
  useRoomTails(tiles);
  if (!tiles.length && !project) return null;
  // The teams one after another, each tile with its level mark: the strip has no room for titles.
  const teams = roomTeams(tiles);
  const flat = teams.flatMap((team) => team.members.map((m) => ({ ...m, teamProject: team.coordinator?.projectPath ?? null })));
  const coordinators = teams.flatMap((team) => (team.coordinator ? [team.coordinator.id] : []));
  const archive = coordinators.length && inactiveSessions(sessions.value, INACTIVE_DAYS_DEFAULT, now.value, coordinators).length > 0
    ? <InactiveArchiveButton parents={coordinators} variant="link" tip={tr('inactive.daughtersTip')} />
    : null;
  return (
    <div class="bt-room-strip-wrap">
      {project || archive ? (
        <div class="bt-room-strip-head" tabIndex={-1}>
          {project ? <ProjectChip project={project} /> : null}
          {project ? <a class="ds-btn ds-btn--link ds-btn--sm bt-room-open-project" href={`#/project/${encodeURIComponent(project.id)}`}>{tr('sessions.room.openProject')} ↗</a> : null}
          {archive}
        </div>
      ) : null}
      {flat.length ? (
        <ul class="bt-room-strip" role="list" aria-label={tr('sessions.room.strip')}>
          {flat.map((m) => <li key={m.tile.key}><RoomTileView tile={m.tile} onOpen={onOpen} level={2} place={{ depth: m.depth, teamProject: m.teamProject }} /></li>)}
        </ul>
      ) : (
        <p class="ds-meta bt-room-empty">{tr('sessions.room.emptyProject', { name: project!.name })}</p>
      )}
    </div>
  );
}
