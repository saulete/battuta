import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { shownModelText } from '../model-names.ts';
import { ModelText } from './ModelText.tsx';
import { t, go, appState } from '../store.ts';
import { technicalOn } from '../modules.ts';
import { IconButton, Input, StatusBadge, Switch } from '../design/primitives.tsx';
import { assistantName, can } from '../assistants.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { SessionReads } from './SessionReads.tsx';
import { CLAUDE, parseRef } from '../../../src/shared/models.ts';
import {
  assistantsOfModel, claudeChoices, providerChoices, providerList, allProviders, servesOf, providerModels, loadProviderModels, defaults, toggleFavorite, choiceOf, favoriteRefs,
  modesFor, MODE_ICON, opencodeFreeList, loadOpencodeFree, effortShown, usesFreeModels, usesFreeProvider, usesPageCatalog, type ModelChoice,
} from '../models.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { ASSISTANT_MODE_NAMES, DEFAULT_ASSISTANT } from '../../../src/shared/assistants.ts';

/** How many models a group shows before asking to search (OpenRouter lists hundreds). */
const GROUP_MAX = 40;
export const SHIFT_TAB = '⇧ + Tab';
/** OpenCode's free models switched on in Ajustes: its own setting, not a branch by assistant. */
const freeModelsOn = (): boolean => !!appState.value?.opencode?.freeModels;

/**
 * The model menu (spec 6): a search box, Favoritos first, then one group per provider; every row
 * with the provider in front of the name and a star.
 */
export function ModelMenu({ value, onPick, inSession, assistant, onAssistantChooses, also, effort, pinned, noneLabel, onNone, hideDefault = false, brief = false }: {
  value: string | null; onPick: (ref: string) => void; inSession?: boolean; /** Whose models. */ assistant: string;
  /** No model of the person's: the assistant chooses (OpenCode picks one of its free ones). Offered when given and they are on. */
  onAssistantChooses?: () => void;
  /** Ajustes › Modelos with two assistants on: this one's menu plus the other's providers and free models. */
  also?: string;
  /** The effort of the chosen model (an EffortPicker): fixed under the search, outside the long list. */
  effort?: ComponentChildren;
  /** A row first in the list, with a tag (a proposal's suggested model): the same row as the others. */
  pinned?: { ref: string; tag: string };
  /** «Ninguno»: no model at all (mail classification: rules only), as the first row. */
  noneLabel?: string; onNone?: () => void;
  /**
   * The first row already says «Por defecto»: the catalogue's own default rows are left out, so the
   * person chooses once (the card of a flow's step, where the default is the flow's and not a model).
   */
  hideDefault?: boolean;
  /**
   * A short menu (the card of a flow's step): with nothing typed, only «Por defecto», the model the
   * step runs now and Favoritos; the providers' models appear on searching, each under its provider
   * and with no assistant headings, because what is chosen is a model.
   */
  brief?: boolean;
}) {
  const tr = t.value;
  const [q, setQ] = useState('');
  const ownCatalog = usesPageCatalog(assistant);
  // Its providers, never another's. Both: every provider of either. A short menu has no assistant to
  // narrow by: every provider the person has, each under its own name, whichever serves it.
  const providers = brief ? allProviders.value : allProviders.value.filter((p) => servesOf(p).includes(assistant));
  // Both assistants (Ajustes › Modelos): the other's providers in a section of their own.
  const alsoProviders = !brief && also ? allProviders.value.filter((p) => servesOf(p).includes(also)) : [];
  useEffect(() => { for (const p of [...providers, ...alsoProviders]) loadProviderModels(p.id); }, [[...providers, ...alsoProviders].map((p) => p.id).join()]);
  const needle = q.trim().toLowerCase();
  const match = (c: ModelChoice) => !needle || `${c.label} ${shownModelText(c.isDefault ? null : c.ref)}`.toLowerCase().includes(needle);
  const current = choiceOf(value)?.ref ?? value;
  const favs = favoriteRefs(defaults.value.favorites);
  // Favoritos is one list for both assistants: each menu shows only what its assistant can use,
  // as its groups do; with both (Ajustes), either's. A free list is shown only while it is on.
  const servedHere = (ref: string) => {
    // The own free list is hidden while it is off; a paid provider that serves an assistant is not.
    if (usesFreeProvider(parseRef(ref).provider) && !freeModelsOn()) return false;
    // A short menu has no assistant to narrow by: the person's favourites, whichever one serves them.
    if (brief) return true;
    const by = assistantsOfModel(ref);
    return by.includes(assistant) || (!!also && by.includes(also));
  };
  const favChoices = favs.filter(servedHere).map((ref) => choiceOf(ref) ?? { ref, label: ref, provider: ref.split('/')[0] ?? '', efforts: [], effortsKnown: false, auto: false, ultracode: false, isDefault: false }).filter(match);
  // The model the step runs now, which stays in sight without typing even when it is not a favourite.
  const currentChoice: ModelChoice | null = value
    ? (choiceOf(value) ?? { ref: value, label: value, provider: value.split('/')[0] ?? '', efforts: [], effortsKnown: false, auto: false, ultracode: false, isDefault: false })
    : null;
  const keepCurrent = !!brief && !needle && !!currentChoice && !favChoices.some((c) => c.ref === currentChoice.ref);
  // A short menu keeps the providers and their models out of sight until the person searches.
  const showGroups = !brief || !!needle;
  const groups: { id: string; name: string; state: 'loading' | 'ok' | 'error'; items: ModelChoice[] }[] = [
    // The catalog's «Default» and the model it stands for have the same name: shown once, as the default.
    ...(ownCatalog ? [{ id: CLAUDE, name: 'Claude', state: 'ok' as const, items: claudeChoices.value.filter((c) => (c.isDefault || !claudeChoices.value.some((x) => x.isDefault && x.label === c.label)) && !(hideDefault && c.isDefault)).filter(match) }] : []),
    ...providers.map((p) => ({ id: p.id, name: p.name, state: providerModels.value[p.id]?.state ?? 'loading', items: providerChoices(p.id).filter(match) })),
  ];
  const alsoGroups: typeof groups = alsoProviders.map((p) => ({ id: `also-${p.id}`, name: p.name, state: providerModels.value[p.id]?.state ?? 'loading', items: providerChoices(p.id).filter(match) }));
  const row = (c: ModelChoice, key: string) => {
    const fav = favs.includes(c.ref);
    return (
      <div key={key} class="model-row">
        <button type="button" aria-pressed={c.ref === current} class={`menu-item model-item${c.ref === current ? ' on' : ''}`} onClick={() => onPick(c.ref)}>
          <span class="grow ellipsis"><ModelText text={shownModelText(c.isDefault ? null : c.ref)} /></span>
          {c.isDefault && <span class="meta">{tr('modelMenu.default')}</span>}
          {c.ref === current && <DesignIcon name="check" size={13} class="tick" />}
        </button>
        <IconButton icon="star" class="star-btn" pressed={fav} label={tr(fav ? 'modelMenu.unstar' : 'modelMenu.star')} onClick={() => void toggleFavorite(c.ref)} />
      </div>
    );
  };
  // A free list on: one entry leaves the model to its assistant, which picks one of them (the list
  // only comes from that assistant itself; Battuta keeps none).
  const freeMain = usesFreeModels(assistant);
  const freeAlso = !!also && usesFreeModels(also);
  const freeOn = freeModelsOn();
  const freeAssistant = freeOn ? (freeMain ? assistant : freeAlso ? also : null) : null;
  const freeEntry = freeMain && !!onAssistantChooses && freeOn
    && (!needle || `${tr('modelMenu.opencodeFree', { assistant: assistantName({ assistant }) })} ${tr('modelMenu.opencodeFreeAny', { assistant: assistantName({ assistant }) })}`.toLowerCase().includes(needle));
  // Their names, as the assistant gave them last (a session, or itself once downloaded): each one can be chosen.
  // Also inside a session (a model gone): its names can be chosen; only the generic entry needs a way to choose none.
  useEffect(() => { if (freeAssistant) loadOpencodeFree(); }, [freeAssistant]);
  const freeList = freeAssistant ? opencodeFreeList.value : null;
  const freeNames = (freeList?.models ?? []).filter((m) => !needle || `${m.name} ${m.value}`.toLowerCase().includes(needle));
  const nothing = !freeEntry && !freeNames.length && !favChoices.length && [...groups, ...alsoGroups].every((g) => !g.items.length && g.state === 'ok');
  const groupBlock = (g: (typeof groups)[number]) => (g.items.length > 0 || g.state !== 'ok') && (
    <div key={g.id} class="model-group">
      <span class="menu-group">{g.name}</span>
      {g.items.slice(0, needle ? 200 : GROUP_MAX).map((c) => row(c, `${g.id}-${c.ref}`))}
      {!needle && g.items.length > GROUP_MAX && <span class="menu-info">{tr('search.hits', { n: g.items.length - GROUP_MAX })} · {tr('modelMenu.search')}</span>}
      {g.state === 'loading' && <span class="menu-info">{tr('modelMenu.loading', { name: g.name })}</span>}
      {g.state === 'error' && <span class="menu-info">{tr('modelMenu.failed', { name: g.name })}</span>}
    </div>
  );
  // With both assistants, each one under its name: the main one's, then the other's. A short menu
  // never says them: what is chosen is a model, and its provider's name is enough.
  const both = !!also && !brief;
  const freeBlock = (
    <>
        {freeAssistant && (freeEntry || freeNames.length > 0) && (
          <div class="model-group">
            <span class="menu-group">{tr('modelMenu.opencodeFree', { assistant: assistantName({ assistant: freeAssistant }) })}{freeList && <span class="meta"> · {tr('modelMenu.opencodeFreeAt', { date: new Date(freeList.at).toLocaleDateString(appState.value?.lang ?? 'es', { day: 'numeric', month: 'short', ...(new Date(freeList.at).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}) }) })}</span>}</span>
            {freeEntry && (
              <div class="model-row">
                <button type="button" aria-pressed={!value} class={`menu-item model-item${!value ? ' on' : ''}`} onClick={() => onAssistantChooses!()}>
                  <span class="grow ellipsis">{tr('modelMenu.opencodeFreeAny', { assistant: assistantName({ assistant }) })}</span>
                  {!value && <DesignIcon name="check" size={13} class="tick" />}
                </button>
              </div>
            )}
            {freeNames.map((m) => (
              <div key={m.value} class="model-row">
                <button type="button" aria-pressed={value === m.value} class={`menu-item model-item${value === m.value ? ' on' : ''}`} onClick={() => onPick(m.value)}>
                  <span class="grow ellipsis">{m.name}</span>
                  <StatusBadge>{tr('modelMenu.freeTag')}</StatusBadge>
                  <span class="meta mono">{m.value}</span>
                  {value === m.value && <DesignIcon name="check" size={13} class="tick" />}
                </button>
              </div>
            ))}
          </div>
        )}
    </>
  );
  return (
    <div class="model-menu-body">
      {/* A session has no assistant selector of its own: its menu still says whose models these are. */}
      {inSession ? <span class="menu-assistant">{assistantName({ assistant })}</span> : null}
      <label class="model-search">
        <DesignIcon name="search" size={13} />
        <span class="visually-hidden">{tr('modelMenu.search')}</span>
        <Input type="search" value={q} autoFocus placeholder={tr('modelMenu.search')} onInput={(e) => setQ((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.stopPropagation()} />
      </label>
      {effort}
      {brief && !needle && favs.length === 0 && <span class="menu-info">{tr('modelMenu.starHint')}</span>}
      <div class="model-list" role="group" aria-label={tr('modelMenu.title')}>
        {noneLabel && onNone && (
          <div class="model-row">
            <button type="button" aria-pressed={!value} class={`menu-item model-item${!value ? ' on' : ''}`} onClick={onNone}>
              <span class="grow ellipsis">{noneLabel}</span>
              {!value && <DesignIcon name="check" size={13} class="tick" />}
            </button>
          </div>
        )}
        {keepCurrent && row(currentChoice, 'current')}
        {pinned && (
          <div class="model-row">
            <button type="button" aria-pressed={pinned.ref === current} class={`menu-item model-item suggested-model${pinned.ref === current ? ' on' : ''}`} onClick={() => onPick(pinned.ref)}>
              <span class="grow ellipsis"><ModelText text={shownModelText(pinned.ref)} /></span><StatusBadge tone="accent">{pinned.tag}</StatusBadge>
              {pinned.ref === current && <DesignIcon name="check" size={13} class="tick" />}
            </button>
          </div>
        )}
        {favChoices.length > 0 && (
          <>
            <span class="menu-group">{tr('modelMenu.favorites')}</span>
            {favChoices.map((c) => row(c, `fav-${c.ref}`))}
          </>
        )}
        {!both && showGroups && freeBlock}
        {both && <span class="menu-assistant">{assistantName({ assistant })}</span>}
        {showGroups && groups.map(groupBlock)}
        {both && (freeNames.length > 0 || alsoGroups.some((g) => g.items.length || g.state !== 'ok')) && <span class="menu-assistant">{assistantName({ assistant: also })}</span>}
        {both && freeBlock}
        {both && alsoGroups.map(groupBlock)}
        {nothing && <span class="menu-info">{tr('modelMenu.none')}</span>}
      </div>
      {inSession && providerList.value.length > 0 && <span class="menu-info">{tr('modelMenu.otherProvider')}</span>}
      <button type="button" class="menu-item add" onClick={() => go('settings', 'providerKeys')}>{tr('modelMenu.addProvider')}</button>
    </div>
  );
}

/**
 * The modes menu, as Claude Code itself draws it (spec 6): each mode with its icon and one line.
 * The effort and ultracode are the model's, in its menu (EffortPicker).
 */
export function ModeMenu({ mode, onMode, choice, routine, trial, assistant, sessionId }: {
  /** The assistant the modes are for: its own names are said under Battuta's. */
  assistant?: string;
  /** A live session: its own switch of reads and searches, and the note about the missing «Decide sola». */
  sessionId?: string;
  /** `choice`: the chosen model, for whether it offers «auto». */
  mode: string; onMode: (m: string) => void; choice: ModelChoice | null;
  /** A routine's runs (spec 6): no Plan (nobody would approve it), no Mayús+Tab. */
  routine?: boolean;
  /** A trial of a recipe or a skill: as a routine's runs, said for that trial. */
  trial?: boolean;
}) {
  const tr = t.value;
  const allow = defaults.value.allowBypass;
  const modes = modesFor(!!choice?.auto, allow, mode).filter((m) => (!(routine || trial) || m !== 'plan') && (m !== 'plan' || can({ assistant }, 'plan')));
  const shownAssistant = assistant ?? DEFAULT_ASSISTANT;
  const aliases = (ASSISTANT_MODE_NAMES as Record<string, Record<string, string> | null>)[shownAssistant];
  return (
    <div class="mode-menu-body" role="group">
      <div class="mode-head">
        <span class="mode-title">{tr('modeMenu.title')}</span>
        <span class="meta">{trial ? tr('modeMenu.forTrial') : routine ? tr('routines.forRuns') : tr('modeMenu.switch', { key: SHIFT_TAB })}</span>
      </div>
      {modes.map((m) => (
        <button key={m} type="button" role="menuitemradio" aria-checked={m === mode} class={`menu-item mode-item${m === mode ? ' on' : ''}${m === 'bypassPermissions' ? ' danger' : ''}`} onClick={() => onMode(m)}>
          <DesignIcon name={MODE_ICON[m] ?? 'hand'} size={18} class="mode-icon" />
          <span class="mode-text">
            <span class="mode-name">{tr(`modes.${m}` as Key)}</span>
            <span class="mode-help">{tr(`modeHelp.${m}` as Key)}{aliases?.[m] && <span class="mode-orig"> · {tr('modes.original', { name: aliases[m]! })}</span>}</span>
          </span>
          {m === mode && <DesignIcon name="check" size={14} class="tick" />}
        </button>
      ))}
      {/* «Saltarse los permisos» off in Ajustes is shown greyed, with the way to turn it on. */}
      {!allow && mode !== 'bypassPermissions' && (
        <button type="button" role="menuitem" aria-disabled="true" aria-label={`${tr('modes.bypassPermissions')} · ${tr('modeMenu.bypassOff')}`} class="menu-item mode-item off" onClick={() => go('settings', 'permissionsMore')}>
          <DesignIcon name={MODE_ICON.bypassPermissions ?? 'bypass'} size={18} class="mode-icon" />
          <span class="mode-text">
            <span class="mode-name">{tr('modes.bypassPermissions')}</span>
            <span class="mode-help">{tr('modeMenu.bypassOff')}</span>
          </span>
        </button>
      )}
      {/* An assistant with no «Decide sola», said once, in its permissions menu. */}
      {/* Today only the catalog's models offer «auto»; the other assistants have no such mode to show. */}
      {!usesPageCatalog(shownAssistant) && <span class="meta mode-menu-note">{tr('modeMenu.opencodeNoAuto', { assistant: assistantName({ assistant: shownAssistant }) })}</span>}
      {sessionId && <SessionReads sessionId={sessionId} />}
    </div>
  );
}

/**
 * The effort of a model: one piece for every assistant, inside the model menu (and in
 * Ajustes › Modelos). The model's levels as dots: the chosen one marked, filled up to the level that
 * applies (an engine that translates it: medium → high); a model known to take none says so;
 * levels not confirmed for that model, said. Ultracode only when the model offers it, never for a
 * routine's runs.
 */
export function EffortPicker({ choice, effort, applied, onEffort, ultracode = false, onUltracode, routine, assistant, inline }: {
  choice: ModelChoice | null;
  /** The level chosen (and saved); null, the model's own. */
  effort: string | null;
  /** The level the session's process applied, when it says it. */
  applied?: string | null | undefined;
  onEffort: (e: string | null) => void;
  ultracode?: boolean; onUltracode?: (on: boolean) => void;
  /** A routine's runs: no ultracode. */
  routine?: boolean;
  assistant: string;
  /** In a settings row, not in a menu. */
  inline?: boolean;
}) {
  const tr = t.value;
  if (!choice) return null;
  // A developer's switch: without the tools it is offered only while on, so it can be seen and turned off.
  const ultra = (technicalOn() || ultracode) && can({ assistant }, 'ultracode') && choice.ultracode && !routine && !!onUltracode;
  const cls = `model-effort${inline ? ' inline' : ''}`;
  if (choice.noEffort) return <div class={cls}><span class="menu-info">{tr('effortPicker.noEffort')}</span></div>;
  const efforts = choice.efforts;
  if (!efforts.length && !ultra) return null;
  const shown = applied !== undefined ? applied : effortShown(choice, effort, assistant);
  const at = shown ? efforts.indexOf(shown) : -1;
  // The chosen level, or the one that applies when the model lacks it: checked, and cleared in one click.
  const marked = effort && efforts.includes(effort) ? effort : shown;
  const level = (e: string) => tr(`effortShort.${e}` as Key);
  return (
    <div class={cls}>
      {efforts.length > 0 && (
        <div class="effort-row">
          <span class="grow">{inline ? (shown && at >= 0 ? level(shown) : tr('effortPicker.effortModel')) : tr('effortPicker.effortOf', { level: shown && at >= 0 ? level(shown) : tr('effortPicker.effortModel') })}</span>
          <span class="effort-dots" role="radiogroup" aria-label={tr('effortPicker.effort')}>
            {efforts.map((e, i) => (
              <button key={e} type="button" role="radio" aria-checked={e === marked} aria-label={tr(`effort.${e}` as Key)} title={tr(`effort.${e}` as Key)}
                class={`effort-dot${i <= at ? ' filled' : ''}${e === marked ? ' on' : ''}`} onClick={() => onEffort(e === marked ? null : e)} />
            ))}
          </span>
        </div>
      )}
      {effort && shown && shown !== effort && <span class="menu-info">{tr('effortPicker.applied', { chosen: level(effort), applied: level(shown) })}</span>}
      {efforts.length > 0 && !choice.effortsKnown && <span class="menu-info">{tr('effortPicker.unconfirmed')}</span>}
      {ultra && (
        <div class="effort-row" title={tr('effortPicker.ultracodeHint')}>
          <DesignIcon name="rocket" size={16} />
          <span class="grow">{tr('effortPicker.ultracode')}</span>
          <Switch checked={ultracode} onChange={(on) => onUltracode!(on)} aria-label={tr('effortPicker.ultracode')} />
        </div>
      )}
    </div>
  );
}

/** «claude/opus-5.5 · alto»: the model with its effort, for the button that opens the menus. */
export function modelButtonLabel(ref: string | null, _label: string, effort: string | null, assistant?: string): string {
  const tr = t.value;
  // An assistant with no model chosen and no catalog of its own, never the catalog's default: it
  // picks one of its free models when they are on; off, it has none to pick and the person chooses.
  if (!ref && assistant && !usesPageCatalog(assistant)) {
    return tr(usesFreeModels(assistant) && freeModelsOn() ? 'modelMenu.opencodeDefault' : 'modelMenu.pickOne', { assistant: assistantName({ assistant }) });
  }
  // «Claude · Opus 5.5», or «Por defecto (Claude · Opus 5.5)» named after today's default (the Oficina filter).
  return [shownModelText(ref), ...(effort ? [tr(`effortShort.${effort}` as Key)] : [])].join(' · ');
}
