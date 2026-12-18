import { ASSISTANT_NAMES, type AssistantId } from './assistants.ts';
import { catalogKey, type T } from './i18n/t.ts';

/**
 * Why Battuta refused a session of a project with limits (docs/spec.md, «Los límites de un
 * proyecto»), as the session's error says it (`SessionError`, and the body of a refused request): a
 * model its limits do not allow (`limits-model`), an assistant that runs none of them
 * (`limits-assistant`), or limits that cannot be told (`app-unknown`, with why).
 */
export interface LimitsRefused {
  error: string;
  allowed?: readonly string[];
  assistant?: string;
  /** The app that owns the project (its id). */
  app?: string;
  /**
   * Why its limits cannot be told: the app is not ready (not installed, failed or still starting),
   * it cannot read them now (`unreadable`: its store down, say), or nobody can say which app owns
   * the project (`record`: apps.json cannot be read).
   */
  why?: 'not-ready' | 'unreadable' | 'record';
}

/** An app by its name in the person's language; one not installed here, by its id. */
export function appName(t: T, id: string): string {
  const key = `modules.name.${id}`;
  const name = t(catalogKey(key));
  return name === key ? id : name;
}

/**
 * The sentence, in the person's language: `start` when a session is refused, `ask` when a fetch or a
 * command it asked for is (only limits that cannot be told). Null for any other failure.
 */
export function limitsRefusalText(t: T, r: LimitsRefused, at: 'start' | 'ask' = 'start'): string | null {
  const allowed = (r.allowed ?? []).join(', ');
  if (r.error === 'app-unknown') {
    if (r.why === 'record') return t(at === 'ask' ? 'engine.appsUnreadableAsk' : 'engine.appsUnreadable');
    if (!r.app) return t(at === 'ask' ? 'engine.limitsUnknownAsk' : 'engine.limitsUnknown');
    const app = appName(t, r.app);
    if (r.why === 'unreadable') return t(at === 'ask' ? 'engine.limitsUnreadableAsk' : 'engine.limitsUnreadable', { app });
    return t(at === 'ask' ? 'engine.appUnknownAsk' : 'engine.appUnknown', { app });
  }
  if (at === 'ask') return null;
  if (r.error === 'limits-model') return t('engine.limitsModel', { allowed });
  if (r.error === 'limits-assistant') return t('engine.limitsAssistant', { allowed, assistant: ASSISTANT_NAMES[r.assistant as AssistantId] ?? r.assistant ?? '' });
  return null;
}
