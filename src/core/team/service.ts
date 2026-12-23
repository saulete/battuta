import type { AskView, SessionSummary } from '../../shared/api.ts';
import type { TeamLimits, TeamSettings, TeamView } from '../../shared/team.ts';
import type { Settings } from '../prefs.ts';
import { isActiveChild, limitsOf } from './limits.ts';
import { createDaughter, type TeamCreateInput, type TeamCreateResult, type TeamLaunch } from './create.ts';
import { answerAsk, askToRead, asksOf, type AnswerDeps, type TeamTextKey } from './answer.ts';
import { archiveDaughter, closeDaughter, type LifecycleDeps, type TeamEndResult } from './lifecycle.ts';
import { teamActivity } from './record.ts';
import type { ActivityEvent } from '../../shared/activity.ts';
import type { AskAnswer } from '../sessions.ts';
import type { WorktreeView } from '../worktrees.ts';
import { TeamStore } from './store.ts';
import { scrubClientText } from '../../shared/client-error.ts';

export interface TeamDeps {
  /** The person's settings, changed in place; `save` writes settings.json. */
  settings: Settings;
  save: () => Promise<void>;
  /** Battuta's sessions, as the page lists them. */
  sessions: () => SessionSummary[];
  session: (id: string) => SessionSummary | null;
  /** Makes the session, with every check of a launch (assistant, model, folder, trust). */
  launch: (opts: TeamLaunch) => Promise<string>;
  /** Writes a notice in a daughter's chat. */
  note: (id: string, text: string) => void;
  /** Battuta's words for the tool and the chat. */
  text: (key: TeamTextKey, vars?: Record<string, string>) => string;
  /** The project's worktrees, to accept one that exists and let go of one that does not. */
  worktrees?: (projectPath: string) => Promise<WorktreeView[]>;
  /** Writes to a coordinator as another session (an ask of a daughter, spec 6). */
  send: (to: string, text: string, from: string) => Promise<unknown>;
  /**
   * The turn a session has open now, as trace and root span, for a daughter's first trace to link to
   * (never a parent: that cannot cross a trace). Null when it has none, or Trazas is off.
   */
  turnLink?: (sessionId: string) => { traceId: string; spanId: string } | null;
  /** The messages cap between a coordinator and its daughters. */
  cap: { spend: (id: string) => boolean; refund: (id: string) => void };
  /** Answers a card of a daughter, as the person's route does. */
  answer: (childId: string, askId: string, a: AskAnswer) => Promise<{ ruleId?: string }>;
  /** Attributes a «Permitir siempre» rule to the coordinator. */
  attributeRule: (ruleId: string, by: { id: string; name: string }) => Promise<unknown>;
  /** Stops a daughter's turn without closing it (spec 6, phase 3). */
  interrupt: (id: string) => Promise<void>;
  /** Closes a daughter, as the person's route does: its turn ends and the worktree rule runs. */
  close: (id: string) => Promise<void>;
  /** Archives a daughter: closed and out of the lists, with the same worktree rule. */
  archive: (id: string) => Promise<void>;
  now?: () => number;
  /**
   * A coordinator's answer or ending was recorded: the page reads the team again to show the
   * daughter's Activity. It runs after the record, which a close writes once its worktree rule ran.
   */
  changed?: () => void;
}

/** What trust let one session do within this time is one line of its Activity. */
const TRUSTED_GROUP_MS = 10 * 60_000;
/** What Ajustes may change of the team. */
export interface TeamSettingsPatch {
  defaultOn?: boolean;
  childrenPerSession?: number;
  openChildren?: number;
  depth?: number;
}

/**
 * The house of the team (spec 6, phase 3): the switch of each session, the brakes Ajustes sets, and
 * the record of what a coordinator answered. Everything outside the folder goes through here.
 */
export class Team {
  private readonly store: TeamStore;
  private readonly d: TeamDeps;

  constructor(file: string, d: TeamDeps) {
    this.store = new TeamStore(file);
    this.d = d;
  }

  async load(): Promise<void> { await this.store.load(); }

  /**
   * Whether this session may create daughters and answer theirs. An explicit switch wins; without one,
   * only a session of the person born after Ajustes turned the default on. Off by default.
   */
  enabled(id: string): boolean {
    const own = this.store.get(id)?.enabled;
    if (own !== undefined) return own;
    const team = this.d.settings.team;
    if (!team.defaultOn) return false;
    const s = this.d.session(id);
    return !!s && s.origin === 'battuta' && s.createdAt >= (team.defaultSince ?? Infinity);
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const e = this.store.get(id) ?? {};
    this.store.set(id, { ...e, enabled, ...(enabled ? { stoppedAt: null } : {}) });
    await this.store.flush();
  }

  /**
   * A daughter asks: its coordinator is told, if its team is on, it is open and the message cap has
   * room. At the cap, closed or off, nothing is sent: the request stays in Te toca for the person.
   */
  async notifyAsk(childId: string, ask: AskView): Promise<void> {
    const child = this.d.session(childId);
    const parentId = child?.parentId;
    if (!child || !parentId || !this.enabled(parentId)) return;
    const parent = this.d.session(parentId);
    if (!parent || parent.status !== 'open' || parent.state === 'orphan' || parent.alsoOutside) return;
    const what = askToRead(ask);
    const text = `A daughter asks for ${ask.ask === 'permission' ? 'permission' : ask.ask === 'plan' ? 'a plan approval' : 'an answer'}: «${child.name}» · ${what} (request ${ask.id}). Answer it with answer_ask, or leave it to the person.`;
    if (!this.d.cap.spend(parentId)) return;
    try { await this.d.send(parentId, text, child.name); } catch { this.d.cap.refund(parentId); }
  }

  /** The daughters of this coordinator that the brakes count now: active ones. */
  activeChildren(parentId: string): SessionSummary[] { return this.d.sessions().filter((x) => x.parentId === parentId && isActiveChild(x)); }

  /** Active daughters of every coordinator of the person: the global brake's count. */
  activeCount(): number { return this.d.sessions().filter((x) => x.parentId && isActiveChild(x)).length; }

  /** What a coordinator answered for a daughter, newest last (bounded). */
  answers(id: string) { return this.store.answers(id); }

  /** Those answers and endings as Activity events, for the Activity tab of the daughter. */
  activity(id: string): ActivityEvent[] { return teamActivity(id, this.store.answers(id), this.store.actions(id)); }

  /**
   * A page's program a session approved itself, with no card, because it could run it (bypass, or a
   * rule that covers it; spec 6, «Páginas»): said in its own Activity, by it.
   */
  recordOwnApproval(id: string, what: string): void {
    const s = this.d.session(id);
    const at = (this.d.now ?? Date.now)();
    this.store.record(id, { ask: `page-source:${at}`, kind: 'permission', what: scrubClientText(what, 500), option: 'own', by: { id, name: s?.name ?? id }, bypass: s?.permissionMode === 'bypassPermissions', at });
    this.d.changed?.();
  }

  /**
   * What «Confiar en lo que hago en mi ordenador» let this session do without a card (spec 6): said in
   * its own Activity, grouped, so a session that writes fifty files leaves one line, not fifty. A new
   * line after ten minutes without one, or after another kind of answer.
   */
  recordTrusted(id: string, what: string): void {
    const at = (this.d.now ?? Date.now)();
    const last = this.store.answers(id).at(-1);
    const s = this.d.session(id);
    if (last?.option === 'trusted' && at - last.at < TRUSTED_GROUP_MS) {
      this.store.replaceLast(id, { ...last, what: scrubClientText(what, 500), count: (last.count ?? 1) + 1, at });
    } else {
      this.store.record(id, { ask: `trusted:${at}`, kind: 'permission', what: scrubClientText(what, 500), option: 'trusted', by: { id, name: s?.name ?? id }, bypass: false, at });
    }
    this.d.changed?.();
  }

  /** The pending asks of a daughter, for answer_ask's listing. */
  asks(parentId: string, to: string) { return asksOf(this.answerDeps(), parentId, to); }

  /** Answers one ask of a daughter, records it and attributes «Permitir siempre» (spec 6, phase 3). */
  async answer(parentId: string, to: string, askId: string, a: AskAnswer) { return answerAsk(this.answerDeps(), parentId, to, askId, a); }

  /** Closes a direct daughter and records it in its Activity (spec 6, phase 3). */
  async closeSession(parentId: string, to: string): Promise<TeamEndResult> { return closeDaughter(this.lifecycleDeps(), parentId, to); }

  /** Archives a direct daughter and records it in its Activity (spec 6, phase 3). */
  async archiveSession(parentId: string, to: string): Promise<TeamEndResult> { return archiveDaughter(this.lifecycleDeps(), parentId, to); }

  private answerDeps(): AnswerDeps { return { ...this.d, enabled: (id) => this.enabled(id), limits: () => this.limits(), record: (id, a) => { this.store.record(id, a); this.d.changed?.(); } }; }

  private lifecycleDeps(): LifecycleDeps { return { ...this.d, enabled: (id) => this.enabled(id), limits: () => this.limits(), recordAction: (id, a) => { this.store.recordAction(id, a); this.d.changed?.(); } }; }

  /** Creates a daughter, within the switch, the brakes and the bypass limit (spec 6, phase 3). */
  async create(input: TeamCreateInput): Promise<TeamCreateResult> { return createDaughter({ ...this.d, enabled: (id) => this.enabled(id), limits: () => this.limits() }, input); }

  /** «Parar equipo»: its switch off and the turns of its open daughters interrupted, never closed. */
  async stop(id: string): Promise<number> {
    const kids = this.d.sessions().filter((x) => x.parentId === id && x.status === 'open');
    this.store.set(id, { ...(this.store.get(id) ?? {}), enabled: false, stoppedAt: (this.d.now ?? Date.now)() });
    await this.store.flush();
    await Promise.all(kids.map((x) => this.d.interrupt(x.id).catch(() => {})));
    return kids.length;
  }

  /** The page's view: the brakes and every session's switch as it is now. */
  view() {
    const sessions: TeamView['sessions'] = {};
    for (const s of this.d.sessions()) {
      const events = this.store.answers(s.id).length > 0 || this.store.actions(s.id).length > 0;
      sessions[s.id] = { enabled: this.enabled(s.id), stoppedAt: this.store.get(s.id)?.stoppedAt ?? null, ...(events ? { events: true as const } : {}) };
    }
    return { limits: this.limits(), sessions };
  }

  limits(): TeamLimits { return limitsOf(this.d.settings); }

  settingsView(): TeamSettings {
    return { ...this.d.settings.team };
  }

  async saveSettings(patch: TeamSettingsPatch): Promise<TeamSettings> {
    const team = this.d.settings.team;
    if (patch.defaultOn !== undefined && patch.defaultOn !== team.defaultOn) {
      team.defaultOn = patch.defaultOn;
      // Only sessions created from now on inherit it; one already born keeps what it had.
      if (patch.defaultOn) team.defaultSince = (this.d.now ?? Date.now)();
    }
    if (patch.childrenPerSession !== undefined) team.childrenPerSession = patch.childrenPerSession;
    if (patch.openChildren !== undefined) team.openChildren = patch.openChildren;
    if (patch.depth !== undefined) team.depth = patch.depth;
    await this.d.save();
    return this.settingsView();
  }

  /** Waits for what is being written (shutdown and tests). */
  async flush(): Promise<void> { await this.store.flush(); }

  /** A session deleted: its switch and its record go. */
  forget(id: string): void { this.store.forget(id); }
}

/** Loads team.json and hands the facade over: what wiring needs at start, in one line. */
export async function openTeam(file: string, d: TeamDeps): Promise<Team> {
  const team = new Team(file, d);
  await team.load();
  return team;
}
