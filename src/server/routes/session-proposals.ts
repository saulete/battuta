import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { SessionProposalView } from '../../shared/api.ts';
import { ASSISTANTS, type AssistantId } from '../../shared/assistants.ts';
import { LEVELS, type LevelId } from '../../shared/levels.ts';

export interface LaunchChoice {
  permissionMode: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions' | 'auto';
  /** The level chosen on the card (spec 6, phase 2); its variant decides the model and the reserves. */
  level?: LevelId;
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  ultracode?: boolean;
  /** A new worktree with this name (spec 6); left out, it works in the project's folder. */
  worktree?: string;
  /** The assistant; left out, the one of the session that proposed it. */
  assistant?: AssistantId;
  /** «No: abrir sin sus ajustes»: the folder's settings are not trusted. */
  folderTrust?: 'without';
}

export interface SessionProposalRouteDeps {
  list: () => SessionProposalView[];
  /** «Lanzar»: the session is made, answering to the one that proposed it; its id. */
  accept: (id: string, choice: LaunchChoice) => Promise<{ sessionId: string }>;
  discard: (id: string) => void;
  /**
   * The request comes from the person whose proposals these are (with a multi-user extension, its
   * sign-in says who): another one finds none, and launches or discards nothing (404).
   */
  owns?: (req: IncomingMessage) => Promise<boolean>;
}

/** How the card launches it, as the new session box does (spec 6). */
const AcceptSchema = z.object({
  permissionMode: z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto']),
  level: z.enum(LEVELS).optional(),
  model: z.string().max(300).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  ultracode: z.boolean().optional(),
  worktree: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/).optional(),
  assistant: z.enum(ASSISTANTS).optional(),
  /** «No: abrir sin sus ajustes», as for a new session. */
  folderTrust: z.literal('without').optional(),
}).strict();
const Empty = z.object({}).strict();

/** The sessions sessions proposed (spec 6): the waiting ones, launch, discard. */
export function sessionProposalRoutes(d: SessionProposalRouteDeps): Route[] {
  const owns = async (req: IncomingMessage) => (d.owns ? d.owns(req) : true);
  return [
    { method: 'GET', path: '/api/session-proposals', access: 'session', handler: async ({ req, res }) => sendJson(res, 200, (await owns(req)) ? d.list() : []) },
    {
      method: 'POST', path: '/api/session-proposals/:pid/accept', access: 'session',
      handler: async ({ req, res, params, body }) => {
        const choice = await body(AcceptSchema);
        if (!(await owns(req))) throw new HttpError(404, 'not-found');
        sendJson(res, 201, await d.accept(params.pid!, choice));
      },
    },
    {
      method: 'POST', path: '/api/session-proposals/:pid/discard', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await body(Empty);
        if (!(await owns(req))) throw new HttpError(404, 'not-found');
        try { d.discard(params.pid!); } catch { throw new HttpError(404, 'not-found'); }
        sendEmpty(res, 204);
      },
    },
  ];
}
