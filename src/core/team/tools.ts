import { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import type { SessionSummary } from '../../shared/api.ts';
import type { AssistantId } from '../../shared/assistants.ts';
import { EFFORTS, validModelRef } from '../../shared/models.ts';
import { LEVELS } from '../../shared/levels.ts';
import { assistantFor, fitModelEffort, type ModelQuery } from '../model-choice/index.ts';
import { proposalChoiceProblem } from '../session-proposals.ts';
import type { Team, TeamErrorCode } from './index.ts';
import type { TeamEndResult } from './lifecycle.ts';
import type { TeamWorktreeKept } from '../../shared/team.ts';
import { askToRead } from './answer.ts';

/** What every session with its team on is told (spec 6, phase 3). */
export const TEAM_NOTE = 'Your team is on: you can create sessions of this project that answer to you with Battuta\'s tool create_session (load it with ToolSearch "select:mcp__battuta__create_session" if it is not loaded), you answer the permission requests, questions and plans of the sessions you created with answer_ask, and you close or archive the daughters you created with close_session and archive_session. You cannot answer for or end sessions you did not create, nor put a daughter in bypass when you are not; the brakes of Ajustes limit how many you create and how many messages go between you. Create a session only when you can name why: work too long to do here, independent pieces that do not touch the same files or documents, or an independent check of a risky change; if it fits here, do it yourself, since a new session has to read everything again. Do not join a daughter\'s work into the main copy, nor ask a daughter to: the person decides. The person can stop the team in Battuta.';

const Site = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('auto') }).strict(),
  z.object({ kind: z.literal('main') }).strict(),
  /** A new worktree's name. */
  z.object({ kind: z.literal('worktree'), name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/) }).strict(),
  /** An existing worktree's folder. */
  z.object({ kind: z.literal('existing'), path: z.string().min(1).max(4096) }).strict(),
]);

const Args = z.object({
  prompt: z.string().max(20_000),
  name: z.string().max(200).optional(),
  level: z.enum(LEVELS).optional(),
  model: z.string().max(300).optional(),
  assistant: z.enum(['claude-code', 'opencode']).optional(),
  effort: z.enum(EFFORTS).optional(),
  permissionMode: z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto']).optional(),
  site: Site.optional(),
});

const BAD_ARGS = '`prompt` is the first message of the new session (up to 20,000 characters); `name` is short text; `level` is "fast", "normal", "advanced" or "superior"; `model` is a reference or a loose name; `assistant` is "claude-code" or "opencode"; `effort` is a Battuta level; `permissionMode` is one of Battuta\'s modes; `site` is {kind: "auto"|"main"|"worktree"|"existing", name?, path?}.';

const ERRORS: Record<TeamErrorCode, string> = {
  'team-off': 'Your team is off for this session: the person has not turned on «Puede crear sesiones y llevar su equipo». Propose the session with propose_session; the person launches it or not.',
  'not-found': 'That session does not exist.',
  'closed': 'Your session is closed: it cannot create another one.',
  'routine-run': 'A routine\'s run cannot have a team.',
  'outside': 'Your session is open outside Battuta: it cannot have a team.',
  'depth': 'This session is already at the deepest level the brakes allow: a daughter does not create another session.',
  'children': 'The brakes do not allow another daughter for this session: the person can raise them in Ajustes › Avanzado › Sesiones coordinadoras.',
  'open-children': 'The brakes do not allow another open daughter now: the person can raise them in Ajustes › Avanzado › Sesiones coordinadoras.',
  'bypass-off': '«Saltarse los permisos» is off in Ajustes: a daughter cannot be launched in bypass.',
  'bypass-limit': 'You cannot put a daughter in bypass when you are not: ask the person, or launch it with the person\'s default permissions.',
  'bad-site': 'That site is not a full folder path.',
  'not-child': 'That session does not answer to you: you only answer the sessions you created.',
  'ambiguous': 'More than one session that answers to you has that name: use its id.',
  'no-ask': 'That request is no longer waiting: the person may have answered it, or the session moved on.',
  'bad-answer': 'The answer does not match the request: permission, question and plan take different answers.',
  'archived-child': 'That daughter is archived: unarchive it first if you want to close it.',
};

export interface CreateSessionDeps {
  team: Team;
  sessionId: string;
  me: () => SessionSummary | null;
  resolveModel?: (name: string, assistant?: AssistantId) => ModelQuery;
  serves?: (ref: string, assistant: AssistantId) => boolean;
  /** The model exists for this person (its default, its catalogues or a configured provider). */
  served?: (ref: string) => Promise<boolean>;
  /** A provider that serves OpenCode, for a model of another provider. */
  servesOpencode?: (provider: string) => boolean;
}

/**
 * create_session (spec 6, phase 3): the coordinator creates a daughter with no card, within the
 * switch, the brakes and the bypass limit. The model and the level resolve as on the card.
 */
export function createSessionTool(d: CreateSessionDeps): BattutaTool {
  return {
    name: 'create_session',
    description: 'Creates a Battuta session in this project that answers to this one, without asking the person first. Only when your team is on (the person turns it on per session, or for new sessions in Ajustes › Avanzado › Sesiones coordinadoras). `prompt`: the first message, complete enough to work alone. `name`: a short name. `level`: "fast", "normal", "advanced" or "superior" (Superior is the most expensive and never chosen by default); `model`: a model reference or a loose name, looked up in the favourites, the defaults and the cached catalog; `assistant`: "claude-code" or "opencode", the one of this session if left out; `effort`: fitted to the model. `permissionMode`: the person\'s default if left out; you cannot put a daughter in bypass when you are not. `site`: {kind: "auto"} (this project), "main", {kind: "worktree", name} for a new worktree, or {kind: "existing", path} for one the project already has; if it is gone, the automatic place is used and the daughter says so. The brakes limit daughters, open daughters and depth; the person can stop the team in Battuta.',
    shape: Args.shape,
    run: async (args) => {
      const a = Args.safeParse(args);
      if (!a.success) return { text: BAD_ARGS, isError: true };
      const me = d.me();
      if (!me || me.status !== 'open' || me.origin === 'routine') return { text: ERRORS['team-off'], isError: true };
      if (!d.team.enabled(me.id)) return { text: ERRORS['team-off'], isError: true };
      const prompt = a.data.prompt.trim();
      if (!prompt) return { text: '`prompt` is empty: write the first message of the daughter.', isError: true };

      let model = a.data.model?.trim();
      let assistant = a.data.assistant;
      let effort = a.data.effort;
      if (model && validModelRef(model)) {
        if (assistant && d.serves && !d.serves(model, assistant)) return { text: `${assistant} does not serve ${model}. Ask for another model or leave the assistant out.`, isError: true };
      } else if (model) {
        if (!d.resolveModel) return { text: '`model` is a model reference (`claude/<model>` or `<provider>/<model>`) or a loose name, or left out.', isError: true };
        const q = d.resolveModel(model, assistant);
        if (q.reason === 'assistant-model') return { text: `No model matching «${model}» is served by ${assistant}.`, isError: true };
        if (!q.candidates.length) return { text: `No model matches «${model}» in the favourites, the defaults or the cached catalog.`, isError: true };
        if (!q.chosen) return { text: `More than one model matches «${model}»: ${q.candidates.map((c) => c.ref).join(', ')}. Write the one you want.`, isError: true };
        model = q.chosen.ref;
        assistant = assistantFor(q.chosen, assistant, me.assistant);
        effort = effort ? fitModelEffort(effort, q.chosen.efforts) ?? undefined : undefined;
      }
      const chosenAssistant = assistant ?? me.assistant;
      if (model && chosenAssistant === 'claude-code' && d.served && !(await d.served(model))) return { text: `${model} is not available for this person: ask for another model.`, isError: true };
      const problem = proposalChoiceProblem(chosenAssistant, { model, ...(a.data.site?.kind === 'worktree' ? { worktree: a.data.site.name } : {}) }, d.servesOpencode ?? (() => false));
      if (problem) return { text: problem === 'not-for-assistant' ? `${chosenAssistant} cannot take ultracode or a worktree of its own.` : `${chosenAssistant} does not serve ${model}.`, isError: true };
      try {
        const r = await d.team.create({
          parentId: me.id, prompt, ...(a.data.name?.trim() ? { name: a.data.name.trim() } : {}),
          ...(a.data.level ? { level: a.data.level } : {}), ...(model ? { model } : {}),
          assistant: chosenAssistant,
          ...(effort ? { effort } : {}), ...(a.data.permissionMode ? { permissionMode: a.data.permissionMode } : {}),
          ...(a.data.site ? { site: a.data.site } : {}),
        });
        return `Created «${a.data.name?.trim() || 'the session'}» (${r.id}). It answers to you: its answers reach you as messages.${r.notice ? ` ${r.notice}` : ''}`;
      } catch (e) {
        const code = (e as { code?: TeamErrorCode }).code;
        if (code === 'children' || code === 'open-children') {
          const limits = d.team.limits();
          const mine = d.team.activeChildren(me.id);
          const list = mine.map((x) => `«${x.name}» (${x.id})`).join(', ');
          return { text: `The brakes do not allow another daughter: ${mine.length} active of ${limits.childrenPerSession} answer to you${list ? ` (${list})` : ''}, and ${d.team.activeCount()} of ${limits.openChildren} are active in total. Wait for one to finish or close one; nothing is archived for you.`, isError: true };
        }
        return { text: code && code in ERRORS ? ERRORS[code] : `The session could not be created (${e instanceof Error ? e.message : 'error'}).`, isError: true };
      }
    },
  };
}

const AnswerArgs = z.object({
  to: z.string().min(1).max(300),
  ask: z.string().max(200).optional(),
  decision: z.enum(['allow', 'always', 'accept-edits', 'deny', 'build', 'build-accept', 'revise']).optional(),
  message: z.string().max(20_000).optional(),
  answers: z.record(z.string().max(20_000), z.array(z.string().max(5_000)).max(20)).optional(),
  other: z.record(z.string().max(20_000), z.string().max(20_000)).optional(),
});

/** The pending requests of a daughter, or the answer to one of them (spec 6, phase 3). */
export function answerAskTool(d: CreateSessionDeps): BattutaTool {
  return {
    name: 'answer_ask',
    description: 'Answers a permission, a question or a plan of a session you created (one that answers to you). Only when your team is on. Without `ask`, lists what waits: its id, kind and tool. `to`: the daughter\'s name or id. `ask`: the request\'s id. `decision`: for a permission, "allow", "always", "accept-edits" or "deny"; for a plan, "build", "build-accept" or "revise". `answers`: for a question, its answers by the question\'s text. `other`: text of your own for a question. "always" saves a «Permitir siempre» rule attributed to you; the person can revoke it. You cannot answer for a session you did not create, nor put one in bypass when you are not; what you answer is recorded in its chat and in Activity.',
    shape: AnswerArgs.shape,
    run: async (args) => {
      const a = AnswerArgs.safeParse(args);
      if (!a.success) return { text: '`to` is the daughter\'s name or id; `ask` is a request id; `decision` and `answers` are the answer to it.', isError: true };
      const me = d.me();
      if (!me || me.status !== 'open' || me.origin === 'routine') return { text: ERRORS['team-off'], isError: true };
      let found;
      try { found = d.team.asks(me.id, a.data.to); } catch (e) { return answerError(e); }
      if (!a.data.ask) {
        if (!found.asks.length) return `No request waits in «${found.child.name}».`;
        const rows = found.asks.map((x) => `- ${x.id} · ${x.ask} · ${askToRead(x)}`).join('\n');
        // With one request and an answer, no id is needed; with more, the coordinator says which.
        if ((!a.data.decision && !a.data.answers) || found.asks.length > 1) return `Requests waiting in «${found.child.name}»:\n${rows}\nAnswer one with answer_ask (to, ask, decision or answers), or leave it to the person.`;
        a.data.ask = found.asks[0]!.id;
      }
      const ask = found.asks.find((x) => x.id === a.data.ask);
      if (!ask) return { text: `No request ${a.data.ask} waits in «${found.child.name}»: the person may have answered it, or the session moved on.`, isError: true };
      let answer: import('../sessions.ts').AskAnswer;
      if (ask.ask === 'question') {
        if (!a.data.answers) return { text: 'A question is answered with `answers`: each question\'s text and the chosen options.', isError: true };
        answer = { kind: 'question', answers: a.data.answers, ...(a.data.other ? { other: a.data.other } : {}) };
      } else if (ask.ask === 'plan') {
        if (!a.data.decision || !['build', 'build-accept', 'revise'].includes(a.data.decision)) return { text: 'A plan is answered with `decision`: "build", "build-accept" or "revise".', isError: true };
        answer = { kind: 'plan', decision: a.data.decision as 'build' | 'build-accept' | 'revise', ...(a.data.message ? { message: a.data.message } : {}) };
      } else {
        if (!a.data.decision || !['allow', 'always', 'accept-edits', 'deny'].includes(a.data.decision)) return { text: 'A permission is answered with `decision`: "allow", "always", "accept-edits" or "deny".', isError: true };
        answer = { kind: 'permission', decision: a.data.decision as 'allow' | 'always' | 'accept-edits' | 'deny', ...(a.data.message ? { message: a.data.message } : {}) };
      }
      try {
        const r = await d.team.answer(me.id, a.data.to, a.data.ask, answer);
        return `Answered ${r.kind} ${r.ask} of «${found.child.name}»: ${r.option}. It is recorded in its chat and in Activity.`;
      } catch (e) { return answerError(e); }
    },
  };
}

function answerError(e: unknown): { text: string; isError: true } {
  const raw = (e as { code?: string }).code;
  const code = raw as TeamErrorCode | undefined;
  if (code && code in ERRORS) return { text: ERRORS[code], isError: true };
  if (raw === 'no-rule') return { text: 'That request does not offer that answer: «Permitir siempre» and «Aceptar ediciones» are not always available. It still waits: answer it with one it offers.', isError: true };
  return { text: `The request could not be answered (${e instanceof Error ? e.message : 'error'}).`, isError: true };
}

const EndArgs = z.object({ to: z.string().min(1).max(300) });

/** close_session (spec 6, phase 3): ends a direct daughter's turn and lets the person's worktree rule run. */
export function closeSessionTool(d: CreateSessionDeps): BattutaTool {
  return {
    name: 'close_session',
    description: 'Closes a session you created (one that answers to you), without asking the person. Only when your team is on. Its turn is cut and its process ends. The person\'s worktree rule runs: a worktree with unsaved changes or a branch not merged into main is kept, and the answer says why. You cannot close a granddaughter or a session you did not create. The close appears in that session\'s Activity.',
    shape: EndArgs.shape,
    run: async (args) => runEnd(d, args, 'closed'),
  };
}

/** archive_session (spec 6, phase 3): closes a direct daughter and takes it out of the lists. */
export function archiveSessionTool(d: CreateSessionDeps): BattutaTool {
  return {
    name: 'archive_session',
    description: 'Archives a session you created (one that answers to you), without asking the person: it is closed and out of the lists («Deshacer» in Archivadas brings it back). Only when your team is on. The person\'s worktree rule runs: a worktree with unsaved changes or a branch not merged into main is kept, and the answer says why. You cannot archive a granddaughter or a session you did not create. The archive appears in that session\'s Activity.',
    shape: EndArgs.shape,
    run: async (args) => runEnd(d, args, 'archived'),
  };
}

/** The four tools of a coordinator, in one list (spec 6, phase 3). */
export function teamTools(d: CreateSessionDeps): BattutaTool[] {
  return [createSessionTool(d), answerAskTool(d), closeSessionTool(d), archiveSessionTool(d)];
}

async function runEnd(d: CreateSessionDeps, args: unknown, action: 'closed' | 'archived'): Promise<string | { text: string; isError: true }> {
  const a = EndArgs.safeParse(args);
  if (!a.success) return { text: '`to` is the daughter\'s name or id.', isError: true };
  const me = d.me();
  if (!me || me.status !== 'open' || me.origin === 'routine') return { text: ERRORS['team-off'], isError: true };
  try {
    const r = action === 'closed' ? await d.team.closeSession(me.id, a.data.to) : await d.team.archiveSession(me.id, a.data.to);
    return endText(r);
  } catch (e) {
    const code = (e as { code?: TeamErrorCode }).code;
    if (code && code in ERRORS) return { text: ERRORS[code], isError: true };
    return { text: `The session could not be ${action === 'closed' ? 'closed' : 'archived'} (${e instanceof Error ? e.message : 'error'}).`, isError: true };
  }
}

function endText(r: TeamEndResult): string {
  const name = `«${r.child.name}» (${r.child.id})`;
  if (r.already) return r.action === 'closed' ? `${name} was already closed: nothing changed.` : `${name} was already archived: nothing changed.`;
  const head = r.action === 'closed' ? `Closed ${name}. Its turn is cut and its process is gone.` : `Archived ${name}. It is closed and out of the lists.`;
  return `${head}${r.worktree ? ` Its worktree is kept: ${keptBecause(r.worktree)}.` : ''} Activity records it.`;
}

/** Why the person's rule kept a worktree, without its path: changes, commits outside main, or both. */
function keptBecause(w: TeamWorktreeKept): string {
  const parts: string[] = [];
  if (w.reason !== 'unmerged') parts.push(w.changed > 0 ? `${w.changed} ${w.changed === 1 ? 'file' : 'files'} with unsaved changes` : 'unsaved changes');
  if (w.reason !== 'changes') parts.push(w.ahead > 0 ? `${w.ahead} ${w.ahead === 1 ? 'commit' : 'commits'} not in main` : 'commits not in main');
  return parts.join(' and ');
}
