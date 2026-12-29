// ALLOW: Wave 44–58 功能与测试集中本文件（EmployeeModule@L53 函数体 306 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 数字员工模块（第三模式，ADR-054）一期使用面。
 *
 * 三栏：左栏员工（我的/发现/申请 + 本机节点状态）｜中栏会话对话｜
 * 右栏能力集与任务板。数据全走中台 employee-desk/agent 接口，
 * 复用 acf-console 登录态；未登录引导去 console 登录，不自建登录表单。
 * 面板常驻挂载：非 active 不发任何请求。
 *
 * 信息层级（按主流 agent 对话产品）：左栏姓名为主、岗位为辅、状态克制，
 * 不做徽标墙；对话流是主角（见 SessionPane）；错误就地显示并给下一步，
 * 瞬时成功反馈用轻提示，不堆全局红条。
 *
 * 拆分：状态/数据流在 useEmployeeDesk，左/中/右栏分别在
 * EmployeeList（+DiscoverPanel）/ EmployeeCenter / EmployeeDrawer，
 * 共享小件在 shared；本文件只做组装与登录门禁。
 */
import React, { useEffect, useRef, useState } from 'react';
import { Users } from 'lucide-react';
import { WorkbenchEmptyState } from '@autocodeflow/workbench-ui';
import { getRendererLocale } from '../i18n';
import { requestTabSwitch } from '../tab-switch';
import {
  DESKTOP_EMPLOYEE_PREFILL_EVENT,
  drainPendingEmployeePrefill,
  requestWorkbenchPrefill,
  type PrefillPromptDetail,
} from '../components/shell/desktop-workstation-events';
import { Button, Spinner } from '../ui';
import EmployeeCenter from './EmployeeCenter';
import EmployeeDrawer from './EmployeeDrawer';
import EmployeeList from './EmployeeList';
import EmployeeSearchDrawer from './EmployeeSearchDrawer';
import EmployeeArchiveDrawer from './EmployeeArchiveDrawer';
import { tEmployee } from './texts';
import { resolveEmployeeSessionEmployeeId } from './api';
import { useEmployeeDesk } from './useEmployeeDesk';
import {
  EMPLOYEE_SHORTCUT_EVENT,
  isEmployeeShortcutAction,
  readEmployeeLastTarget,
  rememberEmployeeLastTarget,
  resolveEmployeeShortcutEffect,
} from '../shortcuts/employee-shortcuts';
import {
  EMPLOYEE_POPOUT_OPEN_EVENT,
  normalizeEmployeePopoutTarget,
} from './employee-popout';

export interface EmployeeModuleProps {
  active?: boolean;
}

// 侧栏可以折叠、拖宽；按员工模块实际可用空间判断，而不是按窗口宽度猜测。
function useEmployeeLayout(active: boolean, selected: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [wide, setWide] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!active || !element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      // 列表 260 + 会话至少 520 + 详情 288。
      setWide(entry.contentRect.width >= 1068);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [active]);
  useEffect(() => {
    if (!active || !selected || wide) setDrawerOpen(false);
  }, [active, selected, wide]);
  return { root, trigger, inline: wide && selected, drawerOpen, setDrawerOpen };
}

export default function EmployeeModule({ active = false }: EmployeeModuleProps): React.JSX.Element {
  const desk = useEmployeeDesk(active);
  const [unauthedDiagnosticPrompt, setUnauthedDiagnosticPrompt] = useState<string | null>(null);
  const { root, trigger, inline, drawerOpen, setDrawerOpen } = useEmployeeLayout(active, !!desk.selected);
  // C10：快捷键事件监听只注册一次，读取最新 desk 状态/方法，避免闭包过期。
  const deskRef = useRef(desk);
  deskRef.current = desk;
  // Track explicit session opens (Quick-Ask expand / popout / deep link) so delayed prefill
  // hydration after cold-load auth does not blindly call newSession() and clobber the session.
  const explicitSessionOpenRef = useRef<{ sessionId: string; at: number; pending: boolean } | null>(null);

  useEffect(() => {
    const tracked = explicitSessionOpenRef.current;
    if (!tracked) return;
    if (desk.openSessionId === tracked.sessionId) {
      tracked.pending = false;
      return;
    }
    if (!tracked.pending && desk.openSessionId !== tracked.sessionId) {
      explicitSessionOpenRef.current = null;
    }
  }, [desk.openSessionId]);

  // Wave 50: receive diagnostic / NL-fallback prompt prefills from SmartErrorDetectorBanner & nl-intent-router.
  useEffect(() => {
    const EXPLICIT_OPEN_GUARD_MS = 5_000;
    const applyPrefill = (detail: PrefillPromptDetail | null): void => {
      if (!detail?.prompt) return;
      const current = deskRef.current;
      if (current.auth === 'unauthed') {
        setUnauthedDiagnosticPrompt(detail.prompt);
        return;
      }
      setUnauthedDiagnosticPrompt(null);
      const tracked = explicitSessionOpenRef.current;
      const hasExplicitSessionOpen = Boolean(
        tracked
        && (
          tracked.pending
          || Date.now() - tracked.at < EXPLICIT_OPEN_GUARD_MS
          || (detail.source === 'quick-ask' && current.openSessionId === tracked.sessionId)
        ),
      );
      if (hasExplicitSessionOpen || (detail.source === 'quick-ask' && Boolean(current.openSessionId))) {
        current.setDraft(detail.prompt);
        return;
      }
      if (detail.employeeId && current.selectedId !== detail.employeeId) {
        current.selectEmployee(detail.employeeId);
      } else if (!current.selectedId && current.mine.data && current.mine.data.length > 0) {
        current.selectEmployee(current.mine.data[0].employeeId);
      }
      current.newSession();
      current.setDraft(detail.prompt);
    };

    if (active && desk.auth !== 'unknown') {
      applyPrefill(drainPendingEmployeePrefill());
    }

    const onPrefill = (event: Event): void => {
      const detail = (event as CustomEvent<PrefillPromptDetail | undefined>).detail ?? null;
      if (!detail?.prompt) return;
      if (deskRef.current.auth === 'unknown') return;
      // Consume buffer so we don't apply twice when auth transitions.
      drainPendingEmployeePrefill();
      applyPrefill(detail);
    };
    window.addEventListener(DESKTOP_EMPLOYEE_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(DESKTOP_EMPLOYEE_PREFILL_EVENT, onPrefill);
  }, [active, desk.auth, desk.mine.data]);

  useEffect(() => {
    const onShortcut = (event: Event) => {
      const action = (event as CustomEvent<{ action?: unknown }>).detail?.action;
      if (!isEmployeeShortcutAction(action)) return;
      const current = deskRef.current;
      const effect = resolveEmployeeShortcutEffect(action, {
        selectedEmployeeId: current.selectedId,
        lastTarget: readEmployeeLastTarget(),
      });
      if (!effect) return;
      if (effect.selectEmployeeId) current.selectEmployee(effect.selectEmployeeId);
      if (effect.newSession) current.newSession();
      if (effect.openSessionId) current.openSession(effect.openSessionId);
    };
    window.addEventListener(EMPLOYEE_SHORTCUT_EVENT, onShortcut);
    return () => window.removeEventListener(EMPLOYEE_SHORTCUT_EVENT, onShortcut);
  }, []);

  // C12 & UX-F8：独立窗口（或主窗协议深链 autocodeflow://employee-session/<id>）收到深链后，
  // App 经 acf:employee-popout-open 把「打开哪个会话」送到这里——与 C10 快捷键同一条「事件驱动、
  // 不改 props」的路子。有 employeeId 直接选中该员工并打开会话；仅给 sessionId 时先打开并异步
  // 反查会话所属 employeeId（确保未预选员工时也能直接落到云端员工会话视图）。
  useEffect(() => {
    let resolveSeq = 0;
    let alive = true;
    const onPopoutOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: unknown; employeeId?: unknown }>).detail;
      const target = normalizeEmployeePopoutTarget(detail);
      if (!target) return;
      explicitSessionOpenRef.current = {
        sessionId: target.sessionId,
        at: Date.now(),
        pending: true,
      };
      resolveSeq += 1;
      const seq = resolveSeq;
      const current = deskRef.current;
      if (target.employeeId) {
        current.openSessionAt(target.employeeId, target.sessionId);
        return;
      }
      current.openSession(target.sessionId);
      void resolveEmployeeSessionEmployeeId(target.sessionId)
        .then((employeeId) => {
          if (!alive || seq !== resolveSeq || !employeeId) return;
          deskRef.current.openSessionAt(employeeId, target.sessionId);
        })
        .catch(() => {
          /* 无法反查归属员工时保持 openSession(sessionId) 的既有兜底态 */
        });
    };
    window.addEventListener(EMPLOYEE_POPOUT_OPEN_EVENT, onPopoutOpen);
    return () => {
      alive = false;
      window.removeEventListener(EMPLOYEE_POPOUT_OPEN_EVENT, onPopoutOpen);
    };
  }, []);

  // 记录「上次员工/会话」：employee-last 唯一的数据来源（仅本机 localStorage）。
  useEffect(() => {
    if (!desk.selectedId) return;
    rememberEmployeeLastTarget({
      employeeId: desk.selectedId,
      sessionId: desk.openSessionId,
    });
  }, [desk.selectedId, desk.openSessionId]);

  const { auth, authError, notice, selected } = desk;
  const refreshSelected = () => {
    if (selected) void desk.loadEmployeeSide(selected.employeeId);
  };
  /** 归档行没有 title 字段：用已加载会话的标题补齐展示（缺失时由组件用短 id 兜底）。 */
  const sessionTitles: Record<string, string | null> = Object.fromEntries(
    (desk.sessions.data ?? []).map((session) => [session.sessionId, session.title]),
  );

  return (
    <div
      ref={root}
      data-testid="employee-module"
      data-active={active ? 'true' : 'false'}
      aria-label={tEmployee('employee.colleagues.title')}
      className="relative flex h-full w-full min-h-0 min-w-0 flex-col"
    >
      {notice ? (
        <span
          role="status"
          className="fixed bottom-4 right-4 z-40 rounded-pill border border-success/30 bg-success-soft px-3 py-1 text-ui-xs font-medium text-success shadow-md"
        >
          {notice}
        </span>
      ) : null}

      {auth === 'unknown' ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-ui-sm text-fg-muted">
          <Spinner size="sm" />
          {tEmployee('employee.auth.loading')}
        </div>
      ) : auth === 'unauthed' ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 pb-8">
          <WorkbenchEmptyState
            icon={<Users className="size-6" aria-hidden="true" />}
            title={tEmployee('employee.auth.title')}
            description={tEmployee('employee.auth.description')}
          />
          {authError ? <p className="text-ui-xs text-danger">{authError}</p> : null}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button type="button" variant="primary" size="sm" onClick={() => requestTabSwitch('console')}>
              {tEmployee('employee.auth.goConsole')}
            </Button>
            {unauthedDiagnosticPrompt ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="employee-fallback-workbench-diagnose"
                onClick={() => {
                  const prompt = unauthedDiagnosticPrompt;
                  setUnauthedDiagnosticPrompt(null);
                  requestWorkbenchPrefill({ prompt, source: 'employee-unauthed-fallback' });
                  requestTabSwitch('workbench');
                }}
              >
                {getRendererLocale() === 'en' ? 'Diagnose in Local Workbench' : '改用本地工作台诊断'}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
        <div className={inline
          ? 'grid min-h-0 flex-1 grid-cols-[260px_minmax(0,1fr)_288px]'
          : 'grid min-h-0 flex-1 grid-cols-[clamp(212px,28%,260px)_minmax(0,1fr)]'}>
          <EmployeeList
            active={active}
            leftTab={desk.leftTab}
            onLeftTabChange={desk.setLeftTab}
            search={desk.search}
            onSearchChange={desk.setSearch}
            onSearchSubmit={() => void desk.loadDirectory(desk.search)}
            mine={desk.mine}
            directory={desk.directory}
            requests={desk.requests}
            selectedId={desk.selectedId}
            busy={desk.busy}
            applyFor={desk.applyFor}
            applyReason={desk.applyReason}
            onApplyReasonChange={desk.setApplyReason}
            onSelect={desk.selectEmployee}
            onToggleFavorite={(employee) => void desk.toggleFavorite(employee)}
            onBeginApply={desk.beginApply}
            onCancelApply={() => desk.setApplyFor(null)}
            onSubmitApply={(employeeId) => void desk.submitApply(employeeId)}
            onCancelRequest={(requestId) => void desk.cancelRequest(requestId)}
            onRetryMine={() => void desk.loadMine()}
            onRetryDirectory={() => void desk.loadDirectory(desk.search)}
            onRetryRequests={() => void desk.loadRequests()}
          />
          <EmployeeCenter
            active={active}
            selected={selected}
            sessions={desk.sessions}
            sessionsTotal={desk.sessionsTotal}
            sessionsHasMore={desk.sessionsHasMore}
            sessionsLoadingMore={desk.sessionsLoadingMore}
            sessionsLoadMoreError={desk.sessionsLoadMoreError}
            unreadBySession={desk.unreadBySession}
            onReadCursorAck={(sessionId) => desk.markSessionRead(sessionId)}
            openSessionId={desk.openSessionId}
            draft={desk.draft}
            busy={desk.busy}
            onDraftChange={desk.setDraft}
            onOpenSession={desk.openSession}
            onNewSession={desk.newSession}
            onRefresh={refreshSelected}
            onLoadMoreSessions={() => void desk.loadMoreSessions()}
            onStartDraft={() => void desk.startDraft()}
            onSessionStatus={desk.onSessionStatus}
            onOpenSearch={desk.openSearch}
            onOpenArchives={desk.openArchives}
            onArchiveSession={(session) => desk.archiveSession(session)}
            archivingThreadId={desk.archivingThreadId}
            archivedThreadIds={desk.archivedThreadIds}
            archivedSessionIds={desk.archivedSessionIds}
            onRenameSession={desk.renameSession}
            onRegenerateSessionTitle={desk.regenerateSessionTitle}
            renamingSessionId={desk.renamingSessionId}
            regeneratingSessionId={desk.regeneratingSessionId}
            focusSeq={desk.focusSeq}
            drawerOpen={drawerOpen}
            onToggleDrawer={inline ? undefined : (button) => {
              trigger.current = button;
              setDrawerOpen(true);
            }}
          />
          {inline || (drawerOpen && active && selected) ? (
            <EmployeeDrawer
              active={active}
              selected={selected}
              taskBoard={desk.taskBoard}
              onRetry={refreshSelected}
              onOpenSession={(id) => {
                setDrawerOpen(false);
                desk.openSession(id);
              }}
              mobileOpen={!inline}
              onClose={() => setDrawerOpen(false)}
              onRestoreFocus={() => trigger.current?.focus()}
            />
          ) : null}
        </div>
        <EmployeeSearchDrawer
          open={desk.searchOpen}
          onOpenChange={(open) => (open ? desk.openSearch() : desk.closeSearch())}
          query={desk.searchQuery}
          onQueryChange={desk.setSearchQuery}
          role={desk.searchRole}
          onRoleChange={desk.setSearchRole}
          items={desk.searchItems}
          total={desk.searchTotal}
          nextCursor={desk.searchNextCursor}
          loading={desk.searchLoading}
          loadingMore={desk.searchLoadingMore}
          error={desk.searchError}
          searched={desk.searchSearched}
          resolving={desk.searchResolving}
          resolveError={desk.searchResolveError}
          onSubmit={() => void desk.runSearch()}
          onLoadMore={() => void desk.loadMoreSearch()}
          onOpenHit={(hit) => void desk.openSearchHit(hit)}
        />
        <EmployeeArchiveDrawer
          open={desk.archivesOpen}
          onOpenChange={(open) => (open ? desk.openArchives() : desk.closeArchives())}
          employeeId={desk.selectedId}
          employeeName={selected?.name ?? null}
          archives={desk.archives}
          total={desk.archivesTotal}
          hasMore={desk.archivesHasMore}
          loadingMore={desk.archivesLoadingMore}
          loadMoreError={desk.archivesLoadMoreError}
          sessionTitles={sessionTitles}
          onRefresh={() => void desk.loadArchives(desk.selectedId)}
          onLoadMore={() => void desk.loadMoreArchives()}
          onUnarchive={(archive) => desk.unarchiveSession(archive.id)}
          unarchivingArchiveId={desk.unarchivingArchiveId}
          onOpenSession={(archive) => {
            desk.closeArchives();
            desk.openSessionAt(archive.employeeId, archive.sessionId);
          }}
        />
        </>
      )}
    </div>
  );
}
