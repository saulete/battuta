import type { SessionSummary } from '../../src/shared/api.ts';
import { CLAUDE } from '../../src/shared/models.ts';
import { api, ApiError } from './api.ts';
import { assistantName, assistantOff, can } from './assistants.ts';
import { drafts, dropDraft } from './catalog.ts';
import type { MenuEntry } from './components/Menu.tsx';
import { askConfirm } from './confirm.ts';
import { draftSaved } from './draft-actions.ts';
import { providerList } from './models.ts';
import { routinesView } from './routines.ts';
import { isBusy, sessions } from './sessions.ts';
import { openSession, t } from './store.ts';
import { showToast } from './toast.ts';
import { officeKey } from './modules.ts';

/** «Llevar a la terminal» / «Devolver al IDE»: the confirmation and the hand-off itself. */
export async function handOff(s: SessionSummary, onHandedOut?: (outsideId: string) => void): Promise<void> {
  const tr = t.value;
  if (!(await draftSaved(s.id))) return;
  const ide = s.handOff === 'ide';
  const answering = sessions.value.filter((x) => x.parentId === s.id && x.status === 'open');
  const scheduled = routinesView.value.scheduled.filter((x) => x.sessionId === s.id).length;
  const body = [
    tr(ide ? officeKey('outside.confirmGiveBackBody', 'outside.confirmGiveBackBodyOffice') : 'outside.confirmTakeOutBody', { folder: s.cwd }),
    s.crons.length
      ? tr('outside.takeOutCrons', {
          list: s.crons
            .map((c) => tr('engine.outsideCron', { prompt: c.prompt, schedule: c.schedule }))
            .join(', '),
        })
      : '',
    s.remoteUrl ? tr('outside.takeOutRemote') : '',
    s.provider !== CLAUDE
      ? tr('outside.takeOutProvider', {
          provider: providerList.value.find((p) => p.id === s.provider)?.name ?? s.provider,
        })
      : '',
    s.queue.length || drafts.value[s.id]?.trim() ? tr('outside.takeOutKept') : '',
    scheduled ? tr('outside.takeOutScheduled', { n: scheduled }) : '',
    answering.length
      ? tr('outside.takeOutChildren', { names: answering.map((x) => x.name).join(', ') })
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  askConfirm({
    title: tr(ide ? officeKey('outside.confirmGiveBackTitle', 'outside.confirmGiveBackTitleOffice') : 'outside.confirmTakeOutTitle', { name: s.name }),
    body,
    action: tr(ide ? officeKey('outside.giveBack', 'outside.giveBackOffice') : 'outside.takeOut'),
    onYes: async () => {
      try {
        if (!(await draftSaved(s.id))) return;
        await api.release(s.id);
        dropDraft(s.id);
        showToast(tr(ide ? 'outside.gaveBack' : 'outside.tookOut'));
        if (onHandedOut) onHandedOut(s.id);
        else openSession(s.id, { outside: true });
      } catch (e) {
        showToast(
          e instanceof ApiError && e.status === 409
            ? tr('outside.takeOutBusyHint')
            : tr('files.failed', { detail: e instanceof Error ? e.message : '' }),
        );
      }
    },
  });
}

/** Its entry in «···»: the hand-off when it is offered, or why it is not. */
export function handOffEntry(s: SessionSummary, onHandedOut?: (outsideId: string) => void): MenuEntry {
  const tr = t.value;
  const ide = s.handOff === 'ide';
  const label = tr(ide ? officeKey('outside.giveBackMenu', 'outside.giveBackMenuOffice') : 'outside.takeOutMenu');
  if (assistantOff(s)) {
    return { label, off: true, tip: tr('session.assistantOffNote', { assistant: assistantName(s) }) };
  }
  if (!can(s, 'handOff')) {
    return { label, off: true, tip: tr('outside.takeOutNotKept', { assistant: assistantName(s) }) };
  }
  if (isBusy(s) || s.asks.length) {
    return { label, off: true, tip: tr('outside.takeOutBusyHint') };
  }
  if (s.tasks.length) {
    return { label, off: true, tip: tr('outside.takeOutTasksHint') };
  }
  return { label, run: () => void handOff(s, onHandedOut) };
}
