import { appState, t } from '../../store.ts';
import { Button, Field, Input, Select } from '../../design/primitives.tsx';
import { claudePresets, usesFreeModels, usesPageCatalog } from '../../models.ts';
import { loginCommand } from '../../startup.ts';
import { INSTALL_PAGES } from '../../status-actions.ts';
import { showToast } from '../../toast.ts';
import { downloadWhy, TryWarning, type useTryOpencode } from '../../components/TryOpencode.tsx';
import { TryProgress } from '../../components/try-progress.tsx';
import { ASSISTANT_NAMES } from '../../../../src/shared/assistants.ts';
import type { AppState, StartupView } from '../../../../src/shared/api.ts';

/** The three ways to get an assistant, in this order. */
export type Way = 'account' | 'key' | 'try';
/** The service of an Anthropic key, by its own name in every language. */
const ANTHROPIC = 'Anthropic';
/** Where Anthropic gives its keys (each provider brings its own, `keyUrl`). */
export const ANTHROPIC_KEY_URL = 'https://console.anthropic.com/settings/keys';
/** The Anthropic key's variable where keys only come from the environment (a container). */
export const CLAUDE_KEY_VAR = 'BATTUTA_SECRET_CLAUDE_KEY';
/** «Tengo una clave» as typed so far: the service (`anthropic` or a provider's preset), its key and a model by hand. */
export interface KeyForm { service: string; key: string; model: string; needsModel: string | null }

/** Claude Code missing, too old or broken: the ways that use it say how to install it. */
export const engineMissing = (st: StartupView): boolean => st.code.startsWith('engine-') || st.warnings.some((w) => w.code === 'engine-old' || w.code === 'engine-broken');

/** The services «Tengo una clave» offers: the ones with a key that serve Claude Code (a local one stays in Ajustes). */
export const keyServices = () => claudePresets.value.filter((p) => p.needsKey);

const copy = async (text: string) => {
  try { await navigator.clipboard.writeText(text); showToast(t.value('startup.guide.copied')); } catch { showToast(text); }
};

/** The assistant that is ready, said as how it works: «Claude Code, con la sesión que ya tiene Claude Code». */
function howReady(s: AppState): { name: string; how: string } | null {
  const id = (s.ready ?? [])[0];
  if (!id || s.blocked) return null;
  const tr = t.value;
  const st = s.startup;
  const name = (ASSISTANT_NAMES as Record<string, string>)[id] ?? id;
  if (usesPageCatalog(id)) {
    if (st?.provider) return { name, how: tr('firstRun.withProvider', { name: st.provider.name }) };
    return { name, how: tr(st?.claudeAuth === 'key' ? 'firstRun.withKey' : 'firstRun.withAccount') };
  }
  // A new install has its free models only from «Probar gratis»: a provider of its own comes from Ajustes.
  return { name, how: tr(usesFreeModels(id) ? 'firstRun.withFree' : 'firstRun.withReady') };
}

/** «Tu asistente»: the one ready, with «Cambiar» to choose another way. */
export function ReadyLine({ onChange }: { onChange: () => void }) {
  const tr = t.value;
  const s = appState.value;
  const r = s ? howReady(s) : null;
  if (!r) return null;
  return (
    <div class="first-run-ready">
      <span class="first-run-check" aria-hidden="true">✓</span>
      <span class="grow"><strong>{r.name}</strong>{r.how}</span>
      <Button variant="link" type="button" onClick={onChange}>{tr('firstRun.change')}</Button>
    </div>
  );
}

/** The three ways as a group of radio cards: the arrow keys move between them. */
export function WayChoices({ ways, chosen, onChoose, disabled }: { ways: Way[]; chosen: Way | null; onChoose: (w: Way) => void; disabled: boolean }) {
  const tr = t.value;
  const text: Record<Way, { title: string; hint: string }> = {
    account: { title: tr('firstRun.account'), hint: tr('firstRun.accountHint') },
    key: { title: tr('firstRun.key'), hint: tr('firstRun.keyHint') },
    try: { title: tr('firstRun.try'), hint: tr('firstRun.tryHint') },
  };
  const tabbed = chosen ?? ways[0];
  const move = (i: number, delta: number) => {
    const next = ways[(i + delta + ways.length) % ways.length]!;
    onChoose(next);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`.prepare-choice[data-choice="${next}"]`)?.focus());
  };
  return (
    <div class="first-run-ways" role="radiogroup" aria-labelledby="first-run-assistant-title">
      {ways.map((w, i) => (
        <button key={w} type="button" role="radio" aria-checked={chosen === w} tabIndex={tabbed === w ? 0 : -1} data-choice={w}
          class={`prepare-choice${chosen === w ? ' on' : ''}`} disabled={disabled} onClick={() => onChoose(w)}
          onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); move(i, 1); } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); move(i, -1); } }}>
          <span class="prepare-choice-text"><strong>{text[w].title}</strong><span class="meta">{text[w].hint}</span></span>
        </button>
      ))}
    </div>
  );
}

/** Claude Code is missing: the link to install it; the main button then looks again. */
function InstallClaude() {
  const tr = t.value;
  return (
    <div class="first-run-note prepare-engine">
      <span>{tr('firstRun.needsClaude')}</span>
      <a class="ds-btn" href={INSTALL_PAGES.claude} target="_blank" rel="noopener noreferrer">{tr('startup.guide.install')}</a>
    </div>
  );
}

/** «La sesión que ya usa Claude Code»: the command to sign in once from a terminal, then «Comprobar y empezar». */
export function AccountPanel({ st }: { st: StartupView }) {
  const tr = t.value;
  if (engineMissing(st)) return <InstallClaude />;
  const command = loginCommand(st);
  return (
    <div class="first-run-panel">
      <p class="meta">{tr(st.server ? 'startup.guide.accountServerHint' : 'firstRun.accountSteps')}</p>
      <div class="prepare-row">
        <code class="mono grow entry-command" title={command}>{command}</code>
        <Button type="button" onClick={() => void copy(command)}>{tr('settings.entryCopy')}</Button>
      </div>
    </div>
  );
}

/** «Tengo una clave»: the service, its key and where to get one; in a container, the variable to set. */
export function KeyPanel({ st, form, onForm, disabled }: { st: StartupView; form: KeyForm; onForm: (f: Partial<KeyForm>) => void; disabled: boolean }) {
  const tr = t.value;
  if (engineMissing(st)) return <InstallClaude />;
  if (st.secretsEnvOnly) {
    return (
      <div class="first-run-panel">
        <p class="meta">{tr('startup.guide.envOnly')} {tr('startup.guide.envVar', { name: CLAUDE_KEY_VAR })}</p>
        <div class="prepare-row">
          <code class="mono">{CLAUDE_KEY_VAR}</code>
          <Button type="button" onClick={() => void copy(CLAUDE_KEY_VAR)}>{tr('startup.act.copyVar')}</Button>
        </div>
      </div>
    );
  }
  const services = keyServices();
  const preset = services.find((p) => p.id === form.service);
  const name = preset?.name ?? ANTHROPIC;
  const url = form.service === 'anthropic' ? ANTHROPIC_KEY_URL : preset?.keyUrl ?? null;
  return (
    <div class="first-run-panel">
      <div class="prepare-row form-row first-run-key">
        <Field label={tr('firstRun.service')}>
          <Select value={form.service} disabled={disabled} onChange={(e) => onForm({ service: (e.target as HTMLSelectElement).value, key: '', model: '', needsModel: null })}>
            <option value="anthropic">{ANTHROPIC}</option>
            {services.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field class="grow" label={tr('settings.providerKey')}>
          <Input class="mono" type="password" autoComplete="off" spellcheck={false} disabled={disabled} value={form.key} onInput={(e) => onForm({ key: (e.target as HTMLInputElement).value })} />
        </Field>
      </div>
      {url && <a class="meta" href={url} target="_blank" rel="noopener noreferrer">{tr('firstRun.whereKey', { name })}</a>}
      {form.needsModel && (
        <Field label={tr('startup.guide.model')} hint={tr('startup.guide.modelNeeded')}>
          <Input class="mono" disabled={disabled} value={form.model} onInput={(e) => onForm({ model: (e.target as HTMLInputElement).value })} />
        </Field>
      )}
    </div>
  );
}

/** «Probar gratis»: the whole warning, read before the button it describes; then the download's progress. */
export function TryPanel({ x, noteId }: { x: ReturnType<typeof useTryOpencode>; noteId: string }) {
  const tr = t.value;
  const { v } = x;
  return (
    <div class="first-run-panel">
      {x.downloading && v?.program ? (
        <TryProgress program={v.program} statusRef={x.progress} busy={x.busy} onCancel={x.asked ? () => void x.stop() : undefined} />
      ) : (
        <>
          <TryWarning id={noteId} />
          {appState.value?.capabilities?.server && <p class="meta">{tr('tryOpencode.forYou')}</p>}
          {x.failed && <p ref={x.result} tabIndex={-1} class="meta prepare-test bad try-failed" role="alert">{downloadWhy(v)}</p>}
        </>
      )}
    </div>
  );
}
