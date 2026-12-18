import { signal } from '@preact/signals';
import type { VNode } from 'preact';
import type { AutomationView, SessionSummary } from '../../../src/shared/api.ts';
import type { SessionOrigin } from '../session-origin.ts';
import { t } from '../store.ts';
import { automationFormOf } from '../automation.ts';
import { AutomatePanel } from '../builder/AutomatePanel.tsx';
import type { BuilderFormPayload } from '../builder/routine-builder.ts';
import { RoutineDraftVista, PieceDraftVista } from './automate-vista.tsx';
import type { SessionCanvas } from './SessionView.tsx';

/**
 * The canvas of a session opened from Automatizar (4B): when its draft is the element it was opened
 * from, the session shows that element's canvas — Vista (the draft as a document) and Editar (the
 * «Automatizar» panel, with «Probar», its trials and «Guardar») — beside the chat, instead of its own
 * tabs. Null for any other session.
 */
export const sessionCanvasTab = signal<{ sessionId: string; tab: string } | null>(null);

const routineOf = (form: BuilderFormPayload): Parameters<typeof RoutineDraftVista>[0]['r'] => ({
  id: 'draft',
  name: form.name,
  projectPath: form.projectPath,
  kind: form.kind === 'script' ? 'script' : 'ai',
  ...(form.prompt !== undefined ? { prompt: form.prompt } : {}),
  ...(form.command ? { command: form.command } : {}),
  ...(form.recipe ? { recipe: form.recipe } : {}),
  schedule: form.schedule,
  missed: form.missed,
  notify: form.notify,
  paused: false,
  createdAt: 0,
  lastCheck: 0,
  rev: 0,
  next: null,
  runs: [],
  ...(form.model ? { model: form.model } : {}),
  ...(form.effort ? { effort: form.effort } : {}),
  ...(form.permissionMode ? { permissionMode: form.permissionMode } : {}),
  where: form.where,
  ...(form.assistant ? { assistant: form.assistant } : {}),
});

function DraftVista({ sessionId, view }: { sessionId: string; view: AutomationView }): VNode {
  const tr = t.value;
  // The tab's local form, or the server's until it arrives: Vista draws the draft as it is, never
  // «nada» for a frame while the view loads.
  const form = automationFormOf(sessionId) ?? (view.draft?.form ? (view.draft.form as unknown as BuilderFormPayload) : view.draft?.pieceForm ?? null);
  if (!form) return <p class="ac-lead">{tr('builder.automate.nothing')}</p>;
  return 'piece' in form ? <PieceDraftVista form={form} /> : <RoutineDraftVista r={routineOf(form)} />;
}

export function sessionCanvasFor(s: SessionSummary, view: AutomationView, origin: SessionOrigin): SessionCanvas | null {
  const draft = view.draft;
  if (!draft) return null;
  const names = origin.kind === 'routines'
    ? draft.routineId === origin.key.replace(/^r-/, '')
    : origin.kind === 'recipes' || origin.kind === 'library'
      ? draft.pieceName === origin.name
      : false;
  if (!names) return null;
  const tr = t.value;
  const active = sessionCanvasTab.value?.sessionId === s.id ? sessionCanvasTab.value.tab : 'vista';
  return {
    tabs: [
      { value: 'vista', label: tr('automate.canvas.vista') },
      { value: 'edit', label: tr('automate.canvas.edit') },
    ],
    active,
    onSelect: (value) => { sessionCanvasTab.value = { sessionId: s.id, tab: value }; },
    render: (value) => value === 'edit'
      ? <div class="automate-tab"><AutomatePanel s={s} view={view} loading={false} /></div>
      // The panel stays mounted (hidden) behind Vista: its effect is what applies a proposal that
      // arrives, and the Vista reads the form it leaves, so the document follows it without opening Editar.
      : <><DraftVista sessionId={s.id} view={view} /><div class="ac-automate-hidden" hidden><AutomatePanel s={s} view={view} loading={false} /></div></>,
  };
}
