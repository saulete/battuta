import { api, ApiError } from '../../api.ts';
import { appState, t } from '../../store.ts';
import { loadModelSettings } from '../../models.ts';
import { keyWhy } from '../../startup.ts';
import { loadProjects } from '../../sessions.ts';
import { landAfterProfile, noLanding } from '../../first-time.ts';
import type { PresetView, StartupView } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';

/**
 * What the first time's buttons do on the server: a key checked before it is kept, an account looked
 * for again, and «Empezar». Each returns what the screen says; none throws.
 */

/** Done; or why not, in words; or a provider whose models could not be listed, waiting for one by hand. */
export type Outcome = { ok: true } | { ok: false; why: string } | { ok: false; model: string };

/** What adding a provider with `verify` and its models can answer with; each one has its words in `providers.error.*`. */
const MODEL_ERRORS = new Set(['not-found', 'no-key', 'secrets', 'unreachable', 'rejected', 'bad-key', 'timeout', 'redirect', 'other-assistant']);

const apply = (v: StartupView): void => {
  const now = appState.value;
  if (now) appState.value = { ...now, startup: v };
};
/** Looked at again on the server: it publishes who is ready to every tab, this one too. */
const recheck = async (): Promise<StartupView> => { const r = await api.recheck(); apply(r.startup); return r.startup; };
const failed = (): Outcome => ({ ok: false, why: t.value('startup.guide.error') });

/** An Anthropic key: tried first, kept only when Anthropic takes it. */
export async function saveAnthropicKey(key: string): Promise<Outcome> {
  const k = key.trim();
  if (!k) return { ok: false, why: t.value('startup.guide.keyRequired') };
  try {
    const test = await api.testClaudeAuth(k);
    if (!test.ok) return { ok: false, why: keyWhy(test.error) };
    apply((await api.setClaudeAuth({ mode: 'key', key: k })).startup);
    await recheck();
    return { ok: true };
  } catch { return failed(); }
}

/** Why a provider refused or did not answer, in its words (`providers.error.*`). */
const providerWhy = (e: unknown, name: string): Outcome => ({
  ok: false, why: t.value(`providers.error.${e instanceof ApiError && MODEL_ERRORS.has(e.message) ? e.message : 'unreachable'}` as Key, { name }),
});

/**
 * A provider's key, checked before it is kept: `verify` lists its models with it and, where the
 * preset has its own key check (a public list answers any text), tries the key there too; a refusal
 * leaves nothing saved. One already saved (from Ajustes, or a try before) gets the new key instead.
 * Its first model becomes the default; a provider that lists none asks for one by hand.
 */
export async function saveProviderKey(preset: PresetView, key: string): Promise<Outcome> {
  const k = key.trim();
  if (!k) return { ok: false, why: t.value('startup.guide.keyRequired') };
  const id = preset.id;
  try {
    await api.addProvider({ preset: id, key: k, verify: true });
  } catch (e) {
    if (!(e instanceof ApiError && e.message === 'exists')) return providerWhy(e, preset.name);
    try { await api.editProvider(id, { key: k }); } catch (err) { return providerWhy(err, preset.name); }
  }
  try {
    const models = await api.providerModels(id, true);
    if (!models.length) { await loadModelSettings(); return { ok: false, model: id }; }
    await api.setDefaults({ model: `${id}/${models[0]!.id}` });
  } catch (e) {
    await loadModelSettings().catch(() => {});
    return providerWhy(e, preset.name);
  }
  try { await loadModelSettings(); await recheck(); return { ok: true }; } catch { return failed(); }
}

/**
 * Keys only from the environment (a container): looked at again, and an Anthropic key found in its
 * variable is taken as the way in (`claudeAuth: key`), as Ajustes' «Usar la clave de la variable» does.
 */
export async function useEnvKey(): Promise<Outcome> {
  try {
    let st = await recheck();
    if (st.block && st.claudeKey) { apply((await api.setClaudeAuth({ mode: 'key' })).startup); st = await recheck(); }
    return st.block ? { ok: false, why: t.value('firstRun.envNotYet') } : { ok: true };
  } catch { return failed(); }
}

/** The model typed by hand for a provider that listed none. */
export async function saveProviderModel(id: string, model: string): Promise<Outcome> {
  const m = model.trim();
  if (!m) return { ok: false, why: t.value('startup.guide.modelRequired') };
  try {
    await api.editProvider(id, { models: [m] });
    await api.setDefaults({ model: `${id}/${m}` });
    await loadModelSettings();
    await recheck();
    return { ok: true };
  } catch { return failed(); }
}

/** «Comprobar»: Claude Code asked again whether it has a session (or a key in the environment) now. */
export async function checkAgain(notYet: Key): Promise<Outcome> {
  try {
    const st = await recheck();
    return st.block ? { ok: false, why: t.value(notYet) } : { ok: true };
  } catch { return failed(); }
}

/** «Descargar y empezar»: «Empezar» kept on the server until OpenCode is ready (null drops it, on «Cancelar»). */
export async function keepOrder(demo: boolean | null): Promise<boolean> {
  try { await api.firstTimeOrder(demo); return true; } catch { return false; }
}

/**
 * «Empezar» or «Ahora no»: the server answers the welcome, the start-up step and the demo at once,
 * starts the demo's minutes when an assistant is ready, and says where to land, which the page opens
 * once the profile question (on a server) is answered. `tried`: after «Probar gratis», whose
 * assistant starts the minutes.
 */
export async function begin(demo: boolean, tried = false): Promise<{ ok: true } | { ok: false; why: Key }> {
  try {
    const r = await api.firstTimeBegin(demo, tried);
    if (r.land) landAfterProfile(r.land, r.session); else noLanding();
    await loadProjects().catch(() => {});
    const s = appState.value;
    // Its modules too: a desktop's profile set here never leaves the profile question on screen, even
    // if the event that says it is lost.
    if (s) appState.value = { ...s, firstTime: s.firstTime ? { ...s.firstTime, ask: false } : s.firstTime, prepare: false, demoProject: { ask: false }, ...(r.modules ? { modules: r.modules } : {}) };
    return { ok: true };
  } catch (e) {
    return { ok: false, why: e instanceof ApiError && e.message.startsWith('demo-') ? 'projects.demo.failed' : 'firstRun.beginFailed' };
  }
}
