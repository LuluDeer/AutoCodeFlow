/**
 * 本地 Agent 工作台（产品级重构）：业务人员零学习成本的对话式主界面。
 * 顶栏 ≤56px + 左会话栏 + 中央对话主区；Inspector 默认隐藏、按需抽屉；
 * 连接中台等高级能力收进顶栏状态 pill 的展开面板，主路径不再出现开发者工具带。
 * 状态与 IPC 全部留在 useLocalWorkbenchController。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as api from '../local-agent/api';
import { relaunchRequest } from '../local-agent/view-model';
import type { Decision, DecisionExtras, Drawer } from '../local-agent/components/shared';
import { setWorkbenchPortal, t, useDialogFocus } from '../local-agent/components/shared';
import SessionRail from '../local-agent/components/SessionRail';
import ConversationPane from '../local-agent/components/ConversationPane';
import WorkbenchLanding from '../local-agent/components/WorkbenchLanding';
import WorkbenchHeader from '../local-agent/components/WorkbenchHeader';
import SessionInspector from '../local-agent/components/SessionInspector';
import ConnectionPanel from '../local-agent/components/ConnectionPanel';
import { useLocalWorkbenchController } from '../local-agent/components/useLocalWorkbenchController';
import {
  WORKBENCH_FOCUS_SESSION_EVENT,
  type WorkbenchFocusSessionDetail,
} from '../local-agent/useWorkbenchAttention';
import { lt } from '../local-agent/texts';
import Icon from '../components/Icon';

// shared.tsx 不静态依赖 react-dom（自检替身只注入 useState），由页面入口注入真实 portal 工厂。
setWorkbenchPortal(createPortal);

const RAIL_ID = 'localwb-session-rail';
const INSPECTOR_ID = 'localwb-session-inspector';
const CONNECTION_ID = 'wb-connection-popover';

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false
  ));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(query);
    const update = (): void => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/**
 * REG-01：承接 App.selectTab 的「角标点击直达」事件。LocalWorkbench 常驻挂载
 * （hidden 切换），因此隐藏态也能先完成 selectSession；真正提交 selectedId 后
 * 再回调 onSeen（→ App markSeen）清零角标，避免「角标先清零、主区没换」。
 */
function useFocusSessionRequest(
  selectedId: string | null,
  selectSession: (id: string) => void,
  onSeen?: (sessionId: string) => void,
): void {
  const requestRef = useRef<string | null>(null);
  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<WorkbenchFocusSessionDetail | undefined>).detail;
      const sessionId = detail && typeof detail.sessionId === 'string' ? detail.sessionId.trim() : '';
      if (!sessionId) return;
      if (selectedId === sessionId) {
        requestRef.current = null;
        onSeen?.(sessionId);
        return;
      }
      requestRef.current = sessionId;
      selectSession(sessionId);
    };
    window.addEventListener(WORKBENCH_FOCUS_SESSION_EVENT, handler);
    return () => window.removeEventListener(WORKBENCH_FOCUS_SESSION_EVENT, handler);
  }, [selectedId, selectSession, onSeen]);
  useEffect(() => {
    const requested = requestRef.current;
    if (!requested || selectedId !== requested) return;
    requestRef.current = null;
    onSeen?.(requested);
  }, [selectedId, onSeen]);
}

export default function LocalWorkbench({ active, onFocusSessionSeen }: {
  active: boolean;
  /** REG-01：目标会话真正成为 selectedId 后回调，App 据此 markSeen 清零角标。 */
  onFocusSessionSeen?: (sessionId: string) => void;
}): React.JSX.Element {
  const c = useLocalWorkbenchController(active);
  const loading = Boolean(c.bootstrapLoading);
  // WB-02：控制器以「首次成功列出且从未有过会话」判定首启；此处只消费该判据，
  // 不在页面层另造一套（列表失败时空数组不算首启，避免把错误态误当空态收起）。
  const railCollapsed = Boolean(c.firstRun);
  const narrow900 = useMediaQuery('(max-width: 899px)');
  const [connectionOpen, setConnectionOpen] = useState(false);
  const centerRef = useRef<HTMLDivElement>(null);
  const connectionPopoverRef = useRef<HTMLDivElement>(null);
  useFocusSessionRequest(c.selectedId, c.selectSession, onFocusSessionSeen);


  const railDrawer = (narrow900 || railCollapsed) && c.drawer === 'rail';
  const inspectorDrawer = c.drawer === 'inspector';
  const drawerOpen = railDrawer || inspectorDrawer;

  const closeDrawer = useCallback((): void => {
    c.setDrawer('none');
  }, [c.setDrawer]);

  const focusApprovals = useCallback((): void => {
    closeDrawer();
    window.requestAnimationFrame(() => {
      const anchor = document.querySelector<HTMLElement>('[data-testid="timeline-approvals"]');
      if (!anchor) return;
      anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const button = anchor.querySelector<HTMLButtonElement>('button:not([disabled])');
      if (button) button.focus();
      else anchor.focus();
    });
  }, [closeDrawer]);

  const startNewSession = useCallback((): void => {
    c.choose(null);
    c.setMessage('');
    c.setGoal('');
    c.setConfirmDeleteId(null);
    c.clearPreview();
    c.setDrawer('none');
    setConnectionOpen(false);
    window.requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>('[data-testid="wb-start-input"]');
      if (input) input.focus();
    });
  }, [c.choose, c.setMessage, c.setDrawer]);

  const connectionReturnFocusRef = useRef<HTMLElement | null>(null);
  const toggleConnection = useCallback((): void => {
    connectionReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConnectionOpen((value) => !value);
  }, []);
  const closeConnection = useCallback((): void => {
    setConnectionOpen(false);
  }, []);
  // GAP-03 顺手项：连接浮层补同样的焦点闭环；role 保持 region，不改语义/e2e 锚点。
  const connectionFocus = useDialogFocus({
    open: connectionOpen,
    onClose: closeConnection,
    containerRef: connectionPopoverRef,
    returnFocusRef: connectionReturnFocusRef,
  });

  useEffect(() => {
    const node = centerRef.current;
    if (node) node.inert = drawerOpen;
    const rail = document.getElementById(RAIL_ID);
    if (rail) rail.inert = inspectorDrawer;
    return () => {
      if (node) node.inert = false;
      if (rail) rail.inert = false;
    };
  }, [drawerOpen, inspectorDrawer]);

  const onDecide = (key: string, decision: Decision, extras?: DecisionExtras): void => {
    void c.decide(key, decision, extras);
  };

  const onRelaunch = (): void => {
    const request = relaunchRequest(c.activeSession, c.bridgeOk);
    if (!request || c.busy) return;
    void (async () => {
      await api.sendMessage(request);
      await c.bootstrap();
    })().catch((err: unknown) => {
      c.setActionError(t('localWb.error.sendFailed'));
      void err;
    });
  };

  const connectionText = c.relayReady
    ? lt('localWb4.connection.online')
    : c.bridgeOk ? lt('localWb4.connection.offline') : lt('localWb4.connection.degraded');
  const connectionTone: 'ok' | 'local' | 'warn' = c.relayReady ? 'ok' : c.bridgeOk ? 'local' : 'warn';

  return (
    <section className={`localwb${railCollapsed ? ' is-rail-collapsed' : ''}`} aria-label={lt('localWb.title')}>
      <WorkbenchHeader
        connectionText={connectionText}
        connectionTone={connectionTone}
        connectionOpen={connectionOpen}
        hasSession={Boolean(c.activeSession)}
        busy={c.busy}
        drawer={c.drawer as Drawer}
        railId={RAIL_ID}
        connectionId={CONNECTION_ID}
        onToggleConnection={toggleConnection}
        onNewSession={startNewSession}
        onOpenConfig={c.openConfig}
        onToggleRail={() => c.setDrawer(c.drawer === 'rail' ? 'none' : 'rail')}
      />

      {connectionOpen ? (
        <>
          <div
            className="wb-connection-backdrop"
            aria-hidden="true"
            tabIndex={-1}
            onClick={closeConnection}
          />
          <div
            ref={connectionPopoverRef}
            id={CONNECTION_ID}
            className="wb-connection-popover"
            role="region"
            aria-label={lt('localWb4.connection.expand')}
            tabIndex={-1}
            onKeyDown={connectionFocus.onKeyDown}
          >
            <div className="wb-connection-popover-head">
              <strong>{lt('localWb4.connection.expand')}</strong>
              <button type="button" className="btn btn-xs btn-ghost" aria-label={t('localWb.action.dismiss')} onClick={closeConnection}>
                <Icon name="close" className="icon-sm" />
              </button>
            </div>
            <ConnectionPanel />
          </div>
        </>
      ) : null}

      <div
        className={`localwb-grid is-drawer-${c.drawer}`}
        data-testid="wb-grid"
        aria-busy={loading ? true : undefined}
      >
        {loading ? <span className="localwb-sr-only" data-testid="wb-loading" /> : null}
        {drawerOpen ? (
          <div
            className="localwb-backdrop"
            aria-hidden="true"
            tabIndex={-1}
            onClick={closeDrawer}
          />
        ) : null}

        <SessionRail
          sessions={c.visibleSessions}
          selectedId={c.selectedId}
          query={c.query}
          onQueryChange={c.setQuery}
          onSelect={c.selectSession}
          onNewSession={startNewSession}
          onRename={(id, title) => void c.rename(id, title)}
          onExport={(id) => void c.exportOne(id)}
          onAskDelete={c.setConfirmDeleteId}
          onCancelDelete={() => c.setConfirmDeleteId(null)}
          onRemove={(id) => void c.remove(id)}
          onRestore={(id) => void c.restore(id)}
          confirmDeleteId={c.confirmDeleteId}
          showDeleted={c.showDeleted}
          onToggleShowDeleted={() => void c.toggleShowDeleted()}
          onExportAll={() => void c.exportAll()}
          busy={c.busy}
          loading={loading}
          listError={c.listError}
          providerError={c.providerError}
          onRetry={() => void c.bootstrap()}
          panelId={RAIL_ID}
          drawerOpen={railDrawer}
          emptyRail={railCollapsed}
          onClose={closeDrawer}
        />

        <div ref={centerRef} className="wb-main" role="region" data-testid="wb-timeline" aria-label={lt('localWb.title')}>
          {loading ? (
            <div className="wb-skeleton wb-main-skeleton" data-testid="wb-loading-main">
              <span className="wb-skeleton-line is-lg" />
              <span className="wb-skeleton-line is-md" />
              <span className="wb-skeleton-line" />
            </div>
          ) : c.activeSession ? (
            <ConversationPane
              activeSession={c.activeSession}
              steps={c.steps}
              approvals={c.approvals}
              detailError={c.detailError}
              error={c.actionError}
              onDismissError={() => c.setActionError(null)}
              message={c.message}
              busy={c.busy}
              actingKey={c.actingKey}
              canSend={c.canSend}
              canCancel={c.canCancel}
              selectedPaths={c.selectedPaths}
              onDecide={onDecide}
              onMessageChange={c.setMessage}
              onRemoveFile={c.removeFile}
              onSend={() => void c.send()}
              onCancel={() => void c.cancel()}
              onOpenConfig={c.openConfig}
              onRelaunch={onRelaunch}
              onRetryDetail={() => { if (c.selectedId) void c.loadDetail(c.selectedId); }}
              onToggleInspector={() => c.setDrawer(inspectorDrawer ? 'none' : 'inspector')}
              onRewindComplete={(result) => {
                void (async () => {
                  await c.bootstrap();
                  if (result.sessionId) c.selectSession(result.sessionId);
                })();
              }}
            />
          ) : (
            <WorkbenchLanding
              busy={c.busy}
              error={c.actionError}
              onDismissError={() => c.setActionError(null)}
              missingItems={c.actionMissing}
              onStart={(prompt) => void c.createFromPrompt(prompt)}
              models={c.models}
              model={c.model}
              onModelChange={c.setModel}
              workspace={c.workspace}
              recentWorkspaces={c.recentWorkspaces}
              onUseRecent={c.useRecentWorkspace}
              onPick={() => void c.pick()}
              execOff={c.execOff}
              onEnableExec={() => void c.enableStandardExecution()}
              relayReady={c.relayReady}
              relayHint={c.relayHint}
              advancedGoal={c.goal}
              onAdvancedGoalChange={c.setGoal}
              onAdvancedCreate={() => void c.create()}
              canAdvancedCreate={Boolean(c.canCreate && !c.busy)}
              onOpenConfig={c.openConfig}
            />
          )}
        </div>

        {inspectorDrawer ? (
          <SessionInspector
            activeSession={c.activeSession}
            approvals={c.approvals}
            selectedProvider={c.selectedProvider}
            relayReady={c.relayReady}
            loading={loading}
            panelId={INSPECTOR_ID}
            drawerOpen
            onClose={closeDrawer}
            onFocusApprovals={focusApprovals}
            onOpenConfig={c.openConfig}
            workspaceFiles={c.workspaceFiles}
            selectedPaths={c.selectedPaths}
            filesError={c.filesError}
            filesLoading={c.filesLoading}
            filePreview={c.filePreview}
            previewError={c.previewError}
            onToggleFile={c.toggleFile}
            onPreviewFile={(path) => void c.previewFile(path)}
            onRefreshFiles={() => void c.refreshFiles()}
          />
        ) : null}
      </div>
    </section>
  );
}
