/**
 * 本地 Agent 工作台（离线可用 / 连接中台即解锁高级能力）。
 *
 * Round2 C-UI：状态与动作全部抽到 `components/useLocalWorkbenchController.ts`，
 * 本文件只做三栏 JSX 接线（size-caps：主函数 ≤300 行）。
 * 所有 IPC 仍走 local-agent/api.ts：桥缺失先 typeof 守卫、错误归一后落到页内错误条，
 * 绝不因方法缺失把 React 整棵树带崩（StatusWindow.tsx:261 事故教训）。
 */
import React from 'react';
import * as api from '../local-agent/api';
import { ipcErrorMessage } from '../ipc-error';
import { relaunchRequest } from '../local-agent/view-model';
import type { Decision, DecisionExtras, Drawer } from '../local-agent/components/shared';
import SessionRail from '../local-agent/components/SessionRail';
import SessionTimeline from '../local-agent/components/SessionTimeline';
import SessionInspector from '../local-agent/components/SessionInspector';
import WorkbenchHeader from '../local-agent/components/WorkbenchHeader';
import { useLocalWorkbenchController } from '../local-agent/components/useLocalWorkbenchController';
import ConnectionPanel from '../local-agent/components/ConnectionPanel';
import { t } from '../local-agent/components/shared';
import { tSession } from '../local-agent/texts-session';
import Icon from '../components/Icon';

export default function LocalWorkbench({ active }: { active: boolean }): React.JSX.Element {
  const c = useLocalWorkbenchController(active);
  const onDecide = (key: string, decision: Decision, extras?: DecisionExtras): void => {
    void c.decide(key, decision, extras);
  };
  // 终态「重新发起」：复用 sendMessage 开新轮语义，成功后整页刷新（列表 + 详情）。
  const onRelaunch = (): void => {
    const request = relaunchRequest(c.activeSession, c.bridgeOk);
    if (!request || c.busy) return;
    void (async () => {
      await api.sendMessage(request);
      await c.bootstrap();
    })().catch((err: unknown) => {
      c.setActionError(ipcErrorMessage(err) || t('localWb.error.sendFailed'));
    });
  };

  return (
    <section className="localwb" aria-label={t('localWb.title')}>
      <WorkbenchHeader
        bridgeOk={c.bridgeOk}
        actionError={c.actionError}
        busy={c.busy}
        drawer={c.drawer as Drawer}
        onRefresh={() => void c.bootstrap()}
        onToggleRail={() => c.setDrawer(c.drawer === 'rail' ? 'none' : 'rail')}
        onToggleInspector={() => c.setDrawer(c.drawer === 'inspector' ? 'none' : 'inspector')}
        onDismissError={() => c.setActionError(null)}
      />

      <ConnectionPanel compact />

      {/* ONE-LINE-START：平台连接降级为可选高级入口——显眼但不占主视觉。 */}
      <div
        className="localwb-connect-entry"
        data-testid="open-platform-wizard"
        style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 12px' }}
      >
        <button
          type="button"
          className="btn btn-sm btn-outline"
          onClick={() => {
            if (typeof window.electronAPI?.openWizard === 'function') void window.electronAPI.openWizard();
            else window.location.hash = 'wizard';
          }}
        >
          <Icon name="link" className="icon-xs" /> {tSession('localWb3.connect.advanced')}
        </button>
      </div>

      <div className={`localwb-grid is-drawer-${c.drawer}`} data-testid="wb-grid">
        {c.drawer !== 'none' ? (
          <button
            type="button"
            className="localwb-backdrop"
            aria-label={t('localWb.action.closeDrawer')}
            onClick={() => c.setDrawer('none')}
          />
        ) : null}

        <SessionRail
          bridgeOk={c.bridgeOk}
          sessions={c.visibleSessions}
          firstRun={c.firstRun}
          recentWorkspaces={c.recentWorkspaces}
          onUseRecent={c.useRecentWorkspace}
          query={c.query}
          showDeleted={c.showDeleted}
          onQueryChange={c.setQuery}
          onToggleShowDeleted={() => void c.toggleShowDeleted()}
          onRename={(id, title) => void c.rename(id, title)}
          onRestore={(id) => void c.restore(id)}
          onExport={(id) => void c.exportOne(id)}
          onExportAll={() => void c.exportAll()}
          selectedId={c.selectedId}
          models={c.models}
          goal={c.goal}
          workspace={c.workspace}
          model={c.model}
          busy={c.busy}
          listError={c.listError}
          providerError={c.providerError}
          confirmDeleteId={c.confirmDeleteId}
          relayReady={c.relayReady}
          relayHint={c.relayHint}
          execOff={c.execOff}
          onEnableExec={() => void c.enableStandardExecution()}
          guide={c.guide}
          createHint={c.createHint}
          onGuideAction={c.guideAction}
          onGoalChange={c.setGoal}
          onModelChange={c.setModel}
          onCreate={() => void c.create()}
          onPick={() => void c.pick()}
          onOpenConfig={c.openConfig}
          onBootstrap={() => void c.bootstrap()}
          onSelect={c.selectSession}
          onAskDelete={c.setConfirmDeleteId}
          onCancelDelete={() => c.setConfirmDeleteId(null)}
          onRemove={(id) => void c.remove(id)}
        />

        <SessionTimeline
          activeSession={c.activeSession}
          sessionsCount={c.sessions.length}
          modelsCount={c.models.length}
          guide={c.guide}
          guideGoal={c.goal}
          onGuideGoalChange={c.setGoal}
          onGuideAction={c.guideAction}
          onGuideCreate={() => void c.create()}
          steps={c.steps}
          approvals={c.approvals}
          detailError={c.detailError}
          message={c.message}
          busy={c.busy}
          actingKey={c.actingKey}
          expanded={c.expanded}
          canSend={c.canSend}
          canCancel={c.canCancel}
          selectedPaths={c.selectedPaths}
          onToggleExpanded={() => c.setExpanded((v) => !v)}
          onRetryDetail={() => { if (c.selectedId) void c.loadDetail(c.selectedId); }}
          onDecide={onDecide}
          onMessageChange={c.setMessage}
          onRemoveFile={c.removeFile}
          onSend={() => void c.send()}
          onCancel={() => void c.cancel()}
          onOpenConfig={c.openConfig}
          onRelaunch={onRelaunch}
          onRewindComplete={(result) => {
            void (async () => {
              await c.bootstrap();
              if (result.sessionId) c.selectSession(result.sessionId);
            })();
          }}
        />

        <SessionInspector
          activeSession={c.activeSession}
          approvals={c.approvals}
          selectedProvider={c.selectedProvider}
          relayReady={c.relayReady}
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
      </div>
    </section>
  );
}
