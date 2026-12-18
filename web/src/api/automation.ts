import type { AutomationElement, AutomationForm, AutomationKind, AutomationView, PieceFormView } from '../../../src/shared/api.ts';
import { post, request } from './http.ts';

/** What the tab keeps of its draft (E2): the draft it edits, the form and its decisions. */
export interface AutomationKeepBody {
  draft: { id: string; savedAt: number | null };
  /** The saved form this one starts from (`page.at`): the server refuses it when another tab saved since. */
  pageAt: number | null;
  form: unknown;
  replaces?: string;
  appliedFrom?: string;
  handled?: string;
  touched?: string[];
  declined?: string[];
  /** The person turned a recipe's or skill's draft into a routine's. */
  switchKind?: true;
}

export const automationApi = {
  /** A message that also leaves the tab's form for the assistant, as data behind the mark. */
  sendMessageWithAutomation: (id: string, text: string, mode: 'now' | 'after', form: AutomationForm | PieceFormView) =>
    post(`/api/sessions/${id}/messages`, { text, mode, automation: { form } }),
  /** The «Automatizar» tab of one session: its draft, its proposal and its trials, and what it made. */
  automation: async (id: string): Promise<AutomationView> => (await request(`/api/sessions/${id}/automation`)).json(),
  /** «Rutina nueva», «Receta nueva», «Skill nueva»: `replace` after the person said yes to replacing another kind's draft. */
  automationDraft: (id: string, kind: AutomationKind = 'routine') => post<AutomationView>(`/api/sessions/${id}/automation/draft`, { kind }),
  /** «Guardar» of a recipe or skill: `replaces` only a piece this draft's change or proposals named (the server checks it). */
  /** `convert`: the person confirmed turning the piece into the other kind. `etag`: its fingerprint after the save. */
  automationSavePiece: (id: string, b: { form: PieceFormView; proposalId?: string; replaces?: string; convert?: true }) => post<{ kind: 'recipe' | 'skill'; id: string; name: string; etag?: string }>(`/api/sessions/${id}/automation/save`, b),
  /** «Probar» a recipe or skill: a skill's one-line task, or a recipe's example values. */
  automationTryPiece: (id: string, b: { form: PieceFormView; task?: string; values?: Record<string, string>; attachments?: { uploaded?: string[]; project?: string[] }; indications?: string; choice: { assistant?: 'claude-code' | 'opencode'; model?: string | null; effort?: string | null; permissionMode?: 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions' }; folderTrust?: 'without' }) =>
    post<{ trialId: string; sessionId: string }>(`/api/sessions/${id}/automation/try`, b),
  /** «Editar» of a recipe or skill: the session that made it, or a new one in `projectPath` that waits for the first message (nothing spent). */
  changePiece: (name: string, o: { replace?: boolean; reload?: boolean; folderTrust?: 'without'; projectPath?: string } = {}) => post<{ sessionId: string; continued?: boolean }>(`/api/library/pieces/${encodeURIComponent(name)}/change`, o),
  automationDiscard: (id: string, expected?: AutomationElement) => post(`/api/sessions/${id}/automation/discard`, expected ? { expected } : {}),
  /**
   * Keeps the tab's form as it is being edited (E2), only onto the draft it names. `keepalive` lets it
   * finish while the page goes away (pagehide).
   */
  automationKeepForm: async (id: string, b: AutomationKeepBody, keepalive = false): Promise<{ at: number | null }> => {
    const res = await request(`/api/sessions/${id}/automation/form`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b), keepalive });
    const got = await res.json().catch(() => null) as { at?: unknown } | null;
    return { at: typeof got?.at === 'number' ? got.at : null };
  },
  automationSave: (id: string, b: { draft: unknown; choice: unknown; proposalId?: string }) => post<{ id: string; name: string }>(`/api/sessions/${id}/automation/save`, b),
  automationTry: (id: string, b: { form: AutomationForm; choice: unknown; folderTrust?: 'without'; proposalId?: string }) => post<{ trialId: string; sessionId: string }>(`/api/sessions/${id}/automation/try`, b),
  automationCancelTrial: (id: string, trialId: string) => post(`/api/sessions/${id}/automation/trials/${encodeURIComponent(trialId)}/cancel`, {}),
  /** A script trial's log, its end capped («Ver el registro»). */
  automationTrialLog: async (id: string, trialId: string) => (await request(`/api/sessions/${id}/automation/trials/${encodeURIComponent(trialId)}/log`)).json() as Promise<{ text: string; truncated: boolean }>,
  /** One order a trial was allowed once, as a rule: the server knows its text, the page says which. */
  automationSaveTrialRule: (id: string, trialId: string, b: { ruleId: string; kind: 'exact' | 'args' }) => post<{ ruleId: string }>(`/api/sessions/${id}/automation/trials/${encodeURIComponent(trialId)}/rules`, b),
  /** «Quitar de la lista»: a routine by its id, or a recipe or skill (`piece`) by its name. */
  automationForget: (id: string, creationId: string, kind: 'routine' | 'piece' = 'routine') => post(`/api/sessions/${id}/automation/creations/${encodeURIComponent(creationId)}/remove`, kind === 'piece' ? { kind } : {}),
};
