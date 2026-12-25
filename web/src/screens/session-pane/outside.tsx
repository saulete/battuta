import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ExternalView, SessionSummary } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { CLAUDE } from '../../../../src/shared/models.ts';
import { resumeCommand } from '../../../../src/shared/session-name.ts';
import { api, ApiError } from '../../api.ts';
import { AskInput, WaitBody, WaitCard, askPhrase } from '../../components/AskCard.tsx';
import { ChatView, openChatFind } from '../../components/chat/index.ts';
import { ComposerOff } from '../../components/composer/Composer.tsx';
import { MenuItems, type MenuEntry } from '../../components/Menu.tsx';
import { OriginBackMark } from '../../components/OriginBackMark.tsx';
import { askConfirm } from '../../confirm.ts';
import { BannerBar, Button, PopoverMenu, StatusBadge } from '../../design/primitives.tsx';
import { providerList } from '../../models.ts';
import { isOn, officeKey, tabOn } from '../../modules.ts';
import { outsideLook } from '../../outside-look.ts';
import { forgetKeptTabsFor, FilesPanel } from '../../panels/FilesPanel.tsx';
import { GitPanel } from '../../panels/GitPanel.tsx';
import { HistoryTab } from '../../panels/HistoryPanel.tsx';
import { shownPlace } from '../../place.ts';
import { externalLive, myAdoptions, outsideChanged, projects } from '../../sessions.ts';
import { DetailsDrawer } from '../../shell/DetailsDrawer.tsx';
import type { WorkTabItem } from '../../shell/WorkspaceSplit.tsx';
import type { OriginBack } from '../../session-origin.ts';
import { appState, go, openSession, t, type Tab } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { useHeadFit } from '../session-head-fit.ts';
import { NAME_KEPT, SessionHead } from './head.tsx';

const newAdoptRequest = () => {
  const r = Math.random().toString(36).slice(2, 10);
  myAdoptions.add(r);
  return r;
};

/**
 * What the drawer of details reads of an outside session: its name and place, nothing of Battuta's
 * (no cost, no process, no tree, nothing scheduled). The drawer is told it is `outside`.
 */
export function outsideSummary(v: ExternalView): SessionSummary {
  return {
    id: v.id, name: v.name, cwd: v.cwd, projectPath: v.projectPath, state: 'dormant', status: 'open',
    model: null, modelRef: null, provider: v.provider ?? CLAUDE, assistant: 'claude-code', effort: null, ultracode: false,
    costSource: null, lastTurnTokens: null, permissionMode: 'default', queue: [], lastTurnCostUsd: null, totalCostUsd: 0,
    lastText: null, createdAt: v.lastActivity, updatedAt: v.lastActivity, asks: [], unseen: false, unansweredSince: null,
    interrupted: null, cutTasks: [], cutCrons: [], orphanPid: null, closedAt: null, origin: 'battuta', handOff: 'terminal',
    alsoOutside: false, tasks: [], crons: [], routineId: null, remoteUrl: null, parentId: null, lastTurnOk: null,
    busySince: null, lastTurnAt: v.lastActivity, activity: null, worktree: null,
  };
}

/** Computes allowed work tabs for an external IDE/terminal session. */
export function outsideWorkTabs(gitRepo: boolean | null): WorkTabItem[] {
  const tr = t.value;
  const out: WorkTabItem[] = [];
  if (tabOn('files')) out.push({ id: 'files', label: tr('tabs.files'), icon: 'folder' });
  if (isOn('history')) out.push({ id: 'history', label: tr('tabs.history'), icon: 'history' });
  if (isOn('vcs') && gitRepo === true) {
    out.push({ id: 'git', label: tr('tabs.git'), icon: 'git-branch' });
  }
  return out;
}

/** Work canvas content for an external session inside `WorkspaceSplit`'s `work` slot. */
export function OutsideWorkContent({
  outsideId,
  activeWork,
}: {
  outsideId: string;
  activeWork: Tab;
}): VNode {
  const tr = t.value;
  return (
    <div class="bt-work-panel-wrap">
      <BannerBar tone="neutral" icon="lock" class="bt-work-ro-banner">
        {tr('tabs.readOnly', { reason: tr('tabs.roOutside') })}
      </BannerBar>
      {activeWork === 'files' ? (
        <FilesPanel key={outsideId} kind="outside" id={outsideId} writable={false} roReason={null} sheetExpand={false} />
      ) : null}
      {activeWork === 'git' ? (
        <GitPanel key={outsideId} kind="outside" id={outsideId} writable={false} roReason={null} />
      ) : null}
      {activeWork === 'history' ? (
        <HistoryTab key={outsideId} kind="outside" id={outsideId} writable={false} route="outside" />
      ) : null}
    </div>
  );
}

/** Live external session pane (3s polling, `Seguir en Battuta`, `Detener y adoptar`, `ResumeCommand`, trash with undo). */
export function OutsidePane({
  outsideId,
  activeWork,
  workTabs,
  canvasBeside = false,
  onSelectWork,
  onAdopted,
  onDeleted,
  onMobileInbox,
  back,
}: {
  outsideId: string;
  activeWork: Tab | null;
  workTabs: readonly WorkTabItem[];
  /** The work canvas sits beside the chat: no tabs nor project name in the header (see `SessionPane`). */
  canvasBeside?: boolean;
  onSelectWork: (tab: Tab) => void;
  onAdopted: (sessionId: string) => void;
  onDeleted: (projectId: string | null) => void;
  onMobileInbox?: () => void;
  /** Opened from outside the Bandeja (4C): «‹ origin», also the phone's arrow. */
  back?: OriginBack;
}): VNode {
  const tr = t.value;
  type Data = Awaited<ReturnType<typeof api.externalOne>>;
  const [data, setData] = useState<Data | null>(null);
  const [missing, setMissing] = useState(false);
  const [closeHint, setCloseHint] = useState(false);
  const [menu, setMenu] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const live = externalLive.value.find((x) => x.id === outsideId);
  const current = useRef(outsideId);
  const loading = useRef(false);

  useEffect(() => {
    current.current = outsideId;
    setData(null);
    setMissing(false);
    setCloseHint(false);
    setDetailsOpen(false);
  }, [outsideId]);

  const load = async () => {
    if (!outsideId || loading.current) return;
    loading.current = true;
    try {
      const d = await api.externalOne(outsideId);
      if (current.current !== outsideId) return;
      setData(d);
      setCloseHint(d.waitingToAdopt);
    } catch {
      if (current.current === outsideId) setMissing(true);
    } finally {
      loading.current = false;
    }
  };

  useEffect(() => {
    void load();
  }, [outsideId, outsideChanged.value]);

  const alive = !!live || !!data?.view.alive;
  useEffect(() => {
    if (!alive) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [outsideId, alive]);
  const head = useHeadFit(`${canvasBeside ? '' : workTabs.map((w) => w.id).join(',')}|${activeWork}|${appState.value?.lang}|${!!data}`);

  if (missing) {
    return (
      <div class="bt-empty-pane" role="status">
        <p class="ds-meta">{tr('outside.notFound')}</p>
      </div>
    );
  }
  if (!data || data.view.id !== outsideId) {
    return (
      <div class="bt-empty-pane" role="status">
        <p class="ds-meta">{tr('session.loading')}</p>
      </div>
    );
  }

  const v = data.view;
  const status = live?.status ?? (v.alive && v.status !== 'stopped' ? v.status : null);
  const look = outsideLook(tr, v.entrypoint, status, v.cwd, v.handedOut);
  const ide = look.origin === 'ide';
  const reason: Key | null =
    appState.value?.claudeCode?.on === false
      ? 'outside.claudeOffReason'
      : v.forbidden
        ? 'outside.forbiddenReason'
        : status === 'waiting'
          ? officeKey('outside.waitingReason', 'outside.waitingReasonOffice')
          : status === 'busy' || status === 'shell'
            ? 'outside.busyReason'
            : null;
  const project = projects.value.find((p) => p.path === v.projectPath);

  const followNow = async () => {
    try {
      const r = await api.adopt(v.id, newAdoptRequest());
      if (r.result === 'adopted') onAdopted(v.id);
      else setCloseHint(true);
    } catch (e) {
      showToast(
        e instanceof ApiError && e.status === 409
          ? tr(
              e.message === 'deleting'
                ? 'outside.deletingNow'
                : e.message === 'assistant-unavailable'
                  ? 'outside.claudeOffReason'
                  : 'outside.busyReason',
            )
          : tr('files.failed', { detail: e instanceof ApiError ? e.message : '' }),
      );
    }
  };
  const follow = () =>
    askConfirm({
      title: tr('outside.confirmFollowTitle'),
      body: tr(ide ? officeKey('outside.confirmFollowBody', 'outside.confirmFollowBodyOffice') : 'outside.confirmFollowBodyTerminal'),
      action: tr('outside.follow'),
      onYes: followNow,
    });
  const stopHere = () =>
    askConfirm({
      title: tr('outside.confirmStopTitle'),
      body: tr(officeKey('outside.confirmStopBody', 'outside.confirmStopBodyOffice')),
      action: tr('outside.stopHere').replace('…', ''),
      danger: true,
      onYes: async () => {
        await api
          .stopAndAdopt(v.id, newAdoptRequest())
          .then(
            () => setCloseHint(true),
            (e: unknown) =>
              showToast(
                tr(e instanceof ApiError && e.message === 'deleting' ? 'outside.deletingNow' : 'outside.busyReason'),
              ),
          );
      },
    });
  const cancel = async () => {
    await api.cancelAdopt(v.id).catch(() => {});
    setCloseHint(false);
  };

  const removeNow = async () => {
    showToast(tr('outside.deleting'));
    try {
      const { trashId, retaken, stuck } = await api.removeOutside(v.id);
      forgetKeptTabsFor('outside', v.id);
      const said: Key = stuck
        ? 'outside.deletedStuck'
        : retaken === 'live'
          ? 'outside.deletedRetaken'
          : retaken === 'adopting'
            ? 'outside.deletedRetakenAdopt'
            : 'life.deletedToast';
      showToast(tr(said, { name: v.name }), async () => {
        try {
          await api.restoreTrash(trashId);
          openSession(v.id, { outside: true });
        } catch {
          showToast(tr('outside.restoreFailed'));
        }
      });
      onDeleted(project?.id ?? null);
    } catch (e) {
      const why = e instanceof ApiError ? e.message : '';
      const key: Key =
        why === 'live'
          ? 'outside.deleteLive'
          : why === 'writing'
            ? 'outside.deleteWriting'
            : why === 'busy' || why === 'adopting'
              ? 'outside.deleteBusy'
              : why === 'unknown'
                ? 'outside.deleteUnknown'
                : why === 'forbidden'
                  ? 'outside.deleteForbidden'
                  : why === 'trash-unsaved'
                    ? 'trash.unsaved'
                    : 'outside.notFound';
      showToast(tr(key));
      void load();
    }
  };
  const remove = () =>
    askConfirm({
      title: tr('life.confirmDeleteTitleName', { name: v.name }),
      body: tr(officeKey('outside.confirmDeleteBody', 'outside.confirmDeleteBodyOffice')),
      action: tr('projects.deleteAction'),
      danger: true,
      onYes: removeNow,
    });

  const archiveNow = async () => {
    try {
      await api.archiveOutside(v.id);
      showToast(tr('life.archivedToastName', { name: v.name }), async () => {
        try {
          await api.unarchiveOutside(v.id);
        } catch {
          showToast(tr('files.failed', { detail: '' }));
        }
      });
      void load();
    } catch (e) {
      showToast(tr('files.failed', { detail: e instanceof ApiError ? e.message : '' }));
    }
  };
  const unarchiveNow = async () => {
    try {
      await api.unarchiveOutside(v.id);
      void load();
    } catch (e) {
      showToast(tr('files.failed', { detail: e instanceof ApiError ? e.message : '' }));
    }
  };

  const cmd = resumeCommand(v.id);
  const copyCmd = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(tr('outside.commandCopied'));
    } catch {
      /* command stays visible */
    }
  };

  const menuEntries: MenuEntry[] = [
    // Its header already holds «Seguir en Battuta»: the chat's search waits here, also on a phone.
    { label: tr('session.find.open'), icon: 'search', run: () => openChatFind(v.id) },
    {
      label: tr('outside.follow'),
      sep: true,
      run: follow,
      off: !!reason || closeHint,
      ...(reason ? { tip: tr(reason) } : {}),
    },
    ...(alive && !reason && !closeHint ? [{ label: tr('outside.stopHere'), run: stopHere }] : []),
    { label: tr(v.archived ? 'life.unarchive' : 'life.archive'), run: v.archived ? unarchiveNow : archiveNow, sep: true, ...(v.archived ? {} : { tip: tr('life.archiveClosedNote'), note: true }) },
    {
      label: tr('life.delete'),
      run: remove,
      danger: true,
      off: alive || closeHint,
      // Off: why, and where the session is closed, in its tooltip. On: what it does, under it.
      ...(alive ? { tip: `${tr('outside.deleteOffHint')} ${tr(ide ? officeKey('outside.closedFromIde', 'outside.closedFromIdeOffice') : 'outside.closedFromTerminal')}.` } : closeHint ? {} : { tip: tr('life.deleteNote'), note: true }),
    },
  ];

  const lastTool = [...data.items].reverse().find((i) => i.kind === 'tool');
  const shownItems =
    data.pending && lastTool?.kind === 'tool' && lastTool.running && lastTool.name === data.pending.name
      ? data.items.filter((i) => i !== lastTool)
      : data.items;
  const meta = [
    ...(look.where ? [look.where] : []),
    ...(shownPlace({ cwd: v.cwd, projectPath: v.projectPath })
      ? [tr(officeKey('session.where', 'session.whereOffice'), { place: shownPlace({ cwd: v.cwd, projectPath: v.projectPath }) })]
      : []),
    tr('status.claude'),
  ].join(' · ');

  return (
    <section class="bt-session-pane" aria-label={v.name}>
      <SessionHead
        headRef={head.ref}
        titleTip={`${project?.name ?? v.projectPath.split(/[\\/]/).pop()} / ${v.name}`}
        longName={v.name.length > NAME_KEPT}
        fit={head.fit}
        title={
          <>
            <OriginBackMark back={back} onMobileInbox={onMobileInbox} />
            {canvasBeside || (back?.projectId && project?.id === back.projectId) ? null : project ? (
              <button type="button" class="bt-session-crumb bt-session-project" title={project.name} onClick={() => go('project', project.id)}>
                {project.name} /
              </button>
            ) : (
              <span class="ds-meta bt-session-project">{v.projectPath.split(/[\\/]/).pop()} /</span>
            )}
            <h1 class="session-name" title={v.name}>{v.name}</h1>
            <StatusBadge tone={status === 'busy' ? 'accent' : 'neutral'}>
              <span class="bt-session-state" title={v.archived ? tr('life.archivedChip') : look.chip}>{v.archived ? tr('life.archivedChip') : look.chip}</span>
            </StatusBadge>
          </>
        }
        context={[<span class="ds-meta bt-session-meta" title={meta}>{meta}</span>]}
        tabs={canvasBeside ? null : { items: workTabs, active: activeWork, onSelect: onSelectWork }}
        actions={
          <>
            <Button
              variant="primary"
              size="sm"
              disabled={!!reason || closeHint}
              title={reason ? tr(reason) : tr('outside.followHint')}
              onClick={() => void follow()}
            >
              {tr('outside.follow')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="info"
              active={detailsOpen}
              ariaLabel={tr('inbox.detailsButton')}
              tip={tr('inbox.detailsButton')}
              onClick={() => setDetailsOpen((open) => !open)}
            />
            <PopoverMenu
              open={menu}
              onClose={() => setMenu(false)}
              align="right"
              role="menu"
              label={tr('life.menu')}
              class="bt-session-menu"
              trigger={
                <Button
                  variant="ghost"
                  size="sm"
                  icon="more"
                  class="bt-session-more-btn"
                  ariaLabel={tr('life.menu')}
                  ariaExpanded={menu}
                  ariaHaspopup="menu"
                  onClick={() => setMenu((cur) => !cur)}
                />
              }
            >
              <MenuItems items={menuEntries} close={() => setMenu(false)} />
            </PopoverMenu>
          </>
        }
      />

      <div class="bt-session-banners">
        {v.archived ? (
          <BannerBar
            tone="neutral"
            action={
              <Button variant="primary" size="sm" onClick={() => void unarchiveNow()}>
                {tr('life.unarchive')}
              </Button>
            }
          >
            {tr('outside.archivedText')}
          </BannerBar>
        ) : null}
        <BannerBar tone="neutral" icon="monitor">
          <div>{look.banner}</div>
          {look.stopped ? (
            <div class="bt-turn-actions">
              <code class="ds-mono">{cmd}</code>
              <Button size="sm" icon="copy" onClick={() => void copyCmd()}>
                {tr('session.copy')}
              </Button>
            </div>
          ) : null}
          {look.stopped && v.provider ? (
            <div class="ds-meta">
              {tr('outside.takeOutProvider', {
                provider: providerList.value.find((p) => p.id === v.provider)?.name ?? v.provider,
              })}
            </div>
          ) : null}
        </BannerBar>
        {closeHint ? (
          <BannerBar
            tone="amber"
            action={
              <div class="bt-turn-actions">
                {alive && !reason ? (
                  <Button size="sm" onClick={stopHere}>
                    {tr('outside.stopHere')}
                  </Button>
                ) : null}
                <Button variant="ghost" size="sm" onClick={() => void cancel()}>
                  {tr('life.cancel')}
                </Button>
              </div>
            }
          >
            {tr(officeKey('outside.closeOutside', 'outside.closeOutsideOffice'))}
          </BannerBar>
        ) : null}
      </div>

      <div class="bt-session-chat-body">
        <ChatView
          key={v.id}
          find
          items={shownItems}
          cwd={v.cwd}
          projectPath={v.projectPath}
          sessionId={v.id}
          asks={[]}
          tail={
            data.pending ? (
              <WaitCard
                class="in-chat"
                icon="lock"
                tone="gray"
                title={
                  <strong class="wait-kind">
                    {tr(ide ? officeKey('card.kind.ide', 'card.kind.ideOffice') : 'outside.askedInTerminal')}
                  </strong>
                }
                meta=""
                phrase={askPhrase(
                  {
                    ask: 'permission',
                    toolName: data.pending.name,
                    input: data.pending.input,
                    toolCall: data.pending.toolCall,
                  },
                  v.cwd,
                )}
              >
                <WaitBody>
                  <AskInput ask={{ toolName: data.pending.name, input: data.pending.input, toolCall: data.pending.toolCall }} cwd={v.cwd} />
                </WaitBody>
                <WaitBody>
                  <span class="meta">{tr(ide ? officeKey('card.ideFoot', 'card.ideFootOffice') : 'outside.terminalFoot')}</span>
                </WaitBody>
              </WaitCard>
            ) : null
          }
        />
      </div>

      <div class="bt-session-composer-area">
        <ComposerOff placeholder={look.placeholder} reason={look.readOnly} rows={2} />
      </div>
      <DetailsDrawer session={outsideSummary(v)} items={data.items} outside open={detailsOpen} onClose={() => setDetailsOpen(false)} />
    </section>
  );
}
