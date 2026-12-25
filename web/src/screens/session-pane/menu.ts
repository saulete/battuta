import type { AutomationKind, RoutineView, SessionSummary } from '../../../../src/shared/api.ts';
import type { T } from '../../../../src/shared/i18n/t.ts';
import { api } from '../../api.ts';
import { assistantName, assistantOff, can } from '../../assistants.ts';
import { automateWords, automationAvailable, kindsOn, newAutomationDraft, sendProposeRequest } from '../../automation.ts';
import { NEW_NOTE, NEW_WORD } from '../../builder/automate-kinds.ts';
import { openChatFind } from '../../components/chat/index.ts';
import { laterFor } from '../../components/composer/session-state.ts';
import { gitPillLabel, type GitPillState } from '../../components/GitPill.tsx';
import type { MenuEntry } from '../../components/Menu.tsx';
import { archiveSession, closeSession, deleteSession, renaming, stopOrphan } from '../../components/SessionActions.tsx';
import { coordinatedFor, coordinatorsFor } from '../../coordination.ts';
import { inWorktree } from '../../format.ts';
import { isOn, tabOn, officeKey } from '../../modules.ts';
import { pinEntry } from '../../pins.ts';
import { handOffEntry } from '../../session-handoff.ts';
import { sessionDone, sessionLater } from '../../session-turn-actions.ts';
import { isBusy, sessions } from '../../sessions.ts';
import { go, type Tab } from '../../store.ts';
import { setTeam, stopTeam, teamOn } from '../../team.ts';
import { showToast } from '../../toast.ts';
import { noRemote, remote, setParent, type MenuView } from './shared.ts';

/** What the entries of the session's «···» menu act on: the session, its relations and the screen's actions. */
export interface SessionMenuContext {
  s: SessionSummary;
  tr: T;
  routine: RoutineView | undefined;
  coordinator: SessionSummary | undefined;
  /** Its last turn is «para ver»: «Para luego» and «Listo» are here, with no strip over the chat saying it finished. */
  toSee: boolean;
  /** A phone: «Buscar en el chat» is here, so the header keeps its room for the state. */
  phone: boolean;
  /** Opens the Automate tab of the session (the screen keeps it: the header's marks use it too). */
  openAutomate: () => void;
  onSelectWork: (tab: Tab) => void;
  onOpenSession: (id: string) => void;
  onHandedOut?: (outsideId: string) => void;
  openTaskPanel: () => void;
  setMenu: (view: MenuView) => void;
}

/** «Automatizar»: ask the assistant for a proposal, or start a draft of each kind that is on. */
function automateEntries({ s, tr, openAutomate }: SessionMenuContext): MenuEntry[] {
  const proposeAutomation = async () => {
    try {
      const went = await sendProposeRequest(s);
      openAutomate();
      showToast(tr(went === 'queued' ? 'routines.convertQueued' : 'routines.convertSent', { name: s.name }));
    } catch (e) {
      showToast(automateWords(e));
    }
  };
  const newAutomation = async (kind: AutomationKind) => {
    try {
      if (await newAutomationDraft(s, kind)) openAutomate();
    } catch (e) {
      showToast(automateWords(e));
    }
  };
  const proposeOn = s.status === 'open' && can(s, 'routines') && !assistantOff(s);
  const whyOff = s.status !== 'open' ? tr('builder.automate.closed') : tr('session.automateNoAssistant');
  return group(tr('session.menuGroup.automate'), [
    proposeOn
      ? { label: tr('session.automatePropose'), tip: tr('session.automateProposeNote'), run: () => void proposeAutomation() }
      : { label: tr('session.automatePropose'), off: true, tip: whyOff },
    ...kindsOn().map((k): MenuEntry => ({
      label: tr(NEW_WORD[k]),
      tip: tr(NEW_NOTE[k]),
      run: () => void newAutomation(k),
    })),
  ]);
}

/** A group of the menu under its caption: its first entry opens it (a line and the caption); empty, nothing. */
const group = (heading: string, list: MenuEntry[]): MenuEntry[] => list.map((m, i) => (i === 0 ? { ...m, sep: true, heading } : m));

/** «Trabajar con otras»: who it answers to, whom it coordinates, its helpers, and the task made of it. */
function othersEntries({ s, tr, coordinator, onOpenSession, openTaskPanel, setMenu }: SessionMenuContext): MenuEntry[] {
  const all = sessions.value;
  return group(tr('session.menuGroup.others'), [
    ...(coordinator ? [{ label: tr('life.toMother', { name: coordinator.name }), run: () => onOpenSession(coordinator.id) }] : []),
    // Only with another session to answer to, or to coordinate.
    ...(coordinatorsFor(s, all).length ? [{ label: tr('life.replyTo'), tip: tr('life.replyToNote'), run: () => setMenu('reply-to') }] : []),
    ...(s.parentId ? [{ label: tr('life.stopReplying'), run: () => void setParent(s, null) }] : []),
    ...(coordinatedFor(s, all).length ? [{ label: tr('life.coordinate'), tip: tr('life.coordinateNote'), run: () => setMenu('coordinate') }] : []),
    { label: tr(teamOn(s.id) ? 'team.switchOff' : 'team.switchOn'), tip: tr('team.switchNote'), run: () => void setTeam(s.id, !teamOn(s.id)) },
    ...(teamOn(s.id) && all.some((x) => x.parentId === s.id && x.status === 'open') ? [{ label: tr('team.stop'), tip: tr('team.stopNote'), run: () => void stopTeam(s.id) }] : []),
    ...convertEntry(s, tr, openTaskPanel),
  ]);
}

/** «Convertir esta sesión en tarea»: the task links it and takes its project and agent. */
const convertEntry = (s: SessionSummary, tr: T, run: () => void): MenuEntry[] =>
  isOn('tasks') && s.origin !== 'routine' ? [{ label: tr('tasks.convert.menu'), tip: tr('tasks.convert.tip'), run }] : [];

/**
 * The entries of the session's «···» menu, by its state: orphan, closed, a routine's run or open.
 * An open one's in groups, all in sight: this session, working with others, Automatizar and taking it
 * elsewhere; its life (Cerrar, Archivar, Borrar) is the menu's foot, always in sight, each saying what
 * it does. What does not apply is left out.
 */
export function sessionMenuItems(ctx: SessionMenuContext): MenuEntry[] {
  const { s, tr, routine, toSee, phone, onSelectWork, onHandedOut, openTaskPanel } = ctx;
  const busy = isBusy(s);
  const rename: MenuEntry = { label: tr('life.rename'), run: () => { renaming.value = s.id; } };
  const find: MenuEntry[] = phone ? [{ label: tr('session.find.open'), run: () => openChatFind(s.id) }] : [];
  const seen: MenuEntry[] = toSee
    ? [{ label: tr('card.later'), run: () => void sessionLater(s) }, { label: tr('card.done'), run: () => void sessionDone(s) }]
    : [];
  const automate = automationAvailable(s) ? automateEntries(ctx) : [];
  const instructions: MenuEntry[] =
    inWorktree(s) && !s.alsoOutside && tabOn('instructions')
      ? [{
          label: tr('tabs.instructions'),
          run: () => onSelectWork('instructions'),
        }]
      : [];
  if (s.state === 'orphan') {
    return [
      { label: tr('life.stopAndResumeMenu'), tip: tr('life.restWhenDone'), run: () => stopOrphan(s) },
      ...seen,
      ...find,
    ];
  }
  if (s.status !== 'open') {
    return [
      { label: tr('life.reopen'), run: () => void (s.status === 'archived' ? api.unarchive(s.id) : api.reopen(s.id)) },
      rename,
      ...find,
      ...convertEntry(s, tr, openTaskPanel),
      ...instructions,
      ...(s.origin === 'routine' ? [] : automate),
      ...(s.status === 'archived' ? [] : [{ label: tr('life.archive'), tip: tr('life.archiveClosedNote'), note: true, run: () => archiveSession(s), foot: true }]),
      { label: tr('life.delete'), tip: tr('life.deleteNote'), note: true, run: () => deleteSession(s), danger: true, foot: true },
    ];
  }
  const life: MenuEntry[] = [
    { label: tr(busy ? 'life.closeSessionDots' : 'life.closeSession'), tip: tr('life.closeNote'), note: true, run: () => closeSession(s), foot: true },
    { label: tr(busy ? 'life.archiveDots' : 'life.archive'), tip: tr('life.archiveNote'), note: true, run: () => archiveSession(s), foot: true },
    { label: tr('life.delete'), off: true, tip: tr('life.onlyClosedHint'), note: true, foot: true },
  ];
  const remoteItem: MenuEntry[] =
    noRemote.has(s.id) || s.alsoOutside || !can(s, 'remoteControl')
      ? []
      : assistantOff(s)
        ? [{ label: tr('remote.open'), off: true, tip: tr('session.assistantOffNote', { assistant: assistantName(s) }) }]
        : [
            s.remoteUrl
              ? { label: tr('remote.offLong'), run: () => void remote(s, false) }
              : { label: tr('remote.open'), run: () => void remote(s, true) },
          ];
  if (s.origin === 'routine') {
    return [
      ...seen,
      { label: tr('life.toRoutine', { name: routine?.name ?? '—' }), run: () => go('routines', `r-${s.routineId}`) },
      ...find,
      ...instructions,
      ...life,
    ];
  }
  return [
    ...seen,
    ...group(tr('session.menuGroup.this'), [
      rename,
      pinEntry(s),
      { label: tr('life.scheduleMessage'), run: () => { requestAnimationFrame(() => laterFor.open?.()); } },
      ...find,
      ...instructions,
    ]),
    ...othersEntries(ctx),
    ...automate,
    ...group(tr('session.menuGroup.elsewhere'), [
      ...remoteItem,
      ...(s.handOff === 'ide' || isOn('terminal') ? [handOffEntry(s, onHandedOut)] : []),
    ]),
    ...life,
  ];
}

/** With no room for it on the header's second line, the git pill is the first entry of «···», opening the same panel. */
export function withGitEntry(list: MenuEntry[], git: GitPillState | null, gitInMenu: boolean, tr: T, openGit: () => void): MenuEntry[] {
  return git && gitInMenu
    ? [{ label: `${tr(officeKey('tabs.git', 'tabs.gitOffice'))}: ${gitPillLabel(git.w, tr)}`, run: openGit }, ...list.map((m, i) => (i === 0 ? { ...m, sep: true } : m))]
    : list;
}
