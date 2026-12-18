import { useEffect, useState } from 'preact/hooks';
import type { AssistantId } from '../../../src/shared/assistants.ts';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import { LEVELS, LEVEL_COST, LEVEL_TYPES, TIER_GROUPS, type LevelId, type LevelReservation, type LevelType, type LevelVariant } from '../../../src/shared/levels.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api } from '../api.ts';
import { t, appState } from '../store.ts';
import { allProviders, claudeChoices, defaults, loadModelSettings, opencodeFreeList, loadOpencodeFree, providerModels, loadProviderModels, servesOf, choiceOf, modesFor, readyAssistant } from '../models.ts';
import { shownModelText } from '../model-names.ts';
import { parseRef } from '../../../src/shared/models.ts';
import { ModelText } from '../components/ModelText.tsx';
import { Button, Field, IconButton, Input, SegmentedControl, Select, Sheet, StatusBadge } from '../design/primitives.tsx';
import { ModelMenu, EffortPicker } from '../components/ModelPicker.tsx';
import { Pill } from '../components/Pill.tsx';
import { showToast } from '../toast.ts';
import './settings-levels.css';

const failed = () => showToast(t.value('files.failed', { detail: '' }));
const NAME: Record<LevelId, Key> = { fast: 'levels.fast', normal: 'levels.normal', advanced: 'levels.advanced', superior: 'levels.superior' };
const WHY_FALLBACK: Record<LevelId, Key> = { fast: 'levels.fastWhy', normal: 'levels.normalWhy', advanced: 'levels.advancedWhy', superior: 'levels.superiorWhy' };
const TYPE: Record<LevelType, Key> = {
  session: 'levels.type.session', proposal: 'levels.type.proposal', routine: 'levels.type.routine',
  recipe: 'levels.type.recipe', 'mail-classify': 'levels.type.mailClassify', 'mail-reply': 'levels.type.mailReply',
};

const emptyVariant = (id: LevelId): LevelVariant => ({
  model: null,
  effort: id === 'fast' ? 'low' : id === 'normal' ? null : 'high',
  ultracode: false,
  reservations: id === 'superior' ? [{ level: 'advanced' }] : [],
});

/** The four levels as the person saved them; an older server has none and gets today's empties. */
function variants(): Record<LevelId, Partial<Record<AssistantId, LevelVariant>>> {
  const out = {} as Record<LevelId, Partial<Record<AssistantId, LevelVariant>>>;
  for (const id of LEVELS) out[id] = defaults.value.levels?.levels.find((l) => l.id === id)?.variants ?? {};
  return out;
}

function reserveLabel(r: LevelReservation): string {
  if (r.level) return t.value(NAME[r.level]);
  return r.model ? shownModelText(r.model) : '';
}

/** The models and levels a reserve may name, for this assistant: only what its menus offer. */
function reserveOptions(assistant: AssistantId, current: LevelId): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = LEVELS.filter((id) => id !== current).map((id) => ({ value: `level:${id}`, label: t.value(NAME[id]) }));
  if (assistant === 'claude-code') {
    for (const c of claudeChoices.value) out.push({ value: `model:${c.ref}`, label: c.label });
  } else {
    for (const m of opencodeFreeList.value?.models ?? []) out.push({ value: `model:opencode/${m.value}`, label: m.name || m.value });
    for (const p of allProviders.value.filter((x) => servesOf(x).includes('opencode'))) {
      const loaded = providerModels.value[p.id];
      if (!loaded) { loadProviderModels(p.id); continue; }
      for (const m of loaded.models) out.push({ value: `model:${p.id}/${m.id}`, label: `${p.name} · ${m.name}` });
    }
  }
  return out;
}

type SaveVariant = (next: LevelVariant) => void | Promise<void>;
type SaveLabel = (label: { name?: string | null; phrase?: string | null }) => void | Promise<void>;

function LevelCard({ id, assistant, onSave, onLabel }: { id: LevelId; assistant: AssistantId; onSave: SaveVariant; onLabel: SaveLabel }) {
  const tr = t.value;
  const variant = variants()[id][assistant] ?? emptyVariant(id);
  const saved = defaults.value.levels?.levels.find((l) => l.id === id);
  const [open, setOpen] = useState(false);
  // Open when the level sets its own permission mode, also once the levels arrive: a mode is not hidden.
  const [more, setMore] = useState(!!variant.permissionMode);
  useEffect(() => { if (variant.permissionMode) setMore(true); }, [variant.permissionMode]);
  const [name, setName] = useState(saved?.name ?? '');
  const [phrase, setPhrase] = useState(saved?.phrase ?? '');
  useEffect(() => { setName(saved?.name ?? ''); setPhrase(saved?.phrase ?? ''); }, [saved?.name, saved?.phrase]);
  const choice = choiceOf(variant.model, assistant);
  const options = reserveOptions(assistant, id);
  const add = (value: string) => {
    if (!value) return;
    const [kind, ...rest] = value.split(':');
    const r: LevelReservation = kind === 'level' ? { level: rest[0] as LevelId } : { model: rest.join(':') };
    void onSave({ ...variant, reservations: [...variant.reservations, r] });
  };
  return (
    <div class="panel prov-card level-card" role="group" aria-label={tr(NAME[id])}>
      <div class="prov-head">
        <span class="prov-name">{saved?.name ?? tr(NAME[id])}</span>
        <StatusBadge><span class="sr-only">{tr('levels.costLabel')}</span><span aria-hidden="true">{'€'.repeat(LEVEL_COST[id])}</span></StatusBadge>
        {id === 'superior' && <StatusBadge tone="amber">{tr('levels.superiorExpensive')}</StatusBadge>}
      </div>
      <span class="meta">{saved?.phrase ?? tr(WHY_FALLBACK[id])}</span>
      {id === 'normal' && <span class="meta">{tr('levels.normalFromDefaults')}</span>}
      <div class="st-line level-label-row">
        <label class="k" for={`level-name-${id}`}>{tr('levels.nameLabel')}</label>
        <Input id={`level-name-${id}`} maxLength={40} value={name} placeholder={tr(NAME[id])} onInput={(e) => setName((e.target as HTMLInputElement).value)} onBlur={() => { if (name.trim() !== (saved?.name ?? '')) void onLabel({ name: name.trim() || null }); }} />
        {(name || saved?.name) && <Button variant="link" type="button" onClick={() => { setName(''); void onLabel({ name: null }); }}>{tr('levels.resetName')}</Button>}
        <label class="k" for={`level-phrase-${id}`}>{tr('levels.phraseLabel')}</label>
        <Input id={`level-phrase-${id}`} class="st-grow" maxLength={200} value={phrase} placeholder={tr(WHY_FALLBACK[id])} onInput={(e) => setPhrase((e.target as HTMLInputElement).value)} onBlur={() => { if (phrase.trim() !== (saved?.phrase ?? '')) void onLabel({ phrase: phrase.trim() || null }); }} />
        {(phrase || saved?.phrase) && <Button variant="link" type="button" onClick={() => { setPhrase(''); void onLabel({ phrase: null }); }}>{tr('levels.resetPhrase')}</Button>}
      </div>
      <div class="prov-grid">
        <span class="k">{tr('levels.model')}</span>
        <span>
          <Pill label={<ModelText text={choice ? choice.label : tr('levels.assistantChooses')} />} menuCls="model-menu" open={open} onToggle={setOpen} what={tr('levels.model')}>
            <ModelMenu value={variant.model} assistant={assistant} onPick={(ref) => { setOpen(false); void onSave({ ...variant, model: ref }); }}
              {...(assistant === 'opencode' ? { onAssistantChooses: () => { setOpen(false); void onSave({ ...variant, model: null }); } } : {})} />
          </Pill>
          <Button variant="link" class="level-chooses" type="button" onClick={() => void onSave({ ...variant, model: null })}>{tr('levels.assistantChooses')}</Button>
        </span>
        {choice && (choice.efforts.length > 0 || choice.noEffort) && (
          <>
            <span class="k">{tr('levels.effort')}</span>
            <EffortPicker inline choice={choice} assistant={assistant} effort={variant.effort} onEffort={(e) => void onSave({ ...variant, effort: e as LevelVariant['effort'] })}
              ultracode={variant.ultracode} onUltracode={(on) => void onSave({ ...variant, ultracode: on })} />
          </>
        )}
        <Sheet class="prov-full level-advanced" elevated={false} padded={false} title={tr('levels.reservesAndPermissions')} fold={{ open: more, onToggle: () => setMore((v) => !v) }}>
          <div class="prov-grid">
        <Field layout="row" class="prov-full" label={tr('levels.permissions')}>
          <Select aria-label={tr('levels.permissions')} value={variant.permissionMode ?? ''} onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value;
            void onSave({ ...variant, ...(v ? { permissionMode: v as LevelVariant['permissionMode'] } : { permissionMode: undefined }) });
          }}>
            <option value="">{tr('levels.permissionsDefault')}</option>
            {modesFor(true, defaults.value.allowBypass, variant.permissionMode).map((m) => <option key={m} value={m}>{tr(`modes.${m}` as Key)}</option>)}
          </Select>
        </Field>
        <Field layout="row" class="prov-full" label={tr('levels.reserves')}>
          <span class="st-inline level-reserves">
            {variant.reservations.length === 0 && <span class="meta">{tr('levels.noReserves')}</span>}
            {variant.reservations.map((r, i) => (
              <StatusBadge key={`${r.model ?? r.level}-${i}`}>
                {reserveLabel(r)}
                <IconButton icon="close" size="sm" label={tr('levels.removeReserve', { name: reserveLabel(r) })} onClick={() => void onSave({ ...variant, reservations: variant.reservations.filter((_, j) => j !== i) })} />
              </StatusBadge>
            ))}
          </span>
          <Select aria-label={tr('levels.addReserve')} value="" onChange={(e) => { add((e.target as HTMLSelectElement).value); (e.target as HTMLSelectElement).value = ''; }}>
            <option value="">{tr('levels.addReserve')}</option>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <span class="meta">{tr('levels.reservesHint')}</span>
        </Field>
        {(saved?.suggestions?.[assistant] ?? []).length > 0 && (() => {
          const suggestions = (saved?.suggestions?.[assistant] ?? []).filter((s) => s !== variant.model);
          const provider = variant.model ? parseRef(variant.model).provider : null;
          const fresh = suggestions.filter((s) => !variant.reservations.some((r) => r.model === s));
          const fill = () => {
            const add = fresh.filter((s) => !provider || parseRef(s).provider !== provider).slice(0, 10 - variant.reservations.length);
            if (add.length) void onSave({ ...variant, reservations: [...variant.reservations, ...add.map((model) => ({ model }))] });
          };
          return (
            <>
              <Field layout="row" class="prov-full" label={tr('levels.suggestions')} labelFor={false}>
                <span class="st-inline level-suggestions">
                  {suggestions.map((s) => <Button variant="link" key={s} type="button" onClick={() => void onSave({ ...variant, model: s })}>{shownModelText(s)}</Button>)}
                </span>
                {fresh.length > 0 && <Button size="sm" type="button" onClick={fill}>{tr('levels.fillReserves')}</Button>}
                <span class="meta">{tr('levels.suggestionsHint')}</span>
              </Field>
            </>
          );
        })()}
          </div>
        </Sheet>
      </div>
    </div>
  );
}

function Types() {
  const tr = t.value;
  const types = defaults.value.levels?.types;
  const levelName = (id: LevelId) => defaults.value.levels?.levels.find((l) => l.id === id)?.name ?? tr(NAME[id]);
  if (!types) return null;
  const change = async (type: LevelType, level: LevelId) => {
    try {
      const v = await api.saveLevels({ types: { ...types, [type]: level } });
      defaults.value = { ...defaults.value, levels: v };
    } catch { failed(); }
  };
  return (
    <section class="st-section">
      <span class="lbl">{tr('levels.types')}</span>
      <span class="meta">{tr('levels.typesHint')}</span>
      <div class="panel prov-card">
        <div class="prov-grid">
          {LEVEL_TYPES.map((type) => (
            <label key={type} class="st-line level-type-row">
              <span class="k">{tr(TYPE[type])}</span>
              <Select value={types[type]} onChange={(e) => void change(type, (e.target as HTMLSelectElement).value as LevelId)}>
                {LEVELS.map((id) => <option key={id} value={id}>{levelName(id)}{id === 'superior' ? ` · ${tr('levels.superiorExpensiveShort')}` : ''}</option>)}
              </Select>
            </label>
          ))}
        </div>
      </div>
    </section>
  );
}

function FamiliesHelp() {
  const tr = t.value;
  const levels = defaults.value.levels?.levels ?? [];
  if (!levels.length) return null;
  return (
    <details class="level-families">
      <summary>{tr('levels.familiesTitle')}</summary>
      <p class="meta">{tr('levels.familiesHint')}</p>
      <table class="level-families-table">
        <thead>
          <tr>
            <th scope="col">{tr('levels.label')}</th>
            <th scope="col">{tr('levels.phraseLabel')}</th>
            <th scope="col">{tr('levels.costLabel')}</th>
            {TIER_GROUPS.map((g) => <th key={g} scope="col">{tr(`levels.family.${g}` as Key)}</th>)}
          </tr>
        </thead>
        <tbody>
          {levels.map((l) => (
            <tr key={l.id}>
              <th scope="row">{l.name ?? tr(NAME[l.id])}</th>
              <td>{l.phrase ?? tr(WHY_FALLBACK[l.id])}</td>
              <td>{'€'.repeat(l.cost)}</td>
              {TIER_GROUPS.map((g) => <td key={g}>{l.families?.filter((f) => f.group === g).map((f) => f.label).join(' · ') || '—'}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/**
 * Ajustes › Niveles (spec 6, phase 2): one tab per assistant, the four levels with their model,
 * effort, permissions and ordered reserves, and the type table. Everything is the person's and
 * optional; an older server says none and today's empties are shown.
 */
export function LevelsSection() {
  const tr = t.value;
  const ready = appState.value?.ready ?? [];
  const first = readyAssistant(ready) as AssistantId;
  const [assistant, setAssistant] = useState<AssistantId>(first);
  useEffect(() => { loadOpencodeFree(); }, []);
  const saveLabel = async (level: LevelId, label: { name?: string | null; phrase?: string | null }) => {
    try { const v = await api.saveLevels({ level, label }); defaults.value = { ...defaults.value, levels: v }; } catch { failed(); }
  };
  const save = async (level: LevelId, next: LevelVariant) => {
    try {
      const v = await api.saveLevels({ level, assistant, variant: next });
      defaults.value = { ...defaults.value, levels: v };
      // Normal is also the assistant's default of «Nueva sesión»: read the whole view again.
      if (level === 'normal') await loadModelSettings();
    } catch { failed(); }
  };
  return (
    <section class="st-section">
      <span class="meta">{tr('levels.intro')}</span>
      <span class="meta">{tr('levels.labelHint')}</span>
      <SegmentedControl
        label={tr('levels.assistants')}
        value={assistant}
        onChange={setAssistant}
        options={(['claude-code', 'opencode'] as const).map((id) => ({
          value: id,
          label: `${ASSISTANT_NAMES[id]}${ready.includes(id) ? '' : ` · ${tr('levels.assistantOff')}`}`,
        }))}
      />
      <FamiliesHelp />
      <div>
        {LEVELS.map((id) => <LevelCard key={`${assistant}-${id}`} id={id} assistant={assistant} onSave={(next) => save(id, next)} onLabel={(label) => saveLabel(id, label)} />)}
      </div>
      <Types />
    </section>
  );
}
