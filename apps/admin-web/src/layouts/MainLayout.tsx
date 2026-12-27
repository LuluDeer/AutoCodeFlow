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
  type ReactNode,
} from 'react';
import { Layout, Menu, Avatar, Dropdown, Typography, Space, theme, Button, Breadcrumb, Tooltip, Select } from 'antd';
import type { MenuProps } from 'antd';
import { message } from '../utils/toast';
import {
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  HomeOutlined,
  SearchOutlined,
  SunOutlined,
  MoonOutlined,
  DesktopOutlined,
  TranslationOutlined,
  MoreOutlined,
} from '@ant-design/icons';
import { Outlet, useNavigate, useLocation, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/auth';
import { getErrMsg } from '../utils/error';
import { authApi } from '../api/auth';
import { logoutRemote } from '../api/logout';
import { ROUTE_BY_PATH, homePathForRole } from '../routes/route-registry';
import { activeShellItem, buildShellMenu, SHELL_GROUP_KEYS, type MenuEntry } from './buildShellMenu';
import { siderFooterStyle } from './mainLayoutStyles';
// IA-V2：侧栏视觉微调只经此文件生效，不改 index.css（其他 agent 并行持有）。
import '../styles/nav-v2.css';
import './shellNavigation.css';
// WEB-2：命令面板/快捷键速查只在用户真的唤起时才需要——改成按需 chunk，
// 不再整块塞进 entry（首屏 24 个资源里少两个大依赖，HTTP/1.1 下少一波）。
const CommandPalette = lazy(() => import('../components/CommandPalette'));
// HOTKEY-01：全站快捷键（g 前缀跳转 + ? 速查 Modal）——在本壳层挂载一次
import useGlobalHotkeys, { getVisibleGoToHotkeys, type GoToHotkeyId } from '../hooks/useGlobalHotkeys';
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
import type { ThemeMode } from '../theme/store';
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
import { useProjectFilter, PROJECT_FILTER_ALL, PROJECT_FILTER_DEFAULT } from '../hooks/useProjectFilter';
import { projectsApi, type ProjectViewRow } from '../api/projects';
import { DEFAULT_PROJECT_ID } from '../constants/project';

const { Header, Sider, Content } = Layout;
const { Text } = Typography;
const DRAWER_FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// UI-03：折叠态与分组展开态持久化键（localStorage 直存——单布尔/字符串数组，
// 无需 zustand 重量级方案；key 命名对齐 autoflow-theme 惯例）
const SIDER_COLLAPSED_KEY = 'autoflow-sider-collapsed';
const MENU_OPEN_KEYS_KEY = 'autoflow-menu-open-keys';

// F-25（DEEP_REVIEW 0ef3bbe）：按平台动态显示搜索快捷键（Mac ⌘K / 其他 Ctrl K），
// 与 CommandPalette 实际监听的 metaKey||ctrlKey 保持一致。判定逻辑抽到
// layouts/shortcut-hint.ts 纯函数（双平台分支可单测——jsdom 只能覆盖其中一个）。
const SEARCH_SHORTCUT_HINT = searchShortcutHint(
  isMacPlatform(
    typeof navigator !== 'undefined' ? navigator.platform : '',
    typeof navigator !== 'undefined' ? navigator.userAgent : '',
  ),
);

/**
 * UI-12：壳层样式钩子。
 * - autoflow-layout：焦点环样式的作用域根（规则见 src/styles/a11y-focus.css）；
 * - a11y-skip-link：「跳到主要内容」链接，置于首个 Tab 位（样式同见该 CSS）。
 */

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
function useShellNavigation(items: MenuEntry[], pathname: string, collapsed: boolean, drawerActive: boolean) {
  const { selectedKey, selectedGroupKey } = activeShellItem(items, pathname);
  const groupKeys = items.filter((entry) => 'children' in entry).map((entry) => entry.key);
  // 初始化时角色可能未补齐：先读合法分组键，渲染时再与当前角色的可见组取交集。
  const [manual, setManual] = useState<string[]>(() => readMenuOpenKeys(SHELL_GROUP_KEYS, []));
  const [dismissed, setDismissed] = useState(false);
  const [popup, setPopup] = useState<string[]>([]);
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => { setDismissed(false); }, [pathname]);
  useEffect(() => { setPopup([]); }, [collapsed, pathname]);
  const auto = selectedGroupKey && !dismissed && !manual.includes(selectedGroupKey) ? selectedGroupKey : undefined;
  const openKeys = manual.filter((key) => groupKeys.includes(key));
  if (auto) openKeys.push(auto);
  const setOpenKeys = (keys: string[]) => {
    if (collapsed) return setPopup(keys);
    if (selectedGroupKey) setDismissed(!keys.includes(selectedGroupKey));
    const next = keys.filter((key) => key !== auto && groupKeys.includes(key));
    setManual(next);
    try {
      window.localStorage.setItem(MENU_OPEN_KEYS_KEY, JSON.stringify(next));
    } catch { /* 无存储权限时仅在会话内记忆 */ }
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
  return { navRef, selectedKey, openKeys: collapsed ? popup : openKeys, setOpenKeys };
}

// UI-02：主题三态切换按钮的图标/文案/aria 标签（light → dark → system 循环）
// UI-10：文案/aria 从 i18n key 取（aria 含当前态描述，随语言与主题态变化）
const THEME_BUTTON_META: Record<ThemeMode, { icon: ReactNode; labelKey: string; ariaKey: string }> = {
  light: { icon: <SunOutlined />, labelKey: 'nav.theme.light', ariaKey: 'nav.theme.light.aria' },
  dark: { icon: <MoonOutlined />, labelKey: 'nav.theme.dark', ariaKey: 'nav.theme.dark.aria' },
  system: { icon: <DesktopOutlined />, labelKey: 'nav.theme.system', ariaKey: 'nav.theme.system.aria' },
};


/**
 * P1-21（UX 审计）：哪些路由由页面自身通过 PageHeader 的 breadcrumb prop 渲染语义面包屑。
 * 头部自动面包屑只在页面"不自渲染"时显示，避免详情/编辑/新建页出现双面包屑。
 * （ExecutorDetailPage /executors/:id 现已自渲染「执行器列表 / appName」面包屑，
 * 头部自动面包屑只能取到 URL 段——顶栏暴露裸 UUID 且与页头名称两套矛盾，
 * 故同样交由页面自渲染。）
 */
export function pageSelfRendersBreadcrumb(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '') || '/';
  if (/^\/tasks\/new(\/|$)/.test(p)) return true;            // 新建任务
  if (/^\/tasks\/[^/]+\/edit(\/|$)/.test(p)) return true;     // 编辑任务
  if (/^\/tasks\/[^/]+\/executions\/[^/]+$/.test(p)) return true; // 执行详情
  if (/^\/tasks\/[^/]+$/.test(p)) return true;               // 任务详情
  if (/^\/applications\/[^/]+$/.test(p)) return true;         // 应用详情
  // R30/I11：员工详情页通过 PageHeader breadcrumb 自渲染「数字员工 / 员工名」。
  // 与其它详情页同口径交由页面自渲染，头部不再按 URL 段重复渲染（也避免暴露裸 ID）。
  if (/^\/employees\/[^/]+$/.test(p)) return true;            // 员工详情
  if (p === '/executors/install') return true;                // 安装向导
  // BREADCRUMB-01：执行器详情页自带语义面包屑。注意必须排在 install 之后
  // （install 同样是 /executors/ 的单段路径，先被上一条接住）。
  if (/^\/executors\/[^/]+$/.test(p)) return true;            // 执行器详情
  return false;
}

/** A11Y-P1：抽屉焦点环与 Esc/关闭焦点归还，外提避免撑大 MainLayout 函数体。 */
function useMobileDrawerA11y({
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
    const focusables = () => Array.from(
      sider?.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE) ?? [],
    ).filter((el) => el.getAttribute('aria-hidden') !== 'true');
    // 焦点进入/焦点环只在 ≤768px 真抽屉态生效；桌面 jsdom 仍保留 Esc 收起语义。
    if (drawerActive) {
      const nav = sider?.querySelector<HTMLElement>('[data-testid="mobile-sider-nav"]');
      const firstNav = nav?.querySelector<HTMLElement>(DRAWER_FOCUSABLE)
        ?? sider?.querySelector<HTMLElement>('[data-testid="mobile-sider-close"]');
      firstNav?.focus();
      if (!firstNav) sider?.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMobileSider();
        toggle?.focus();
        return;
      }
      if (!drawerActive || e.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) {
        e.preventDefault();
        sider?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const outside = !sider?.contains(active);
      if (e.shiftKey ? active === first || outside : active === last || outside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (toggle?.isConnected) toggle.focus();
    };
  }, [mobileSiderOpen, drawerActive, closeMobileSider]);
}

/** A11Y-P2：受控下拉关闭后把焦点归还触发器。 */
function useMenuReturnFocus(open: boolean, triggerRef: { current: HTMLButtonElement | null }) {
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) triggerRef.current?.focus();
    wasOpen.current = open;
  }, [open, triggerRef]);
}

function MobileDrawerClose({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <button
      type="button"
      data-testid="mobile-sider-close"
      aria-label={label}
      onClick={onClose}
      style={{
        position: 'absolute', top: 8, right: 8, zIndex: 1,
        width: 40, height: 40, border: 'none', background: 'transparent',
        color: 'var(--color-foreground)', cursor: 'pointer',
      }}
    >
      ×
    </button>
  );
}

/**
 * E 组 769–1024 审计：769–991 仍是桌面壳层，但 220px 侧栏把内容区压到 549px。
 * 用独立 matchMedia 在窄桌面自动折叠为 80px 图标栏（内容区约 689px），只改
 * 运行态、不写用户持久化偏好；离开窄桌面时恢复原偏好。移动抽屉（isMobile）
 * 不参与，保持 220px。外提 hook 也是 size-caps 的要求：MainLayout 函数体不能再长。
 */
function useAutoCollapseSider(
  isMobile: boolean,
  setCollapsedState: (value: boolean) => void,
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
        setCollapsedState(readCollapsedPreference());
      }
    };
    apply(mq.matches);
    const onChange = (e: MediaQueryListEvent) => apply(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [isMobile, setCollapsedState]);
}

/** HUD 展示的主干 g-chord 键序与 i18n 键（全部在预载 shell 单元内，零 CJK 字面量）。 */
const CHORD_HUD_META: Partial<Record<GoToHotkeyId, string>> = {
  workbench: 'nav.workbench',
  inbox: 'inbox.title',
  sops: 'nav.sops',
  tasks: 'nav.tasks',
  dashboard: 'nav.dashboard',
  orchestrationGraphs: 'nav.orchestrationGraphs',
  artifacts: 'nav.artifacts',
  employees: 'nav.employees',
};

const CHORD_HUD_KBD_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 18,
  height: 18,
  padding: '0 5px',
  borderRadius: 5,
  border: '1px solid var(--acf-color-border-strong)',
  borderBottomWidth: 2,
  background: 'var(--acf-color-surface-raised)',
  color: 'var(--acf-color-text)',
  fontFamily: 'var(--acf-font-family-mono)',
  fontSize: 11,
  fontWeight: 600,
  lineHeight: 1,
};

/** 右下角悬浮玻璃态 g-chord HUD（仅在 gPending 为真时挂载，自动尊重 reduced-motion）。 */
function GoToChordHud({ isAdmin, t }: { isAdmin: boolean; t: (key: string) => string }) {
  const items = getVisibleGoToHotkeys(isAdmin).filter((h) => Boolean(CHORD_HUD_META[h.id]));
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t('hotkeys.group.goto')}
      data-testid="goto-chord-hud"
      className="acf-motion-glass acf-motion-scale-in"
      style={{
        position: 'fixed',
        right: 20,
        bottom: 20,
        zIndex: 1050,
        pointerEvents: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        maxWidth: 'calc(100vw - 32px)',
        overflowX: 'auto',
        whiteSpace: 'nowrap',
        padding: '8px 14px',
        borderRadius: 999,
        boxShadow: 'var(--acf-polish-overlay-shadow, var(--acf-shadow-3))',
        color: 'var(--acf-color-text)',
        fontSize: 12,
      }}
    >
      <kbd
        style={{
          ...CHORD_HUD_KBD_STYLE,
          background: 'var(--acf-color-accent-soft)',
          borderColor: 'var(--acf-color-accent-line)',
          color: 'var(--acf-color-link)',
          fontWeight: 700,
        }}
      >
        g
      </kbd>
      {items.map((h, idx) => (
        <span key={h.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {idx > 0 ? <span aria-hidden="true" style={{ color: 'var(--acf-color-text-tertiary)' }}>·</span> : null}
          <kbd style={CHORD_HUD_KBD_STYLE}>{h.secondKey}</kbd>
          <span style={{ color: 'var(--acf-color-text-secondary)', fontWeight: 500 }}>
            {t(CHORD_HUD_META[h.id]!)}
          </span>
        </span>
      ))}
    </div>
  );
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
  useAutoCollapseSider(isMobile, setCollapsedState);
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
  const helpMounted = useLazyMount(helpOpen);
  const handleToggleHelp = useCallback(() => setHelpOpen((v) => !v), []);
  // ⌘K 面板 / 速查 Modal 任一打开中：g 序列与 ? 一律忽略（hook 内另有输入态/弹层护栏）
  const isOverlayOpen = useCallback(() => paletteOpen || helpOpen, [paletteOpen, helpOpen]);
  const { gPending } = useGlobalHotkeys({ onToggleHelp: handleToggleHelp, isOverlayOpen, isAdmin });
  const { token } = theme.useToken();
  // UI-02：主题三态——mode 为用户意愿（按钮图标/文案随态变化）
  const themeMode = useThemeStore((s) => s.mode);
  const cycleThemeMode = useThemeStore((s) => s.cycleMode);
  const themeMeta = THEME_BUTTON_META[themeMode];
  const themeLabel = t(themeMeta.labelKey);
  const themeAria = t(themeMeta.ariaKey);

  // P1-2：全局「当前项目」上下文（四工作面共用 ?project= 参数，hook 内部读写 URL）。
  const { projectId, setProjectId } = useProjectFilter();
  // 切换器数据源：全量可见项目（后端按权限裁剪：ADMIN 全量，普通用户默认项目 ∪ 成员）。
  // 拉取失败不阻塞壳层——仅保留「全部 / 默认项目」两项降级渲染。
  const [projectOptions, setProjectOptions] = useState<ProjectViewRow[]>([]);
  useEffect(() => {
    let alive = true;
    projectsApi.list()
      .then((rows) => { if (alive) setProjectOptions(Array.isArray(rows) ? rows : []); })
      .catch(() => { /* 降级：见上注 */ });
    return () => { alive = false; };
  }, []);

  /**
   * P0-7（UX 审计）：界面语言。
   *
   * 从 i18n 实例读取**当前语言**（而不是自持 state）——语言可能来自
   * localStorage 的启动检测，若用 useState 初值会与实际生效语言不一致（例如
   * 英文用户看到按钮标着"中文"）。切换后 i18n.changeLanguage 触发重渲染，
   * `i18n.language` 随之更新，按钮文案与 aria 自动跟上。
   */
  const currentLang: 'zh' | 'en' = i18n.language === 'en' ? 'en' : 'zh';
  const handleLanguageToggle = () => {
    // 目标语言从 availableLanguages 推导（而不是写死 'en'/'zh'）：新增语言时
    // 只需改 i18n 模块一处，控件自动跟上，不会出现"注册了语言但切不到"。
    const codes = availableLanguages.map((l) => l.code);
    const idx = codes.indexOf(currentLang);
    const next = codes[(idx + 1) % codes.length] as 'zh' | 'en';
    void setLanguage(next).then(() => {
      // 切换后用**目标语言**播报结果。不能用渲染闭包里的 t（它绑定切换前的
      // 语言，toast 会显示旧语言）；直接读 i18n 实例，此刻已指向新语言。
      message.success(
        i18n.t('nav.lang.switched', { label: i18n.t(`nav.lang.${next}`) }),
      );
    });
  };

  // R5: 登录响应只含 token，role 需从 GET /auth/profile 补齐。
  // 覆盖两种场景：刚登录（store 里 user 为空）+ 旧 localStorage 会话（user 无 role）。
  // F-13（DEEP_REVIEW 0ef3bbe）：修复无限请求循环。旧 deps 含整个 `user` 对象，
  // 而 effect 内 setUser(me) 会让 user 引用变化 → effect 重跑 → 再请求；若
  // /auth/profile 不返回 role 即死循环。现 deps 只收 `user?.role`（布尔门槛，
  // setUser 不改 role 就不再触发），并加 in-flight ref 防并发重复请求。
  const profileInflight = useRef(false);
  useEffect(() => {
    if (user?.role) return;
    if (profileInflight.current) return;
    profileInflight.current = true;
    authApi
      .me()
      .then((me) => setUser(me))
      .catch((err: unknown) => {
        // UX-07（本轮体验审查）：此前是 `.catch(() => undefined)`——失败被完全
        // 吞掉，role 保持 undefined，而 RequireAdmin 只有「转圈」一种呈现，
        // 于是管理员刷新 /users、/audit 时若 profile 失败就**永久转圈**（无提示
        // 无重试，只能改地址栏离开）。现把失败如实记录，交由 RequireAdmin
        // 渲染错误态 + 重试。
        setProfileError(getErrMsg(err, t('requireAdmin.profileFail')));
      })
      .finally(() => {
        profileInflight.current = false;
      });
  }, [user?.role, setUser, setProfileError, t]);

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
        e.preventDefault();
        setPaletteOpen((v) => !v);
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
    menuItems, location.pathname, collapsed, drawerActive,
  );

  // Build breadcrumb items from the current path（UI-10：名称走 i18n key）
  // NAV-UNIFY：能精确命中注册表的路径段优先用 descriptor.labelKey（与菜单/面板同源）；
  // 动态段（:id）与未登记段才用下面这张段名表兜底，避免裸英文路径段。
  const ROUTE_NAMES: Record<string, string> = {
    dashboard: t('nav.dashboard'),
    applications: t('nav.applications'),
    tasks: t('nav.tasks'),
    'task-templates': t('nav.taskTemplates'),
    executions: t('nav.executions'),
    artifacts: t('nav.artifacts'),
    executors: t('nav.executors'),
    'executor-packages': t('nav.executorPackages'),
    registry: t('nav.registry'),
    users: t('nav.users'),
    notifications: t('nav.notifications'),
    audit: t('nav.audit'),
    projects: t('nav.projects'),
    settings: t('nav.settings'),
    sops: t('nav.sops'),
    'agent-sessions': t('nav.agents'),
    'agent-grants': t('nav.agentGrants'),
    capabilities: t('nav.capabilities'),
    'activation-stats': t('nav.activationStats'),
    workbench: t('nav.workbench'),
    governance: t('nav.group.quality'),
    'from-video': t('nav.fromVideo'),
    install: t('nav.executorInstall'),
    new: t('nav.new'),
    edit: t('nav.taskEdit'),
  };
  const pathSegments = location.pathname.split('/').filter(Boolean);
  // UIAUD-B1-P1-3：面包屑「首页」项不再是硬编码 /dashboard——原方案按角色分叉
  // （ADMIN→/dashboard、USER→/workbench），但 /dashboard 是运维视角、业务人员难懂；
  // Round4 起 homePathForRole 对全角色统一返回 /workbench（docs/POSITIONING.md 的
  // 业务入口），与登录后 RoleHomeRedirect / logo 点击同一份单一事实源。
  const breadcrumbItems = [
    { title: <Link to={homePathForRole(user?.role)} aria-label={t('nav.home')}><HomeOutlined /></Link> },
    ...pathSegments.map((seg, idx) => {
      const isLast = idx === pathSegments.length - 1;
      const path = '/' + pathSegments.slice(0, idx + 1).join('/');
      const descriptor = ROUTE_BY_PATH.get(path);
      const label = descriptor
        ? t(descriptor.labelKey)
        : ROUTE_NAMES[seg] || (seg.length <= 12 ? seg : `${seg.slice(0, 8)}…`);
      return isLast
        ? { title: label }
        : { title: <Link to={path}>{label}</Link> };
    }),
  ];

  const userMenuItems = [
    {
      key: 'info',
      label: (
        <div style={{ padding: '4px 0' }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>{user?.username || t('nav.user')}</div>
          <div style={{ fontSize: 12, color: token.colorTextTertiary }}>{user?.role === 'admin' ? t('nav.role.admin') : t('nav.role.user')}</div>
        </div>
      ),
      disabled: true,
    },
    { type: 'divider' as const },
    // W8：已移除「个人信息」死项——handleUserMenu 只处理 logout，原条目点击无任何行为
    {
      key: 'logout',
      icon: <LogoutOutlined />,
      label: t('nav.logout'),
      danger: true,
    },
  ];

  const handleUserMenu = async ({ key }: { key: string }) => {
    // UI-12：受控态下菜单项点击需显式收起（退出登录会跳路由，此处兜住其余分支）
    setUserMenuOpen(false);
    if (key === 'logout') {
      await logoutRemote();
      nav('/login');
    }
  };

  // 窄屏「更多」下拉：主题 / 语言 / 搜索三个次要控件的收纳位。
  // 菜单项保留原行为与可读标签；桌面端这些仍是顶栏直达按钮，不下沉。
  const handleMoreMenu = ({ key }: { key: string }) => {
    setMoreMenuOpen(false);
    if (key === 'theme') cycleThemeMode();
    else if (key === 'lang') handleLanguageToggle();
    else if (key === 'search') setPaletteOpen((v) => !v);
  };
  const moreMenuItems: MenuProps['items'] = [
    { key: 'theme', icon: themeMeta.icon, label: themeLabel },
    { key: 'lang', icon: <TranslationOutlined />, label: t(`nav.lang.${currentLang}`) },
    { key: 'search', icon: <SearchOutlined />, label: t('nav.search.aria') },
  ];

  // 折叠图标仍有提示；深链落在详情页时，父入口标为当前位置，而非详情页本身。
  const decorateItem = (item: MenuEntry) => ({
    ...item,
    'aria-current': item.key === selectedKey ? (item.key === location.pathname ? 'page' : 'location') : undefined,
    label: collapsed ? <Tooltip placement="right" title={item.label}>{item.label}</Tooltip> : item.label,
  });
  const menuItemsWithTooltip = menuItems.map((entry) => 'children' in entry
    ? { ...decorateItem(entry), children: entry.children.map(decorateItem) }
    : decorateItem(entry));

  return (
    // UI-09：mobile-sider-open 挂根 Layout——CSS 媒体查询据此滑入侧边栏并显示遮罩
    // UI-12：autoflow-layout 为焦点环样式的作用域根；skip-link 置于首位焦点
    <Layout
      className={['autoflow-layout', mobileSiderOpen ? 'mobile-sider-open' : ''].filter(Boolean).join(' ')}
      style={{ minHeight: '100vh' }}
    >
      {/* UI-12：跳转链接——键盘用户首个 Tab 即可跳过整条侧边栏导航
          （样式见 src/styles/a11y-focus.css，由 main.tsx 引入） */}
      <a href="#main-content" className="a11y-skip-link" tabIndex={drawerActive ? -1 : undefined} aria-hidden={drawerActive || undefined}>{t('nav.skipToContent')}</a>
      <Sider
        className="acf-nav-v2 acf-shell-sider"
        data-testid="mobile-sider"
        id="mobile-sider-drawer"
        role={drawerActive ? 'dialog' : undefined}
        aria-modal={drawerActive ? true : undefined}
        aria-label={drawerActive ? t('nav.aria.main') : undefined}
        aria-hidden={isMobile && !mobileSiderOpen ? true : undefined}
        inert={isMobile && !mobileSiderOpen ? true : undefined}
        tabIndex={drawerActive ? -1 : undefined}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        trigger={null}
        width={LAYOUT_TOKENS.siderWidth}
        // 窄桌面（769–991）由上方 matchMedia 自动折叠；80px 图标栏正好容纳
        // 32px 品牌图标 + 两侧各 24px padding，不挤成 64px 的贴边态。
        collapsedWidth={80}
        style={{
          background: token.colorBgContainer,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        {/* A11Y-P1：抽屉内显式关闭入口——Esc / 遮罩之外的键盘可达出口 */}
        {drawerActive ? <MobileDrawerClose label={t('nav.mobile.close')} onClose={closeMobileSider} /> : null}
        {/* Logo —— UI-12：原为裸 div + onClick（键盘不可达），改为原生 button，
            Enter/Space 天然可达，aria-label 提供读屏名称 */}
        <button
          type="button"
          aria-label={t('nav.logo.aria')}
          data-testid="logo-home-button"
          onClick={() => nav(homePathForRole(user?.role))}
          style={{
            width: '100%',
            height: LAYOUT_TOKENS.headerHeight,
            display: 'flex',
            alignItems: 'center',
            padding: collapsed ? '0 24px' : '0 20px',
            background: 'transparent',
            border: 'none',
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            cursor: 'pointer',
            transition: 'padding var(--motion-normal) var(--motion-easing)',
          }}
        >
          {/* BRAND（2026-11-02）：标志位从「绿渐变方块 + 闪电」换成**狐狸**。
              为什么换：闪电与六边形都不承担「这是我们的产品」那层语义——品牌文档
              §4 把形象分成两层，狐狸是产品形象（人看得见的地方），六边形 + 箭头
              是状态语汇（托盘/状态指示）。侧边栏是产品形象位，所以这里用狐狸；
              不垫深色底板也不垫品牌绿方块——狐狸是灰蓝头 + 淡紫身 + 白脸，
              浅底深底都立得住，垫底板反而让它变成一张「深色贴纸」（品牌文档实测）。
              32px 是狐狸的尺寸下限，不要再往小调。 */}
          <BrandFox size={32} style={{ flexShrink: 0 }} />
          {!collapsed && (
            <Text
              strong
              style={{ marginLeft: 10, fontSize: 15, color: token.colorText, whiteSpace: 'nowrap' }}
            >
              AutoCodeFlow
            </Text>
          )}
        </button>

        {/* UI-12：侧边栏菜单包进 navigation landmark 并命名，读屏可直达主导航 */}
        <nav ref={navRef} aria-label={t('nav.aria.main')} data-testid="mobile-sider-nav">
          <Menu
            className="acf-shell-menu"
            mode="inline"
            selectedKeys={selectedKey ? [selectedKey] : []}
            openKeys={openKeys}
            onOpenChange={setOpenKeys}
            items={menuItemsWithTooltip as MenuProps['items']}
            onClick={({ key }) => nav(key)}
            style={{ border: 'none' }}
          />
        </nav>

        {/* 侧边栏底部折叠按钮 —— UI-12：外层 div 的 onClick 与内层 Button 重复触发，
            去掉外层点击（仅作布局容器），可访问名与展开态收敛到 Button 上 */}
        {!isMobile && <div style={siderFooterStyle(collapsed, token.colorBorderSecondary)}>
          <Tooltip title={collapsed ? t('nav.sider.expand') : t('nav.sider.collapse')} placement="right">
            <Button
              type="text"
              data-testid="sider-toggle"
              aria-label={collapsed ? t('nav.sider.expand.aria') : t('nav.sider.collapse.aria')}
              aria-expanded={!collapsed}
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              style={{ fontSize: 15, color: token.colorTextSecondary }}
              onClick={() => setCollapsed(!collapsed)}
            >
              {!collapsed && t('nav.sider.collapse')}
            </Button>
          </Tooltip>
        </div>}
      </Sider>

      <Layout inert={drawerActive ? true : undefined} aria-hidden={drawerActive || undefined}>
        <Header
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
          {/* UI-09：移动端汉堡入口（≤768px 显示，桌面 display:none）——
              手机值班场景侧边栏抽屉化后的唯一导航开关 */}
          <Button
            type="text"
            className="mobile-menu-toggle"
            aria-label={mobileSiderOpen ? t('nav.mobile.close') : t('nav.mobile.open')}
            aria-expanded={mobileSiderOpen}
            aria-controls="mobile-sider-drawer"
            data-testid="mobile-menu-toggle"
            icon={mobileSiderOpen ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />}
            onClick={() => setMobileSiderOpen((v) => !v)}
            style={{ fontSize: 18, color: token.colorTextSecondary }}
          />
          <Space size={12} className="header-breadcrumb">
            {/* P1-21：页面已自渲染语义面包屑（PageHeader breadcrumb prop）时，
                头部自动面包屑不再重复显示，避免详情/编辑/新建页双面包屑。 */}
            {pathSegments.length > 1 && !pageSelfRendersBreadcrumb(location.pathname) && (
              <Breadcrumb items={breadcrumbItems} style={{ fontSize: 13 }} />
            )}
          </Space>

          <Space size={isMobile ? 2 : 4} className="header-controls">
            {/* P1-2：全局「当前项目」切换器——Dashboard / 任务 / 执行 / 应用四面共用
                ?project= 上下文。默认项目实体行从具体列表剔除：独立的「默认项目」选项
                表达「未分配 + 默认项目」合并视图（后端 "default" 字面量口径）。 */}
            <Select
              className="header-project"
              data-testid="project-switcher"
              aria-label={t('projectCtx.aria')}
              showSearch
              optionFilterProp="label"
              value={projectId}
              onChange={(value: string) => setProjectId(value)}
              placeholder={t('projectCtx.placeholder')}
              options={[
                { value: PROJECT_FILTER_ALL, label: t('projectCtx.all') },
                { value: PROJECT_FILTER_DEFAULT, label: t('projectCtx.default') },
                ...projectOptions
                  .filter((p) => p.id !== DEFAULT_PROJECT_ID)
                  .map((p) => ({ value: p.id, label: p.name })),
              ]}
            />

            {/* IA-HEADER：装饰性时钟与重复失败速览面板已移除；统一从 Inbox 进入待办/信号。 */}

            {/* UI-02：明暗主题切换——light → dark → system 三态循环，
                图标随当前态变化，aria-label 随态更新（可达性）。
                窄屏下沉「更多」下拉（见下方 header-more），桌面端直达。 */}
            {!isMobile && (
              <Tooltip title={t('nav.theme.tooltip', { label: themeLabel })}>
                <Button
                  type="text"
                  icon={themeMeta.icon}
                  aria-label={themeAria}
                  data-testid="theme-toggle"
                  style={{ fontSize: 16, color: token.colorTextSecondary }}
                  onClick={cycleThemeMode}
                />
              </Tooltip>
            )}

            {!isMobile && (
              <Suspense fallback={null}>
                <WorkspaceAppearancePopover />
              </Suspense>
            )}

            {/* P0-7（UX 审计）：界面语言切换入口。
                此前 i18n 基础设施完整（setLanguage / availableLanguages / en 按需
                分包 / 检测与持久化），但**全站零调用**——detectLanguage 只读
                localStorage，而没有任何 UI 能写入它，2300+ 行英文词条是死代码，
                英文用户永远看不到英文界面。此处按主题切换同款形态补上入口。
                aria 随当前语言变化（读屏可播报），tooltip 说明点击行为。 */}
            {!isMobile && (
              <Tooltip title={t('nav.lang.tooltip', { label: t(`nav.lang.${currentLang}`) })}>
                <Button
                  type="text"
                  icon={<TranslationOutlined />}
                  aria-label={t('nav.lang.switch.aria', { label: t(`nav.lang.${currentLang}`) })}
                  data-testid="lang-toggle"
                  style={{ fontSize: 16, color: token.colorTextSecondary }}
                  onClick={handleLanguageToggle}
                />
              </Tooltip>
            )}

            {/* FEAT-09: 全局搜索入口——点击行为与 ⌘K/Ctrl+K 一致（再按切换）
                F-25（DEEP_REVIEW 0ef3bbe）：tooltip 按平台动态显示 ⌘K / Ctrl K。
                窄屏下沉「更多」下拉，桌面端直达。 */}
            {!isMobile && (
              <Tooltip title={SEARCH_SHORTCUT_HINT}>
                <Button
                  type="text"
                  icon={<SearchOutlined />}
                  aria-label={t('nav.search.aria')}
                  style={{ fontSize: 16, color: token.colorTextSecondary }}
                  onClick={() => setPaletteOpen((v) => !v)}
                />
              </Tooltip>
            )}

            {/* 375 头部收敛：窄屏把上述三个次要控件汇成一个「更多」下拉；
                下拉内条目保留图标 + 可读标签，键盘可 Tab 聚焦、Enter 展开。 */}
            {isMobile && (
              <Dropdown
                open={moreMenuOpen}
                onOpenChange={setMoreMenuOpen}
                menu={{ items: moreMenuItems, onClick: handleMoreMenu }}
                placement="bottomRight"
                trigger={['click']}
              >
                <Button
                  ref={moreTriggerRef}
                  type="text"
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  aria-label={t('nav.more.aria')}
                  data-testid="header-more"
                  icon={<MoreOutlined />}
                  style={{ fontSize: 16, color: token.colorTextSecondary }}
                />
              </Dropdown>
            )}

            {/* F-24（DEEP_REVIEW 0ef3bbe）：原帮助按钮无 onClick（纯摆设、有 aria-label 却无行为），
                且项目无文档/关于落地页——按评审建议移除该占位按钮，避免误导。 */}

            {/* UI-19：全局紧急熔断开关——仅已登录态渲染；内部自持 15s 静默轮询与 fail-open，
                桌面/移动端均自适应（非拉闸态对普通用户隐藏，零视觉噪音）。 */}
            {authToken && <KillSwitchHeaderControl />}

            {/* IA-HEADER：InboxBadge（ADMIN 待办总入口）对全角色显示；
                R359 通知铃 = 用户收件箱（Badge 未读 + Dropdown），与 InboxBadge 并存不互替。 */}
            <InboxBadge />
            <NotificationBell />

            {/* 用户头像下拉 */}
            <Dropdown
              open={userMenuOpen}
              onOpenChange={setUserMenuOpen}
              menu={{ items: userMenuItems, onClick: handleUserMenu }}
              placement="bottomRight"
              trigger={['click']}
            >
              {/* UI-12：触发器原为 <Space>（div）——非可聚焦元素，键盘用户根本打不开
                  用户菜单。改为原生 button：可 Tab 聚焦、Enter/Space 激活，
                  并用 aria-haspopup/aria-expanded 向读屏播报菜单展开态 */}
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                aria-label={t('nav.userMenu.aria')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: isMobile ? 4 : 8,
                  cursor: 'pointer',
                  padding: isMobile ? '4px 4px' : '4px 8px',
                  borderRadius: 8,
                  border: 'none',
                  background: 'transparent',
                  transition: 'background var(--motion-normal) var(--motion-easing)',
                }}
                className="user-dropdown-trigger"
                data-testid="user-dropdown-trigger"
              >
                <Avatar
                  size={30}
                  style={{ background: BRAND_GRADIENT, fontSize: 13, flexShrink: 0 }}
                >
                  {user?.username?.[0]?.toUpperCase() || 'U'}
                </Avatar>
                {/* 窄屏隐藏用户名/角色文本（账号信息仍在下拉菜单内可读），
                    触发器保留头像 + aria-label，键盘可达不受影响。 */}
                <div className="header-user-meta" style={{ lineHeight: 1.3 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: token.colorText }}>{user?.username || t('nav.user')}</div>
                  <div style={{ fontSize: 11, color: token.colorTextSecondary }}>{user?.role === 'admin' ? t('nav.role.admin') : t('nav.role.user')}</div>
                </div>
              </button>
            </Dropdown>
          </Space>
        </Header>

        {/* 全局工作区广播公告条：无公告或未登录返回 null（零高度、零 CLS），有活跃公告时贴顶呈现。 */}
        {authToken && <WorkspaceBroadcastBanners />}

        {/* UI-12：主内容 landmark——skip-link 的落点；tabIndex=-1 使其可编程聚焦
            但不进入 Tab 序列 */}
        <Content id="main-content" role="main" tabIndex={-1}
          style={{
            padding: '20px 24px',
            background: token.colorBgLayout,
            minHeight: `calc(100vh - ${LAYOUT_TOKENS.headerHeight}px)`,
            overflow: 'auto',
          }}
        >
          <Outlet />
        </Content>
      </Layout>

      {/* FEAT-09: 全局命令面板——⌘K/Ctrl+K 或头部搜索按钮唤起。
          首次打开前不挂载（保持 lazy chunk 按需分包），首次打开后保活让 AntD 播放平滑关闭动效。 */}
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

      {/* HOTKEY-01：快捷键速查 Modal——? / Shift+/ 唤起，Esc 关闭（useLazyMount 保留退场动画） */}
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

      {/* UI-09：移动端抽屉遮罩（≤768px 且抽屉展开时显示，点击收起）
          UI-12：原为裸 div + onClick（键盘不可达），改为原生 button——可聚焦、
          Enter 收起抽屉；Esc 收起与焦点归还见上方 keydown effect */}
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
