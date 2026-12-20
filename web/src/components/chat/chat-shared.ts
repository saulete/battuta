import { t } from '../../store.ts';
import type { PathRef } from '../../file-paths.ts';
import { showToast } from '../../toast.ts';
import { openChatPath } from '../../open-path.ts';
import { sessionById } from '../../sessions.ts';
import { automationViews } from '../../automation.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';

/** The most of a tool's result its row unfolds; past it (or cut at the source), «Recortado». */
export const TOOL_OUT_SHOWN = 20_000;

export const TASK_STATUS: Record<string, Key> = { running: 'task.running', completed: 'task.completed', failed: 'task.failed', stopped: 'task.stopped' };

/** A file in the chat opens where it lives: see `openChatPath`. */
export const openPath = openChatPath;
/** `/a/b/../c/./d` as `/a/c/d`: a path above the folder then reads as outside it. */
const tidy = (p: string) => { const out: string[] = []; for (const part of p.split('/')) { if (part === '..') { if (out.length > 1 || out[0] !== '') out.pop(); } else if (part !== '.') out.push(part); } return out.join('/'); };
/** A path the chat names, relative to the session's folder or absolute. */
export const openRef = (ref: PathRef, cwd: string, sessionId: string) => openPath(tidy(ref.path.startsWith('/') ? ref.path : `${cwd.replace(/[\\/]+$/, '')}/${ref.path}`), cwd, sessionId, undefined, ref);

export const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); showToast(t.value('session.copied')); } catch { /* on screen */ } };

/**
 * Whether this session's messages may carry Battuta's data blocks: a builder's, a trial's, one
 * with the «Automatizar» tab's link (a draft or something made), or one Battuta opened with its
 * context in the first message. Anywhere else a block the person pasted is shown whole.
 */
export const hidesData = (sessionId: string): boolean => {
  const s = sessionById(sessionId);
  const view = automationViews.value[sessionId];
  return !!s?.automation || !!s?.battutaContext || !!view?.draft || (view?.creations?.length ?? 0) > 0;
};
