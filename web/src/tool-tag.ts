import { t } from './store.ts';
import { viewOf, writesNew, type ToolLike } from '../../src/shared/tool-view.ts';
import { mcpToolOf } from '../../src/shared/mcp-tools.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

type Tagged = ToolLike & { running?: boolean; result?: { isError: boolean } };

/**
 * A tool's name as people read it: Battuta's own by what they do («Mensaje a una sesión»);
 * another MCP server's tool without its prefix, the server apart (shown dimmed); the rest as they are.
 */
export function toolLabel(name: string): { server: string | null; text: string } {
  const m = mcpToolOf(name);
  if (!m) return { server: null, text: name };
  if (m.battuta) return { server: null, text: t.value(`tools.battuta.${m.battuta}` as Key) };
  return { server: m.server, text: m.tool };
}

/** A tool's name in a sentence («Usa …», «Quiere usar …»): an MCP tool by its label, the server before it; the rest as the view titles it. */
export function toolTitle(name: string, viewTitle: string): string {
  if (!mcpToolOf(name)) return viewTitle;
  const l = toolLabel(name);
  return l.server ? `${l.server} · ${l.text}` : l.text;
}

/**
 * The word before a tool in the chat: a change to a file is said as what happened («Cambió», «Creó»,
 * «Borró»), while it happens («Cambiando…») or when it did not («No cambió»), by the neutral view
 * (spec 3), never by an assistant's tool name; the others by their readable label.
 */
export function toolTag(item: Tagged): string {
  const tr = t.value;
  const v = viewOf(item);
  const verb = v.kind === 'delete' ? 'Deleted' : v.kind === 'edit' ? (writesNew(v) ? 'Created' : 'Changed') : null;
  if (!verb) return toolLabel(item.name).text;
  if (item.result?.isError) return tr(`session.toolNot${verb}` as 'session.toolNotChanged');
  if (item.running) return tr(`session.tool${verb}Now` as 'session.toolChangedNow');
  return tr(`session.tool${verb}` as 'session.toolChanged');
}
