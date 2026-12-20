import type { CSSProperties } from 'react';
import { ArrowLeft } from 'lucide-react';
import foxImg from '../../assets/acf-fox.png';
import { useShellChrome } from '../../components/shell/ShellChromeContext';
import { SIDEBAR_WIDTH } from '../../components/shell/nav';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { StatusDot, cn } from '../../ui';
import ConfigSearchBox from '../config/ConfigSearchBox';
import { requestTabSwitch } from '../../tab-switch';
import { NAV_GROUPS, VIEWS } from './model';
import type { ConfigState } from './use-config-state';
import type { ViewId } from './types';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

/** 为关键状态型导航项渲染精微的实时状态指示（数量或状态点），零噪声一眼掌握全局。 */
function NavMeta({ viewId, state }: { viewId: ViewId; state: ConfigState }) {
  if (viewId === 'models' && state.enabledProviderCount !== null) {
    return (
      <span
        className={cn(
          'shrink-0 rounded px-1.5 py-0.25 font-mono text-[11px] tabular-nums max-[820px]:hidden',
          state.enabledProviderCount > 0
            ? 'bg-subtle text-fg-muted'
            : 'bg-warning-soft text-warning',
        )}
      >
        {state.enabledProviderCount}
      </span>
    );
  }
  if (viewId === 'agent') {
    const enabled = state.form.agentEnabled === true;
    return (
      <StatusDot
        tone={enabled ? 'success' : 'neutral'}
        className="size-1.5 shrink-0 max-[820px]:hidden"
      />
    );
  }
  if (viewId === 'connection') {
    const hasUrl = Boolean(String(state.savedForm.adminApiUrl ?? '').trim());
    const tone = state.effectiveResult
      ? state.effectiveResult.ok
        ? 'success'
        : 'danger'
      : hasUrl
        ? 'info'
        : 'neutral';
    return <StatusDot tone={tone} className="size-1.5 shrink-0 max-[820px]:hidden" />;
  }
  return null;
}

/**
 * 设置页左侧导航栏：
 * - 展开态宽度跟随工作台/执行器侧栏的持久化宽度（acf-wb-rail-width），切换零横向跳动
 * - 窄窗（≤820px）收敛为 56px 图标轨；与外壳 1100px 断点各自独立
 */
export default function SettingsNav({
  state,
  sidebarWidth = SIDEBAR_WIDTH,
}: {
  state: ConfigState;
  sidebarWidth?: number;
}) {
  const { active, setActive, searchQuery, setSearchQuery, searchResults, pickSearchResult, dirtySections, t } = state;
  const chrome = useShellChrome();

  return (
    <nav
      id="settings-nav"
      aria-label={t('settings.nav.label')}
      className="cfg-nav flex w-[var(--cfg-nav-width,256px)] shrink-0 flex-col bg-transparent transition-[width] duration-200 ease-out max-[820px]:w-14"
      style={{ '--cfg-nav-width': `${sidebarWidth}px` } as CSSProperties}
    >
      {/* Brand Header（可拖拽 / 双击最大化），与 ShellSidebar 顶部品牌行同款 */}
      <div
        className="app-drag flex h-11 shrink-0 items-center justify-between gap-2 px-2.5 max-[820px]:justify-center max-[820px]:px-1.5"
        onDoubleClick={chrome?.onTitlebarDoubleClick}
      >
        <div className="flex min-w-0 items-center gap-2">
          <img
            src={foxImg}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="size-5 shrink-0 rounded-md object-contain"
          />
          <div className="flex min-w-0 items-baseline gap-1.5 max-[820px]:hidden">
            <span className="shrink-0 text-ui-sm font-semibold tracking-tight text-fg-primary">
              AutoCodeFlow
            </span>
            <span className="truncate text-ui-xs font-medium text-fg-subtle">
              {shellT('cfg.page.title')}
            </span>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-2 px-3 pb-2 pt-1 max-[820px]:items-center max-[820px]:px-1.5">
        <button
          type="button"
          data-testid="settings-back-to-workbench"
          onClick={() => requestTabSwitch('workbench')}
          aria-label={t('settings.nav.backToWorkbench')}
          title={t('settings.nav.backToWorkbench')}
          className="app-no-drag flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-ui-xs font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer max-[820px]:size-8 max-[820px]:justify-center max-[820px]:px-0"
        >
          <ArrowLeft className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          <span className="truncate max-[820px]:sr-only">{t('settings.nav.backToWorkbench')}</span>
        </button>

        <div className="w-full max-[820px]:hidden">
          <ConfigSearchBox
            query={searchQuery}
            term={state.searchTerm}
            results={searchResults}
            sectionLabelOf={(id) => t(VIEWS.find((view) => view.id === id)?.labelKey ?? '')}
            onQueryChange={setSearchQuery}
            onPick={pickSearchResult}
            t={t}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-4 pt-1 max-[820px]:px-1.5">
        {NAV_GROUPS.map((group, groupIndex) => (
          <div
            key={group.id}
            role="group"
            aria-label={t(group.labelKey)}
            className={cn(groupIndex > 0 && 'mt-4 border-t border-border-subtle pt-3')}
          >
            <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle max-[820px]:sr-only">
              {t(group.labelKey)}
            </div>
            <div className="flex flex-col gap-0.5">
              {VIEWS.filter((view) => group.viewIds.includes(view.id)).map((view) => {
                const Icon = view.icon;
                const isActive = active === view.id;
                const hasDirty = dirtySections.has(view.id);
                return (
                  <button
                    key={view.id}
                    type="button"
                    onClick={() => setActive(view.id)}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={t(view.labelKey)}
                    title={t(view.labelKey)}
                    className={cn(
                      'cfg-nav-item relative flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm leading-snug transition-all cursor-pointer select-none',
                      'max-[820px]:mx-auto max-[820px]:size-9 max-[820px]:justify-center max-[820px]:px-0',
                      isActive
                        ? 'active bg-surface font-medium text-fg-primary shadow-2xs ring-1 ring-border-subtle'
                        : 'text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
                    )}
                  >
                    <Icon
                      className={cn('size-4 shrink-0', isActive ? 'text-fg-primary' : 'text-fg-muted')}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate max-[820px]:sr-only">{t(view.labelKey)}</span>
                    {hasDirty ? (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-warning max-[820px]:absolute max-[820px]:right-1.5 max-[820px]:top-1.5"
                        title={t('cfg.common.unsavedDotTitle')}
                        aria-label={t('cfg.common.unsavedDotAria')}
                      />
                    ) : (
                      <NavMeta viewId={view.id} state={state} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </nav>
  );
}
