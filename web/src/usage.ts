import { signal, computed } from '@preact/signals';
import { limitHolds, type LimitView } from '../../src/shared/usage.ts';
import type { CloudView } from './api.ts';
import { sessions } from './sessions.ts';
import { routinesView } from './routines.ts';
import { isClaudeRef } from '../../src/shared/models.ts';
import { appState } from './store.ts';

/** Claude Code turned off for this person: what only it has is not shown, nothing deleted. */
const claudeOff = () => appState.value?.claudeCode?.on === false;

/** Plan limits (spec 6), pushed with the `limits` event. */
export const limits = signal<LimitView[]>([]);
/** A clock that ticks every minute, so a limit whose reset time passes goes away by itself. */
const minute = signal(Date.now());
setInterval(() => { minute.value = Date.now(); }, 60_000);
/** Claude Code's plan limits as the page shows them: none with Claude Code turned off. */
export const shownLimits = computed(() => (claudeOff() ? [] : limits.value));
/** The limit that holds now, if any: the server's own rule, so the chip and the queue agree. */
export const limitReached = computed(() => shownLimits.value.find((l) => limitHolds(l, minute.value)) ?? null);

/**
 * What the limit holds now (spec 6): Claude's plan only stops Claude, so only its own sessions and
 * AI runs. With every session and routine on another provider there is nothing to wait for, and the
 * bar (and the space it takes) is not shown.
 */
export const limitHoldsClaude = computed(() => {
  if (!limitReached.value) return false;
  const claude = new Set(sessions.value.filter((s) => s.provider === 'claude').map((s) => s.id));
  return sessions.value.some((s) => s.status === 'open' && s.provider === 'claude')
    || routinesView.value.routines.some((r) => r.kind === 'ai' && !r.paused && isClaudeRef(r.model))
    // A message due for a Claude session waits too, even one that is closed until it goes (it reopens);
    // one that already gave up (three tries, `MAX_ATTEMPTS`) waits in Te toca, not for the limit.
    || routinesView.value.scheduled.some((x) => x.at <= minute.value && x.attempts < 3 && claude.has(x.sessionId));
});

/** Rutinas de la nube (spec 6), pushed with the `cloud-routines` event. */
export const cloudView = signal<CloudView>({ routines: [], at: null, error: null, busy: false, incomplete: false });
/** Why the last «Actualizar» of this page failed, if it did: it lives here, not with the list. */
export const cloudError = signal<string | null>(null);
const NO_CLOUD: CloudView = { routines: [], at: null, error: null, busy: false, incomplete: false };
/** The cloud routines as the page lists them: none with Claude Code turned off. */
export const shownCloud = computed(() => (claudeOff() ? NO_CLOUD : cloudView.value));

/** Text with the index's match marks (\u0002…\u0003) as parts to render, never as HTML. */
export function marked(snippet: string): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  for (const [i, part] of snippet.split(/[\u0002\u0003]/).entries()) if (part) out.push({ text: part, hit: i % 2 === 1 });
  return out;
}
