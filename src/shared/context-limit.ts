/**
 * «Tamaño máximo de conversación» (spec 6): the sizes a person can choose, a closed list. Without
 * one (null) there is no limit, as before. Battuta asks the session to summarise itself when its
 * context reaches CONTEXT_LIMIT_SHARE of the chosen size, whatever the model's window.
 */
export const CONTEXT_LIMITS = [128_000, 256_000, 500_000] as const;
export type ContextLimit = (typeof CONTEXT_LIMITS)[number];

/** The share of the chosen size at which a session is summarised: 500K summarises at 400K. */
export const CONTEXT_LIMIT_SHARE = 0.8;

export const isContextLimit = (v: unknown): v is ContextLimit => (CONTEXT_LIMITS as readonly unknown[]).includes(v);

/**
 * What Ajustes › Modelos reads of it in the view of `/api/defaults` and saves back: `null` is no
 * limit. It lives here, not in `Defaults`, so the frozen contract (`src/shared/api.ts`) does not grow.
 */
export interface ContextLimitView {
  contextLimit: ContextLimit | null;
}
