import { t, go } from '../store.ts';
import { Select, StatusBadge } from '../design/primitives.tsx';
import { updateAvailable, onlyUnapplied } from '../self-update.ts';
import { SettingsSearch } from './SettingsSearch.tsx';
import { pageEntry, sectionEntry, visiblePages, type Section, type SettingsPage } from './settings-sections.ts';

/**
 * Ajustes' way about the screen: the desk's menu and the phone's picker, each with the search. An entry is not
 * an address, so choosing one opens its first section, and its page has the rest one after another.
 */

/** The desk's menu: one entry per page, Estado at the end. */
export function SettingsMenu({ section, warnings }: { section: Section; warnings: number }) {
  const tr = t.value;
  const page = sectionEntry(section).page;
  return (
    <nav class="st-nav" aria-label={tr('settings.sections')}>
      <span class="h2 st-nav-title">{tr('rail.settings')}</span>
      <SettingsSearch place="menu">
        {visiblePages().map(({ id, label }) => (
          <button key={id} type="button" class={`nav-item${id === 'about' ? ' st-foot' : ''}`} aria-current={id === page ? 'page' : undefined} onClick={() => go('settings', pageEntry(id))}>
            <span class="label">{tr(label)}</span>
            {id === 'about' && updateAvailable.value && <StatusBadge tone="accent" title={tr(onlyUnapplied.value ? 'selfUpdate.railHintUnapplied' : 'selfUpdate.railHint')}>{tr(onlyUnapplied.value ? 'selfUpdate.navChipUnapplied' : 'selfUpdate.navChip')}</StatusBadge>}
          </button>
        ))}
        <button type="button" class={`nav-item st-status${warnings ? ' warn' : ''}`} onClick={() => go('status')}>
          <span class={`dot ${warnings ? 'dot-yours' : 'dot-ok'}`} aria-hidden="true" />
          <span class="label">{warnings ? tr(warnings === 1 ? 'settings.statusWarningsOne' : 'settings.statusWarnings', { n: warnings }) : tr('settings.status')}</span>
        </button>
      </SettingsSearch>
    </nav>
  );
}

/**
 * On a phone the menu would fill the screen: a picker chooses the page, Estado at the end, and the search
 * is under it. «Avanzado» has its own right there: not twice.
 */
export function SettingsMobilePicker({ section, warnings }: { section: Section; warnings: number }) {
  const tr = t.value;
  const page = sectionEntry(section).page;
  return (
    <div class="st-mobile-nav">
      <label class="sr-only" for="st-mobile-section">{tr('settings.sections')}</label>
      <Select
        id="st-mobile-section"
        class="st-mobile-select"
        value={page}
        onChange={(e) => {
          const select = e.target as HTMLSelectElement;
          const v = select.value;
          // It says where the page is, not what was asked: with something not saved it may not go.
          select.value = page;
          if (v === '__status') go('status');
          else go('settings', pageEntry(v as SettingsPage));
        }}
      >
        {visiblePages().map(({ id, label }) => <option key={id} value={id}>{tr(label)}</option>)}
        <option value="__status">{warnings === 1 ? tr('settings.statusWarningsOne') : warnings ? tr('settings.statusWarnings', { n: warnings }) : tr('settings.status')}</option>
      </Select>
      {section !== 'advanced' && <SettingsSearch place="phone" />}
    </div>
  );
}
