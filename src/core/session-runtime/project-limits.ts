/**
 * The limits of a session whose project an app holds to them (spec 6, «Los límites de un
 * proyecto»), the same for every assistant: the model is checked when the session is made, at every
 * launch (the limits may have changed) and when it is changed; the engine keeps the rest (SessionLimits). A limit the assistant
 * cannot keep is never pretended: the session does not start, and says why.
 */
import type { SessionLimits } from '../../engine/engine.ts';
import { firstAllowed, modelAllowed, type HeldLimits } from '../../shared/session-limits.ts';
import { parseRef } from '../../shared/models.ts';
import { limitsRefusalText, type LimitsRefused } from '../../shared/limits-refusal.ts';
import { storedRef, type SessionIo } from './core.ts';
import { SessionError } from './deps.ts';

type LimitsIo = Pick<SessionIo, 'd' | 'assistants'>;

/** Whether an assistant runs a provider's models: its own, or those of a provider that serves it. */
const serves = (io: LimitsIo, assistant: string, provider: string): boolean =>
  provider === io.assistants.ownProvider(assistant) || (io.d.assistantServes?.(assistant, provider) ?? false);

/**
 * The model a held project's session runs: the one given if its limits allow it and its assistant
 * serves it; none given, the first they allow that it serves. Refused otherwise: `limits-model` (the
 * limits do not allow it) or `limits-assistant` (none of the models they allow is this assistant's),
 * each with the models they allow. Without a list, the model given, as for any session.
 */
export function limitsModelFor(io: LimitsIo, assistant: string, limits: HeldLimits | null, model: string | undefined): string | undefined {
  if (!limits?.models) return model;
  const allowed = limits.models;
  const own = (provider: string) => serves(io, assistant, provider);
  if (!model) {
    const first = firstAllowed(allowed, own);
    if (!first) throw new SessionError('limits-assistant', { allowed, assistant });
    return first;
  }
  if (!modelAllowed(model, allowed, (r) => storedRef(io, r))) throw new SessionError('limits-model', { allowed });
  if (!own(parseRef(model).provider)) throw new SessionError('limits-assistant', { allowed, assistant });
  return model;
}

/** What the engine keeps for a held project's session, its model in the engine's own name; null: not held. */
export const sessionLimitsOf = (limits: HeldLimits | null, engineModel: string | undefined): SessionLimits | null =>
  limits ? { web: limits.web, model: limits.models ? (engineModel ?? null) : null } : null;

/** The sentence a refused launch says in the chat, in the person's language. */
export function limitsRefusal(io: Pick<SessionIo, 'd'>, e: SessionError): string {
  return limitsRefusalText(io.d.t, { ...(e.extra as Omit<LimitsRefused, 'error'> | undefined), error: e.code }) ?? e.message;
}

/**
 * Its project's limits changed (its app said so): each process of the project's sessions is let go
 * once quiet (now if idle, when its turn ends otherwise), and the next message starts it again held
 * to them.
 */
export function projectLimitsChanged(io: Pick<SessionIo, 'live' | 'relaunchIfQuiet'>, projectPath: string): void {
  for (const l of io.live.values()) {
    if (l.record.projectPath !== projectPath || !l.handle) continue;
    if (!l.relaunch) l.relaunch = 'limits';
    void io.relaunchIfQuiet(l);
  }
}
