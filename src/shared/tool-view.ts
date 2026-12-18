import type { ToolCallView } from './events.ts';

/**
 * Reading a tool call's neutral view (spec 3): the page and the server decide by these, never
 * by an assistant's own tool names or input fields. Pure, the same on the server and in the page.
 */

/** Anything that carries a tool call: a chat item, an ask, the activity line. */
export interface ToolLike { name: string; toolCall?: ToolCallView | undefined }

/** Its view; one made by an older Battuta, without it, is drawn as a plain tool with its name. */
export function viewOf(t: ToolLike): ToolCallView {
  return t.toolCall ?? { kind: 'other', title: t.name.replace(/^mcp__/, '').replace(/__/g, ' · ') };
}

/** The first file it reads or changes, absolute. */
export const fileOf = (v: ToolCallView): string | null => v.locations?.[0]?.path ?? null;

/** It writes a new file: every change it shows starts from nothing. */
export const writesNew = (v: ToolCallView): boolean => v.kind === 'edit' && !!v.content?.length && v.content.every((c) => c.oldText == null);

/** It changes an existing file and shows the change: drawn as an edit card. */
export const showsEdit = (v: ToolCallView): boolean => v.kind === 'edit' && !!v.content?.some((c) => c.oldText != null);

/** A subagent's call (ACP's `think` kind with Battuta's `agent` detail), not a model's reasoning. */
export const isSubagent = (v: ToolCallView): boolean => v.kind === 'think' && v.detail?.agent !== undefined;

/** A fetch of a page, told apart from a web search by the field it carries, even empty. */
export const isWebSearch = (v: ToolCallView): boolean => v.kind === 'fetch' && v.detail?.url === undefined && v.detail?.query !== undefined;

/** The most of one line a short title keeps; past it, «…» (the row also cuts it to its width). */
export const SHORT_TITLE_MAX = 120;

/**
 * A short title for a command or a background task, the same for both assistants: the
 * description the assistant gives, else the first line of the text, with «…» when there is more.
 * Always one line, never a whole script; the whole text is shown on unfolding and in the accessible
 * name. Permission cards do not use it: they show the whole command.
 */
export function shortTitle(text: string | null | undefined, description?: string | null): string {
  const linesOf = (s: string | null | undefined) => (s ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const said = linesOf(description);
  const all = said.length ? said : linesOf(text);
  const first = all[0];
  if (first === undefined) return '';
  if (first.length > SHORT_TITLE_MAX) return `${first.slice(0, SHORT_TITLE_MAX).trimEnd()}…`;
  return all.length > 1 ? `${first}…` : first;
}

/** A command's short title, from its neutral view. */
export const commandTitle = (v: ToolCallView): string => shortTitle(v.detail?.command, v.detail?.description);

const lines = (s: string) => (s ? s.split('\n').length : 0);

/**
 * The change a call made: only once it answered without an error. One still waiting for permission,
 * refused, or cut short by the end of the turn changed nothing, whatever it meant to write.
 */
export function madeChange(t: ToolLike & { result?: { isError: boolean } | undefined }): ReturnType<typeof changeOfView> {
  return t.result && !t.result.isError ? changeOfView(viewOf(t)) : null;
}

/** Lines added and removed, and the text before and after (several changes joined by «…»). */
export function changeOfView(v: ToolCallView): { before: string; after: string; added: number; removed: number } | null {
  const diffs = v.kind === 'edit' ? v.content ?? [] : [];
  if (!diffs.length) return null;
  return {
    before: diffs.map((d) => d.oldText ?? '').join('\n…\n'),
    after: diffs.map((d) => d.newText).join('\n…\n'),
    added: diffs.reduce((n, d) => n + lines(d.newText), 0),
    removed: diffs.reduce((n, d) => n + lines(d.oldText ?? ''), 0),
  };
}
