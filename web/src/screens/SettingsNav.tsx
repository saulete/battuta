import { useState } from 'preact/hooks';
import { t, go } from '../store.ts';
import { PageTabs, Select, Sheet, StatusBadge } from '../design/primitives.tsx';
import { updateAvailable, onlyUnapplied } from '../self-update.ts';
import {
  groupEntry,
  groupLabel,
  groupSections,
  sectionGroup,
  visibleGroups,
  type Section,
  type SectionGroup,
} from './settings-sections.ts';

/**
 * Ajustes' way about the screen: the groups of the desk's menu, the phone's picker and the tabs of
 * the chosen group. A group is not an address, so choosing one opens its first visible section; the
 * tabs keep the section's own address and replace the step, so «×» goes back where the person came
 * from, not through the tabs they tried.
 */

/** The desk's menu: one entry per group, Estado at the end, as before. */
export function SettingsMenu({ section, warnings }: { section: Section; warnings: number }) {
  const tr = t.value;
  const group = sectionGroup(section);
  return (
    <nav class="st-nav" aria-label={tr('settings.sections')}>
      <span class="h2 st-nav-title">{tr('rail.settings')}</span>
      {visibleGroups().map(({ id }) => (
        <button key={id} type="button" class="nav-item" aria-current={id === group ? 'page' : undefined} onClick={() => go('settings', groupEntry(id))}>
          <span class="label">{tr(groupLabel(id))}</span>
          {id === 'about' && updateAvailable.value && <StatusBadge tone="accent" title={tr(onlyUnapplied.value ? 'selfUpdate.railHintUnapplied' : 'selfUpdate.railHint')}>{tr(onlyUnapplied.value ? 'selfUpdate.navChipUnapplied' : 'selfUpdate.navChip')}</StatusBadge>}
        </button>
      ))}
      <button type="button" class={`nav-item st-status${warnings ? ' warn' : ''}`} onClick={() => go('status')}>
        <span class={`dot ${warnings ? 'dot-yours' : 'dot-ok'}`} aria-hidden="true" />
        <span class="label">{warnings ? tr(warnings === 1 ? 'settings.statusWarningsOne' : 'settings.statusWarnings', { n: warnings }) : tr('settings.status')}</span>
      </button>
    </nav>
  );
}

/** On a phone the group list would fill the screen: a picker chooses the group, Estado at the end. */
export function SettingsMobilePicker({ section, warnings }: { section: Section; warnings: number }) {
  const tr = t.value;
  return (
    <div class="st-mobile-nav">
      <label class="sr-only" for="st-mobile-section">{tr('settings.sections')}</label>
      <Select
        id="st-mobile-section"
        class="st-mobile-select"
        value={sectionGroup(section)}
        onChange={(e) => {
          const v = (e.target as HTMLSelectElement).value;
          if (v === '__status') go('status');
          else go('settings', groupEntry(v as SectionGroup));
        }}
      >
        {visibleGroups().map(({ id }) => <option key={id} value={id}>{tr(groupLabel(id))}</option>)}
        <option value="__status">{warnings === 1 ? tr('settings.statusWarningsOne') : warnings ? tr('settings.statusWarnings', { n: warnings }) : tr('settings.status')}</option>
      </Select>
    </div>
  );
}

/** The group's sections as tabs, with the advanced ones in a fold; one visible tab paints no bar. */
export function SettingsTabs({ section }: { section: Section }) {
  const tr = t.value;
  const group = sectionGroup(section);
  const tabs = groupSections(group);
  const main = tabs.filter((entry) => !entry.advanced);
  const advanced = tabs.filter((entry) => entry.advanced);
  // Folded until opened; while one of its sections is the one shown it stays open, with no fold.
  const [unfolded, setUnfolded] = useState(false);
  const current = advanced.some((entry) => entry.id === section);
  if (!main.length && !advanced.length) return null;
  return (
    <>
      {main.length > 1 && (
        <PageTabs
          label={tr(groupLabel(group))}
          value={section}
          options={main.map((entry) => ({ value: entry.id, label: tr(entry.label) }))}
          onChange={(id) => go('settings', id, undefined, undefined, { replace: true })}
          idPrefix="st-tab"
          panelPrefix="st-panel"
        />
      )}
      {advanced.length > 0 && (
        <Sheet class="st-advanced" elevated={false} padded={false} title={tr('settings.advanced')} fold={current ? undefined : { open: unfolded, onToggle: () => setUnfolded((o) => !o) }}>
          <div class="st-advanced-links">
            {advanced.map((entry) => (
              <button key={entry.id} id={`st-tab-${entry.id}`} type="button" class="nav-item" aria-current={entry.id === section ? 'page' : undefined}
                onClick={() => go('settings', entry.id, undefined, undefined, { replace: true })}>
                <span class="label">{tr(entry.label)}</span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}
