import type { Lang } from '../shared/i18n/t.ts';
import type { Modules } from '../core/modules.ts';
import { SHOW_FILE_NOTE } from '../core/show-file.ts';
import { EXPORT_FILE_NOTE } from '../core/export-file.ts';
import { CREATE_PAGE_NOTE } from '../core/pages/index.ts';
import { READ_DOCUMENT_NOTE } from '../core/read-document.ts';
import { MAIL_DRAFT_NOTE } from '../core/mail/index.ts';
import { LIBRARY_NOTE, recipesNote } from '../core/library-tools.ts';
import { PROPOSE_SESSION_NOTE } from '../core/session-proposals.ts';
import { sendToSessionNote } from '../core/coordinator-tools.ts';
import { TEAM_NOTE } from '../core/team/tools.ts';
import { FLOWS_NOTE } from '../core/flows/index.ts';

/**
 * Test before proposing, by what the routine does (spec 6), and a script
 * ends by saying what it did and which files it wrote: in the note every Battuta session
 * gets and in the description of propose_routine.
 */
export const ROUTINE_TESTING = 'Before proposing a routine, test it by what it does: a script that only reads or writes files, run it once yourself (seconds, no tokens) and fix it until it works; a script that sends or publishes something (a mail, a message, another tool), do not run it: say so in the proposal; an "ai" routine, do not rehearse it (it would spend tokens): the card offers the user to try it once. Propose one routine at a time, the one the user chose. Make every script end by printing, in a line or two, what it did and the path of each file it wrote (Battuta shows that with each run and opens those files); if each run makes a new document, put the date in its name (report-YYYY-MM-DD.md) so runs do not overwrite each other.';

/**
 * Where a session keeps a scratch file: inside the project, so it can be seen and downloaded from
 * Ficheros, rather than /tmp, which Battuta never shows, or a hidden folder it makes up. It is not
 * kept: what the user may want goes through show_file (SHOW_FILE_NOTE).
 */
const TMP_NOTE = 'Write temporary files you do not need to keep (a scratch script, a test log, intermediate data, a screenshot only for checking) inside the project in `.battuta-tmp/`, never in /tmp or in other hidden folders you make up: it is kept out of git and the user can see it in Battuta\'s Files panel, but it can disappear at any time.';

/**
 * A session that answers to another (spec 6): its coordinator is the session it reports to and
 * asks; a turn end with a question is its only way to write to it.
 */
export function parentNote(name: string): string {
  return `This session answers to the session «${name}». What you write when you end a turn reaches it as a message, and its replies come back to you here. To ask it something, end your turn with the question and wait for its reply: there is no tool to write to it in the middle of a turn. Do not end a turn only to report progress.`;
}

const LANGUAGE_NAMES: Record<Lang, string> = { es: 'Spanish', en: 'English' };

/**
 * The language the session answers in (spec 8): the one Battuta shows the person, the same for every
 * assistant, since their own instructions are in English and they narrate in it otherwise. What the
 * person writes wins: a message in another language is answered in that one.
 */
export function languageNote(lang: Lang): string {
  const name = LANGUAGE_NAMES[lang];
  return `The user reads Battuta in ${name}. Write every message to the user in ${name}: the short lines before and between tool calls as well as your answers, from the first one. If the user writes to you in another language, answer in that language instead. Code, commands and file names stay as they are.`;
}

export interface SessionContextDeps {
  modules: Pick<Modules, 'on'>;
  /** Battuta's language now: read at each start, so a change reaches the next session. */
  lang: () => Lang;
  /** Whether the session works with the team (its tools and note). */
  team: (sessionId: string) => boolean;
  /** The session this one answers to (spec 6), or null if it answers to none. */
  parent: (sessionId: string) => { id: string; name?: string | undefined } | null;
  container: boolean;
  /** A session of a project an app owns: what its app tells it (core/apps); null for any other. */
  appNote?: (sessionId: string) => string | null;
}

/**
 * What every Battuta session is told at start (spec 6): the language it answers in; a routine asked
 * for in a session goes through Battuta's proposal, not a launchd agent or a cron job the user never
 * sees in Rutinas; and what it made that can be seen goes in the chat with show_file. Read at each
 * start: a module that is off is not mentioned.
 */
export function sessionContext(d: SessionContextDeps): (sessionId?: string) => string {
  const { modules } = d;
  return (sessionId) => {
    const team = d.team(sessionId ?? '');
    const parent = d.parent(sessionId ?? '');
    return [
      `This session runs inside Battuta, the local app the user works with to launch and follow their assistants' sessions (Claude Code, OpenCode)${modules.on('routines') ? ' and routines' : ''}.`,
      languageNote(d.lang()),
      ...(!modules.on('routines') ? [] : [
        'When the user asks for something that must keep running on a schedule (a routine, a daily report, a periodic check), propose a Battuta routine with Battuta\'s tool propose_routine (load it with ToolSearch "select:mcp__battuta__propose_routine" if it is not loaded): kind "script" runs a command without AI, kind "ai" runs a prompt in a new session of this project. The user accepts it in Battuta and sees it in Rutinas.',
        'Do not schedule it any other way unless the user explicitly asks for that: no cron jobs, launchd agents or systemd timers; no CronCreate or /loop, which die with this session; no cloud routines (the schedule skill, RemoteTrigger), which run on claude.ai and not on this computer.',
        ROUTINE_TESTING,
        FLOWS_NOTE,
      ]),
      SHOW_FILE_NOTE,
      EXPORT_FILE_NOTE,
      ...(modules.on('pages') ? [CREATE_PAGE_NOTE] : []),
      READ_DOCUMENT_NOTE,
      ...(modules.on('mail') ? [MAIL_DRAFT_NOTE] : []),
      TMP_NOTE,
      ...(modules.on('library') ? [LIBRARY_NOTE] : []),
      // Recetas: what a recipe is and that it is proposed with propose_recipe.
      ...(modules.on('recipes') ? [recipesNote(modules.on('routines'))] : []),
      PROPOSE_SESSION_NOTE,
      sendToSessionNote(team),
      ...(parent ? [parentNote(parent.name?.trim() || parent.id)] : []),
      ...(team ? [TEAM_NOTE] : []),
      ...(() => { const note = d.appNote?.(sessionId ?? ''); return note ? [note] : []; })(),
      ...(d.container ? ['Battuta runs on a server, in a container: system programs cannot be installed with apt or sudo, and anything installed outside the home folder is lost when the container restarts. If a system program is missing, tell the user to add it in Battuta\'s Ajustes › Servidor (it is installed when Battuta restarts). Programs installed in the home folder or the project (pip --user, uv, npm) do stay.'] : []),
    ].join(' ');
  };
}
