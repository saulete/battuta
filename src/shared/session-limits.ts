import { parseRef } from './models.ts';

/**
 * The limits a project holds its sessions to (spec 6, «Los límites de un proyecto», an app's): the
 * models it allows (null: any), whether it may reach the web, and the connectors it allows (null or
 * absent: every one on in the project). Each assistant's translator makes its process keep them, and
 * Battuta's own tools keep them too; a limit an assistant cannot keep is never pretended.
 */
export interface HeldLimits {
  web: boolean;
  models: readonly string[] | null;
  connectors?: readonly string[] | null;
}

/** A model reference as compared: its provider and model, after `canon` (the reference that answers). */
const keyOf = (ref: string, canon: (ref: string) => string): string => {
  const r = parseRef(canon(ref));
  return `${r.provider}/${r.model}`;
};

/**
 * Whether a model reference is one the limits allow. `models` null: any. No reference (a session of
 * the assistant's own default) is never one a list named: with a list, the model must be known.
 */
export function modelAllowed(ref: string | null | undefined, models: readonly string[] | null, canon: (ref: string) => string = (r) => r): boolean {
  if (models === null) return true;
  if (!ref) return false;
  const key = keyOf(ref, canon);
  return models.some((m) => keyOf(m, canon) === key);
}

/** The first model the limits allow that this assistant serves (`serves`, by provider), or null. */
export function firstAllowed(models: readonly string[], serves: (provider: string) => boolean): string | null {
  return models.find((m) => serves(parseRef(m).provider)) ?? null;
}
