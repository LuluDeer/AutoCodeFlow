import { ResizableHandle } from '@autocodeflow/workbench-ui';
import { AlertCircle, AlertTriangle, Check, Clock, X } from 'lucide-react';
import { ShellTitleBar } from '../../components/shell/TitleBar';
import { useShellChrome } from '../../components/shell/ShellChromeContext';
import { SIDEBAR_WIDTH, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN } from '../../components/shell/nav';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { Badge, Button, Spinner, StatusDot, cn } from '../../ui';
import { useConfigState } from './use-config-state';
import { useSettingsScope } from './use-settings-scope';
import ScopeBar from './ScopeBar';
import SettingsNav from './SettingsNav';
import SettingsFooter from './SettingsFooter';
import GeneralSection from './GeneralSection';
import KbSyncSection from './KbSyncSection';
import AppearanceSection from './AppearanceSection';
import ShortcutSettingsSection from './ShortcutSettingsSection';
import ConnectionSection from './ConnectionSection';
import ModelsSection from './ModelsSection';
import AgentSettingsSection from './AgentSettingsSection';
import ResourceSection from './ResourceSection';
import SystemSection from './SystemSection';
import { VIEWS } from './model';
import type { ResourceKind } from './extension-model';
import type { ViewId } from './types';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

/** 与外壳执行器侧栏同款拖动轨：设置页左栏共用同一条持久化宽度。 */
const SETTINGS_SIDEBAR_RESIZE_HANDLE_CLASS =
  'relative z-10 flex w-2 -mx-0.5 shrink-0 cursor-col-resize items-center justify-center self-stretch justify-self-center select-none touch-none focus-visible:outline-none [&>.wb-resize-handle-track]:block [&>.wb-resize-handle-track]:h-full [&>.wb-resize-handle-track]:w-px [&>.wb-resize-handle-track]:bg-transparent hover:[&>.wb-resize-handle-track]:w-0.5 hover:[&>.wb-resize-handle-track]:bg-border-strong focus-visible:[&>.wb-resize-handle-track]:w-0.5 focus-visible:[&>.wb-resize-handle-track]:bg-focus-ring data-[dragging=true]:[&>.wb-resize-handle-track]:w-0.5 data-[dragging=true]:[&>.wb-resize-handle-track]:bg-focus-ring';

const RESOURCE_VIEW_SET: ReadonlySet<ViewId> = new Set<ViewId>([
  'mcp',
  'plugins',
  'skills',
  'commands',
  'hooks',
]);

/** 连接页头右侧实时状态胶囊。 */
function ConnectionStatusPill({ state }: { state: ReturnType<typeof useConfigState> }) {
  const { t, effectiveResult, testLatency, isDirty, effectiveRestartDirty } = state;
  const statusTone = effectiveResult ? (effectiveResult.ok ? 'success' : 'danger') : 'neutral';
  return (
    <div className="flex flex-wrap items-center gap-2">
      {isDirty && effectiveRestartDirty && (
        <Badge tone="warning" size="sm">
          <AlertTriangle className="size-3" aria-hidden="true" />
          <span>{t('cfgx.effective.restart')}</span>
        </Badge>
      )}
      <Badge tone={statusTone} size="sm" role="status">
        {effectiveResult ? (
          effectiveResult.ok ? (
            <Check className="size-3" aria-hidden="true" />
          ) : (
            <X className="size-3" aria-hidden="true" />
          )
        ) : (
          <Clock className="size-3" aria-hidden="true" />
        )}
        <span>
          {effectiveResult
            ? effectiveResult.ok
              ? t('cfgx.status.connected')
              : t('cfgx.status.failed')
            : t('cfgx.status.untested')}
        </span>
        {effectiveResult?.ok && testLatency !== null && (
          <span className="tabular-nums opacity-80">· {t('cfgx.status.latency', testLatency)}</span>
        )}
      </Badge>
    </div>
  );
}

/**
 * AutoCodeFlow 桌面端设置工作区：
 * - 左列与外壳侧栏同构：贴窗口最左、共享持久化宽度、顶部品牌头与标题栏齐平
 * - 普通表单限制阅读宽度；模型供应商和资源管理沿用可用空间
 * - 偏好开关即时保存；运维/网络/校验项通过底部悬浮保存岛显式确认
 */
export default function SettingsPage({
  active: pageActive = true,
  sidebarWidth,
  onSidebarWidthResize,
  onSidebarWidthReset,
}: {
  active?: boolean;
  sidebarWidth?: number;
  onSidebarWidthResize?: (delta: number) => void;
  onSidebarWidthReset?: () => void;
}) {
  const state = useConfigState(pageActive);
  const chrome = useShellChrome();
  const scope = useSettingsScope(state.t);
  const { t, active } = state;
  const activeView = VIEWS.find((view) => view.id === active) ?? VIEWS[0];
  const isResourceView = RESOURCE_VIEW_SET.has(active);

  if (!state.loaded) {
    return (
      <div className="flex h-full items-center justify-center bg-panel p-8" role="status" aria-busy="true">
        <Spinner size="md" label={t('cfg.common.loading')} />
      </div>
    );
  }

  const headerActions = isResourceView ? (
    <ScopeBar t={t} state={scope} />
  ) : active === 'connection' ? (
    <ConnectionStatusPill state={state} />
  ) : state.autoSaveToast ? (
    <Badge tone="success" size="sm" role="status">
      <Check className="size-3" aria-hidden="true" />
      <span>{t('settings.general.autoSaved')}</span>
    </Badge>
  ) : null;

  const isFullHeightPane = active === 'models' || isResourceView;
  const resolvedSidebarWidth = sidebarWidth ?? SIDEBAR_WIDTH;

  return (
    <div className="cfg-layout flex h-full min-h-0 bg-app text-fg-primary">
      <SettingsNav state={state} sidebarWidth={resolvedSidebarWidth} />

      {onSidebarWidthResize && onSidebarWidthReset && (
        <ResizableHandle
          orientation="vertical"
          onResize={onSidebarWidthResize}
          onReset={onSidebarWidthReset}
          ariaLabel={shellT('shell.resizeSidebar')}
          ariaControls="settings-nav"
          ariaValueNow={resolvedSidebarWidth}
          ariaValueMin={SIDEBAR_WIDTH_MIN}
          ariaValueMax={SIDEBAR_WIDTH_MAX}
          testId="settings-sidebar-resize-handle"
          className={`${SETTINGS_SIDEBAR_RESIZE_HANDLE_CLASS} max-[820px]:hidden`}
        />
      )}

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-subtle bg-panel">
        <ShellTitleBar
          activeLabel={shellT('shell.tab.config')}
          onOpenPalette={() => chrome?.onOpenPalette?.()}
          onDoubleClick={(e) => chrome?.onTitlebarDoubleClick?.(e)}
        />
      <div className="cfg-body relative flex min-h-0 min-w-0 flex-1 flex-col bg-subtle/35">
        <div
          key={active}
          role="region"
          aria-labelledby="settings-section-title"
          className={cn(
            'cfg-scroll acf-fade-up flex min-h-0 flex-1 flex-col',
            isFullHeightPane ? 'overflow-hidden' : 'overflow-y-auto',
          )}
          ref={(node) => {
            if (!node || state.scrollRestoredRef.current) return;
            state.scrollRestoredRef.current = true;
            if (state.languageReloadScrollTop > 0) {
              requestAnimationFrame(() => { node.scrollTop = state.languageReloadScrollTop; });
            }
          }}
        >
          <div
            className={cn(
              'cfg-scroll-inner mx-auto flex w-full flex-col gap-5 px-6 pt-6 lg:px-10',
              isFullHeightPane ? 'min-h-0 flex-1 pb-6' : 'min-h-full max-w-[920px] pb-24',
            )}
          >
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h1 id="settings-section-title" className="text-ui-xl font-semibold tracking-tight text-fg-primary">
                  {t(activeView.labelKey)}
                </h1>
                <p className="mt-1 text-ui-sm text-fg-muted">
                  {t(activeView.descKey)}
                </p>
              </div>
              {headerActions && <div className="flex shrink-0 items-center gap-2">{headerActions}</div>}
            </header>

            {state.loadError && (
              <div
                role="alert"
                data-testid="cfg-load-error"
                className="cfg-save-error flex items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft/70 px-4 py-3 text-ui-sm text-danger"
              >
                <span className="flex items-center gap-2">
                  <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                  {state.loadError}
                </span>
                <Button type="button" variant="secondary" size="xs" onClick={() => state.loadConfig()}>
                  {t('ui.retry')}
                </Button>
              </div>
            )}

            {state.externalSyncMsg && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl border border-info/25 bg-info-soft/60 px-4 py-2.5 text-ui-sm text-fg-primary"
              >
                <StatusDot tone="info" />
                <span>{state.externalSyncMsg}</span>
              </div>
            )}

            {active === 'general' && (
              <>
                <GeneralSection state={state} />
                {/* W42 DESK-3：本机文件夹 → 知识库同步（自带标题/说明分组）。 */}
                <KbSyncSection locale={state.locale} />
              </>
            )}
            {active === 'appearance' && <AppearanceSection state={state} />}
            {active === 'shortcuts' && <ShortcutSettingsSection state={state} />}
            {active === 'models' && <ModelsSection state={state} />}
            {active === 'agent' && <AgentSettingsSection state={state} />}
            {isResourceView && (
              <ResourceSection
                key={active}
                kind={active as ResourceKind}
                scope={scope.scope}
                t={t}
                locale={state.locale}
              />
            )}
            {active === 'connection' && <ConnectionSection state={state} />}
            {active === 'system' && <SystemSection state={state} />}
          </div>
        </div>

        <SettingsFooter state={state} />
      </div>
      </div>
    </div>
  );
}
