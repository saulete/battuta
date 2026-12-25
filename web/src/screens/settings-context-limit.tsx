import { CONTEXT_LIMITS, type ContextLimit, type ContextLimitView } from '../../../src/shared/context-limit.ts';
import { ASSISTANT_NAMES, KNOWN_ASSISTANTS, type AssistantId } from '../../../src/shared/assistants.ts';
import type { Defaults } from '../../../src/shared/api.ts';
import { post } from '../api.ts';
import { can, type PageCapabilityTable } from '../assistants.ts';
import { defaults } from '../models.ts';
import { appState, t } from '../store.ts';
import { Field, Select } from '../design/primitives.tsx';
import { assistantOn, failed } from './settings-provider-card.tsx';

/** The size saved in this person's settings, as the view of `/api/defaults` carries it. */
const savedLimit = (): ContextLimit | null => (defaults.value as Defaults & Partial<ContextLimitView>).contextLimit ?? null;

/**
 * The assistants that are on and whose sessions the maximum size cannot apply to, decided by the
 * `contextLimit` capability, never by an assistant's name (spec 6).
 */
export function assistantsWithoutLimit(capabilities: PageCapabilityTable | undefined): AssistantId[] {
  return KNOWN_ASSISTANTS.filter((a) => assistantOn(a) && !can({ assistant: a }, 'contextLimit', capabilities));
}

/**
 * «Tamaño máximo de conversación», in Ajustes › Avanzado (spec 6): one size per person, read at the
 * end of every turn. A saved value survives another setting's save, and an assistant without the
 * capability says here that the size does not apply to its sessions.
 */
export function ContextLimitSection({ capabilities = appState.value?.assistants }: { capabilities?: PageCapabilityTable } = {}) {
  const tr = t.value;
  const current = savedLimit();
  const notes = assistantsWithoutLimit(capabilities);
  const save = async (next: ContextLimit | null) => {
    const before = current;
    // The select follows the click at once; a refused save goes back to what the server had.
    defaults.value = { ...defaults.value, contextLimit: next } as Defaults;
    try {
      defaults.value = await post<Defaults>('/api/defaults', { contextLimit: next });
    } catch {
      defaults.value = { ...defaults.value, contextLimit: before } as Defaults;
      failed();
    }
  };
  return (
    <div class="st-section st-sub">
      <Field
        layout="row"
        label={tr('settings.contextLimit')}
        hint={<>
          {tr('settings.contextLimitHint')}
          {notes.map((a) => <span key={a}><br />{tr('settings.contextLimitOff', { assistant: ASSISTANT_NAMES[a] })}</span>)}
        </>}
      >
        <Select
          value={current === null ? '' : String(current)}
          onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value;
            void save(v === '' ? null : (Number(v) as ContextLimit));
          }}
        >
          <option value="">{tr('settings.contextLimitNone')}</option>
          {CONTEXT_LIMITS.map((n) => <option key={n} value={String(n)}>{`${n / 1000}K`}</option>)}
        </Select>
      </Field>
    </div>
  );
}
