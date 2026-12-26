/**
 * 工作台多会话标签栏 UI（Ant Design 6 + --acf-* 设计令牌，亮/暗主题自适应）。
 *
 * 功能覆盖：
 *   - 最多 8 个活跃会话标签横向排列、溢出边缘渐变遮罩与新标签滑入动效；
 *   - 状态指示点：running 蓝点 / waiting_input 令牌驱动橙色脉冲点 / succeeded 绿点 / failed 红点；
 *   - 按住 Alt 超过 180ms 在各标签上浮出 1..8 紧凑数字键帽，支持 Alt+1..8 / Alt+9 跳末标签 / Alt+W 安全关闭；
 *   - 点击切换、中键 / 点叉关闭、右键菜单（关闭 / 关闭其他 / 关闭右侧 / 可选分屏对比）；
 *   - 末尾提供「新建标签」按钮（+），并在宿主显式开启 `allowSplitCompare` 时于宽屏（≥1200px）显示「分屏对比」切换开关。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { Button, Dropdown, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { CloseOutlined, PlusOutlined, RobotOutlined, SplitCellsOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import '../../styles/ux-workbench-tabs.css';
import {
  MAX_WORKBENCH_TABS,
  type UseWorkbenchTabsResult,
  type WorkbenchSplitCompareState,
  type WorkbenchTab,
  type WorkbenchTabStatus,
} from './useWorkbenchTabs';

const WIDE_SPLIT_QUERY = '(min-width: 1200px)';
const OVERFLOW_EPSILON_PX = 2;

export interface WorkbenchTabStripProps {
  /** 便捷接入：直接传入 useWorkbenchTabs() 返回对象即可一步接线。 */
  controller?: UseWorkbenchTabsResult;
  tabs?: readonly WorkbenchTab[];
  activeTabId?: string | null;
  splitCompare?: WorkbenchSplitCompareState;
  /** 是否处于按住 Alt 键帽提示态（默认从 controller.altHeld 读取）。 */
  altHeld?: boolean;
  maxTabs?: number;
  /** 无任何打开标签时默认隐藏，避免与工作台空态单入口冲突。 */
  hideWhenEmpty?: boolean;
  /**
   * 是否允许「分屏对比」入口（顶栏按钮与右键菜单）。
   * 默认 `false`，仅当宿主真正接线了双栏分屏视图时显式传 `true`，避免假激活死按钮。
   */
  allowSplitCompare?: boolean;
  onSelect?: (tabId: string) => void;
  onClose?: (tabId: string) => void;
  onCloseOthers?: (tabId: string) => void;
  onCloseRight?: (tabId: string) => void;
  onNewTab?: () => void;
  onToggleSplitCompare?: () => void;
  onSelectSecondaryTab?: (tabId: string) => void;
}

function useWideScreen(query: string): boolean {
  const read = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(query).matches;
  const [matches, setMatches] = useState<boolean>(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    setMatches(mq.matches);
    const handler = (ev: MediaQueryListEvent) => setMatches(ev.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [query]);
  return matches;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

interface WorkbenchTabItemProps {
  tab: WorkbenchTab;
  index: number;
  total: number;
  isActive: boolean;
  isSecondary: boolean;
  altHeld: boolean;
  canSplitInMenu: boolean;
  statusText: string;
  onSelect?: (tabId: string) => void;
  onClose?: (tabId: string) => void;
  onCloseOthers?: (tabId: string) => void;
  onCloseRight?: (tabId: string) => void;
  onSelectSecondaryTab?: (tabId: string) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
}

function WorkbenchTabItem({
  tab,
  index,
  total,
  isActive,
  isSecondary,
  altHeld,
  canSplitInMenu,
  statusText,
  onSelect,
  onClose,
  onCloseOthers,
  onCloseRight,
  onSelectSecondaryTab,
  onKeyDown,
}: WorkbenchTabItemProps) {
  const { t } = useTranslation();
  const displayTitle = tab.title.trim() || t('workbench.tabs.untitled');
  const isWaiting = tab.status === 'waiting_input';
  const hasKeycap = index < MAX_WORKBENCH_TABS;
  const shortcut = hasKeycap ? `Alt+${index + 1}` : null;
  const isLastOfMultiple = total > 1 && index === total - 1;
  const tooltipParts = [
    displayTitle,
    tab.employeeName ? `@${tab.employeeName}` : null,
    statusText,
    shortcut,
    isLastOfMultiple ? t('workbench.tabs.altLastHint') : null,
    isActive ? t('workbench.tabs.altCloseHint') : null,
  ].filter(Boolean);

  const menuItems: MenuProps['items'] = [
    { key: 'close', label: t('workbench.tabs.closeTab'), onClick: () => onClose?.(tab.id) },
    {
      key: 'close-others',
      label: t('workbench.tabs.closeOthers'),
      disabled: total <= 1,
      onClick: () => onCloseOthers?.(tab.id),
    },
    {
      key: 'close-right',
      label: t('workbench.tabs.closeRight'),
      disabled: index >= total - 1,
      onClick: () => onCloseRight?.(tab.id),
    },
    ...(canSplitInMenu && onSelectSecondaryTab
      ? [
          { type: 'divider' as const },
          {
            key: 'compare-split',
            icon: <SplitCellsOutlined />,
            label: t('workbench.tabs.compareInSplit'),
            onClick: () => onSelectSecondaryTab(tab.id),
          },
        ]
      : []),
  ];

  const tabClassName = [
    'acf-wb-tab-item',
    isActive ? 'acf-wb-tab-item--active' : '',
    isSecondary ? 'acf-wb-tab-item--secondary' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const dotClassName = [
    'acf-wb-tab-dot',
    `acf-wb-tab-dot--${tab.status}`,
    isWaiting ? 'acf-wb-tab-dot--pulse' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const keycapClassName = isActive
    ? 'acf-wb-tab-keycap acf-wb-tab-keycap--active'
    : 'acf-wb-tab-keycap';

  const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button === 1) e.preventDefault();
  };

  const handleAuxClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      onClose?.(tab.id);
    }
  };

  return (
    <Dropdown trigger={['contextMenu']} menu={{ items: menuItems }}>
      <Tooltip title={tooltipParts.join(' · ')} mouseEnterDelay={0.45}>
        <div
          role="tab"
          tabIndex={isActive ? 0 : -1}
          aria-selected={isActive}
          aria-keyshortcuts={shortcut ?? undefined}
          className={tabClassName}
          data-testid={`workbench-tab-${tab.id}`}
          data-status={tab.status}
          data-secondary={isSecondary ? 'true' : undefined}
          onClick={() => onSelect?.(tab.id)}
          onMouseDown={handleMouseDown}
          onAuxClick={handleAuxClick}
          onKeyDown={onKeyDown}
        >
          {hasKeycap ? (
            <kbd
              className={keycapClassName}
              data-testid={`workbench-tab-keycap-${index + 1}`}
              data-visible={altHeld ? 'true' : 'false'}
              aria-hidden="true"
            >
              {index + 1}
            </kbd>
          ) : null}
          <span className={dotClassName} aria-label={statusText} />
          <span className="acf-wb-tab-title">{displayTitle}</span>
          {tab.employeeName ? (
            <span className="acf-wb-tab-employee">
              <RobotOutlined className="acf-wb-tab-employee-icon" aria-hidden />
              <span className="acf-wb-tab-employee-name">{tab.employeeName}</span>
            </span>
          ) : null}
          {isSecondary ? (
            <span className="acf-wb-tab-secondary-badge">
              {t('workbench.tabs.secondaryBadge')}
            </span>
          ) : null}
          <button
            type="button"
            className="acf-wb-tab-close"
            aria-label={t('workbench.tabs.closeTabWithTitle', { title: displayTitle })}
            data-testid={`workbench-tab-close-${tab.id}`}
            onClick={(e) => {
              e.stopPropagation();
              onClose?.(tab.id);
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <CloseOutlined style={{ fontSize: 10 }} aria-hidden />
          </button>
        </div>
      </Tooltip>
    </Dropdown>
  );
}

export default function WorkbenchTabStrip({
  controller,
  tabs: tabsProp,
  activeTabId: activeTabIdProp,
  splitCompare: splitCompareProp,
  altHeld: altHeldProp,
  maxTabs = MAX_WORKBENCH_TABS,
  hideWhenEmpty = true,
  allowSplitCompare = false,
  onSelect: onSelectProp,
  onClose: onCloseProp,
  onCloseOthers: onCloseOthersProp,
  onCloseRight: onCloseRightProp,
  onNewTab: onNewTabProp,
  onToggleSplitCompare: onToggleSplitCompareProp,
  onSelectSecondaryTab: onSelectSecondaryTabProp,
}: WorkbenchTabStripProps) {
  const { t } = useTranslation();
  const isWide = useWideScreen(WIDE_SPLIT_QUERY);
  const tablistRef = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const tabs = tabsProp ?? controller?.tabs ?? [];
  const activeTabId =
    activeTabIdProp !== undefined ? activeTabIdProp : (controller?.activeTabId ?? null);
  const splitCompare = splitCompareProp ?? controller?.splitCompare;
  const altHeld = altHeldProp !== undefined ? altHeldProp : (controller?.altHeld ?? false);
  const onSelect = onSelectProp ?? controller?.activateTab;
  const onClose = onCloseProp ?? controller?.closeTab;
  const onCloseOthers = onCloseOthersProp ?? controller?.closeOtherTabs;
  const onCloseRight = onCloseRightProp ?? controller?.closeTabsToRight;
  const onNewTab = onNewTabProp ?? controller?.createNewTab;
  const onToggleSplitCompare = onToggleSplitCompareProp ?? controller?.toggleSplitCompare;
  const onSelectSecondaryTab = onSelectSecondaryTabProp ?? controller?.setSecondaryTab;

  const syncOverflow = useCallback(() => {
    const el = tablistRef.current;
    if (!el) {
      setOverflow((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const scrollable = el.scrollWidth - el.clientWidth > OVERFLOW_EPSILON_PX;
    const left = scrollable && el.scrollLeft > OVERFLOW_EPSILON_PX;
    const right = scrollable && el.scrollLeft + el.clientWidth < el.scrollWidth - OVERFLOW_EPSILON_PX;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    syncOverflow();
    const el = tablistRef.current;
    if (!el || typeof window === 'undefined') return;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncOverflow);
      observer.observe(el);
    }
    window.addEventListener('resize', syncOverflow);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncOverflow);
    };
  }, [syncOverflow, tabs.length, activeTabId]);

  useEffect(() => {
    const el = tablistRef.current;
    if (!el || !activeTabId) return;
    const activeNode = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (activeNode && typeof activeNode.scrollIntoView === 'function') {
      activeNode.scrollIntoView({
        inline: 'nearest',
        block: 'nearest',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  }, [activeTabId, tabs.length]);

  const statusLabel = (status: WorkbenchTabStatus): string => {
    switch (status) {
      case 'running':
        return t('workbench.session.status.running');
      case 'waiting_input':
        return t('workbench.session.status.waiting_input');
      case 'succeeded':
        return t('workbench.session.status.succeeded');
      case 'failed':
        return t('workbench.session.status.failed');
      case 'pending':
        return t('workbench.session.status.pending');
      case 'cancelled':
        return t('workbench.session.status.cancelled');
      default:
        return t('workbench.tabs.untitled');
    }
  };

  if (hideWhenEmpty && tabs.length === 0) return null;

  const canSplit = allowSplitCompare && tabs.length >= 2;
  const splitActive = Boolean(
    allowSplitCompare && splitCompare?.enabled && splitCompare.secondaryTabId,
  );

  const handleTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>, idx: number, tabId: string) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (tabs[(idx + 1) % tabs.length]) onSelect?.(tabs[(idx + 1) % tabs.length].id);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (tabs[(idx - 1 + tabs.length) % tabs.length]) {
        onSelect?.(tabs[(idx - 1 + tabs.length) % tabs.length].id);
      }
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (tabs[0]) onSelect?.(tabs[0].id);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (tabs[tabs.length - 1]) onSelect?.(tabs[tabs.length - 1].id);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      onClose?.(tabId);
    }
  };

  return (
    <div
      className="acf-wb-tab-strip"
      data-testid="workbench-tab-strip"
      data-split-compare={splitActive ? 'on' : 'off'}
      data-alt-held={altHeld ? 'true' : 'false'}
    >
      <div
        className="acf-wb-tab-scroller-wrap"
        data-testid="workbench-tab-scroller"
        data-overflow-left={overflow.left ? 'true' : 'false'}
        data-overflow-right={overflow.right ? 'true' : 'false'}
      >
        <div
          ref={tablistRef}
          role="tablist"
          aria-label={t('workbench.tabs.tablistAria')}
          className="acf-wb-tab-tablist"
          data-overflow-left={overflow.left ? 'true' : 'false'}
          data-overflow-right={overflow.right ? 'true' : 'false'}
          onScroll={syncOverflow}
        >
          {tabs.map((tab, idx) => {
            const isActive = tab.id === activeTabId;
            const isSecondary = splitActive && splitCompare?.secondaryTabId === tab.id;
            return (
              <WorkbenchTabItem
                key={tab.id}
                tab={tab}
                index={idx}
                total={tabs.length}
                isActive={isActive}
                isSecondary={isSecondary}
                altHeld={altHeld}
                canSplitInMenu={allowSplitCompare && isWide && canSplit && !isActive}
                statusText={statusLabel(tab.status)}
                onSelect={onSelect}
                onClose={onClose}
                onCloseOthers={onCloseOthers}
                onCloseRight={onCloseRight}
                onSelectSecondaryTab={onSelectSecondaryTab}
                onKeyDown={(e) => handleTabKeyDown(e, idx, tab.id)}
              />
            );
          })}
        </div>
      </div>

      <div className="acf-wb-tab-actions">
        <Tooltip title={t('workbench.tabs.newTabTooltip', { count: tabs.length, max: maxTabs })}>
          <Button
            type="text"
            size="small"
            icon={<PlusOutlined aria-hidden />}
            aria-label={t('workbench.tabs.newTab')}
            data-testid="workbench-tab-new"
            className="acf-wb-tab-action-new"
            onClick={() => onNewTab?.()}
          />
        </Tooltip>

        {allowSplitCompare && isWide && onToggleSplitCompare ? (
          <Tooltip
            title={
              !canSplit
                ? t('workbench.tabs.splitCompareNeedTwo')
                : splitActive
                  ? t('workbench.tabs.splitCompareActive')
                  : t('workbench.tabs.splitCompare')
            }
          >
            <Button
              type={splitActive ? 'primary' : 'text'}
              ghost={splitActive}
              size="small"
              disabled={!canSplit}
              icon={<SplitCellsOutlined aria-hidden />}
              aria-pressed={splitActive}
              data-testid="workbench-tab-split-toggle"
              className="acf-wb-tab-action-split"
              onClick={() => onToggleSplitCompare()}
            >
              {t('workbench.tabs.splitCompare')}
            </Button>
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
}
