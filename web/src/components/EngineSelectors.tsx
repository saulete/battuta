import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { type AssistantId } from '../../../src/shared/assistants.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { t } from '../store.ts';
import { assistantName, can } from '../assistants.ts';
import { choiceOf, effortShown, effortToSend, MODE_ICON } from '../models.ts';
import { shownModelText } from '../model-names.ts';
import { ModelText } from './ModelText.tsx';
import { ModeMenu, ModelMenu, modelButtonLabel } from './ModelPicker.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, PopoverMenu, StatusBadge, Switch } from '../design/primitives.tsx';
import './composers.css';

export interface EngineSelectorsProps {
  assistant: AssistantId;
  model: string | null;
  effort: string | null;
  ultracode: boolean;
  permissionMode: string;
  iconOnlyPerm?: boolean;
  onModel: (ref: string | null) => void;
  onEffort: (effort: string | null) => void;
  onUltracode: (ultracode: boolean) => void;
  onPermission: (mode: string) => void;
  /** Disables all selector triggers (e.g. closed session before reopening). */
  disabled?: boolean;
  /** Indicates an existing session (shows provider-restart hint in ModelMenu). */
  inSession?: boolean;
  /** The live session, for its own switch of reads (the permissions menu). */
  sessionId?: string;
  /** Allows picking "OpenCode chooses" (null model) before session creation. */
  allowAssistantChooses?: boolean;
  /** Live model reported by the running/last session process when modelRef is null. */
  liveModel?: string | null;
  /** Provider of liveModel. */
  liveProvider?: string;
  /** Applied effort reported by the session process, if any. */
  appliedEffort?: string | null | undefined;
  /** Popover opening direction relative to the action bar. */
  popoverDir?: 'up' | 'down';
  /** Optional combined callback to coalesce effort + ultracode changes in one API request. */
  onEffortState?: (effort: string | null, ultracode: boolean) => void;
  /** Each selector says what it is above it: for the box's «+» sheet, where every action has its name. */
  labelled?: boolean;
}

type OpenMenu = 'model' | 'mode' | null;

/**
 * Shared combined Model + Effort and Permissions selectors for the `Composer`, in both its modes.
 * The assistant has a selector of its own where it can change (the launch card), never here.
 */
export function EngineSelectors({
  assistant,
  model,
  effort,
  ultracode,
  permissionMode,
  iconOnlyPerm = false,
  onModel,
  onEffort,
  onUltracode,
  onPermission,
  disabled = false,
  inSession = false,
  sessionId,
  allowAssistantChooses = false,
  liveModel,
  liveProvider,
  appliedEffort,
  popoverDir = 'up',
  onEffortState,
  labelled = false,
}: EngineSelectorsProps): VNode {
  const tr = t.value;
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);

  const choice = choiceOf(model, assistant);
  const efforts = choice?.noEffort ? [] : (choice?.efforts ?? []);
  const effortOk = effortToSend(choice, effort, assistant);
  const ignoreApplied = !effortOk && (!choice || !!choice.noEffort || !efforts.length);
  const effectiveApplied = ignoreApplied ? undefined : appliedEffort;
  const displayEffort = effectiveApplied !== undefined ? effectiveApplied : effortOk;
  const effectiveUltra = can({ assistant }, 'ultracode') && !!choice?.ultracode && ultracode;

  const baseModelText = model || !liveModel
    ? modelButtonLabel(model, '', null, !liveModel ? assistant : undefined)
    : tr('modelMenu.defaultNamed', { model: shownModelText(null, liveModel, liveProvider) });
  const effortLabel = displayEffort ? tr(`effortShort.${displayEffort}` as Key) : null;
  const modelText = effortLabel ? `${baseModelText} · ${effortLabel}` : baseModelText;

  // Where the menus open when there is room; the other way when not (floating.ts).
  const side = popoverDir === 'down' ? 'bottom' : 'top';
  const assistantNameLabel = assistantName({ assistant });
  const modeLabel = tr(`modes.${permissionMode}` as Key);
  // The mode is not told by its colour: each one has its icon, and its name is always its name.
  const modeIcon = MODE_ICON[permissionMode] ?? 'shield';
  const permLabel = `${tr('session.mode')}: ${modeLabel}`;
  const permHint = iconOnlyPerm ? permLabel : tr('session.modeHint');

  const commitEffortState = (nextEffort: string | null, nextUltra: boolean) => {
    if (onEffortState) {
      onEffortState(nextEffort, nextUltra);
      return;
    }
    if (nextUltra !== ultracode) onUltracode(nextUltra);
    if (nextEffort !== effort) onEffort(nextEffort);
  };

  const pickModel = (ref: string | null) => {
    const nextChoice = choiceOf(ref, assistant);
    const nextEffort = effortToSend(nextChoice, effort, assistant);
    const nextUltra = can({ assistant }, 'ultracode') && !!nextChoice?.ultracode && ultracode;
    onModel(ref);
    if (nextEffort !== effort || nextUltra !== ultracode) {
      commitEffortState(nextEffort, nextUltra);
    }
  };

  const showUltra = can({ assistant }, 'ultracode') && !!choice?.ultracode;
  const shownLevel = effectiveApplied !== undefined ? effectiveApplied : effortShown(choice, effortOk, assistant);
  const markedEffort = effortOk && efforts.includes(effortOk) ? effortOk : shownLevel;
  const showEffortPanel = !!choice && (!!choice.noEffort || efforts.length > 0 || showUltra);
  // The effort sits under the search, outside the scrolling list: the same place as the cards'.
  const effortPanel = showEffortPanel ? (
    <div class="bt-effort-section">
      {choice.noEffort ? (
        <span class="ds-meta">{tr('effortPicker.noEffort')}</span>
      ) : (
        <>
          {efforts.length > 0 ? (
            <>
              <div class="bt-effort-head">
                <span>{tr('effortPicker.effort')}</span>
                {effortOk && shownLevel && shownLevel !== effortOk ? (
                  <span class="ds-meta">
                    {tr('effortPicker.applied', {
                      chosen: tr(`effortShort.${effortOk}` as Key),
                      applied: tr(`effortShort.${shownLevel}` as Key),
                    })}
                  </span>
                ) : null}
              </div>
              <div class="ds-seg ds-seg--sm bt-effort-seg" role="radiogroup" aria-label={tr('effortPicker.effort')}>
                {efforts.map((level) => {
                  const isActive = level === markedEffort;
                  return (
                    <button
                      key={level}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      aria-label={tr(`effort.${level}` as Key)}
                      title={tr(`effort.${level}` as Key)}
                      class={`ds-seg-btn bt-effort-btn${isActive ? ' is-active' : ''}`}
                      onClick={() => commitEffortState(isActive ? null : level, effectiveUltra)}
                    >
                      {tr(`effortShort.${level}` as Key)}
                    </button>
                  );
                })}
              </div>
              {!choice.effortsKnown ? <span class="ds-meta">{tr('effortPicker.unconfirmed')}</span> : null}
            </>
          ) : null}

          {showUltra ? (
            <div class="bt-ultra-row" title={tr('effortPicker.ultracodeHint')}>
              <DesignIcon name="sparkles" size={14} />
              <span class="bt-ultra-label">{tr('effortPicker.ultracode')}</span>
              <Switch checked={effectiveUltra} onChange={(on) => commitEffortState(effortOk, on)} aria-label={tr('effortPicker.ultracode')} />
            </div>
          ) : null}
        </>
      )}
    </div>
  ) : null;

  return (
    <div class="bt-engine-selectors">
      {labelled ? <span class="bt-engine-field-name">{tr('session.model')}</span> : null}
      <PopoverMenu
        open={openMenu === 'model'}
        onClose={() => setOpenMenu(null)}
        role="dialog"
        label={tr('composer.modelEffort')}
        align={inSession ? 'right' : 'left'}
        side={side}
        sheet
        class="bt-popover bt-model-popover"
        trigger={
          <Button
            variant="ghost"
            size="sm"
            iconRight="chevron-down"
            active={openMenu === 'model'}
            disabled={disabled}
            class="bt-model-btn"
            title={modelText}
            // In a session the assistant has no selector of its own: its name still reaches the
            // button's name (the visible text stays the model's, which begins it).
            ariaLabel={`${tr('session.model')}: ${modelText}${effectiveUltra ? ` · ${tr('effortPicker.ultracode')}` : ''}${inSession ? ` · ${assistantNameLabel}` : ''}`}
            ariaExpanded={openMenu === 'model'}
            ariaHaspopup="dialog"
            onClick={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
          >
            <span class="bt-model-btn-label">
              <ModelText text={modelText} />
            </span>
            {effectiveUltra ? (
              <StatusBadge tone="accent" class="bt-uc-badge">
                {tr('composer.ultracodeBadge')}
              </StatusBadge>
            ) : null}
          </Button>
        }
      >
        <ModelMenu
          value={model}
          inSession={inSession}
          assistant={assistant}
          onPick={pickModel}
          effort={effortPanel}
          {...(allowAssistantChooses && assistant !== 'claude-code' ? { onAssistantChooses: () => pickModel(null) } : {})}
        />
      </PopoverMenu>

      {labelled ? <span class="bt-engine-field-name">{tr('session.mode')}</span> : null}
      <PopoverMenu
        open={openMenu === 'mode'}
        onClose={() => setOpenMenu(null)}
        role={sessionId ? 'dialog' : 'menu'}
        label={tr('modeMenu.title')}
        align={inSession ? 'right' : 'left'}
        side={side}
        class="bt-popover bt-mode-popover"
        trigger={
          <Button
            variant="ghost"
            size="sm"
            icon={modeIcon}
            iconRight={iconOnlyPerm ? undefined : 'chevron-down'}
            active={openMenu === 'mode'}
            disabled={disabled}
            class={[
              'bt-perm-btn',
              permissionMode === 'bypassPermissions' ? 'is-danger' : '',
              iconOnlyPerm ? 'is-icon-only' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            ariaLabel={permLabel}
            tip={permHint}
            ariaExpanded={openMenu === 'mode'}
            ariaHaspopup={sessionId ? 'dialog' : 'menu'}
            onClick={() => setOpenMenu(openMenu === 'mode' ? null : 'mode')}
          >
            {iconOnlyPerm ? null : <span>{modeLabel}</span>}
          </Button>
        }
      >
        <ModeMenu
          assistant={assistant}
          mode={permissionMode}
          choice={choice}
          {...(sessionId ? { sessionId } : {})}
          onMode={(nextModeVal) => {
            setOpenMenu(null);
            onPermission(nextModeVal);
          }}
        />
      </PopoverMenu>
    </div>
  );
}
