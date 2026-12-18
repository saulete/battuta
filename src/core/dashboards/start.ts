import type { T } from '../../shared/i18n/t.ts';
import { withBattutaContext } from '../../shared/builder-text.ts';
import type { DashboardSource } from '../../shared/api.ts';

/**
 * «Nuevo panel» (spec 6): the first message of the session it opens, the same for every assistant.
 * The person's words go in their own block, the only part the chat paints; Battuta's instructions
 * for the session follow, in the person's language, from `dashboards.newPrompt`.
 */
export function newDashboardText(tr: T, o: { source?: DashboardSource; want?: string }): { words: string; text: string } {
  const head = headOf(tr, o.source);
  const want = o.want?.trim();
  const words = want ? `${head}: ${want}` : head;
  const context = [
    tr('dashboards.newPrompt.intro'),
    sourceLine(tr, o.source),
    tr('dashboards.newPrompt.technical'),
    tr('dashboards.newPrompt.guide'),
    tr('dashboards.newPrompt.onlyData'),
    tr('dashboards.newPrompt.personal'),
    tr('dashboards.newPrompt.propose'),
    tr('dashboards.newPrompt.where'),
  ].join(' ');
  return { words, text: withBattutaContext(words, context) };
}

/**
 * The person's own line: the panel, and where its data comes from when they said it. What they typed
 * (a service's name) or chose by its name on screen (a connector's) goes only here, in their block.
 */
function headOf(tr: T, source: DashboardSource | undefined): string {
  const what = source?.kind === 'sheet' ? source.file?.split('/').pop()
    : source?.kind === 'connector' ? source.name ?? source.connector
      : source?.kind === 'web' ? source.service?.trim() : undefined;
  return what ? tr('dashboards.new.wordsFile', { file: what }) : tr('dashboards.new.words');
}

/** What the session is told of the source: never takes one for granted when none was said. */
function sourceLine(tr: T, source: DashboardSource | undefined): string {
  if (!source) return tr('dashboards.newPrompt.sourceUnknown');
  if (source.kind === 'connector') return source.connector ? tr('dashboards.newPrompt.connector', { connector: source.connector }) : tr('dashboards.newPrompt.connectorAny');
  if (source.kind === 'web') return tr('dashboards.newPrompt.web');
  return source.file ? tr('dashboards.newPrompt.sheet', { file: source.file }) : tr('dashboards.newPrompt.sheetAny');
}

/**
 * «Cambiar este panel»: the first message of a session that changes one panel, the same for every
 * assistant. The panel is named by its id, which create_page { open } finds among the person's own.
 */
export function changeDashboardText(tr: T, o: { id: string; title: string; want?: string }): { words: string; text: string } {
  const head = tr('dashboards.change.words', { title: o.title });
  const want = o.want?.trim();
  const words = want ? `${head}: ${want}` : head;
  const context = [
    tr('dashboards.changePrompt.intro', { title: o.title }),
    tr('dashboards.changePrompt.open', { id: o.id }),
    tr('dashboards.changePrompt.ask'),
    tr('dashboards.changePrompt.change', { id: o.id }),
    tr('dashboards.newPrompt.onlyData'),
    tr('dashboards.newPrompt.personal'),
    tr('dashboards.changePrompt.byHand'),
    tr('dashboards.changePrompt.where'),
  ].join(' ');
  return { words, text: withBattutaContext(words, context) };
}
