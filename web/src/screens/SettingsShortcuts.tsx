import { t } from '../store.ts';
import { Switch } from '../design/primitives.tsx';
import { SHORTCUTS, comboFor, keyLabel, type KeyWord } from '../shortcuts.ts';
import { isOn } from '../modules.ts';
import { lettersOn, saveUiPrefs } from '../ui-prefs.ts';

/**
 * Ajustes › Atajos (spec 6): every keyboard shortcut of Battuta, grouped by where it acts, with
 * the keys of this system (⌘ on a Mac, Ctrl elsewhere). Ficheros and the editor only when the
 * Ficheros module is on. The one-letter shortcuts can be turned off here (WCAG 2.1.4); then
 * their group is not listed.
 */
export function ShortcutsSection() {
  const tr = t.value;
  const mac = navigator.platform.startsWith('Mac');
  const word = (w: KeyWord) => tr(`shortcuts.key.${w}`);
  const letters = lettersOn();
  const groups = SHORTCUTS.filter((g) =>
    ((g.id !== 'files' && g.id !== 'editor') || isOn('files'))
    && (g.id !== 'mail' || isOn('mail'))
    && ((g.id !== 'yourTurn' && g.id !== 'mail') || letters));
  return (
    <section class="st-section shortcuts">
      <span class="meta">{tr('shortcuts.intro')}</span>
      <div class="st-inline">
        <Switch checked={letters} onChange={(on) => saveUiPrefs({ keys: { letters: on } })} aria-labelledby="letters-switch" aria-describedby="letters-help" />
        <span id="letters-switch" class="label">{tr('shortcuts.letters')}</span>
      </div>
      <span id="letters-help" class="meta">{tr('shortcuts.lettersHelp')}</span>
      {groups.map((g) => (
        <div key={g.id} class="shortcuts-group">
          <h2 class="lbl st-sub" id={`shortcuts-${g.id}`}>{tr(g.title)}</h2>
          {g.note && <span class="meta">{tr(g.note)}</span>}
          <dl class="panel st-list" aria-labelledby={`shortcuts-${g.id}`}>
            {g.items.map((s) => (
              <div key={s.what} class="st-row shortcut-row">
                <dt class="shortcut-keys">
                  {s.keys.map((c, i) => {
                    const steps = keyLabel(comboFor(c, mac), mac, word);
                    return (
                      <span key={i} class="shortcut-combo">
                        {i > 0 && <span class="meta" aria-hidden="true">·</span>}
                        {steps.map((k, j) => <span key={j}>{j > 0 && <span class="meta"> {tr('shortcuts.then')} </span>}<kbd class="key">{k}</kbd></span>)}
                      </span>
                    );
                  })}
                </dt>
                <dd class="st-grow">{tr(s.what)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}
