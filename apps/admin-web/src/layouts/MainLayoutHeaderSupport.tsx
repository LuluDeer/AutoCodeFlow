/**
 * MainLayout 顶栏操作区、面包屑/用户菜单构建、项目/Profile 同步与 g-chord HUD。
 *
 * 从 MainLayout.tsx 外提，保持懒加载边界与 DOM/a11y/testid 契约 100% 等价。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Dropdown, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import {
  DesktopOutlined,
  HomeOutlined,
  LogoutOutlined,
  MoonOutlined,
  MoreOutlined,
  SearchOutlined,
  SunOutlined,
  TranslationOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import type { TFunction } from 'i18next';
import { authApi } from '../api/auth';
import { takePrefetchedBootstrap } from '../lib/bootstrap-prefetch';
import type { AuthUser } from '../store/auth';
import { projectsApi, type ProjectViewRow } from '../api/projects';
import { getVisibleGoToHotkeys, type GoToHotkeyId } from '../hooks/useGlobalHotkeys';
import { PROJECT_FILTER_ALL, PROJECT_FILTER_DEFAULT } from '../hooks/useProjectFilter';
import { DEFAULT_PROJECT_ID } from '../constants/project';
import { ROUTE_BY_PATH, homePathForRole } from '../routes/route-registry';
import type { ThemeMode } from '../theme/store';
import { getErrMsg } from '../utils/error';
import {
  CHORD_HUD_CONTAINER_STYLE,
  CHORD_HUD_G_KBD_STYLE,
  CHORD_HUD_KBD_STYLE,
  CHORD_HUD_META,
  HEADER_ICON_BTN_STYLE,
  ROUTE_SEGMENT_KEY,
} from './mainLayoutStyles';

// UI-02：主题三态切换按钮的图标/文案/aria 标签（light → dark → system 循环）
export const THEME_BUTTON_META: Record<
  ThemeMode,
  { icon: ReactNode; labelKey: string; ariaKey: string }
> = {
  light: { icon: <SunOutlined />, labelKey: 'nav.theme.light', ariaKey: 'nav.theme.light.aria' },
  dark: { icon: <MoonOutlined />, labelKey: 'nav.theme.dark', ariaKey: 'nav.theme.dark.aria' },
  system: { icon: <DesktopOutlined />, labelKey: 'nav.theme.system', ariaKey: 'nav.theme.system.aria' },
};

const SELF_BREADCRUMB_PATTERNS: readonly RegExp[] = [
  /^\/tasks\/new(\/|$)/,
  /^\/tasks\/[^/]+\/edit(\/|$)/,
  /^\/tasks\/[^/]+\/executions\/[^/]+$/,
  /^\/tasks\/[^/]+$/,
  /^\/applications\/[^/]+$/,
  /^\/employees\/[^/]+$/,
  /^\/executors\/install$/,
  /^\/executors\/[^/]+$/,
];

/** 判断某路径是否由页面自身渲染语义面包屑（供 MainLayout.pageSelfRendersBreadcrumb 委托调用）。 */
export function isSelfRenderedBreadcrumbPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return SELF_BREADCRUMB_PATTERNS.some((re) => re.test(normalized));
}

/** A11Y-P2：受控下拉关闭后把焦点归还触发器。 */
export function useMenuReturnFocus(
  open: boolean,
  triggerRef: { current: HTMLButtonElement | null },
) {
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) triggerRef.current?.focus();
    wasOpen.current = open;
  }, [open, triggerRef]);
}

/** 顶栏项目上下文切换器数据源（失败时仅保留全部/默认两项降级渲染）。 */
export function useShellProjectOptions(t: TFunction) {
  const [projectOptions, setProjectOptions] = useState<ProjectViewRow[]>([]);
  useEffect(() => {
    let alive = true;
    projectsApi
      .list()
      .then((rows) => {
        if (alive) setProjectOptions(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        /* 降级：见上注 */
      });
    return () => {
      alive = false;
    };
  }, []);

  return [
    { value: PROJECT_FILTER_ALL, label: t('projectCtx.all') },
    { value: PROJECT_FILTER_DEFAULT, label: t('projectCtx.default') },
    ...projectOptions
      .filter((p) => p.id !== DEFAULT_PROJECT_ID)
      .map((p) => ({ value: p.id, label: p.name })),
  ];
}

/** 登录态补齐 user.role，失败如实记录供 RequireAdmin 呈现错误与重试。 */
export function useShellProfileSync(
  userRole: string | undefined,
  setUser: (user: AuthUser) => void,
  setProfileError: (error: string | null) => void,
  t: TFunction,
) {
  const profileInflight = useRef(false);
  useEffect(() => {
    if (userRole || profileInflight.current) return;
    profileInflight.current = true;
    // R90-D1：若启动时已预取 profile（一次消费即清），直接用预取结果；未命中回退正常请求
    const profileRequest = takePrefetchedBootstrap() ?? authApi.me();
    profileRequest
      .then((me) => setUser(me))
      .catch((err: unknown) => {
        setProfileError(getErrMsg(err, t('requireAdmin.profileFail')));
      })
      .finally(() => {
        profileInflight.current = false;
      });
  }, [userRole, setUser, setProfileError, t]);
}

export function buildShellBreadcrumbItems(
  pathname: string,
  userRole: string | undefined,
  t: TFunction,
  translateKey: (key: string) => string,
) {
  const pathSegments = pathname.split('/').filter(Boolean);
  return {
    segmentCount: pathSegments.length,
    items: [
      {
        title: (
          <Link to={homePathForRole(userRole)} aria-label={t('nav.home')}>
            <HomeOutlined />
          </Link>
        ),
      },
      ...pathSegments.map((seg, idx) => {
        const isLast = idx === pathSegments.length - 1;
        const path = '/' + pathSegments.slice(0, idx + 1).join('/');
        const descriptor = ROUTE_BY_PATH.get(path);
        const fallbackKey = ROUTE_SEGMENT_KEY[seg];
        const shortSeg = seg.length <= 12 ? seg : `${seg.slice(0, 8)}…`;
        const label = descriptor
          ? translateKey(descriptor.labelKey)
          : fallbackKey
            ? translateKey(fallbackKey)
            : shortSeg;
        return isLast ? { title: label } : { title: <Link to={path}>{label}</Link> };
      }),
    ],
  };
}

export function buildShellUserMenuItems(
  user: AuthUser | null,
  tertiaryColor: string,
  t: TFunction,
) {
  const roleLabel = user?.role === 'admin' ? t('nav.role.admin') : t('nav.role.user');
  return [
    {
      key: 'info',
      label: (
        <div style={{ padding: '4px 0' }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>{user?.username || t('nav.user')}</div>
          <div style={{ fontSize: 12, color: tertiaryColor }}>{roleLabel}</div>
        </div>
      ),
      disabled: true,
    },
    { type: 'divider' as const },
    {
      key: 'logout',
      icon: <LogoutOutlined />,
      label: t('nav.logout'),
      danger: true,
    },
  ];
}

export function HeaderDivider() {
  return <span className="acf-header-divider" aria-hidden="true" />;
}

function getChordHudLabels(t: TFunction): Partial<Record<GoToHotkeyId, string>> {
  return {
    workbench: t('nav.workbench'),
    inbox: t('inbox.title'),
    sops: t('nav.sops'),
    tasks: t('nav.tasks'),
    dashboard: t('nav.dashboard'),
    orchestrationGraphs: t('nav.orchestrationGraphs'),
    artifacts: t('nav.artifacts'),
    employees: t('nav.employees'),
  };
}

/** 右下角悬浮玻璃态 g-chord HUD（仅在 gPending 为真时挂载，自动尊重 reduced-motion）。 */
export function GoToChordHud({ isAdmin, t }: { isAdmin: boolean; t: TFunction }) {
  const labels = getChordHudLabels(t);
  const items = getVisibleGoToHotkeys(isAdmin).filter((h) => Boolean(CHORD_HUD_META[h.id]));
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t('hotkeys.group.goto')}
      data-testid="goto-chord-hud"
      className="acf-motion-glass acf-motion-scale-in"
      style={CHORD_HUD_CONTAINER_STYLE}
    >
      <kbd style={CHORD_HUD_G_KBD_STYLE}>g</kbd>
      {items.map((h, idx) => (
        <span key={h.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {idx > 0 ? (
            <span aria-hidden="true" style={{ color: 'var(--acf-color-text-tertiary)' }}>
              ·
            </span>
          ) : null}
          <kbd style={CHORD_HUD_KBD_STYLE}>{h.secondKey}</kbd>
          <span style={{ color: 'var(--acf-color-text-secondary)', fontWeight: 500 }}>
            {labels[h.id]}
          </span>
        </span>
      ))}
    </div>
  );
}

function getThemeButtonCopy(mode: ThemeMode, t: TFunction): { label: string; aria: string } {
  const map: Record<ThemeMode, { label: string; aria: string }> = {
    light: { label: t('nav.theme.light'), aria: t('nav.theme.light.aria') },
    dark: { label: t('nav.theme.dark'), aria: t('nav.theme.dark.aria') },
    system: { label: t('nav.theme.system'), aria: t('nav.theme.system.aria') },
  };
  return map[mode];
}

export interface MainLayoutHeaderActionsProps {
  isMobile: boolean;
  searchShortcutHint: string;
  themeMode: ThemeMode;
  currentLang: 'zh' | 'en';
  moreMenuOpen: boolean;
  onMoreMenuOpenChange: (open: boolean) => void;
  moreTriggerRef: { current: HTMLButtonElement | null };
  onTogglePalette: () => void;
  onCycleTheme: () => void;
  onToggleLanguage: () => void;
  appearanceSlot: ReactNode;
  t: TFunction;
}

export function MainLayoutHeaderActions({
  isMobile,
  searchShortcutHint,
  themeMode,
  currentLang,
  moreMenuOpen,
  onMoreMenuOpenChange,
  moreTriggerRef,
  onTogglePalette,
  onCycleTheme,
  onToggleLanguage,
  appearanceSlot,
  t,
}: MainLayoutHeaderActionsProps) {
  const themeMeta = THEME_BUTTON_META[themeMode];
  const { label: themeLabel, aria: themeAria } = getThemeButtonCopy(themeMode, t);
  const langLabel = currentLang === 'en' ? t('nav.lang.en') : t('nav.lang.zh');

  const moreActions: Record<string, () => void> = {
    theme: onCycleTheme,
    lang: onToggleLanguage,
    search: onTogglePalette,
  };
  const handleMoreMenu = ({ key }: { key: string }) => {
    onMoreMenuOpenChange(false);
    const action = moreActions[key];
    if (action) action();
  };
  const moreMenuItems: MenuProps['items'] = [
    { key: 'theme', icon: themeMeta.icon, label: themeLabel },
    { key: 'lang', icon: <TranslationOutlined />, label: langLabel },
    { key: 'search', icon: <SearchOutlined />, label: t('nav.search.aria') },
  ];

  if (isMobile) {
    return (
      <div className="acf-header-group">
        <Dropdown
          open={moreMenuOpen}
          onOpenChange={onMoreMenuOpenChange}
          menu={{ items: moreMenuItems, onClick: handleMoreMenu }}
          placement="bottomRight"
          trigger={['click']}
        >
          <Button
            ref={moreTriggerRef}
            type="text"
            className="acf-header-icon-btn"
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            aria-label={t('nav.more.aria')}
            data-testid="header-more"
            icon={<MoreOutlined />}
            style={HEADER_ICON_BTN_STYLE}
          />
        </Dropdown>
      </div>
    );
  }

  return (
    <div className="acf-header-group">
      <Tooltip title={searchShortcutHint}>
        <Button
          type="text"
          className="acf-header-icon-btn acf-header-search"
          icon={<SearchOutlined />}
          aria-label={t('nav.search.aria')}
          onClick={onTogglePalette}
        >
          <span className="acf-header-search-label">
            {t('nav.search.aria')} <kbd>{searchShortcutHint}</kbd>
          </span>
        </Button>
      </Tooltip>

      {appearanceSlot}

      <Tooltip title={t('nav.theme.tooltip', { label: themeLabel })}>
        <Button
          type="text"
          className="acf-header-icon-btn"
          icon={themeMeta.icon}
          aria-label={themeAria}
          data-testid="theme-toggle"
          style={HEADER_ICON_BTN_STYLE}
          onClick={onCycleTheme}
        />
      </Tooltip>

      <Tooltip title={t('nav.lang.tooltip', { label: langLabel })}>
        <Button
          type="text"
          className="acf-header-icon-btn"
          icon={<TranslationOutlined />}
          aria-label={t('nav.lang.switch.aria', { label: langLabel })}
          data-testid="lang-toggle"
          style={HEADER_ICON_BTN_STYLE}
          onClick={onToggleLanguage}
        />
      </Tooltip>
    </div>
  );
}
