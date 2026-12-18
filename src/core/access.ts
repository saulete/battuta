import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { stillAsks, type TrustAsk } from './trust/index.ts';

/**
 * Battuta's own permissions: one list and one check for everything that is not an engine's tool
 * (connectors today; mail, tables and the rest later). A permission answers four questions: who
 * (the person, or something that works for them), over what, what it may do (see, add, change,
 * delete, send) and who decides. The engine's own «Permitir siempre» rules stay in
 * permissions.json, in each engine's syntax; the two never mix.
 *
 * The check is prudent: a `no` anywhere wins; the most specific grant wins between `yes` and
 * `ask`; a grant bound to a fingerprint only applies while that fingerprint is the current one; and
 * nothing acts with more permission than the person it works for (the ceiling).
 */
export const ACTIONS = ['see', 'add', 'change', 'delete', 'send'] as const;
/**
 * A known action, or one a later piece adds. The string is not closed: a grant with an action this
 * version does not know is kept and does not answer a question here.
 */
export type Action = (typeof ACTIONS)[number] | (string & {});
export const DECISIONS = ['yes', 'ask', 'no'] as const;
export type Decision = (typeof DECISIONS)[number];

/**
 * The person of this data folder, or something that works for them. The kind is not closed either: a
 * later piece may add one, and its row is kept and ignored here.
 */
export type Actor = { kind: string; id: string; for?: string };

/**
 * What a permission is about. `kind` is a plain string with a prefix per piece (`connector`,
 * `mailbox`, …), not a closed list: a later piece adds its own kind and validates it. This version
 * keeps a row of a kind it does not know as it is, and its check ignores it.
 */
export interface Subject { kind: string; id: string; tool?: string }

/** The fingerprints a grant may be bound to: the connector (definition and all its tools) and one tool. */
export interface Fingerprints { connector?: string; tool?: string }

export interface Question {
  actor: Actor;
  subject: Subject;
  action: Action;
  /** The project it applies to, when the question is asked there (a grant without one applies everywhere). */
  project?: string;
  fingerprints?: Fingerprints;
  /** What the feature does with no grant at all: read-only tools are allowed, the rest ask. */
  base: Decision;
  /**
   * What the person's own default is, when it is not `base`: a mailbox lets its person send (their
   * «Enviar» is the approval) while a session that drafts must ask. The person's answer is still the
   * ceiling; only the default differs.
   */
  baseForPerson?: Decision;
}

export interface Grant {
  id: string;
  actor: Actor;
  subject: Subject;
  /** Empty: every action on that subject. */
  actions: Action[];
  decision: Decision;
  project?: string;
  fingerprint?: string;
  /** The names in the secret store of the keys what it allows uses (a page's web source or program): they go with the last grant that names them. */
  keys?: string[];
  /** Who decided: the person, or a floor above (a company's ceiling). */
  decidedBy: 'person' | 'ceiling';
  at: number;
}

/** What the check answered, and who decided. */
export interface Verdict { decision: Decision; decidedBy: 'person' | 'ceiling' | 'default' }

/** A grant the model refuses to keep. */
export type AccessErrorCode = 'own-send';
export class AccessError extends Error {
  readonly code: AccessErrorCode;
  constructor(code: AccessErrorCode) {
    super(code);
    this.name = 'AccessError';
    this.code = code;
  }
}

const ActorSchema = z.looseObject({ kind: z.string().min(1).max(40), id: z.string().min(1).max(200), for: z.string().min(1).max(200).optional() });
const SubjectSchema = z.looseObject({ kind: z.string().min(1).max(40), id: z.string().min(1).max(200), tool: z.string().min(1).max(200).optional() });
const ActionSchema = z.string().min(1).max(40);
const GrantSchema = z.looseObject({
  id: z.string().min(1).max(80),
  actor: ActorSchema,
  subject: SubjectSchema,
  actions: z.array(ActionSchema).max(ACTIONS.length),
  decision: z.enum(DECISIONS),
  project: z.string().max(4096).optional(),
  fingerprint: z.string().max(128).optional(),
  keys: z.array(z.string().max(200)).max(20).optional(),
  decidedBy: z.enum(['person', 'ceiling']),
  at: z.number(),
});
/** «Confiar en lo que hago en mi ordenador»: this person's, on or off, and since when. */
const TrustSchema = z.looseObject({ on: z.boolean(), at: z.number() });
const FileSchema = z.looseObject({ version: z.literal(1), grants: z.array(GrantSchema).max(10_000).default([]), trust: TrustSchema.optional() });

/** What the door of trust is asked: what would be asked, and the line Activity keeps when it passes. */
export type Trusted = TrustAsk & { said?: string };

/** A grant as the page's permissions list shows it. */
export interface GrantRow {
  id: string;
  projectPath: string;
  rule: string;
  createdAt: number;
  kind: 'connector' | 'mailbox' | 'page-source';
  /** Who the grant is for. The row says it: a session's is not the person's. */
  actor: Actor;
  /** The actor's name when Battuta knows it (a routine's), for the row; else its id is shown. */
  actorName?: string;
  /** A connector's row: its id and, when it is one tool, the tool. */
  connector?: string;
  tool?: string;
  /** A mailbox's row: its account id, the name to show and what it allows. */
  mailbox?: string;
  mailboxName?: string;
  actions?: Action[];
}

export const sameActor = (a: Actor, b: Actor): boolean =>
  a.kind === b.kind && a.id === b.id && (a.for ?? '') === (b.for ?? '');

const specificity = (g: Grant): number => (g.subject.tool !== undefined ? 2 : 0) + (g.project !== undefined ? 1 : 0) + (g.fingerprint !== undefined ? 1 : 0);

/** Whether a grant answers this question, with its fingerprint current. */
function fits(g: Grant, q: Question, actor: Actor, anyProject: boolean): boolean {
  if (!sameActor(g.actor, actor)) return false;
  if (g.subject.kind !== q.subject.kind || g.subject.id !== q.subject.id) return false;
  if (g.subject.tool !== undefined && g.subject.tool !== q.subject.tool) return false;
  if (g.actions.length && !g.actions.includes(q.action)) return false;
  if (!anyProject && g.project !== undefined && g.project !== q.project) return false;
  if (g.fingerprint !== undefined) {
    const fp = g.subject.tool !== undefined ? q.fingerprints?.tool : q.fingerprints?.connector;
    if (fp === undefined || g.fingerprint !== fp) return false;
  }
  return true;
}

const matches = (g: Grant, q: Question, actor: Actor): boolean => fits(g, q, actor, false);

/** The decision of one actor's grants: a `no` wins; else the most specific, and `ask` over `yes` on a tie. */
function one(grants: readonly Grant[], q: Question, actor: Actor): Grant | null {
  const mine = grants.filter((g) => matches(g, q, actor));
  if (!mine.length) return null;
  const no = mine.find((g) => g.decision === 'no');
  if (no) return no;
  return mine.sort((a, b) => specificity(b) - specificity(a) || (a.decision === 'ask' ? -1 : 1))[0] ?? null;
}

const rank = (d: Decision): number => (d === 'no' ? 0 : d === 'ask' ? 1 : 2);
const lowest = (a: Decision, b: Decision): Decision => (rank(a) <= rank(b) ? a : b);

export class Access {
  private readonly file: string;
  private readonly person: string;
  private grants: Grant[] = [];
  private removed = new Map<string, Grant>();
  private trust: { on: boolean; at: number } | undefined;
  /** The homes this Battuta knows: a session opened in one, or a folder of the system, is no place to trust. */
  private readonly homes: readonly string[];
  /** The places no panel or tool opens (system/files.ts): trust never reaches them. */
  private readonly forbidden: readonly string[];
  /** Where what passes by trust is written down (a session's Activity, else the audit); set by the wiring. */
  onTrusted: ((who: Actor, said: string) => void) | null = null;

  constructor(file: string, person: string, o: { homes?: readonly string[]; forbidden?: readonly string[] } = {}) {
    this.file = file;
    this.person = person;
    this.homes = o.homes ?? [];
    this.forbidden = o.forbidden ?? [];
  }

  async load(): Promise<void> {
    const data = await readJson(this.file, FileSchema, () => ({ version: 1 as const, grants: [] }));
    this.grants = data.grants;
    this.trust = data.trust ? { on: data.trust.on, at: data.trust.at } : undefined;
  }

  /** «Confiar en lo que hago en mi ordenador»: off until the person turns it on, on every kind of Battuta. */
  trustState(): { on: boolean; at: number | null } {
    return { on: this.trust?.on === true, at: this.trust?.at ?? null };
  }

  async setTrust(on: boolean): Promise<void> {
    if (this.trustState().on === on) return;
    this.trust = { on, at: Date.now() };
    await this.save();
  }

  /**
   * The one door of «Confiar en lo que hago en mi ordenador»: whether `who` may do `what` without the
   * card it would ask. Only with this person's setting on, only for this person or what acts for them
   * (another person never takes it), and never for what still asks (trust/index.ts). What passes is
   * written down where the wiring says, with `said`.
   */
  trusted(who: Actor, what: Trusted): boolean {
    if (!this.trust?.on) return false;
    if ((who.kind === 'person' ? who.id : who.for) !== this.person) return false;
    if (stillAsks(what, this.homes, this.forbidden)) return false;
    if (what.said) {
      try { this.onTrusted?.(who, what.said); } catch (e) { console.error('trust: could not write it down:', e); }
    }
    return true;
  }

  /**
   * One check with trust after it: a question whose answer would be «ask» passes when this person
   * trusts what it is, as `caller` (a session, or a routine's run). A `no` and a ceiling stay.
   */
  decideTrusting(q: Question, what: Trusted, caller: string): Decision {
    const v = this.decide(q);
    if (v.decision !== 'ask' || v.decidedBy === 'ceiling') return v.decision;
    return this.trusted({ kind: 'caller', id: caller, for: this.person }, what) ? 'yes' : 'ask';
  }

  list(): Grant[] {
    return this.grants.map((g) => ({ ...g, actor: { ...g.actor }, subject: { ...g.subject }, actions: [...g.actions], ...(g.keys ? { keys: [...g.keys] } : {}) }));
  }

  /** The person of this data folder; a session, an agent or an app acts for them, never above them. */
  actor(): Actor {
    return { kind: 'person', id: this.person };
  }

  /**
   * One question, one check. The asking actor's grants answer it; if it is not the person, the
   * person's own answer applies too, and the stricter of the two wins. An optional ceiling (a
   * company's floor) can only lower it.
   */
  decide(q: Question, ceiling?: Decision): Verdict {
    const own = one(this.grants, q, q.actor);
    let decision = own?.decision ?? q.base;
    let decidedBy: Verdict['decidedBy'] = own?.decidedBy ?? 'default';
    if (q.actor.kind !== 'person' && q.actor.for) {
      const person = one(this.grants, q, { kind: 'person', id: q.actor.for });
      const theirs = person?.decision ?? q.baseForPerson ?? q.base;
      const stricter = lowest(decision, theirs);
      if (stricter !== decision) { decision = stricter; decidedBy = person?.decidedBy ?? 'default'; }
    }
    if (ceiling !== undefined && rank(ceiling) < rank(decision)) { decision = ceiling; decidedBy = 'ceiling'; }
    return { decision, decidedBy };
  }

  /** Saves a grant, or updates the one with the same actor, subject, actions, project and fingerprint. */
  async grant(input: Omit<Grant, 'id' | 'at' | 'actor' | 'decidedBy'> & { actor?: Actor; decidedBy?: Grant['decidedBy'] }): Promise<Grant> {
    const actor = input.actor ?? this.actor();
    // The person's own «Enviar» is their click, not a grant: an `ask` or a `no` kept for themselves
    // would only leave them asking or refusing themselves, so it is refused instead of written.
    if (sameActor(actor, this.actor()) && input.subject.kind === 'mailbox' && input.decision !== 'yes'
      && (input.actions.length === 0 || input.actions.includes('send'))) {
      throw new AccessError('own-send');
    }
    const key = (g: Grant) => JSON.stringify([g.actor, g.subject, [...g.actions].sort(), g.project ?? null, g.fingerprint ?? null]);
    const wanted = key({ ...input, actor, id: '', at: 0, decidedBy: 'person' } as Grant);
    const found = this.grants.find((g) => key(g) === wanted);
    if (found) {
      found.decision = input.decision;
      found.decidedBy = input.decidedBy ?? 'person';
      found.at = Date.now();
      if (input.keys) found.keys = input.keys.slice();
      await this.save();
      return { ...found };
    }
    const g: Grant = { ...input, actor, id: randomUUID(), decidedBy: input.decidedBy ?? 'person', at: Date.now() };
    this.grants.push(g);
    await this.save();
    return { ...g };
  }

  /** Removed, kept for Deshacer: only these can come back. */
  async remove(id: string): Promise<Grant | null> {
    const i = this.grants.findIndex((g) => g.id === id);
    if (i < 0) return null;
    const [g] = this.grants.splice(i, 1);
    this.removed.set(id, g!);
    await this.save();
    return { ...g! };
  }

  async restore(id: string): Promise<boolean> {
    const g = this.removed.get(id);
    if (!g) return false;
    this.removed.delete(id);
    if (!this.grants.some((x) => x.id === id)) this.grants.push(g);
    await this.save();
    return true;
  }

  /** Whether a person's `yes` grant answers this question (read-only tools are allowed without one). */
  allowsByGrant(q: Question): boolean {
    return this.grants.some((g) => matches(g, q, q.actor) && g.decision === 'yes');
  }

  /**
   * The `yes` grants of one tool that answer it now, in every project: the connector's screen lists
   * them («Permitido siempre en …») and each one can be removed and put back on its own. A grant of
   * the whole connector («Permitir todo») is not here: it is the mode, not a rule of a tool, and the
   * person removes it in «Permisos». A grant whose fingerprint is no longer the current one is not
   * here either: it does not answer anything.
   */
  anywhereGrants(subject: Subject, action: Action, fingerprints?: Fingerprints): Grant[] {
    const q: Question = { actor: this.actor(), subject, action, ...(fingerprints ? { fingerprints } : {}), base: 'ask' };
    return this.grants.filter((g) => g.decision === 'yes' && g.subject.tool !== undefined && fits(g, q, q.actor, true)).map((g) => ({ ...g }));
  }

  /**
   * A grant whose connector changed only where its key travels does the same as before: its
   * fingerprint follows the new definition, so the person does not approve its tools again. Only the
   * grants that answer with the definition as it was (`before`): one that had already stopped
   * answering, because its tool changed, is not brought back to life here.
   */
  async rebind(ids: ReadonlySet<string>, before: (tool?: string) => string | undefined, after: (tool?: string) => string | undefined): Promise<void> {
    let changed = false;
    for (const g of this.grants) {
      if (!ids.has(g.id) || g.fingerprint === undefined) continue;
      const was = before(g.subject.tool);
      if (was === undefined || g.fingerprint !== was) continue;
      const next = after(g.subject.tool);
      if (next === undefined || next === g.fingerprint) continue;
      g.fingerprint = next;
      changed = true;
    }
    if (changed) await this.save();
  }

  /** Removes every grant that matches (a connector switched to ask, or the connector removed). */
  async clear(where: (g: Grant) => boolean): Promise<number> {
    const before = this.grants.length;
    this.grants = this.grants.filter((g) => !where(g));
    if (this.grants.length !== before) await this.save();
    return before - this.grants.length;
  }

  /**
   * The permissions list of Ajustes: the connector grants, the mailbox grants and the page sources
   * approved, as the page's rows.
   * `name` gives a mailbox its account name (the mail module knows it), else its id is shown;
   * `actorName`, a routine's name.
   */
  rows(name?: (subject: Subject) => string | undefined, actorName?: (actor: Actor) => string | undefined): GrantRow[] {
    return this.grants.flatMap((g): GrantRow[] => {
      if (g.decision !== 'yes') return [];
      const actor: Actor = { ...g.actor };
      if (g.subject.kind === 'mailbox') {
        // The person's own yes is their own click, not «puede enviar sin mi visto bueno».
        if (g.actor.kind === 'person') return [];
        const mailboxName = name?.(g.subject) ?? g.subject.id;
        const who = actorName?.(actor);
        return [{
          ...(who ? { actorName: who } : {}),
          id: g.id,
          projectPath: g.project ?? '',
          rule: `mailbox:${mailboxName}:${g.actions.length ? g.actions.join(',') : '*'}`,
          createdAt: g.at,
          kind: 'mailbox',
          actor,
          mailbox: g.subject.id,
          mailboxName,
          ...(g.actions.length ? { actions: [...g.actions] } : {}),
        }];
      }
      // A page's source the person approved (spec 6, «Páginas»): the connector and the tool it reads.
      if (g.subject.kind === 'page-source' && g.subject.tool !== undefined) {
        return [{ id: g.id, projectPath: g.project ?? '', rule: `page-source:${g.subject.id}:${g.subject.tool}`, createdAt: g.at, kind: 'page-source', actor, connector: g.subject.id, tool: g.subject.tool }];
      }
      // A web address a page reads: its origin and `GET /path`.
      if (g.subject.kind === 'page-source-web' && g.subject.tool !== undefined) {
        return [{ id: g.id, projectPath: g.project ?? '', rule: `page-source-web:${g.subject.tool}@${g.subject.id}`, createdAt: g.at, kind: 'page-source', actor }];
      }
      // A program a page runs: its command.
      if (g.subject.kind === 'page-source-script' && g.subject.tool !== undefined) {
        return [{ id: g.id, projectPath: g.project ?? '', rule: `page-source-script:${g.subject.tool}`, createdAt: g.at, kind: 'page-source', actor }];
      }
      if (g.subject.kind !== 'connector') return [];
      const tool = g.subject.tool;
      return [{
        id: g.id,
        projectPath: g.project ?? '',
        rule: `connector:${g.subject.id}:${tool ?? '*'}`,
        createdAt: g.at,
        kind: 'connector',
        actor,
        connector: g.subject.id,
        ...(tool !== undefined ? { tool } : {}),
      }];
    }).sort((a, b) => b.createdAt - a.createdAt);
  }

  private save(): Promise<void> {
    return writeJsonAtomic(this.file, { version: 1 as const, grants: this.grants, ...(this.trust ? { trust: this.trust } : {}) });
  }
}
