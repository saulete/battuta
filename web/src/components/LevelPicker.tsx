import { useState } from 'preact/hooks';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { LEVELS, LEVEL_COST, type LevelId, type LevelVariant } from '../../../src/shared/levels.ts';
import type { AssistantId } from '../../../src/shared/assistants.ts';
import { defaults } from '../models.ts';
import { t } from '../store.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Pill } from './Pill.tsx';

const NAME: Record<LevelId, Key> = { fast: 'levels.fast', normal: 'levels.normal', advanced: 'levels.advanced', superior: 'levels.superior' };
const WHY: Record<LevelId, Key> = { fast: 'levels.fastWhy', normal: 'levels.normalWhy', advanced: 'levels.advancedWhy', superior: 'levels.superiorWhy' };
const COST = (level: LevelId): string => '€'.repeat(LEVEL_COST[level]);

/** The level as Ajustes keeps it: its name, phrase and cost, and the variant of this assistant. */
export function levelInfo(level: LevelId): import('../../../src/shared/levels.ts').LevelView | null {
  return defaults.value.levels?.levels.find((l) => l.id === level) ?? null;
}

export function levelVariant(level: LevelId, assistant: AssistantId): LevelVariant | null {
  return levelInfo(level)?.variants[assistant] ?? null;
}

/**
 * The level a session, a routine or a recipe starts with (spec 6, phase 2): Rápido, Normal,
 * Avanzado or Superior. Choosing it does not send a model: Battuta resolves the level and its reserves.
 */
export function LevelPicker({ value, assistant, onPick, disabled }: {
  value: LevelId;
  assistant: AssistantId;
  /** The level and its variant for this assistant; a level with no variant is still offered, said. */
  onPick: (level: LevelId, variant: LevelVariant | null) => void;
  disabled?: boolean;
}) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const info = levelInfo(value);
  const label = `${info?.name ?? tr(NAME[value])} · ${COST(value)}`;
  return (
    <Pill label={label} icon="bolt" cls="level-pill" menuCls="level-menu" open={open} onToggle={setOpen} what={tr('levels.label')} disabled={disabled} title={tr('levels.label')}>
      <div class="level-menu-head">{tr('levels.label')}</div>
      {LEVELS.map((id) => {
        const variant = levelVariant(id, assistant);
        const one = levelInfo(id);
        return (
          <button key={id} type="button" role="menuitemradio" aria-checked={value === id} class={`menu-item level-option${value === id ? ' on' : ''}`} onClick={() => { setOpen(false); onPick(id, variant); }}>
            <span class="grow">
              <span class="level-name">{one?.name ?? tr(NAME[id])} · {COST(id)}</span>
              <span class="ds-meta level-why">{one?.phrase ?? tr(WHY[id])}</span>
              {id === 'superior' && <span class="meta level-cost">{tr('levels.superiorExpensive')}</span>}
              {!variant && <span class="meta level-missing">{tr('levels.noVariant')}</span>}
            </span>
            {value === id && <DesignIcon name="check" size={13} />}
          </button>
        );
      })}
    </Pill>
  );
}
