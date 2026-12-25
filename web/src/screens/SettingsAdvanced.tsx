import { t } from '../store.ts';
import { ListRow } from '../design/primitives.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { THEMES, themeLabel, themeSections, type SectionEntry, type Theme } from './settings-sections.ts';
import { SettingsSearch } from './SettingsSearch.tsx';

/** The advanced sections of a theme, each one a row to its page with what it holds. */
function SectionRows({ entries }: { entries: SectionEntry[] }) {
  const tr = t.value;
  return (
    <div class="panel st-options">
      {entries.map((s) => (
        <ListRow key={s.id} href={`#/settings/${s.id}`} title={tr(s.label)} subtitle={s.hint ? tr(s.hint) : undefined} trailing={<DesignIcon name="chevron-right" size={14} />} />
      ))}
    </div>
  );
}

/**
 * Ajustes › Avanzado: a search that finds any option of Ajustes by its name and goes to it, and every
 * section that is not on the menu, by theme.
 */
export function AdvancedSection() {
  const tr = t.value;
  return (
    <section class="st-section st-advanced">
      <span class="meta">{tr('settings.advancedIntro')}</span>
      <SettingsSearch place="advanced">
        {THEMES.map((theme) => {
          const entries = themeSections(theme);
          return entries.length > 0 && (
            <section key={theme} class="st-section" aria-labelledby={`st-theme-${theme}`}>
              <h2 id={`st-theme-${theme}`} class="h2">{tr(themeLabel(theme))}</h2>
              <SectionRows entries={entries} />
            </section>
          );
        })}
      </SettingsSearch>
    </section>
  );
}

/** At the foot of a page of the menu: what «Avanzado» keeps of the same theme, one step away. */
export function AdvancedOf({ theme }: { theme: Theme }) {
  const tr = t.value;
  const entries = themeSections(theme);
  if (!entries.length) return null;
  return (
    <section class="st-block st-section" aria-labelledby="st-more-title">
      <h2 id="st-more-title" class="st-block-title">{tr('settings.advancedOf', { page: tr(themeLabel(theme)) })}</h2>
      <SectionRows entries={entries} />
    </section>
  );
}
