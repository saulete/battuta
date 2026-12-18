import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { t, appState, go, openFile, openInFiles, openSession, sessionHref } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { projectName, sessions, sessionsLoaded, sessionById, externalLive, outsideRecent } from '../sessions.ts';
import { changeGoes, canReveal, deliverablesTick, rememberDeliverableName, revealKey, rowName, updatedLine, type ChangeGoes } from '../deliverables.ts';
import { rowOpened } from '../deliverables-turn.ts';
import { rowTime } from '../routines.ts';
import { FilesPanel, type FileViewActions } from '../panels/FilesPanel.tsx';
import { saveAs } from '../panels/FileViews.tsx';
import { showToast } from '../toast.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { BannerBar, Button, Input, type ActionMenuItem } from '../design/primitives.tsx';
import { useExpandedView } from '../expanded-view.ts';
import { ChangedNotice } from './ChangedNotice.tsx';
import { DeliverableVersions } from './DeliverableVersions.tsx';
import { DocumentBar, type BarAction } from './DocumentBar.tsx';
import { PageView } from './PageView.tsx';
import { isPagePath } from '../../../src/shared/pages/types.ts';
import type { DeliverableRow } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import './deliverables-reader.css';
import { isOn, officeKey } from '../modules.ts';

const lang = () => appState.value?.lang ?? 'es';

const SEND_ERRORS: Record<string, Key> = {
  stopping: 'session.stoppingNew',
  orphan: 'deliverables.error.orphan',
  'also-outside': 'deliverables.error.alsoOutside',
  'bad-folder': 'deliverables.error.badFolder',
  forbidden: 'projects.forbidden',
};

/** Whether a deliverable belongs to a live Battuta session whose chat can be opened on the right. */
export function hasLiveBattutaSession(row: Pick<DeliverableRow, 'sessionId' | 'sessionName' | 'handedOut'>): boolean {
  if (!row.sessionId || row.handedOut || isExternalSessionRow(row)) return false;
  if (sessionsLoaded.value || sessions.value.length > 0) return !!sessionById(row.sessionId);
  return !!row.sessionName;
}

/** Whether a deliverable comes from an external or handed-out session (#/outside/<id>). */
export function isExternalSessionRow(row: Pick<DeliverableRow, 'sessionId' | 'handedOut'>): boolean {
  if (!row.sessionId) return false;
  if (row.handedOut) return true;
  return (
    outsideRecent.value.some((x) => x.id === row.sessionId) ||
    externalLive.value.some((x) => x.id === row.sessionId)
  );
}

/** Inline "Pedir un cambio" editor shared across deliverable views. */
export function AskChangeForm({
  row,
  onDone,
  onCreated,
}: {
  row: DeliverableRow;
  onDone: () => void;
  onCreated?: () => void;
}): VNode {
  const tr = t.value;
  const [what, setWhat] = useState('');
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);

  const s = row.sessionId ? sessionById(row.sessionId) : undefined;
  const goes = changeGoes(row, s);
  const name = s?.name ?? row.sessionName ?? '';
  const project = projectName(row.projectPath);
  const line: Record<ChangeGoes, string> = {
    now: tr('deliverables.changeTo', { name }),
    busy: tr('deliverables.changeToBusy', { name }),
    closed: tr('deliverables.changeToClosed', { name }),
    new: tr('deliverables.changeToNew', { project }),
    script: row.routineName
      ? tr('deliverables.changeToScript', { name: row.routineName, project })
      : tr('deliverables.changeToScriptGone', { project }),
    handedOut: tr(row.handedOut === 'ide' ? officeKey('deliverables.changeToIde', 'deliverables.changeToIdeOffice') : 'deliverables.changeToTerminal', { name, project }),
    orphan: tr('deliverables.error.orphan'),
    alsoOutside: tr('deliverables.error.alsoOutside'),
  };
  const blocked = goes === 'orphan' || goes === 'alsoOutside';

  const send = async () => {
    if (!what.trim() || sending || blocked) return;
    setSending(true);
    try {
      const x = await api.changeDeliverable(row.id, what.trim());
      onDone();
      if (x.created) {
        showToast(tr('deliverables.sentNew'));
        onCreated?.();
        openSession(x.sessionId, { from: { kind: 'deliverables', id: row.id } });
        return;
      }
      showToast(tr(x.queued ? 'deliverables.sentQueued' : 'deliverables.sent', { name }));
    } catch (e) {
      const own = e instanceof ApiError ? (e.message === 'released' ? officeKey('deliverables.error.released', 'deliverables.error.releasedOffice') : SEND_ERRORS[e.message]) : undefined;
      showToast(own ? tr(own) : tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    } finally {
      setSending(false);
    }
  };

  return (
    <div class="bt-reader-ask">
      <div class="bt-reader-ask-row">
        <Input
          ref={input}
          class="bt-reader-ask-input"
          value={what}
          placeholder={tr('deliverables.changePlaceholder')}
          aria-label={tr('deliverables.askChange')}
          onInput={(e) => setWhat((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void send();
            if (e.key === 'Escape') { e.stopPropagation(); onDone(); }
          }}
        />
        <Button
          variant="primary"
          size="sm"
          disabled={!what.trim() || sending || blocked}
          onClick={() => void send()}
        >
          {tr('deliverables.changeSend')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone}>
          {tr('routines.cancel')}
        </Button>
      </div>
      <span class="ds-meta">{line[goes]}</span>
    </div>
  );
}

/** Where a deliverable comes from, in the bar's line: its routine and its session, each a link while it is there. */
function OriginLinks({ row }: { row: DeliverableRow }): VNode {
  const tr = t.value;
  const from = { kind: 'deliverables' as const, id: row.id };
  const link = (label: string, href: string, to: () => void) => (
    <a
      class="bt-reader-meta-item bt-reader-origin"
      href={href}
      onClick={(e) => {
        e.preventDefault();
        to();
      }}
    >
      {label}
    </a>
  );
  const routineId = row.routineId;
  const routine = routineId
    ? row.routineName
      ? link(tr('deliverables.fromRoutine', { name: row.routineName }), `#/routines/r-${encodeURIComponent(routineId)}`, () => go('routines', `r-${routineId}`))
      : <span class="bt-reader-meta-item">{tr('deliverables.routineGone')}</span>
    : null;
  const sessionId = row.sessionId;
  let session: VNode | null = null;
  if (sessionId && isExternalSessionRow(row)) {
    const label =
      row.handedOut === 'ide' && row.sessionName
        ? tr(officeKey('deliverables.fromSessionIde', 'deliverables.fromSessionIdeOffice'), { name: row.sessionName })
        : row.handedOut === 'terminal' && row.sessionName
          ? tr('deliverables.fromSessionTerminal', { name: row.sessionName })
          : row.sessionName
            ? tr('deliverables.originExternal', { name: row.sessionName })
            : tr('deliverables.originExternalUnnamed');
    session = link(
      label,
      sessionHref(sessionId, { outside: true, from }),
      () => openSession(sessionId, { outside: true, from }),
    );
  } else if (sessionId && hasLiveBattutaSession(row)) {
    const name = sessionById(sessionId)?.name ?? row.sessionName ?? '';
    session = link(
      tr('deliverables.fromSession', { name }),
      sessionHref(sessionId, { from }),
      () => openSession(sessionId, { from }),
    );
  } else if (!routine) {
    session = <span class="bt-reader-meta-item">{tr('deliverables.sessionGone')}</span>;
  }
  return (
    <>
      {routine}
      {session}
    </>
  );
}

export { barFit, type BarIcon } from './DocumentBar.tsx';

export interface DeliverableReaderProps {
  row: DeliverableRow | null;
  showOpenChat?: boolean;
  onOpenChat?: (row: DeliverableRow) => void;
  onClose?: () => void;
  titleId?: string;
  titleRef?: { current: HTMLHeadingElement | null };
  closeRef?: { current: HTMLButtonElement | null };
  now?: number;
  hideVersions?: boolean;
  liveNotice?: boolean;
  onChangedDone?: (kept: 'saved' | 'same' | 'secret' | 'too-big' | 'stale') => void;
  onOpenOriginal?: (row: DeliverableRow) => void;
  onRemove?: (row: DeliverableRow) => void;
  /** Before the file icon (the back button on a phone); as a function, `tight` asks for its icon-only form. */
  headerLeading?: ComponentChildren | ((tight: boolean) => ComponentChildren);
  headerExtra?: ComponentChildren;
  emptyText?: string;
  class?: string;
  /** False where the place around already enlarges the document (the session's «Ampliar 100%»). */
  expandable?: boolean;
  /** A version of `row` to open first (a link or a row of Te toca that names an earlier one). */
  initialVersionId?: string;
}

/**
 * Shared deliverable reader: one bar (name, its line, icons, «Pedir un cambio», one «···») over the
 * document on a sheet; the file view inside carries no bar of its own (`FilesPanel` embedded).
 * Used by `#/deliverables` (`DeliverablesScreen`) and the session `document` tab.
 */
export function DeliverableReader({
  row,
  showOpenChat,
  onOpenChat,
  onClose,
  titleId,
  titleRef,
  closeRef,
  now,
  hideVersions = false,
  liveNotice = true,
  onChangedDone,
  onOpenOriginal,
  onRemove,
  headerLeading,
  headerExtra,
  emptyText,
  class: cls,
  expandable = true,
  initialVersionId,
}: DeliverableReaderProps): VNode {
  const tr = t.value;
  const [asking, setAsking] = useState(false);
  const [pickedVersion, setPickedVersion] = useState<DeliverableRow | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  // Its name, for the «‹ <documento>» of a session opened from here.
  useEffect(() => { if (row) rememberDeliverableName(row); }, [row?.id, row?.name, row?.rel]);
  /** What the file on screen offers (print, views, Word/Excel…), handed over by the file view. */
  const [actions, setActions] = useState<FileViewActions | null>(null);
  // A page's own download (its HTML file), given by its view once the page is read.
  const [pageDownload, setPageDownload] = useState<(() => Promise<void>) | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  // «Ampliar»: the whole reader, its one bar included, over the page; «Reducir» in the same place.
  const rootRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  // Shrunk by its own button or Esc: if, once the bar is measured again (a moment later), «Ampliar»
  // goes to «···» in a narrow bar and the focus is left nowhere, it goes to «···».
  const shrunk = useRef(0);
  const shrink = () => { shrunk.current = Date.now(); setWide(false); };
  useExpandedView(rootRef, wide, shrink);
  useEffect(() => {
    if (wide || !shrunk.current) return;
    if (Date.now() - shrunk.current > 1500) { shrunk.current = 0; return; }
    const at = document.activeElement;
    if (at && at !== document.body) return;
    shrunk.current = 0;
    (barRef.current?.querySelector('.ds-action-trigger') as HTMLElement | null)?.focus();
  });

  useEffect(() => {
    setAsking(false);
    setPickedVersion(row?.versions?.find((v) => v.id === initialVersionId) ?? null);
    setVersionsOpen(false);
    setWide(false);
  }, [row?.id, initialVersionId]);

  const activeRow = pickedVersion ?? row;
  const openTarget = activeRow?.open ?? null;

  useEffect(() => {
    if (!openTarget) return;
    const scope = `${openTarget.kind}:${openTarget.id}`;
    // Always issue a fresh FileRequest object because FilesPanel tracks handled requests in a WeakSet.
    openFile.value = { path: openTarget.path, to: scope };
  }, [openTarget?.kind, openTarget?.id, openTarget?.path]);

  if (!row || !activeRow) {
    return (
      <div class={['bt-deliv-reader bt-deliv-reader--empty', cls ?? ''].filter(Boolean).join(' ')}>
        <DesignIcon name="deliverables" size={28} />
        <p class="ds-meta">{emptyText ?? tr('deliverables.emptySelection')}</p>
      </div>
    );
  }

  const caps = appState.value?.capabilities;
  const displayName = rowName(activeRow);
  const downloadName = activeRow.downloadName ?? displayName;
  const problem =
    !activeRow.exists && !activeRow.kept
      ? tr('deliverables.gone')
      : !activeRow.open
        ? tr('deliverables.unreachable')
        : null;
  const canOpenChat = (showOpenChat ?? hasLiveBattutaSession(row)) && !!row.sessionId;
  const stamp = now ?? Date.now();
  const updated = updatedLine(activeRow, tr, rowTime(lang(), activeRow.at, stamp));
  const reveal = async () => {
    try {
      await api.revealDeliverable(activeRow.id);
    } catch (e) {
      showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    }
  };
  const isPage = !!activeRow.open && isPagePath(activeRow.path) && isOn('pages');
  const download = async () => {
    if (!activeRow.open) return;
    try {
      saveAs(await api.panel.download(activeRow.open.kind, activeRow.open.id, activeRow.open.path), downloadName);
      rowOpened(activeRow);
    } catch (e) {
      showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    }
  };
  const openChat = () => {
    if (!row.sessionId) return;
    if (onOpenChat) onOpenChat(row);
    else openSession(row.sessionId, { tab: 'document', params: { doc: row.id }, from: { kind: 'deliverables', id: row.id } });
  };
  const openOriginal = () => {
    const o = activeRow.original;
    if (!o) return;
    onOpenOriginal?.(activeRow);
    openInFiles(o.kind, o.id, { path: o.path });
  };
  // The icons this document has, in the bar's order; what does not fit goes to «···».
  const icons: BarAction[] = [
    // A page downloads as one HTML file that opens without a network; its recipe is in «···».
    ...(!problem && activeRow.open ? [isPage
      ? { id: 'download', label: tr('pages.view.download'), icon: 'download' as const, run: () => void pageDownload?.().then(() => rowOpened(activeRow)) }
      : { id: 'download', label: tr('deliverables.download'), icon: 'download' as const, server: true, run: () => void download() }] : []),
    ...(actions?.canPrint ? [{ id: 'print', label: tr('reader.print'), icon: 'printer' as const, run: (back: HTMLElement | null) => actions.print(back) }] : []),
    ...(activeRow.original ? [{ id: 'original', label: tr('deliverables.openOriginal'), icon: 'external' as const, run: openOriginal }] : []),
    // Enlarged, the same icon in the same place says «Reducir» (and Esc, in its tooltip).
    ...(expandable && (actions?.expand || wide)
      ? [wide
          ? { id: 'expand', label: tr('files.shrink'), icon: 'shrink' as const, shrink: true, tip: `${tr('files.shrink')} · ${tr('files.shrinkKey')}`, run: shrink }
          : { id: 'expand', label: tr('reader.expand'), icon: 'expand' as const, run: () => setWide(true) }]
      : []),
  ];
  const readOnly = activeRow.open?.kind === 'deliverable';
  // «Pedir un cambio» puts the AI to work: ✦.
  const barActions: BarAction[] = [
    { id: 'ask', label: tr('deliverables.askChange'), icon: 'pencil', ai: true, pressed: asking, run: () => setAsking((v) => !v) },
    ...(canOpenChat ? [{ id: 'chat', label: tr('deliverables.openChatRight'), icon: 'chat' as const, run: openChat }] : []),
  ];
  // Enlarged, the way back is «Reducir»: no «‹ Entregables» that would leave the view enlarged and hidden.
  const leading = wide ? null : headerLeading;
  const versionsCount = !hideVersions && row.versions?.length ? row.versions.length + 1 : 0;
  // The version on screen, counted from the first: the newest of three is «v3».
  const every = versionsCount ? [row, ...(row.versions ?? [])] : [];
  const versionNo = versionsCount ? versionsCount - Math.max(0, every.findIndex((v) => v.id === activeRow.id)) : 0;
  const readOnlyWhy = tr('tabs.readOnly', { reason: tr('deliverables.copyReadOnly') });

  const menu: ActionMenuItem[][] = [
    ...(isPage && !problem ? [[{ label: tr('pages.view.downloadRecipe'), icon: 'download' as const, server: true, onClick: () => void download() }]] : []),
    (actions?.exports ?? []).map((x) => ({
      label: x.label,
      ariaLabel: x.aria,
      icon: 'download' as const,
      server: true,
      onClick: () => void x.run().then((ok) => { if (ok) rowOpened(activeRow); }),
    })),
    (actions?.views ?? []).filter((v) => !v.on).map((v) => ({ label: v.label, icon: 'file-text' as const, onClick: v.pick })),
    [
      ...(actions?.openHere ? [{ label: tr('files.openTitle'), icon: 'external' as const, onClick: actions.openHere }] : []),
      ...(canReveal(activeRow, caps)
        ? [{ label: tr(activeRow.hashed ? 'deliverables.revealFolder' : revealKey(caps?.platform)), icon: 'folder' as const, server: true, onClick: () => void reveal() }]
        : []),
    ],
    [
      ...(row.family
        ? [{
            label: tr('deliverables.separate'),
            ariaLabel: tr('deliverables.separateLabel', { name: rowName(row), n: row.family.paths.length + 1 }),
            server: true,
            onClick: () => void separate(),
          }]
        : []),
      ...(versionsCount ? [{ label: tr('deliverables.versionsAll', { n: versionsCount }), icon: 'history' as const, onClick: () => setVersionsOpen((v) => !v) }] : []),
    ],
    row.marked && onRemove
      ? [{
          label: tr('deliverables.remove'),
          ariaLabel: tr('deliverables.removeOneLabel', { name: rowName(row) }),
          icon: 'trash' as const,
          danger: true,
          server: true,
          onClick: () => onRemove(row),
        }]
      : [],
  ];
  // «Separar»: the family by name, parted into its documents; «Deshacer» joins exactly them again.
  const separate = async () => {
    if (!row.family) return;
    let parted: string[];
    try { parted = (await api.separateDeliverables([row.path, ...row.family.paths])).paths; }
    catch (e) { showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' })); return; }
    deliverablesTick.value++;
    if (!parted.length) return;
    showToast(tr('deliverables.separated', { n: parted.length }), async () => {
      try { await api.joinDeliverables(parted); } catch (e) { showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' })); return; }
      deliverablesTick.value++;
    });
  };

  return (
    <div
      ref={rootRef}
      class={['bt-deliv-reader bt-reader', wide ? 'is-expanded' : '', cls ?? ''].filter(Boolean).join(' ')}
      {...(wide ? { role: 'dialog', 'aria-modal': 'true', 'aria-label': displayName } : {})}
    >
      {/* At the top of its pane: its tooltips open below, over the document. */}
      <DocumentBar
        barRef={barRef}
        name={displayName}
        path={activeRow.path}
        image={activeRow.kind === 'image'}
        nameId={titleId}
        nameRef={titleRef}
        meta={<>
          <span class="bt-reader-meta-item">{projectName(row.projectPath)}</span>
          {versionNo ? <span class="bt-reader-meta-item ds-num">{tr('reader.version', { n: versionNo })}</span> : null}
          <OriginLinks row={row} />
          {updated ? <span class="bt-reader-meta-item">{updated}</span> : null}
          {row.family ? (
            <span class="bt-reader-meta-item bt-reader-family">{tr('deliverables.familyWith', { names: row.family.names.join(', ') })}</span>
          ) : null}
        </>}
        badge={readOnly ? { label: tr('reader.readOnly'), why: readOnlyWhy } : null}
        leading={leading}
        icons={icons}
        keep={wide ? 'expand' : undefined}
        actions={barActions}
        extra={headerExtra}
        menu={menu}
        menuLabel={tr('reader.more')}
        {...(onClose ? { onClose, closeLabel: tr('deliverables.closeCopy') } : {})}
        closeRef={closeRef}
      />

      {(row.changed && activeRow.id === row.id) || (activeRow.kept && !activeRow.exists) ? (
        <div class="bt-reader-notices">
          {row.changed && activeRow.id === row.id ? (
            <ChangedNotice row={row} name={displayName} live={liveNotice} onDone={onChangedDone} />
          ) : null}
          {activeRow.kept && !activeRow.exists ? (
            <p class="ds-meta copy-gone">{tr('deliverables.originalGone')}</p>
          ) : null}
        </div>
      ) : null}

      {asking ? <AskChangeForm row={row} onDone={() => setAsking(false)} onCreated={onClose} /> : null}

      {versionsCount && versionsOpen ? (
        <div class="bt-reader-versions">
          <DeliverableVersions
            row={row}
            name={rowName(row)}
            now={stamp}
            open
            onToggle={setVersionsOpen}
            currentId={activeRow.id}
            onPick={(v) => setPickedVersion(v.id === row.id ? null : v)}
          />
        </div>
      ) : null}

      <div class="bt-reader-body">
        {problem ? (
          <BannerBar tone="amber" class="bt-reader-problem">
            {problem}
          </BannerBar>
        ) : activeRow.open && isPage ? (
          <PageView row={row} open={activeRow.open} newest={activeRow.id === row.id} onDownload={(run) => setPageDownload(() => run)} />
        ) : activeRow.open ? (
          <FilesPanel
            key={`${activeRow.open.kind}:${activeRow.open.id}:${activeRow.open.path}`}
            kind={activeRow.open.kind}
            id={activeRow.open.id}
            single={{ name: downloadName }}
            writable={false}
            roReason={null}
            bundleOf={activeRow.open.kind === 'deliverable' ? activeRow.id : undefined}
            embedded={{ onActions: setActions }}
          />
        ) : null}
      </div>
    </div>
  );
}
