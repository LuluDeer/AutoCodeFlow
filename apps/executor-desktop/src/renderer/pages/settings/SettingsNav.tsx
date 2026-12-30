import { useRef, type CSSProperties, type KeyboardEvent } from 'react';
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
          'shrink-0 rounded px-1.5 py-0.25 font-mono text-ui-xs tabular-nums max-[820px]:hidden',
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
  const settingsReturn = chrome?.settingsReturn;
  const backLabel = t(settingsReturn && settingsReturn.tab !== 'workbench'
    ? 'settings.nav.backToPreviousPage'
    : 'settings.nav.backToWorkbench');
  const navItems = useRef<HTMLDivElement>(null);
  const activeExists = VIEWS.some((view) => view.id === active);
  const fallbackViewId = VIEWS[0]?.id;

  function handleNavKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (
      event.key !== 'ArrowUp' &&
      event.key !== 'ArrowDown' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    const target = event.target instanceof HTMLElement
      ? event.target.closest<HTMLButtonElement>('button[data-view]')
      : null;
    if (!target) return;
    const buttons = Array.from(
      navItems.current?.querySelectorAll<HTMLButtonElement>('button[data-view]') ?? [],
    );
    if (buttons.length === 0) return;
    const currentIndex = buttons.indexOf(target);
    if (currentIndex < 0) return;
    let nextIndex = currentIndex;
    if (event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % buttons.length;
    } else if (event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = buttons.length - 1;
    }
    const nextButton = buttons[nextIndex];
    const nextView = nextButton?.dataset.view as ViewId | undefined;
    if (!nextButton || !nextView) return;
    event.preventDefault();
    setActive(nextView);
    nextButton.focus();
  }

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

      <div className="flex shrink-0 items-center gap-1.5 px-2 pb-3 pt-1 max-[820px]:flex-col">
        <button
          type="button"
          data-testid="settings-back-to-workbench"
          onClick={settingsReturn?.onReturn ?? (() => requestTabSwitch('workbench'))}
          aria-label={backLabel}
          title={backLabel}
          className="app-no-drag flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
        </button>

        {/* 窄栏仍保留同一个输入框：聚焦时向内容区展开，不挤动分区或重置输入法。 */}
        <div
          className="relative z-20 min-w-0 flex-1 max-[820px]:size-8 max-[820px]:flex-none [&_input::-webkit-search-cancel-button]:hidden"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setSearchQuery('');
          }}
          onKeyDownCapture={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
          }}
        >
          <div className="max-[820px]:absolute max-[820px]:left-0 max-[820px]:w-full max-[820px]:focus-within:w-[min(20rem,90vw)] max-[820px]:not-focus-within:[&_input]:px-0 max-[820px]:not-focus-within:[&_input]:placeholder:text-transparent">
            <ConfigSearchBox
              query={searchQuery}
              term={state.searchTerm}
              results={searchResults}
              sectionLabelOf={(id) => t(VIEWS.find((view) => view.id === id)?.labelKey ?? '')}
              onQueryChange={setSearchQuery}
              onPick={(result) => {
                pickSearchResult(result);
                // 字段交给原有定位逻辑聚焦；分区命中则移出搜索框并露出当前项。
                if (result.kind === 'section') {
                  navItems.current?.querySelector<HTMLButtonElement>(`[data-view="${result.section}"]`)?.focus();
                }
              }}
              t={t}
            />
          </div>
        </div>
      </div>

      <div
        ref={navItems}
        onKeyDown={handleNavKeyDown}
        className="flex-1 overflow-y-auto px-2 pb-4 pt-1 max-[820px]:px-1.5"
      >
        {NAV_GROUPS.map((group, groupIndex) => (
          <div
            key={group.id}
            role="group"
            aria-label={t(group.labelKey)}
            className={cn(groupIndex > 0 && 'mt-4 max-[820px]:mt-2 max-[820px]:border-t max-[820px]:border-border-subtle max-[820px]:pt-2')}
          >
            <div className="px-2.5 pb-1 text-ui-xs font-medium text-fg-muted max-[820px]:sr-only">
              {t(group.labelKey)}
            </div>
            <div className="flex flex-col gap-1">
              {VIEWS.filter((view) => group.viewIds.includes(view.id)).map((view) => {
                const Icon = view.icon;
                const isActive = active === view.id;
                const hasDirty = dirtySections.has(view.id);
                const isTabStop = isActive || (!activeExists && view.id === fallbackViewId);
                return (
                  <button
                    key={view.id}
                    type="button"
                    data-view={view.id}
                    tabIndex={isTabStop ? 0 : -1}
                    onClick={() => setActive(view.id)}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={t(view.labelKey)}
                    aria-describedby={hasDirty ? `settings-dirty-${view.id}` : undefined}
                    title={t(view.labelKey)}
                    className={cn(
                      'cfg-nav-item relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm leading-snug transition-colors cursor-pointer select-none',
                      'max-[820px]:mx-auto max-[820px]:size-9 max-[820px]:justify-center max-[820px]:px-0',
                      isActive
                        ? 'active bg-card-selected font-semibold text-fg-primary before:absolute before:left-0 before:h-4 before:w-0.5 before:rounded-full before:bg-accent'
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
                        id={`settings-dirty-${view.id}`}
                        className="size-1.5 shrink-0 rounded-full bg-warning max-[820px]:absolute max-[820px]:right-1.5 max-[820px]:top-1.5"
                        title={t('cfg.common.unsavedDotTitle')}
                      >
                        <span className="sr-only">{t('cfg.common.unsavedDotAria')}</span>
                      </span>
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
