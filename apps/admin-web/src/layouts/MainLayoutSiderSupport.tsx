/**
 * MainLayout 侧边栏导航、移动端抽屉无障碍焦点环、筛选与底部折叠控件。
 *
 * 从 MainLayout.tsx 外提，保持首屏静态图、懒加载边界、键盘焦点环与 DOM 契约 100% 等价。
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Menu, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { CloseOutlined, MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { activeShellItem, SHELL_GROUP_KEYS, type MenuEntry } from './buildShellMenu';
import {
  MOBILE_CLOSE_BTN_STYLE,
  filterShellMenu,
  shellEntryClassName,
  siderFooterStyle,
} from './mainLayoutStyles';

export const MENU_OPEN_KEYS_KEY = 'autoflow-menu-open-keys';

const DRAWER_FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// 图标栏的长分组即使上下两边都放不下也要整体移入屏内，由浮层内部滚动。
export const SIDER_POPUP_PLACEMENTS: MenuProps['builtinPlacements'] = {
  rightTop: { points: ['tl', 'tr'], overflow: { adjustX: true, shiftY: true } },
};

/** 读取持久化分组展开键（过滤掉已不存在的分组键，防止 IA 调整后残留脏值） */
export function readMenuOpenKeysFromStorage(validKeys: string[], defaults = ['g-adm-exec']): string[] {
  const valid = new Set(validKeys);
  const fallback = defaults.filter((key) => valid.has(key));
  try {
    const raw = window.localStorage.getItem(MENU_OPEN_KEYS_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback;
    return [...new Set(parsed.filter((k): k is string => typeof k === 'string' && valid.has(k)))];
  } catch {
    return fallback;
  }
}

/** 自动展开只对当前页面有效；手动收起、展开单独记忆，图标栏浮层不改写内联菜单。 */
export function useShellNavigation(
  items: MenuEntry[],
  pathname: string,
  collapsed: boolean,
  drawerActive: boolean,
) {
  const { selectedKey, selectedGroupKey } = activeShellItem(items, pathname);
  const groupKeys = items.filter((entry) => 'children' in entry).map((entry) => entry.key);
  const [manual, setManual] = useState<string[]>(() => readMenuOpenKeysFromStorage(SHELL_GROUP_KEYS, []));
  const [dismissed, setDismissed] = useState(false);
  const [popup, setPopup] = useState<string[]>([]);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setDismissed(false);
  }, [pathname]);
  useEffect(() => {
    setPopup([]);
  }, [collapsed, pathname]);

  const shouldAutoExpand = Boolean(selectedGroupKey && !dismissed && !manual.includes(selectedGroupKey));
  const auto = shouldAutoExpand ? selectedGroupKey : undefined;
  const openKeys = manual.filter((key) => groupKeys.includes(key));
  if (auto) openKeys.push(auto);

  const setOpenKeys = (keys: string[]) => {
    if (collapsed) {
      setPopup(keys);
      return;
    }
    if (selectedGroupKey) setDismissed(!keys.includes(selectedGroupKey));
    const next = keys.filter((key) => key !== auto && groupKeys.includes(key));
    setManual(next);
    try {
      window.localStorage.setItem(MENU_OPEN_KEYS_KEY, JSON.stringify(next));
    } catch {
      /* 无存储权限时仅在会话内记忆 */
    }
  };

  // 只滚动菜单本身，不能让深链定位把整页正文也滚走。
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || collapsed) return;
    const reveal = () => {
      const row = nav.querySelector('.ant-menu-item-selected');
      if (!row) return;
      const bounds = nav.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.bottom > bounds.bottom) nav.scrollTop += item.bottom - bounds.bottom;
      else if (item.top < bounds.top) nav.scrollTop -= bounds.top - item.top;
    };
    const frame = requestAnimationFrame(reveal);
    nav.addEventListener('transitionend', reveal, { once: true });
    return () => {
      cancelAnimationFrame(frame);
      nav.removeEventListener('transitionend', reveal);
    };
  }, [selectedKey, selectedGroupKey, collapsed, drawerActive]);

  return {
    navRef,
    selectedKey,
    openKeys: collapsed ? popup : openKeys,
    setOpenKeys,
  };
}

/** A11Y-P1：抽屉焦点环与 Esc/关闭焦点归还。 */
export function useMobileDrawerA11y({
  mobileSiderOpen,
  drawerActive,
  closeMobileSider,
}: {
  mobileSiderOpen: boolean;
  drawerActive: boolean;
  closeMobileSider: () => void;
}) {
  useEffect(() => {
    if (!mobileSiderOpen) return;
    const sider = document.querySelector<HTMLElement>('[data-testid="mobile-sider"]');
    const toggle = document.querySelector<HTMLElement>('[data-testid="mobile-menu-toggle"]');
    const focusables = () => {
      if (!sider) return [];
      return Array.from(sider.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE)).filter(
        (el) => el.getAttribute('aria-hidden') !== 'true',
      );
    };

    if (drawerActive && sider) {
      const nav = sider.querySelector<HTMLElement>('[data-testid="mobile-sider-nav"]');
      const firstNav = nav
        ? nav.querySelector<HTMLElement>(DRAWER_FOCUSABLE)
        : null;
      const fallbackClose = sider.querySelector<HTMLElement>('[data-testid="mobile-sider-close"]');
      const initialTarget = firstNav ?? fallbackClose ?? sider;
      initialTarget.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMobileSider();
        if (toggle) toggle.focus();
        return;
      }
      if (!drawerActive || e.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) {
        e.preventDefault();
        if (sider) sider.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const outside = !sider || !sider.contains(active);
      const boundary = e.shiftKey ? first : last;
      if (active === boundary || outside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (toggle && toggle.isConnected) toggle.focus();
    };
  }, [mobileSiderOpen, drawerActive, closeMobileSider]);
}

/** 窄桌面（769–991）自动折叠为 80px 图标栏，不覆盖持久化偏好。 */
export function useAutoCollapseSider(
  isMobile: boolean,
  setCollapsedState: (value: boolean) => void,
  readPreference: () => boolean,
) {
  const autoCollapsedRef = useRef(false);
  useEffect(() => {
    if (isMobile) return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 991px)');
    const apply = (matches: boolean) => {
      if (matches) {
        autoCollapsedRef.current = true;
        setCollapsedState(true);
      } else if (autoCollapsedRef.current) {
        autoCollapsedRef.current = false;
        setCollapsedState(readPreference());
      }
    };
    apply(mq.matches);
    const onChange = (e: MediaQueryListEvent) => apply(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [isMobile, setCollapsedState, readPreference]);
}

/** 筛选中的手动开合只属于本次查询，不改写完整菜单的偏好。 */
export function useSiderFilter(items: MenuEntry[], collapsed: boolean, pathname: string) {
  const [value, setValue] = useState('');
  const [openKeys, setOpenKeys] = useState<string[] | null>(null);
  const onChange = (next: string) => {
    setValue(next);
    setOpenKeys(null);
  };
  useEffect(() => {
    onChange('');
  }, [collapsed, pathname]);
  const query = collapsed ? '' : value.trim();
  const result = filterShellMenu(items, query);
  return {
    value,
    onChange,
    items: result.items,
    active: Boolean(query),
    openKeys: openKeys ?? result.matchedGroupKeys,
    setOpenKeys,
  };
}

export function decorateShellMenuItems(
  items: MenuEntry[],
  selectedKey: string | undefined,
  pathname: string,
  collapsed: boolean,
): MenuProps['items'] {
  const decorateItem = (item: MenuEntry) => {
    const isSelected = item.key === selectedKey;
    const ariaCurrent = isSelected
      ? item.key === pathname
        ? 'page'
        : 'location'
      : undefined;
    return {
      ...item,
      className: shellEntryClassName(item),
      'aria-current': ariaCurrent,
      title: collapsed ? undefined : item.label,
      label: collapsed ? (
        <Tooltip placement="right" title={item.label}>
          {item.label}
        </Tooltip>
      ) : (
        item.label
      ),
    };
  };

  return items.map((entry) =>
    'children' in entry
      ? { ...decorateItem(entry), children: entry.children.map(decorateItem) }
      : decorateItem(entry),
  ) as MenuProps['items'];
}

export function getMobileSiderA11yProps(
  isMobile: boolean,
  mobileSiderOpen: boolean,
  drawerActive: boolean,
  navLabel: string,
) {
  const props: Record<string, string | boolean | number | undefined> = {};
  if (drawerActive) {
    props.role = 'dialog';
    props['aria-modal'] = true;
    props['aria-label'] = navLabel;
    props.tabIndex = -1;
  }
  if (isMobile && !mobileSiderOpen) {
    props['aria-hidden'] = true;
    props.inert = true;
  }
  return props;
}

export function MobileDrawerClose({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <button
      type="button"
      data-testid="mobile-sider-close"
      aria-label={label}
      onClick={onClose}
      style={MOBILE_CLOSE_BTN_STYLE}
    >
      <CloseOutlined aria-hidden="true" />
    </button>
  );
}

export interface MainLayoutSiderFooterProps {
  collapsed: boolean;
  borderColor: string;
  iconColor: string;
  t: TFunction;
  onToggle: () => void;
}

export function MainLayoutSiderFooter({
  collapsed,
  borderColor,
  iconColor,
  t,
  onToggle,
}: MainLayoutSiderFooterProps) {
  return (
    <div style={siderFooterStyle(collapsed, borderColor)}>
      <Tooltip title={collapsed ? t('nav.sider.expand') : t('nav.sider.collapse')} placement="right">
        <Button
          type="text"
          data-testid="sider-toggle"
          aria-label={collapsed ? t('nav.sider.expand.aria') : t('nav.sider.collapse.aria')}
          aria-expanded={!collapsed}
          icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          style={{ fontSize: 15, color: iconColor }}
          onClick={onToggle}
        >
          {!collapsed && t('nav.sider.collapse')}
        </Button>
      </Tooltip>
    </div>
  );
}

export interface MainLayoutSiderNavProps {
  navRef: React.RefObject<HTMLElement | null>;
  ariaLabel: string;
  emptyText: string;
  isEmpty: boolean;
  selectedKeys: string[];
  openKeys: string[];
  onOpenChange: (keys: string[]) => void;
  items: MenuProps['items'];
  onSelect: (key: string) => void;
}

export function MainLayoutSiderNav({
  navRef,
  ariaLabel,
  emptyText,
  isEmpty,
  selectedKeys,
  openKeys,
  onOpenChange,
  items,
  onSelect,
}: MainLayoutSiderNavProps) {
  return (
    <nav ref={navRef} aria-label={ariaLabel} data-testid="mobile-sider-nav">
      {isEmpty ? (
        <div className="acf-sider-filter-empty" role="status">
          {emptyText}
        </div>
      ) : (
        <Menu
          className="acf-shell-menu"
          mode="inline"
          builtinPlacements={SIDER_POPUP_PLACEMENTS}
          selectedKeys={selectedKeys}
          openKeys={openKeys}
          onOpenChange={onOpenChange}
          items={items}
          onClick={({ key }) => onSelect(key)}
          style={{ border: 'none' }}
        />
      )}
    </nav>
  );
}
