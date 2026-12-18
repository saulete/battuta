import { isObj } from '../../shared/pages/check.ts';
import { externalContent } from '../../shared/external.ts';
import { validateRecipe } from '../../shared/pages/validate.ts';
import { warningText } from '../../shared/pages/warning-text.ts';
import type { PageRecipe } from '../../shared/pages/types.ts';
import { sourceError, unsaidSources } from './compose.ts';
import { readSources, type SourceDeps } from './sources/index.ts';

/**
 * create_page's `try_source` (spec 6, «Páginas»): a source read once, before its page is made, so
 * the session sees what it brings and writes its `rows` from it. It writes nothing. A source that
 * calls out asks the person on its card, as create_page would, and that approval is the page's too
 * (it is bound to what it reads, not to its rows). What came is outside content: its
 * columns and first rows, and, when no rows came out of it, a piece of the answer itself.
 */

const SHOWN_ROWS = 20;
const RAW = 3000;

export async function trySource(d: SourceDeps, w: { cwd: string; projectPath: string }, source: Record<string, unknown>, zone?: string): Promise<string | { text: string; isError: true }> {
  const no = (text: string) => ({ text: `Not read: ${text}.`, isError: true as const });
  if (!isObj(source) || typeof source.id !== 'string' || !source.id) return no('give the source with its `id` and `kind`, as it goes in `sources`');
  const recipe = { template: 'panel', title: 'try', ...(zone ? { time_zone: zone } : {}), sources: [source], tabs: [{ id: 'try', title: 'try', blocks: [] }] } as unknown as PageRecipe;
  const unsaid = unsaidSources(recipe);
  if (unsaid) return no(unsaid);
  let raw = '';
  const read = await readSources(d, w, recipe, {}, { force: true, raw: (_id, text) => { raw = text; } });
  const id = source.id;
  const answer = raw ? `\nWhat it answered${raw.length > RAW ? ` (its first ${RAW} characters)` : ''}:\n${externalContent(`source «${id}»`, raw.slice(0, RAW))}` : '';
  const problem = read.problems[id];
  if (problem) return { text: `Not read: ${sourceError(id, problem)}.${answer}`, isError: true };
  const data = read.data.sources?.[id];
  if (!data) return no(`«${id}» is not a source Battuta reads (its \`kind\` is \`file\`, \`connector\`, \`http\` or \`script\`)`);
  // Only the source's own checks: the rest of a page is not here yet.
  const warnings = validateRecipe(recipe, read.data).filter((x) => x.at.startsWith('sources'));
  const said = warnings.length ? `\nProblems in the source:\n${warnings.map((x) => `- ${x.at}: ${warningText(x)}`).join('\n')}` : '';
  const shown = { columns: data.columns, rows: data.rows.slice(0, SHOWN_ROWS) };
  return `Source «${id}»: ${data.rows.length} row(s); columns: ${data.columns.map((c) => `${c.name} (${c.type})`).join(', ')}. The first ${shown.rows.length}:\n${externalContent(`source «${id}»`, JSON.stringify(shown))}${said}${data.origin.kind !== 'file' && !source.rows ? answer : ''}\nNothing was written. Put it in \`sources\` as it is (with \`rows\` when you changed them) and call create_page.`;
}
