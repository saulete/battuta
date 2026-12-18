import type { AutomationView } from '../src/shared/api.ts';

/**
 * What the page does before «Guardar» or «Probar» names a proposal (spec 6): the tab's form is kept on
 * the server with the proposal it applied (`appliedFrom`), because the server saves and tries only the
 * proposal it knows applied. For tests that save or try with a `proposalId` as the page would: the body's
 * form (`draft` for a routine, `form` for a recipe or skill) is kept with that proposal applied. A body
 * without a proposal keeps nothing. What the keep answers is left to the save that follows to show.
 */
export async function applyFirst(
  post: (path: string, body?: unknown) => Promise<Response>,
  get: <T>(path: string) => Promise<T>,
  sessionId: string,
  body: unknown,
): Promise<void> {
  const b = body as { proposalId?: string; draft?: Record<string, unknown>; form?: Record<string, unknown> } | null;
  if (!b?.proposalId) return;
  const v = await get<AutomationView>(`/api/sessions/${sessionId}/automation`);
  if (!v.draft?.id) return;
  // The form as the tab keeps it: never a command (the server refuses one there, as on save).
  const { command: _command, replaces: _replaces, ...form } = (b.draft ?? b.form ?? {}) as Record<string, unknown>;
  await post(`/api/sessions/${sessionId}/automation/form`, {
    draft: { id: v.draft.id, savedAt: v.draft.savedAt ?? null }, pageAt: v.draft.page?.at ?? null,
    form, appliedFrom: b.proposalId, handled: b.proposalId,
    ...(v.draft.page?.declined?.length ? { declined: v.draft.page.declined } : {}),
  });
}
