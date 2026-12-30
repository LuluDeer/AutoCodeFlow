/* eslint-disable react-refresh/only-export-components --
 * 理由：本文件默认导出 MainLayout 组件，同时导出 3 个纯函数
 * （readCollapsedPreference / readMenuOpenKeys / pageSelfRendersBreadcrumb）。
 * 它们是 8 个消费文件（router.tsx + 7 个测试）依赖的稳定导入面，搬迁需
 * 同步改 8 处且割裂「布局持久化键/面包屑判定」与使用它们的组件上下文，
 * 改动面远超收益；本文件非热更迭代热点，牺牲该文件的 fast refresh 边界
 * 换最小改动面。（eslint warning 收敛轮决策：消费方多 → disable 优先） */
import {
  useState,
  useEffect,
  useRef,
  useCallback,
  lazy,
  Suspense,
} from 'react';
import { Layout, Avatar, Dropdown, Typography, Space, theme, Button, Breadcrumb, Select } from 'antd';
import { message } from '../utils/toast';
import { MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/auth';
import { logoutRemote } from '../api/logout';
import { homePathForRole } from '../routes/route-registry';
import { buildShellMenu } from './buildShellMenu';
import {
  HEADER_AVATAR_STYLE,
  headerUserTriggerStyle,
  isWorkbenchFullBleedPath,
  mainContentStyle,
  siderLogoButtonStyle,
} from './mainLayoutStyles';
import {
  MainLayoutSiderFooter,
  MainLayoutSiderNav,
  MobileDrawerClose,
  decorateShellMenuItems,
  getMobileSiderA11yProps,
  readMenuOpenKeysFromStorage,
  useAutoCollapseSider,
  useMobileDrawerA11y,
  useShellNavigation,
  useSiderFilter,
} from './MainLayoutSiderSupport';
import {
  GoToChordHud,
  HeaderDivider,
  MainLayoutHeaderActions,
  buildShellBreadcrumbItems,
  buildShellUserMenuItems,
  isSelfRenderedBreadcrumbPath,
  useMenuReturnFocus,
  useShellProfileSync,
  useShellProjectOptions,
} from './MainLayoutHeaderSupport';
// IA-V2：侧栏视觉微调只经此文件生效，不改 index.css（其他 agent 并行持有）。
import '../styles/nav-v2.css';
import './shellNavigation.css';
import { SiderNavFilter } from './SiderNavFilter';
// WEB-2：命令面板/快捷键速查只在用户真的唤起时才需要——改成按需 chunk，
// 不再整块塞进 entry（首屏 24 个资源里少两个大依赖，HTTP/1.1 下少一波）。
const CommandPalette = lazy(() => import('../components/CommandPalette'));
// HOTKEY-01：全站快捷键（g 前缀跳转 + ? 速查 Modal）——在本壳层挂载一次
import useGlobalHotkeys from '../hooks/useGlobalHotkeys';
import { isEditableTarget, isInsideOverlay } from '../hooks/useGlobalHotkeys';
import { nextQuickOpenAction } from '../components/command-palette-freshness';
import { useIsMobile } from '../hooks/useIsMobile';
import { useLazyMount } from '../hooks/useLazyMount';
const GlobalShortcutsCheatSheetModal = lazy(
  () => import('../components/layout/GlobalShortcutsCheatSheetModal'),
);
const WorkspaceAppearancePopover = lazy(
  () => import('../components/settings/WorkspaceAppearancePopover'),
);
import { isMacPlatform, searchShortcutHint } from './shortcut-hint';
import { useThemeStore } from '../theme/store';
import WorkspaceBroadcastBanners from '../components/layout/WorkspaceBroadcastBanners';
// D-P2-16（设计审计）：品牌渐变唯一事实源（Logo / 用户头像共用）
import { BRAND_GRADIENT, LAYOUT_TOKENS } from '../theme/tokens';
// IA-HEADER：通知铃为统一收件箱入口（无重复失败速览面板）；R359 切片 B 起指向
// 新铃（Badge 未读 + Dropdown 收件箱）；历史纯导航铃 components/NotificationBell.tsx
// 与其直挂单测原样保留，不再挂在本顶栏槽位上。
import NotificationBell from '../components/layout/NotificationBell';
// P1-4：待办收件箱顶栏入口（聚合审批/接管待办计数），全角色可见
import InboxBadge from '../components/InboxBadge';
// UI-19：全局 Kill-Switch 紧急熔断开关（仅已登录态展示；空闲态仅管理员见电源入口，拉闸态全角色可见脉冲胶囊）
import KillSwitchHeaderControl from '../components/KillSwitchHeaderControl';
// BRAND（2026-11-02）：狐狸是中台的**产品形象**（侧边栏标志位），六边形留给托盘与
// 状态指示——分层见 design-system/brand/README.md §4。
import BrandFox from '../components/BrandFox';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
// P0-7（UX 审计）：setLanguage 此前导出但全站零调用——此处是它的第一个入口。
import '../i18n';
import { setLanguage, availableLanguages } from '../i18n';
import { useProjectFilter } from '../hooks/useProjectFilter';

const { Header, Sider, Content } = Layout;
const { Text } = Typography;

// UI-03：折叠态持久化键（localStorage 直存——单布尔值，key 命名对齐 autoflow-theme 惯例）
const SIDER_COLLAPSED_KEY = 'autoflow-sider-collapsed';

// F-25（DEEP_REVIEW 0ef3bbe）：按平台动态显示搜索快捷键（Mac ⌘K / 其他 Ctrl K），
// 与 CommandPalette 实际监听的 metaKey||ctrlKey 保持一致。
const SEARCH_SHORTCUT_HINT = searchShortcutHint(
  isMacPlatform(
    typeof navigator !== 'undefined' ? navigator.platform : '',
    typeof navigator !== 'undefined' ? navigator.userAgent : '',
  ),
);

/** 读取持久化折叠态（非法值/缺席按未折叠处理） */
export function readCollapsedPreference(): boolean {
  try {
    return window.localStorage.getItem(SIDER_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

/** 读取持久化分组展开键（过滤掉已不存在的分组键，防止 IA 调整后残留脏值） */
export function readMenuOpenKeys(validKeys: string[], defaults = ['g-adm-exec']): string[] {
  return readMenuOpenKeysFromStorage(validKeys, defaults);
}

/**
 * P1-21（UX 审计）：哪些路由由页面自身通过 PageHeader 的 breadcrumb prop 渲染语义面包屑。
 * 头部自动面包屑只在页面"不自渲染"时显示，避免详情/编辑/新建页出现双面包屑。
 */
export function pageSelfRendersBreadcrumb(pathname: string): boolean {
  return isSelfRenderedBreadcrumbPath(pathname);
}

export default function MainLayout() {
  const nav = useNavigate();
  const location = useLocation();
  const { t, i18n } = useTranslation();
  const { token: authToken, user, setUser, setProfileError } = useAuthStore();
  const isAdmin = user?.role === 'admin';
  // 375 头部收敛：≤768px 把主题/语言/搜索三个次要控件收进「更多」下拉，
  // 顶栏只留高频入口（项目切换/待办/通知/用户），不隐藏任何可达入口。
  const isMobile = useIsMobile();
  // UI-03：折叠态持久化到 localStorage（跨会话记忆用户偏好）
  const [desktopCollapsed, setCollapsedState] = useState<boolean>(() => readCollapsedPreference());
  const collapsed = !isMobile && desktopCollapsed;
  useAutoCollapseSider(isMobile, setCollapsedState, readCollapsedPreference);
  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    try {
      window.localStorage.setItem(SIDER_COLLAPSED_KEY, String(v));
    } catch {
      /* 隐私模式等 localStorage 不可用时静默降级为会话内记忆 */
    }
  };

  // FEAT-09: 全局命令面板（⌘K / Ctrl+K 唤起，头部搜索按钮同快捷键行为）
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteMounted = useLazyMount(paletteOpen);
  // HOTKEY-01：快捷键速查 Modal（? / Shift+/ 唤起，Esc 关闭）
  const [helpOpen, setHelpOpen] = useState(false);
  const paletteOpenRef = useRef(paletteOpen);
  paletteOpenRef.current = paletteOpen;
  const helpOpenRef = useRef(helpOpen);
  helpOpenRef.current = helpOpen;
  const helpMounted = useLazyMount(helpOpen);
  const handleToggleHelp = useCallback(() => setHelpOpen((v) => !v), []);
  // ⌘K 面板 / 速查 Modal 任一打开中：g 序列与 ? 一律忽略（hook 内另有输入态/弹层护栏）
  const isOverlayOpen = useCallback(() => paletteOpen || helpOpen, [paletteOpen, helpOpen]);
  const { gPending } = useGlobalHotkeys({
    onToggleHelp: handleToggleHelp,
    isOverlayOpen,
    isAdmin,
  });
  const { token } = theme.useToken();
  // UI-02：主题三态——mode 为用户意愿（按钮图标/文案随态变化）
  const themeMode = useThemeStore((s) => s.mode);
  const cycleThemeMode = useThemeStore((s) => s.cycleMode);

  // P1-2：全局「当前项目」上下文（四工作面共用 ?project= 参数，hook 内部读写 URL）。
  const { projectId, setProjectId } = useProjectFilter();
  const projectSelectOptions = useShellProjectOptions(t);

  // P0-7（UX 审计）：界面语言从 i18n 实例读取当前态
  const currentLang: 'zh' | 'en' = i18n.language === 'en' ? 'en' : 'zh';
  const handleLanguageToggle = () => {
    const codes = availableLanguages.map((l) => l.code);
    const idx = codes.indexOf(currentLang);
    const next = codes[(idx + 1) % codes.length] as 'zh' | 'en';
    void setLanguage(next).then(() => {
      message.success(
        i18n.t('nav.lang.switched', { label: i18n.t(`nav.lang.${next}`) }),
      );
    });
  };

  // R5 / F-13 / UX-07：补齐 user.role，失败时记录供 RequireAdmin 呈现错误态与重试
  useShellProfileSync(user?.role, setUser, setProfileError, t);

  const menuItems = buildShellMenu(t, isAdmin);

  // UI-09 / A11Y-P1：移动端抽屉。关闭态 inert + visibility:hidden（不进 Tab/读屏树）；
  // 打开态升级为 dialog：背景 inert、焦点进入首导航项、Tab 在抽屉内循环。
  const [mobileSiderOpen, setMobileSiderOpen] = useState(false);
  const drawerActive = isMobile && mobileSiderOpen;
  const closeMobileSider = useCallback(() => setMobileSiderOpen(false), []);
  // 路由变化后自动收起抽屉（手机选中菜单项即回到内容区）
  useEffect(() => {
    setMobileSiderOpen(false);
  }, [location.pathname]);

  // UI-12：Esc / 遮罩 / 关闭按钮统一收起并把焦点归还汉堡入口；Tab 焦点环限定抽屉内。
  useMobileDrawerA11y({ mobileSiderOpen, drawerActive, closeMobileSider });

  // WEB-2：⌘K/Ctrl+K 的**常驻**监听（命令面板本身改成「打开才挂载」的 lazy
  // chunk，热键必须在它挂载之前就可用）。面板内不再重复监听（hotkeys={false}），
  // 否则两个监听器会把 toggle 抵消成空操作。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        // R90-D3 · R15 范式：快捷打开是状态机——已开则关；关闭态只在上下文可用时打开
        // （输入框聚焦 / 其它弹层打开时让路，不抢占输入、不叠弹层）。
        const decision = nextQuickOpenAction({
          isOpen: paletteOpenRef.current,
          editableTarget: isEditableTarget(e.target),
          overlayOpen: isInsideOverlay(e.target) || helpOpenRef.current,
        });
        if (decision === 'ignore') return;
        e.preventDefault();
        setPaletteOpen(decision === 'open');
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // UI-12：用户菜单受控展开态——承载 aria-expanded（键盘可达 + 读屏可播报展开态）
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  // A11Y-P2：窄屏「更多」菜单同样受控；关闭后显式归还焦点给触发器。
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  useMenuReturnFocus(moreMenuOpen, moreTriggerRef);

  const { navRef, selectedKey, openKeys, setOpenKeys } = useShellNavigation(
    menuItems,
    location.pathname,
    collapsed,
    drawerActive,
  );

  const breadcrumb = buildShellBreadcrumbItems(location.pathname, user?.role, t, (key) => t(key));
  const userMenuItems = buildShellUserMenuItems(user, token.colorTextTertiary, t);

  const handleUserMenu = async ({ key }: { key: string }) => {
    // UI-12：受控态下菜单项点击需显式收起（退出登录会跳路由，此处兜住其余分支）
    setUserMenuOpen(false);
    if (key === 'logout') {
      await logoutRemote();
      nav('/login');
    }
  };

  const filter = useSiderFilter(menuItems, collapsed, location.pathname);
  const selectMenuItem = (key: string) => {
    filter.onChange('');
    closeMobileSider();
    nav(key);
  };

  const menuItemsWithTooltip = decorateShellMenuItems(
    filter.items,
    selectedKey,
    location.pathname,
    collapsed,
  );
  const siderA11yProps = getMobileSiderA11yProps(
    isMobile,
    mobileSiderOpen,
    drawerActive,
    t('nav.aria.main'),
  );

  const fullBleed = isWorkbenchFullBleedPath(location.pathname);
  const layoutClassName = [
    'autoflow-layout',
    mobileSiderOpen ? 'mobile-sider-open' : '',
    fullBleed ? 'acf-workbench-layout' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const userDisplayName = user?.username || t('nav.user');
  const userAvatarText = user?.username ? user.username[0].toUpperCase() : 'U';
  const userRoleLabel = t(isAdmin ? 'nav.role.admin' : 'nav.role.user');
  const showBreadcrumb =
    breadcrumb.segmentCount > 1 && !pageSelfRendersBreadcrumb(location.pathname);
  const menuOpenKeys = filter.active ? filter.openKeys : openKeys;
  const menuOnOpenChange = filter.active ? filter.setOpenKeys : setOpenKeys;
  const siderEmpty = filter.active && (menuItemsWithTooltip?.length ?? 0) === 0;
  const appearanceSlot = (
    <Suspense fallback={null}>
      <WorkspaceAppearancePopover />
    </Suspense>
  );

  return (
    // UI-09：mobile-sider-open 挂根 Layout——CSS 媒体查询据此滑入侧边栏并显示遮罩
    // UI-12：autoflow-layout 为焦点环样式的作用域根；skip-link 置于首位焦点
    <Layout className={layoutClassName} style={{ minHeight: fullBleed ? 0 : '100vh' }}>
      {/* UI-12：跳转链接——键盘用户首个 Tab 即可跳过整条侧边栏导航 */}
      <a
        href="#main-content"
        className="a11y-skip-link"
        tabIndex={drawerActive ? -1 : undefined}
        aria-hidden={drawerActive || undefined}
      >
        {t('nav.skipToContent')}
      </a>

      <Sider
        className="acf-nav-v2 acf-shell-sider"
        data-testid="mobile-sider"
        id="mobile-sider-drawer"
        {...siderA11yProps}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        trigger={null}
        width={LAYOUT_TOKENS.siderWidth}
        collapsedWidth={80}
        style={{
          background: token.colorBgContainer,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        {/* A11Y-P1：抽屉内显式关闭入口——Esc / 遮罩之外的键盘可达出口 */}
        {drawerActive ? (
          <MobileDrawerClose label={t('nav.mobile.close')} onClose={closeMobileSider} />
        ) : null}

        {/* Logo —— UI-12：原生 button，Enter/Space 天然可达 */}
        <button
          type="button"
          aria-label={t('nav.logo.aria')}
          data-testid="logo-home-button"
          onClick={() => nav(homePathForRole(user?.role))}
          style={siderLogoButtonStyle(collapsed, token.colorBorderSecondary)}
        >
          {/* BRAND（2026-11-02）：产品形象位使用狐狸图标（32px 尺寸下限）。 */}
          <BrandFox size={32} style={{ flexShrink: 0 }} />
          {!collapsed && (
            <Text
              strong
              style={{
                marginLeft: 10,
                fontSize: 15,
                color: token.colorText,
                whiteSpace: 'nowrap',
              }}
            >
              AutoCodeFlow
            </Text>
          )}
        </button>

        {!collapsed && (
          <SiderNavFilter
            value={filter.value}
            onChange={filter.onChange}
            navRef={navRef}
          />
        )}

        {/* UI-12：侧边栏菜单包进 navigation landmark 并命名，读屏可直达主导航 */}
        <MainLayoutSiderNav
          navRef={navRef}
          ariaLabel={t('nav.aria.main')}
          emptyText={t('palette.noResults')}
          isEmpty={siderEmpty}
          selectedKeys={selectedKey ? [selectedKey] : []}
          openKeys={menuOpenKeys}
          onOpenChange={menuOnOpenChange}
          items={menuItemsWithTooltip}
          onSelect={selectMenuItem}
        />

        {/* 侧边栏底部折叠按钮 */}
        {!isMobile && (
          <MainLayoutSiderFooter
            collapsed={collapsed}
            borderColor={token.colorBorderSecondary}
            iconColor={token.colorTextSecondary}
            t={t}
            onToggle={() => setCollapsed(!collapsed)}
          />
        )}
      </Sider>

      <Layout inert={drawerActive ? true : undefined} aria-hidden={drawerActive || undefined}>
        <Header
          className="acf-shell-header"
          style={{
            background: token.colorBgContainer,
            padding: '0 20px',
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            height: LAYOUT_TOKENS.headerHeight,
            position: 'sticky',
            top: 0,
            zIndex: 100,
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          {/* UI-09：移动端汉堡入口（≤768px 显示，桌面 display:none） */}
          <Button
            type="text"
            className="mobile-menu-toggle"
            aria-label={t(mobileSiderOpen ? 'nav.mobile.close' : 'nav.mobile.open')}
            aria-expanded={mobileSiderOpen}
            aria-controls="mobile-sider-drawer"
            data-testid="mobile-menu-toggle"
            icon={mobileSiderOpen ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />}
            onClick={() => setMobileSiderOpen((v) => !v)}
            style={{ fontSize: 18, color: token.colorTextSecondary }}
          />
          <Space size={12} className="header-breadcrumb">
            {/* P1-21：页面已自渲染语义面包屑时，头部自动面包屑不再重复显示 */}
            {showBreadcrumb && (
              <Breadcrumb items={breadcrumb.items} style={{ fontSize: 13 }} />
            )}
          </Space>

          <div className="header-controls">
            {/* Group 1: 全局「当前项目」上下文切换器 */}
            <Select
              className="header-project"
              data-testid="project-switcher"
              aria-label={t('projectCtx.aria')}
              showSearch
              optionFilterProp="label"
              value={projectId}
              onChange={(value: string) => setProjectId(value)}
              placeholder={t('projectCtx.placeholder')}
              options={projectSelectOptions}
            />

            {!isMobile && <HeaderDivider />}

            {/* Group 2: 搜索 / 外观 / 主题 / 语言（窄屏收纳进 header-more 下拉） */}
            <MainLayoutHeaderActions
              isMobile={isMobile}
              searchShortcutHint={SEARCH_SHORTCUT_HINT}
              themeMode={themeMode}
              currentLang={currentLang}
              moreMenuOpen={moreMenuOpen}
              onMoreMenuOpenChange={setMoreMenuOpen}
              moreTriggerRef={moreTriggerRef}
              onTogglePalette={() => setPaletteOpen((v) => !v)}
              onCycleTheme={cycleThemeMode}
              onToggleLanguage={handleLanguageToggle}
              appearanceSlot={appearanceSlot}
              t={t}
            />

            {!isMobile && <HeaderDivider />}

            {/* Group 3: 紧急停机闸 / 待办收件箱 / 通知铃 */}
            <div className="acf-header-group">
              {authToken && <KillSwitchHeaderControl />}
              <InboxBadge />
              <NotificationBell />
            </div>

            {!isMobile && <HeaderDivider />}

            {/* Group 4: 用户头像下拉 */}
            <Dropdown
              open={userMenuOpen}
              onOpenChange={setUserMenuOpen}
              menu={{ items: userMenuItems, onClick: handleUserMenu }}
              placement="bottomRight"
              trigger={['click']}
            >
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                aria-label={t('nav.userMenu.aria')}
                style={headerUserTriggerStyle(isMobile)}
                className="user-dropdown-trigger"
                data-testid="user-dropdown-trigger"
              >
                <Avatar
                  size={26}
                  style={{ ...HEADER_AVATAR_STYLE, backgroundImage: BRAND_GRADIENT }}
                >
                  {userAvatarText}
                </Avatar>
                <div className="header-user-meta" style={{ textAlign: 'left' }}>
                  <div
                    title={user?.username}
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      lineHeight: 1.2,
                      color: token.colorText,
                    }}
                  >
                    {userDisplayName}
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      lineHeight: 1.15,
                      color: token.colorTextSecondary,
                    }}
                  >
                    {userRoleLabel}
                  </div>
                </div>
              </button>
            </Dropdown>
          </div>
        </Header>

        {/* 全局工作区广播公告条：无公告或未登录返回 null（零高度、零 CLS），有活跃公告时贴顶呈现。 */}
        {authToken && <WorkspaceBroadcastBanners />}

        {/* UI-12：主内容 landmark——skip-link 的落点；tabIndex=-1 使其可编程聚焦但不进入 Tab 序列 */}
        <Content
          id="main-content"
          role="main"
          tabIndex={-1}
          className={fullBleed ? 'acf-content-fullbleed' : undefined}
          style={mainContentStyle(fullBleed, token.colorBgLayout)}
        >
          <Outlet />
        </Content>
      </Layout>

      {/* FEAT-09: 全局命令面板——⌘K/Ctrl+K 或头部搜索按钮唤起。 */}
      {paletteMounted && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            hotkeys={false}
            sidebarCollapsed={collapsed}
            onToggleSidebar={() => setCollapsed(!collapsed)}
            onToggleLanguage={handleLanguageToggle}
            onOpenShortcuts={() => setHelpOpen(true)}
          />
        </Suspense>
      )}

      {/* HOTKEY-01：快捷键速查 Modal——? / Shift+/ 唤起，Esc 关闭 */}
      {helpMounted && (
        <Suspense fallback={null}>
          <GlobalShortcutsCheatSheetModal
            open={helpOpen}
            onOpenChange={setHelpOpen}
            currentPathname={location.pathname}
            showAdminShortcuts={isAdmin}
            enableQuestionMarkTrigger={false}
          />
        </Suspense>
      )}

      {/* HOTKEY-01：右下角悬浮玻璃态 g-chord HUD（按 g 后展示可达跳转键） */}
      {gPending && <GoToChordHud isAdmin={isAdmin} t={t} />}

      {/* UI-09 / UI-12：移动端抽屉遮罩（≤768px 且抽屉展开时显示，点击收起） */}
      <button
        type="button"
        className="mobile-sider-mask"
        data-testid="mobile-sider-mask"
        aria-label={t('nav.mobile.mask.aria')}
        tabIndex={-1}
        style={{ border: 'none', padding: 0 }}
        onClick={closeMobileSider}
      />
    </Layout>
  );
}
