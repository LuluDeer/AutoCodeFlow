/**
 * FEAT-09: 全局搜索 / 命令面板（⌘K / Ctrl+K 唤起），MainLayout 全局挂载。
 *
 * ── 数据契约（四路并行、防抖 300ms、序号守卫） ──────────────────────────────
 *   任务      GET /tasks?page=1&pageSize=50&q=<kw>         → PageResult<Task>
 *             q 为后端 ILIKE %kw% 参数，匹配**任务名 OR 描述**
 *             （task.service.ts），服务端先过滤出一页候选，前端再做一次
 *             客户端兜底包含匹配；
 *   执行器    GET /executors                                → Executor[]
 *             无搜索参数、无分页（全量数组）；
 *   应用      GET /applications                             → Application[]
 *             无搜索参数（全量数组）；
 *   执行记录  GET /tasks/executions/all?page=1&pageSize=20&taskName=<kw>
 *             taskName 为后端 ILIKE %kw% 模糊参数（含 LIKE 元字符转义），
 *             服务端先过滤出候选，客户端再按 taskName/id 包含匹配后截断前 5 条，
 *             直达 /tasks/:taskId/executions/:execId。
 *
 * ── 取舍说明（README 注） ───────────────────────────────────────────────────
 * 搜索实现是"客户端包含匹配（小写化）已返回页数据"，并非后端全文检索：
 *   - tasks 与 executions 两个分组走服务端预过滤（q / taskName ILIKE 各预
 *     过滤一页候选，50 / 20 条），执行器与应用则拉全量后前端过滤；
 *   - 已知局限：执行器/应用数量增长后全量拉取变贵；tasks、executions 命中数
 *     超过一页时只能搜到首页候选。
 * 未来服务端搜索升级点：executors/applications 端点补 ?name= 模糊参数、tasks
 * 换数据库全文索引/pg_trgm——请求改为透传关键词即可，本组件 UI/分组/键盘导航
 * 均无需变动。（executions 已于本轮完成该升级。）
 *
 * ── 交互 ───────────────────────────────────────────────────────────────────
 *   ⌘K / Ctrl+K window keydown 全局唤起/再按切换（焦点在输入框内同样生效）；
 *   Esc 关闭（Modal keyboard 默认行为）；↑↓ 循环选择 + Enter 跳转详情：
 *   任务 → /tasks/:id，执行器 → /executors/:id，应用 → /applications/:id，
 *   执行记录 → /tasks/:taskId/executions/:execId（取最近执行）。
 *   无权限页面跳转后由既有路由守卫（RequireAdmin 等）兜底，本组件不判角色。
 *
 * ── UI-11 动作区（计划书 §6.3：新建任务/触发/暂停） ─────────────────────────
 *   在四搜索分组之前渲染「操作」分组（始终可见、不参与关键词过滤，保证零输入
 *   即可键盘直达）：
 *   - 静态动作：新建任务 → /tasks/new（路由已存在）；创建应用 → /applications
 *     （无独立创建路由，ApplicationListPage 内 Modal 创建，跳列表页引导；
 *     isAdmin 门控——普通用户该写面后端全链 @Roles(ADMIN)，隐藏优于 403）；
 *   - 任务行内动作：搜索命中任务后，每个任务条目按 status 动态附「触发」
 *     （active/paused 均可，对齐 TaskListPage 不限 status）+「暂停」（active）
 *     或「恢复」（paused）——POST /tasks/:id/trigger|pause|resume，失败 toast
 *     走 getErrMsg（与列表页同语义），成功 message 提示并跳任务详情。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import PaletteGroupTruncationHint from './PaletteGroupTruncationHint';
import { PaletteCandidateTruncation, PaletteRetry } from './PaletteResultNotices';
import type { TFunction } from 'i18next';
import '../i18n';
import '../styles/ux-command-palette.css';
import { Input, Modal, Typography, theme } from 'antd';
import { message } from '../utils/toast';
import { selectResolvedTheme, useThemeStore } from '../theme/store';
import type { InputRef } from 'antd';
import {
  AppstoreOutlined,
  AuditOutlined,
  BellOutlined,
  ClusterOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  HomeOutlined,
  LoadingOutlined,
  MailOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SettingOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { tasksApi } from '../api/tasks';
import { useAuthStore, isAdminUser } from '../store/auth';
import { showApiError } from '../utils/error';
import { useDebounce } from '../hooks/useDebounce';
import {
  applyEntryBudget,
  computeSections,
  GROUP_ORDER,
  IDLE_RESULTS,
  WORKSPACE_ENTITY_KINDS,
} from './palette-sections';
import { resolvePaletteInput } from './command-palette-mode';
import { nextQuickOpenAction } from './command-palette-freshness';
import { isEditableTarget, isInsideOverlay } from '../hooks/useGlobalHotkeys';
import {
  getWorkspacePaletteLabels,
  PALETTE_GROUP_ICON,
  renderSnippetHighlight,
  resolveGroupTitle,
  resolvePaletteTarget,
} from './palette-workspace-sources';
import { useExtraCommandPaletteItems } from './command-palette-sources/useExtraCommandPaletteItems';
import {
  PaletteHighlightText,
  clearRecentVisits,
  readRecentVisits,
  recordRecentVisit,
  type PaletteRecentEntry,
} from './command-palette-sources/palette-highlight';
import { PalettePreviewPane } from './command-palette-sources/PalettePreviewPane';
import {
  PaletteGroupHeader,
  PaletteRecentBlock,
  PaletteWorkspaceBlock,
  buildActivePalettePreview,
  buildPaletteRenderBlocks,
  buildWorkspaceCommands,
  flattenPaletteRenderBlocks,
  type WorkspaceCommand,
} from './command-palette-sources/PaletteSpecialBlocks';
import {
  usePaletteEntitySearch,
  usePaletteKeyboard,
} from './command-palette-sources/usePaletteKeyboard';
import CommandPaletteFacetBar, {
  FacetedResultsBlock,
  extractFacetKeywords,
  hasFacetToken,
  sanitizeFacetedRoute,
  toRecentEntityKind,
  useFacetedPaletteSearch,
  type FacetedSearchItem,
} from './CommandPaletteFacetBar';
import { paletteRoutes } from '../routes/route-registry';
import type {
  EntityKind,
  EntityResultsKind,
  PaletteItem,
  TaskActionKind,
  StaticAction,
  Section,
} from './palette-sections';

const { Text } = Typography;

/** tasks 列表单页条数：后端 name ILIKE 预过滤后的候选池 */
const TASK_PAGE_SIZE = 50;
/** 执行记录候选池条数（服务端按 taskName ILIKE 预过滤后取一页，组内再截断到 5） */
const EXECUTION_PAGE_SIZE = 20;
/** 输入防抖毫秒数 */
const DEBOUNCE_MS = 300;

/**
 * UI-12：无障碍锚点常量。
 * - DIALOG_TITLE：弹层可访问名（antd Modal 自身已渲染 role="dialog" + aria-modal="true"，
 *   但 closable 且无 title 时 dialog 无名——用仅读屏可见的标题补 aria-labelledby）；
 * - LISTBOX_ID / OPTION_ID 前缀：组合框（combobox）与列表（listbox）的关联，
 *   供 aria-controls / aria-activedescendant 指向，键盘上下键的移动要能被读屏播报。
 */
const LISTBOX_ID = 'command-palette-listbox';
const OPTION_ID_PREFIX = 'command-palette-option-';
/** 仅读屏可见（视觉上不占版面） */
const SR_ONLY_STYLE: React.CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  borderWidth: 0,
};

const TASK_ACTION_ICON: Record<TaskActionKind, ReactNode> = {
  trigger: <ThunderboltOutlined />,
  pause: <PauseCircleOutlined />,
  resume: <PlayCircleOutlined />,
};

const TASK_ACTION_LABEL_KEY: Record<TaskActionKind, string> = {
  trigger: 'palette.action.trigger',
  pause: 'palette.action.pause',
  resume: 'palette.action.resume',
};

const STATIC_KINDS = new Set<EntityKind>(['action', 'page']);

const getStaticActions = (t: TFunction, isAdmin: boolean): StaticAction[] => [
  {
    key: 'action-new-task',
    id: 'new-task',
    title: t('palette.action.createTask'),
    // UX-AUDIT：业务用户在 /tasks/new 的提交是禁用死按钮——直接送他们去工作台。
    description: t(isAdmin ? 'palette.action.createTaskDesc' : 'palette.action.createViaWorkbench'),
    to: isAdmin ? '/tasks/new' : '/workbench',
    icon: <PlusOutlined />,
  },
  {
    key: 'action-new-application',
    id: 'new-application',
    title: t('palette.action.createApp'),
    description: t('palette.action.createAppDesc'),
    to: '/applications',
    adminOnly: true,
    icon: <AppstoreOutlined />,
  },
];

/**
 * P1-6 / UX-AUDIT：静态页面导航由共享路由注册表派生（routes/route-registry.ts）。
 * 侧栏与命令面板的消费方同读一份 adminOnly 口径，杜绝「侧栏能点、面板撞 403」。
 */
const PAGE_NAV_ICON: Record<string, ReactNode> = {
  '/dashboard': <HomeOutlined />,
  '/tasks': <ThunderboltOutlined />,
  '/task-templates': <FileTextOutlined />,
  '/artifacts': <FolderOpenOutlined />,
  '/executions': <HistoryOutlined />,
  '/executors': <ClusterOutlined />,
  '/executor-packages': <DatabaseOutlined />,
  '/applications': <AppstoreOutlined />,
  '/registry': <DatabaseOutlined />,
  '/users': <UserOutlined />,
  '/projects': <TeamOutlined />,
  '/audit': <AuditOutlined />,
  '/capabilities': <SafetyCertificateOutlined />,
  '/activation-stats': <DashboardOutlined />,
  '/notifications': <BellOutlined />,
  '/settings': <SettingOutlined />,
  '/sops': <FileTextOutlined />,
  '/agent-sessions': <RobotOutlined />,
  '/agent-grants': <SafetyCertificateOutlined />,
  '/workbench': <AppstoreOutlined />,
  '/inbox': <MailOutlined />,
};

/** ⌘K 打开时后台预取静态命令的搜索索引：微任务执行、不请求网络、不触碰焦点。 */
function useWarmSearchIndex(open: boolean, isAdmin: boolean, t: TFunction) {
  const ref = useRef(new Map<string, string>());
  useEffect(() => {
    if (!open) return;
    const warm = () => {
      const index = new Map<string, string>();
      for (const a of getStaticActions(t, isAdmin)) {
        index.set(`action:${a.id}`, `${a.title} ${a.description}`.toLowerCase());
      }
      for (const r of paletteRoutes(isAdmin)) {
        index.set(`page:${r.path}`, `${t(r.labelKey)} ${t(r.descriptionKey)}`.toLowerCase());
      }
      ref.current = index;
    };
    const timer = window.setTimeout(warm, 0);
    return () => window.clearTimeout(timer);
  }, [open, isAdmin, t]);
  return ref;
}

const getPageNavActions = (t: TFunction, isAdmin: boolean): StaticAction[] =>
  paletteRoutes(isAdmin).map((route) => ({
    key: `nav-${route.path.slice(1)}`,
    id: `nav-${route.path.slice(1)}`,
    title: t(route.labelKey),
    description: t(route.descriptionKey),
    to: route.path,
    adminOnly: route.adminOnly,
    icon: PAGE_NAV_ICON[route.path] ?? <HomeOutlined />,
  }));

const WIDE_PALETTE_QUERY = '(min-width: 768px)';

/** 桌面宽屏（≥768px）检测：扩宽至 720px 并启用右侧预览分栏；窄屏保持单列。 */
function useWidePalette(): boolean {
  const [isWide, setIsWide] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    if (typeof window.matchMedia === 'function') {
      return window.matchMedia(WIDE_PALETTE_QUERY).matches;
    }
    return window.innerWidth >= 768;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(WIDE_PALETTE_QUERY);
    setIsWide(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setIsWide(e.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return isWide;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * 是否由本组件监听 ⌘K/Ctrl+K（默认 true，独立挂载/单测用）。
   *
   * WEB-2：MainLayout 现在把本组件改成「打开才挂载的 lazy chunk」，而 ⌘K
   * 必须在组件**挂载之前**就能唤起它——于是热键监听上移到 MainLayout，
   * 这里传 false 避免双监听（两个监听器会互相 toggle 成空操作）。
   */
  hotkeys?: boolean;
  /** 壳层侧边栏当前折叠态（用于切换侧边栏工作区命令的图标与文案） */
  sidebarCollapsed?: boolean;
  /** 切换壳层侧边栏折叠态 */
  onToggleSidebar?: () => void;
  /** 切换界面语言（缺省时由面板内部直接走 setLanguage 兜底） */
  onToggleLanguage?: () => void;
  /** 打开全局快捷键速查 Modal（?） */
  onOpenShortcuts?: () => void;
}

export default function CommandPalette({
  open,
  onOpenChange,
  hotkeys = true,
  sidebarCollapsed = false,
  onToggleSidebar,
  onToggleLanguage,
  onOpenShortcuts,
}: CommandPaletteProps) {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const { token } = theme.useToken();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const setThemeMode = useThemeStore((s) => s.setMode);
  const user = useAuthStore((s) => s.user);
  /** R5 角色门控：admin-only 静态动作/行内动作按此出键（对齐 ApplicationListPage） */
  const isAdmin = isAdminUser(user);
  const isWide = useWidePalette();
  const searchIndexRef = useWarmSearchIndex(open, isAdmin, t);
  const workspaceLabels = useMemo(() => getWorkspacePaletteLabels(i18n.language, t), [i18n.language, t]);
  const sessionTitlesRef = useRef<Promise<Map<string, string>> | null>(null);
  const [keyword, setKeyword] = useState('');
  // R89-C1：`>` 前缀 = 命令模式（只筛命令、不跑实体搜索）；其余 = 搜索模式（与既有完全一致）。
  const paletteInput = useMemo(() => resolvePaletteInput(keyword), [keyword]);
  const isCommandMode = paletteInput.mode === 'command';
  const debouncedKeyword = useDebounce(isCommandMode ? '' : keyword, DEBOUNCE_MS);
  const [recentEntries, setRecentEntries] = useState<PaletteRecentEntry[]>(() =>
    readRecentVisits(user?.id, isAdmin),
  );
  /** UX-AUDIT：加载失败后手动重试的触发键（递增即重跑四路请求）。 */
  const [retryToken, setRetryToken] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  /** UI-11 行内动作在途 id（触发/暂停/恢复 loading 态，与 TaskListPage togglingId 同语义） */
  const [actingKey, setActingKey] = useState<string | null>(null);
  const inputRef = useRef<InputRef>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const needsFocus = useRef(false);

  const focusSearch = useCallback(() => {
    const input = inputRef.current?.input;
    if (openRef.current && needsFocus.current && input?.isConnected) {
      input.focus();
      needsFocus.current = document.activeElement !== input;
    }
  }, []);

  const attachInput = useCallback(
    (ref: InputRef | null) => {
      inputRef.current = ref;
      // A Portal may attach after the open effect. Wait for this commit, not an arbitrary timer.
      if (ref) queueMicrotask(focusSearch);
    },
    [focusSearch],
  );

  const isFacetedQuery = !isCommandMode && hasFacetToken(debouncedKeyword);
  const faceted = useFacetedPaletteSearch(debouncedKeyword, retryToken, open);
  const { results, totals, resetEntitySearch } = usePaletteEntitySearch({
    debouncedKeyword,
    retryToken,
    taskPageSize: TASK_PAGE_SIZE,
    executionPageSize: EXECUTION_PAGE_SIZE,
    sessionTitlesRef,
  });

  // 每次打开重置为全新搜索，并使上一轮在途请求失效
  useEffect(() => {
    if (!open) {
      sessionTitlesRef.current = null;
      return;
    }
    resetEntitySearch();
    setKeyword('');
    setActiveIndex(0);
    setRecentEntries(readRecentVisits(user?.id, isAdmin));
  }, [open, user?.id, isAdmin, resetEntitySearch]);

  const focusCycle = useRef(0);
  useLayoutEffect(() => {
    if (!open) return;
    const cycle = focusCycle.current + 1;
    focusCycle.current = cycle;
    const trigger = document.activeElement;
    needsFocus.current = true;
    focusSearch();
    // Closing may unmount the lazy palette. Restore after this commit has released
    // the dialog's focus trap; a rapid reopen invalidates the old restoration.
    return () => {
      needsFocus.current = false;
      queueMicrotask(() => {
        if (
          cycle === focusCycle.current &&
          trigger instanceof HTMLElement &&
          trigger !== document.body &&
          trigger.isConnected
        ) {
          trigger.focus();
        }
      });
    };
  }, [open, focusSearch]);

  /** 手动重试：只重跑当前关键词的四路请求，不清空输入。 */
  const retrySearch = useCallback(() => setRetryToken((n) => n + 1), []);

  const kwLower = isCommandMode
    ? paletteInput.query.trim().toLowerCase()
    : debouncedKeyword.trim().toLowerCase();
  const facetedKeywords = useMemo(
    () => faceted.parsedFacets?.keywords?.trim() || extractFacetKeywords(keyword),
    [faceted.parsedFacets?.keywords, keyword],
  );
  const staticFilterLower = isFacetedQuery
    ? extractFacetKeywords(debouncedKeyword).toLowerCase()
    : kwLower;

  /** UI-11 静态动作按角色过滤（admin-only 项对普通用户隐藏，优于跳转后 403） */
  const visibleActions = useMemo(
    () => getStaticActions(t, isAdmin).filter((a) => !a.adminOnly || isAdmin),
    [isAdmin, t],
  );

  // R89-C1 命令模式：按命令词筛选静态动作（操作分组平时不参与关键词过滤，命令模式要筛）。
  const commandActions = useMemo(() => {
    if (!isCommandMode) return visibleActions;
    const q = paletteInput.query.trim().toLowerCase();
    if (!q) return visibleActions;
    return visibleActions.filter((a) => (a.title + ' ' + a.description).toLowerCase().includes(q));
  }, [isCommandMode, paletteInput.query, visibleActions]);

  // P1-6：静态页面导航——角色过滤后始终出现在「管理页面」分组；
  // 有关键词时再按标题/描述客户端包含匹配收窄，零输入时列出全部可达页面。
  const extraPageItems = useExtraCommandPaletteItems();
  const pageNavActions = useMemo(() => {
    if (isFacetedQuery && !staticFilterLower) return [];
    const base = getPageNavActions(t, isAdmin);
    const seenTo = new Set(base.map((a) => a.to));
    const merged = [
      ...base,
      ...extraPageItems.filter((a) => !seenTo.has(a.to) && (!a.adminOnly || isAdmin)),
    ];
    if (!staticFilterLower) return merged;
    return merged.filter((a) => {
      const hay =
        searchIndexRef.current.get(`page:${a.to ?? ''}`) ?? `${a.title} ${a.description}`.toLowerCase();
      return hay.includes(staticFilterLower);
    });
  }, [isAdmin, t, staticFilterLower, isFacetedQuery, extraPageItems, searchIndexRef]);

  // 单一模型：稳定 id 去重 + 全面板上限 120 + 常用命令白名单；分组偏移同步重算。
  const sections = useMemo<Section[]>(
    () =>
      applyEntryBudget(
        computeSections({
          results: isCommandMode ? IDLE_RESULTS : results,
          kwLower,
          visibleActions: isCommandMode ? commandActions : visibleActions,
          pageNavActions: isCommandMode ? [] : pageNavActions,
          workspaceLabels,
        }),
      ),
    [
      results,
      kwLower,
      visibleActions,
      pageNavActions,
      workspaceLabels,
      isCommandMode,
      commandActions,
    ],
  );

  const highlightQuery = keyword.trim();
  const showRecentSection = !isCommandMode && !kwLower && recentEntries.length > 0;

  /** 高频工作区命令：主题 / 侧边栏 / 语言 / 快捷键速查 / 新建工作台会话。 */
  const workspaceCommands = useMemo<WorkspaceCommand[]>(
    () =>
      buildWorkspaceCommands({
        t,
        i18n,
        resolvedTheme,
        setThemeMode,
        sidebarCollapsed,
        onToggleSidebar,
        onToggleLanguage,
        onOpenShortcuts,
        navigate: nav,
      }),
    [
      i18n,
      nav,
      onOpenShortcuts,
      onToggleLanguage,
      onToggleSidebar,
      resolvedTheme,
      setThemeMode,
      sidebarCollapsed,
      t,
    ],
  );

  const filteredWorkspaceCommands = useMemo(() => {
    if (!staticFilterLower) return workspaceCommands;
    return workspaceCommands.filter((cmd) =>
      `${cmd.title} ${cmd.description} ${cmd.keywords}`.toLowerCase().includes(staticFilterLower),
    );
  }, [workspaceCommands, staticFilterLower]);

  const renderBlocks = useMemo(
    () =>
      buildPaletteRenderBlocks({
        isFacetedQuery,
        facetedOk: faceted.status === 'ok',
        facetedItems: faceted.items,
        sections,
        results: isCommandMode ? IDLE_RESULTS : results,
        showRecentSection,
        recentEntries: isCommandMode ? [] : recentEntries,
        filteredWorkspaceCommands,
      }),
    [
      isFacetedQuery,
      faceted.status,
      faceted.items,
      sections,
      results,
      showRecentSection,
      recentEntries,
      filteredWorkspaceCommands,
      isCommandMode,
    ],
  );

  const { flatItems, groupStarts } = useMemo(
    () => flattenPaletteRenderBlocks(renderBlocks, isCommandMode ? IDLE_RESULTS : results),
    [renderBlocks, results, isCommandMode],
  );

  const safeActiveIndex = flatItems.length > 0 ? Math.min(activeIndex, flatItems.length - 1) : 0;

  useEffect(() => {
    if (flatItems.length === 0 && activeIndex !== 0) {
      setActiveIndex(0);
    } else if (flatItems.length > 0 && activeIndex >= flatItems.length) {
      setActiveIndex(flatItems.length - 1);
    }
  }, [flatItems.length, activeIndex]);

  const go = useCallback(
    (kind: EntityKind, item: PaletteItem) => {
      const target = resolvePaletteTarget(kind, item);
      setRecentEntries(
        recordRecentVisit(
          user?.id,
          {
            key: `${kind}:${item.id}`,
            kind,
            id: item.id,
            title: item.title,
            description: item.description,
            to: target,
          },
          isAdmin,
        ),
      );
      nav(target);
      onOpenChange(false);
    },
    [nav, onOpenChange, user?.id, isAdmin],
  );

  /** UI-11 静态动作执行：按预置路由跳转（仅记录管理页面访问，操作组始终置顶不重复记） */
  const runStaticAction = useCallback(
    (action: StaticAction, kind: EntityKind = 'action') => {
      if (kind === 'page' && action.to) {
        setRecentEntries(
          recordRecentVisit(
            user?.id,
            {
              key: `page:${action.to}`,
              kind: 'page',
              id: action.id,
              title: action.title,
              description: action.description,
              to: action.to,
              adminOnly: action.adminOnly,
            },
            isAdmin,
          ),
        );
      }
      if (action.to) nav(action.to);
      onOpenChange(false);
    },
    [nav, onOpenChange, user?.id, isAdmin],
  );

  const openRecent = useCallback(
    (entry: PaletteRecentEntry) => {
      setRecentEntries(recordRecentVisit(user?.id, entry, isAdmin));
      nav(entry.to);
      onOpenChange(false);
    },
    [nav, onOpenChange, user?.id, isAdmin],
  );

  const openFacetedItem = useCallback(
    (item: FacetedSearchItem) => {
      const target = sanitizeFacetedRoute(item.route, item.kind);
      setRecentEntries(
        recordRecentVisit(
          user?.id,
          {
            key: `faceted:${item.kind}:${item.id}`,
            kind: toRecentEntityKind(item.kind),
            id: item.id,
            title: item.title,
            description: item.snippet || undefined,
            to: target,
          },
          isAdmin,
        ),
      );
      nav(target);
      onOpenChange(false);
    },
    [nav, onOpenChange, user?.id, isAdmin],
  );

  const handleClearRecent = useCallback(() => {
    clearRecentVisits(user?.id);
    setRecentEntries([]);
  }, [user?.id]);

  /** UI-11 任务行内动作：触发/暂停/恢复（语义对齐 TaskListPage 单行操作） */
  const runTaskAction = useCallback(
    async (kind: TaskActionKind, item: PaletteItem) => {
      if (actingKey) return;
      setActingKey(`${item.key}:${kind}`);
      const label = t(TASK_ACTION_LABEL_KEY[kind]);
      try {
        if (kind === 'trigger') {
          await tasksApi.trigger(item.id);
          message.success(t('palette.triggered', { name: item.title }));
        } else if (kind === 'pause') {
          await tasksApi.pause(item.id);
          message.success(t('palette.paused'));
        } else {
          await tasksApi.resume(item.id);
          message.success(t('palette.resumed'));
        }
        setRecentEntries(
          recordRecentVisit(
            user?.id,
            {
              key: `task:${item.id}`,
              kind: 'task',
              id: item.id,
              title: item.title,
              description: item.description,
              to: `/tasks/${item.id}`,
            },
            isAdmin,
          ),
        );
        nav(`/tasks/${item.id}`);
        onOpenChange(false);
      } catch (err: unknown) {
        showApiError(err, t('palette.actionFail', { action: label }));
      } finally {
        setActingKey(null);
      }
    },
    [actingKey, nav, onOpenChange, t, user?.id, isAdmin],
  );

  // ⌘K / Ctrl+K 全局唤起/再按切换：window keydown，输入框焦点内同样生效
  useEffect(() => {
    if (!hotkeys) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        // R90-D3 · R15 范式：快捷打开是状态机——已开则关；关闭态只在上下文可用时打开
        // （输入框聚焦 / 其它弹层打开时让路，不抢占输入、不叠弹层）。
        const decision = nextQuickOpenAction({
          isOpen: openRef.current,
          editableTarget: isEditableTarget(e.target),
          overlayOpen: isInsideOverlay(e.target),
        });
        if (decision === 'ignore') return;
        e.preventDefault();
        onOpenChange(decision === 'open');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpenChange, hotkeys]);

  // 结果集变化后高亮回到第一项，避免残留索引越组
  useEffect(() => {
    setActiveIndex(0);
  }, [debouncedKeyword]);

  // 高亮行跟随滚动（jsdom 无 scrollIntoView 实现，须守卫）
  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-palette-index="${safeActiveIndex}"]`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [safeActiveIndex, renderBlocks]);

  // Portal 可能晚于父组件的打开 effect 挂载。展开语法帮助后也要让高亮留在可见区。
  const listObserver = useRef<ResizeObserver | null>(null);
  const attachList = useCallback((list: HTMLDivElement | null) => {
    listObserver.current?.disconnect();
    listRef.current = list;
    if (!list || typeof ResizeObserver === 'undefined') return;
    listObserver.current = new ResizeObserver(() => {
      list.querySelector('.acf-palette-row--active')?.scrollIntoView?.({ block: 'nearest' });
    });
    listObserver.current.observe(list);
  }, []);

  const runWorkspaceCommand = useCallback(
    (cmd: WorkspaceCommand) => {
      onOpenChange(false);
      cmd.run();
    },
    [onOpenChange],
  );

  const focusSearchInput = useCallback(() => {
    const input = inputRef.current?.input;
    if (input?.isConnected) {
      input.focus();
    }
  }, []);

  const { onInlineActionKeyDown, onInputKeyDown } = usePaletteKeyboard({
    flatItems,
    groupStarts,
    safeActiveIndex,
    setActiveIndex,
    listRef,
    focusSearchInput,
    onOpenChange,
    openFacetedItem,
    openRecent,
    runWorkspaceCommand,
    runStaticAction,
    go,
  });

  const activePreview = useMemo(
    () =>
      buildActivePalettePreview({
        entry: flatItems[safeActiveIndex],
        workspaceLabels,
        t,
        language: i18n.language,
        applications: results.application.items,
        isAdmin,
      }),
    [flatItems, safeActiveIndex, workspaceLabels, t, i18n.language, results.application.items, isAdmin],
  );

  const paletteColors = {
    colorPrimary: token.colorPrimary,
    colorText: token.colorText,
    colorTextSecondary: token.colorTextSecondary,
  };

  const renderSection = (section: Section, blockOffset: number) => {
    const metaTitle = resolveGroupTitle(section.kind, workspaceLabels, t);
    const metaIcon = PALETTE_GROUP_ICON[section.kind];
    // 操作 / 管理页面分组：静态条目始终可见（角色过滤后非空即渲染）
    if (section.kind === 'action' || section.kind === 'page') {
      if (!section.statics?.length) return null;
      return (
        <div key={section.kind} className="acf-palette-group">
          <PaletteGroupHeader
            icon={metaIcon}
            title={metaTitle}
            count={section.statics.length}
            countAriaLabel={t('palette.groupCountAria', { count: section.statics.length })}
          />
          <div
            role="group"
            aria-label={section.kind === 'action' ? t('palette.aria.quickAction') : metaTitle}
          >
            {section.statics.map((action, idx) => {
              const flatIdx = blockOffset + idx;
              const active = flatIdx === safeActiveIndex;
              return (
                <div
                  key={action.key}
                  role="option"
                  id={`${OPTION_ID_PREFIX}${flatIdx}`}
                  aria-selected={active}
                  data-palette-index={flatIdx}
                  className={`acf-palette-row${active ? ' acf-palette-row--active' : ''}`}
                  onClick={() => runStaticAction(action, section.kind)}
                  onMouseEnter={() => setActiveIndex(flatIdx)}
                >
                  <span style={{ fontSize: 15, color: token.colorPrimary, display: 'inline-flex' }}>
                    {action.icon}
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span
                      style={{
                        display: 'block',
                        fontSize: 14,
                        color: token.colorText,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <PaletteHighlightText text={action.title} query={highlightQuery} />
                    </span>
                    <span
                      style={{
                        display: 'block',
                        fontSize: 12,
                        color: token.colorTextSecondary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {action.description}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    // 空闲未搜索、或搜索完成但该组无匹配 → 整组隐藏（配合全局空态）
    // 工作台四组采用静默容错策略：仅在有命中条目时展示，不渲染空载「搜索中…」占位行。
    const res = results[section.kind];
    const isWorkspaceGroup = WORKSPACE_ENTITY_KINDS.has(section.kind);
    const hasContent = isWorkspaceGroup
      ? section.items.length > 0
      : res.status === 'loading' || res.status === 'error' || section.items.length > 0;
    if (!hasContent) return null;
    const hitCount = res.status === 'ok' ? (section.total ?? section.items.length) : 0;
    return (
      <div key={section.kind} className="acf-palette-group">
        <PaletteGroupHeader
          icon={metaIcon}
          title={metaTitle}
          count={hitCount}
          countAriaLabel={t('palette.groupCountAria', { count: hitCount })}
        />
        {res.status === 'loading' && (
          <Text type="secondary" style={{ display: 'block', padding: '4px 8px', fontSize: 12 }}>
            {t('palette.searching')}
          </Text>
        )}
        {res.status === 'error' && (
          <span style={{ display: 'flex', alignItems: 'center' }}>
            <Text type="warning" style={{ display: 'block', padding: '4px 8px', fontSize: 12 }}>
              {t('palette.loadFailed', { group: metaTitle })}
            </Text>
            <PaletteRetry onRetry={retrySearch} />
          </span>
        )}
        {res.status === 'ok' && section.items.length > 0 && (
          <div role="group" aria-label={t('palette.aria.searchResults', { group: metaTitle })}>
            {section.items.map((item, idx) => {
              const flatIdx = blockOffset + idx;
              const active = flatIdx === safeActiveIndex;
              return (
                <div
                  key={item.key}
                  role="presentation"
                  data-palette-index={flatIdx}
                  className={`acf-palette-row${active ? ' acf-palette-row--active' : ''}`}
                  onClick={() => go(section.kind, item)}
                  onMouseEnter={() => setActiveIndex(flatIdx)}
                >
                  {/* A11Y-P2：option 只承载标题/描述；行内按钮作为同级 group，不嵌进 option。 */}
                  <div
                    role="option"
                    id={`${OPTION_ID_PREFIX}${flatIdx}`}
                    aria-selected={active}
                    className="acf-palette-entity"
                  >
                    <span style={{ fontSize: 15, color: token.colorPrimary, display: 'inline-flex' }}>
                      {metaIcon}
                    </span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span
                        style={{
                          display: 'block',
                          fontSize: 14,
                          color: token.colorText,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <PaletteHighlightText text={item.title} query={highlightQuery} />
                      </span>
                      {item.description && (
                        <span
                          style={{
                            display: 'block',
                            fontSize: 12,
                            color: token.colorTextSecondary,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {section.kind === 'session'
                            ? renderSnippetHighlight(
                                item.description,
                                token.colorPrimaryBg,
                                token.colorPrimaryText,
                              )
                            : item.description}
                        </span>
                      )}
                    </span>
                  </div>
                  {/* UI-11 任务行内动作：触发/暂停/恢复（点击不冒泡跳转，键盘可达） */}
                  {section.kind === 'task' && isAdmin && item.actions && (
                    <span
                      role="group"
                      aria-label={t('palette.aria.inlineActions', { name: item.title })}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={onInlineActionKeyDown}
                      style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}
                    >
                      {item.actions.map((ak) => {
                        const amLabel = t(TASK_ACTION_LABEL_KEY[ak]);
                        const thisActing = actingKey === `${item.key}:${ak}`;
                        const amIcon = thisActing ? <LoadingOutlined /> : TASK_ACTION_ICON[ak];
                        return (
                          <button
                            key={ak}
                            type="button"
                            aria-label={t('palette.aria.taskAction', {
                              action: amLabel,
                              name: item.title,
                            })}
                            aria-busy={thisActing || undefined}
                            disabled={actingKey !== null}
                            onClick={() => runTaskAction(ak, item)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              padding: '2px 8px',
                              fontSize: 12,
                              lineHeight: '18px',
                              borderRadius: 6,
                              border: `1px solid ${token.colorBorderSecondary}`,
                              background: token.colorBgContainer,
                              color: token.colorTextSecondary,
                              cursor: actingKey ? 'not-allowed' : 'pointer',
                              opacity: actingKey ? 0.65 : 1,
                            }}
                          >
                            {amIcon}
                            {amLabel}
                          </button>
                        );
                      })}
                    </span>
                  )}
                </div>
              );
            })}
            {/* R195（P3-2）：组内截断到 5 条时**显式告知**——否则「只列 5 条」会被读成「系统里就这么些」。 */}
            <PaletteGroupTruncationHint
              total={section.total ?? section.items.length}
              shown={section.items.length}
            />
          </div>
        )}
      </div>
    );
  };

  const hasError = GROUP_ORDER.some(
    (kind) => !STATIC_KINDS.has(kind) && results[kind as EntityResultsKind].status === 'error',
  );
  const allSettled = GROUP_ORDER.every(
    (kind) => STATIC_KINDS.has(kind) || results[kind as EntityResultsKind].status === 'ok',
  );
  const hasEntityResults = sections.some((s) => !STATIC_KINDS.has(s.kind) && s.items.length > 0);
  const showGlobalEmpty = !isFacetedQuery && allSettled && !hasError && !hasEntityResults && Boolean(kwLower);
  // R89-C1 命令模式空态：命令词没有命中任何命令（实体搜索不参与命令模式）。
  const showCommandEmpty = isCommandMode && flatItems.length === 0;

  return (
    <Modal
      open={open}
      onCancel={() => onOpenChange(false)}
      // UI-12：补可访问名——antd 已渲染 role="dialog" + aria-modal="true"，
      // 但本弹层为 closable=false 且无 title，dialog 长期无名；sr-only 标题
      // 只供读屏消费（antd 会据此设置 aria-labelledby），不占视觉版面。
      title={
        <span id="command-palette-title" style={SR_ONLY_STYLE}>
          {t('palette.dialogTitle')}
        </span>
      }
      afterOpenChange={(visible) => {
        if (visible) focusSearch();
      }}
      footer={null}
      width={isWide ? 720 : 560}
      className="acf-palette-modal"
      destroyOnHidden
      closable={false}
      style={{ maxWidth: 'calc(100vw - 32px)' }}
      styles={{
        header: { padding: 0, marginBottom: 0, background: 'transparent', borderBottom: 'none' },
      }}
    >
      <div className="acf-palette-search-bar">
        <Input
          ref={attachInput}
          size="large"
          variant="borderless"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder={t(isCommandMode ? 'palette.placeholderCommand' : 'palette.placeholder')}
          prefix={
            isCommandMode ? (
              <ThunderboltOutlined style={{ color: token.colorPrimary }} />
            ) : (
              <SearchOutlined style={{ color: token.colorTextTertiary }} />
            )
          }
          allowClear
          aria-label={t('palette.aria.search')}
          role="combobox"
          aria-expanded={flatItems.length > 0}
          aria-controls={LISTBOX_ID}
          aria-autocomplete="list"
          aria-activedescendant={
            flatItems.length > 0 ? `${OPTION_ID_PREFIX}${safeActiveIndex}` : undefined
          }
        />
        <button type="button" className="acf-palette-cancel" onClick={() => onOpenChange(false)}>
          {t('common.cancel')}
        </button>
      </div>
      <CommandPaletteFacetBar
        query={keyword}
        onQueryChange={setKeyword}
        onFocusInput={focusSearchInput}
        countsByKind={faceted.countsByKind}
        degradedKinds={faceted.degradedKinds}
        degradations={faceted.degradations}
        onRetryDegraded={retrySearch}
        isFacetedActive={isFacetedQuery}
      />
      <div className={`acf-palette-body${isWide ? ' acf-palette-body--split' : ''}`}>
        <div
          ref={attachList}
          id={LISTBOX_ID}
          role="listbox"
          aria-label={t('palette.aria.results')}
          className="acf-palette-list-col"
        >
          {renderBlocks.map((block) =>
            block.type === 'faceted' ? (
              <FacetedResultsBlock
                key="faceted"
                state={faceted}
                offset={block.offset}
                safeActiveIndex={safeActiveIndex}
                optionIdPrefix={OPTION_ID_PREFIX}
                highlightKeywords={facetedKeywords}
                onSelect={openFacetedItem}
                onHoverIndex={setActiveIndex}
                onRetry={retrySearch}
              />
            ) : block.type === 'recent' ? (
              <PaletteRecentBlock
                key="recent"
                entries={block.entries}
                offset={block.offset}
                safeActiveIndex={safeActiveIndex}
                optionIdPrefix={OPTION_ID_PREFIX}
                workspaceLabels={workspaceLabels}
                colors={paletteColors}
                t={t}
                onOpenRecent={openRecent}
                onClearRecent={handleClearRecent}
                onHoverIndex={setActiveIndex}
              />
            ) : block.type === 'workspace' ? (
              <PaletteWorkspaceBlock
                key="workspace"
                commands={block.commands}
                offset={block.offset}
                safeActiveIndex={safeActiveIndex}
                optionIdPrefix={OPTION_ID_PREFIX}
                highlightQuery={highlightQuery}
                colors={paletteColors}
                t={t}
                onRunCommand={runWorkspaceCommand}
                onHoverIndex={setActiveIndex}
              />
            ) : (
              renderSection(block.section, block.offset)
            ),
          )}
          {/* UX-AUDIT：候选池截断告知（tasks 前 50 / executions 前 20），指向完整列表页。 */}
          {!isFacetedQuery && (
            <>
              <PaletteCandidateTruncation
                total={totals.task}
                shown={results.task.items.length}
                href={`/tasks?q=${encodeURIComponent(kwLower)}`}
                label={t('palette.viewFullList')}
              />
              <PaletteCandidateTruncation
                total={totals.execution}
                shown={results.execution.items.length}
                href={`/executions?q=${encodeURIComponent(kwLower)}`}
                label={t('palette.viewFullList')}
              />
            </>
          )}
          {showGlobalEmpty && (
            <Text
              role="status"
              type="secondary"
              style={{ display: 'block', textAlign: 'center', padding: '16px 0', fontSize: 13 }}
            >
              {t('palette.noResults')}
            </Text>
          )}
          {showCommandEmpty && (
            <Text
              role="status"
              type="secondary"
              style={{ display: 'block', textAlign: 'center', padding: '16px 0', fontSize: 13 }}
            >
              {t('palette.commandEmpty')}
            </Text>
          )}
        </div>
        {isWide && (
          <PalettePreviewPane
            entry={activePreview}
            query={isFacetedQuery ? facetedKeywords : isCommandMode ? paletteInput.query.trim() : highlightQuery}
          />
        )}
      </div>
      <div className="acf-palette-footer">
        <Text type="secondary" style={{ fontSize: 12 }}>
          {t('palette.hint.navigate')}
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {t('palette.hint.groupJump')}
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {t('palette.hint.enter')}
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {t('palette.hint.esc')}
        </Text>
        <Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>
          {t('palette.hint.inlineActions')}
        </Text>
      </div>
    </Modal>
  );
}
