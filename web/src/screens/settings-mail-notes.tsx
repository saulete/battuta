import type { VNode } from 'preact';
import { opencodeFreeList } from '../models.ts';
import { t } from '../store.ts';
import { TechDetail } from '../components/TechDetail.tsx';
import { catalogKey, dictionaries, type Key } from '../../../src/shared/i18n/t.ts';

/**
 * Ajustes › Correo when its settings cannot be used: written by a newer Battuta, or unreadable.
 * What to do, and the file under «Detalle técnico».
 */
export function MailSettingsUnusable({ state }: { state: 'version' | 'unreadable' }): VNode {
  const tr = t.value;
  return (
    <>
      <p class="error" role="alert">{tr(state === 'version' ? 'settingsMail.version' : 'settingsMail.unreadable')}</p>
      <TechDetail text={tr(state === 'version' ? 'settingsMail.versionDetail' : 'settingsMail.unreadableDetail')} />
    </>
  );
}

/** Keys from environment variables only: who sets the passwords, what can still be done, and why, folded. */
export function SecretsReadOnlyNote(): VNode {
  const tr = t.value;
  return (
    <div class="mst-note is-warn">
      <strong>{tr('settingsMail.secretsReadOnlyTitle')}</strong>
      <span>{tr('settingsMail.secretsReadOnlyBody')}</span> <TechDetail text={tr('settingsMail.secretsReadOnlyDetail')} />
    </div>
  );
}

/** Whether a model is one of OpenCode's free ones: its warning goes with it. */
const free = (ref: string): boolean => !!ref && (ref.startsWith('opencode/') || (opencodeFreeList.value?.models ?? []).some((m) => m.value === ref));

/** What goes out of Battuta to a model with this choice, and with a free one, what its maker does with it. */
export function WhatLeaves({ model, what = 'settingsMail.whatLeavesBody' }: { model: string; what?: Key }): VNode {
  const tr = t.value;
  return (
    <>
      <div class="mst-note"><strong>{tr('settingsMail.whatLeaves')}</strong><span>{tr(what)}</span></div>
      {free(model) ? <div class="mst-note is-warn"><strong>{tr('settingsMail.freeTitle')}</strong><span>{tr('settingsMail.freeBody')}</span></div> : null}
    </>
  );
}

/** The short question's sentences, by the code the server keeps («budget: …», «provider: …»). */
const KNOWN = (dictionaries.es.shortQuestion as { error: Record<string, string> }).error;
/** Codes whose sentence already says what to do («Elige uno en Ajustes…», «Prueba otra vez»). */
const SAYS_WHAT_TO_DO = new Set(['no-model', 'no-key', 'no-engine', 'provider', 'timeout', 'closed', 'busy', 'unsupported']);

/**
 * Why the last classification of the mail failed, in a sentence that ends in what to do; the code
 * and the provider's words as the server keeps them, folded under it.
 */
export function ClassifyError({ error }: { error: string }): VNode {
  const tr = t.value;
  const code = error.split(': ')[0]!;
  const why: string = code in KNOWN ? tr(catalogKey(`shortQuestion.error.${code}`)) : tr('settingsMail.classifyErrorUnknown');
  const next: Key | null = SAYS_WHAT_TO_DO.has(code) ? null : code === 'budget' ? 'settingsMail.classifyErrorBudget' : 'settingsMail.classifyErrorOther';
  return (
    <div role="alert">
      <p class="error">{[tr('settingsMail.classifyError', { why }), next ? tr(next) : ''].filter(Boolean).join(' ')}</p>
      <TechDetail text={error} />
    </div>
  );
}
