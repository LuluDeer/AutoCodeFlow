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
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import PaletteGroupTruncationHint from './PaletteGroupTruncationHint';
import { PaletteCandidateTruncation, PaletteRetry } from './PaletteResultNotices';
import type { TFunction } from 'i18next';
import '../i18n';
import { Input, Modal, Typography, theme } from 'antd';
import { message } from '../utils/toast';
import { LAYOUT_TOKENS } from '../theme/tokens';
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
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { useAuthStore, isAdminUser } from '../store/auth';
import { showApiError } from '../utils/error';
import { useDebounce } from '../hooks/useDebounce';
import { computeSections, GROUP_ORDER, IDLE_RESULTS, LOADING_RESULTS } from './palette-sections';
import { useExtraCommandPaletteItems } from './command-palette-sources/useExtraCommandPaletteItems';
import { paletteRoutes } from '../routes/route-registry';
import type {
  EntityKind,
  EntityResultsKind,
  PaletteItem,
  TaskActionKind,
  StaticAction,
  SearchResults,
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

/** 分组图标（标题文案走 i18n 键，渲染处用 t() 求值） */
const GROUP_ICON: Record<EntityKind, ReactNode> = {
  action: <PlusOutlined />,
  page: <HomeOutlined />,
  task: <ThunderboltOutlined />,
  execution: <HistoryOutlined />,
  executor: <ClusterOutlined />,
  application: <AppstoreOutlined />,
};

const GROUP_TITLE_KEY: Record<EntityKind, string> = {
  action: 'palette.group.action',
  page: 'palette.group.pages',
  task: 'palette.group.task',
  execution: 'palette.group.execution',
  executor: 'palette.group.executor',
  application: 'palette.group.application',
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
 * P1-6：静态页面导航（「管理页面」分组）。
 *
 * 命令面板覆盖侧边栏全部一级/分组页面路由，折叠导航下的页面也能 ⌘K 直达。
 * admin-only 页面与路由级 RequireAdmin 门控一一对齐（/users、/notifications、
 * /audit、/executor-packages、/sops、/agent-sessions）；/projects、/settings
 * 为普通用户可达，不做门控。角色过滤优于跳转后 403。
 */
/**
 * P1-6 / UX-AUDIT：静态页面导航由共享路由注册表派生（routes/route-registry.ts）。
 * 侧栏与命令面板的消费方同读一份 adminOnly 口径，杜绝「侧栏能点、面板撞 403」。
 */
const PAGE_NAV_ICON: Record<string, ReactNode> = {
  '/dashboard': <HomeOutlined />, '/tasks': <ThunderboltOutlined />, '/task-templates': <FileTextOutlined />,
  '/artifacts': <FolderOpenOutlined />, '/executions': <HistoryOutlined />, '/executors': <ClusterOutlined />,
  '/executor-packages': <DatabaseOutlined />, '/applications': <AppstoreOutlined />, '/registry': <DatabaseOutlined />,
  '/users': <UserOutlined />, '/projects': <TeamOutlined />, '/audit': <AuditOutlined />,
  '/capabilities': <SafetyCertificateOutlined />, '/activation-stats': <DashboardOutlined />,
  '/notifications': <BellOutlined />, '/settings': <SettingOutlined />, '/sops': <FileTextOutlined />,
  '/agent-sessions': <RobotOutlined />, '/agent-grants': <SafetyCertificateOutlined />, '/workbench': <AppstoreOutlined />, '/inbox': <MailOutlined />,
};

/** 单一条目模型：全面板最多 120 条，按稳定 id 去重，常用命令永不被裁掉。 */
const ENTRY_LIMIT = 120;
const COMMON_ENTRY_IDS: ReadonlySet<string> = new Set([
  'action:new-task', 'action:new-application',
  'page:/workbench', 'page:/tasks', 'page:/inbox', 'page:/dashboard',
]);

function stableEntryId(kind: EntityKind, action: StaticAction | undefined, item: PaletteItem | undefined): string {
  let id = 'unknown';
  if (action) id = kind === 'action' ? action.id || id : action.to || action.id || id;
  else if (item) id = item.id || item.key || id;
  return `${kind}:${id}`;
}

function applyEntryBudget(sections: Section[]): Section[] {
  const ids = sections.flatMap((s) => [
    ...(s.statics ?? []).map((a) => stableEntryId(s.kind, a, undefined)),
    ...s.items.map((i) => stableEntryId(s.kind, undefined, i)),
  ]);
  const unique = [...new Set(ids)];
  const ordered = [...unique.filter((id) => COMMON_ENTRY_IDS.has(id)), ...unique.filter((id) => !COMMON_ENTRY_IDS.has(id))];
  const keep = new Set(ordered.slice(0, ENTRY_LIMIT));
  let offset = 0;
  return sections.map((s) => {
    const statics = s.statics?.filter((a) => keep.has(stableEntryId(s.kind, a, undefined)));
    const items = s.items.filter((i) => keep.has(stableEntryId(s.kind, undefined, i)));
    const next = { ...s, statics, items, offset };
    offset += (statics?.length ?? 0) + items.length;
    return next;
  });
}

/** ⌘K 打开时后台预取静态命令的搜索索引：微任务执行、不请求网络、不触碰焦点。 */
function useWarmSearchIndex(open: boolean, isAdmin: boolean, t: TFunction) {
  const ref = useRef(new Map<string, string>());
  useEffect(() => {
    if (!open) return;
    const warm = () => {
      const index = new Map<string, string>();
      for (const a of getStaticActions(t, isAdmin)) index.set(`action:${a.id}`, `${a.title} ${a.description}`.toLowerCase());
      for (const r of paletteRoutes(isAdmin)) index.set(`page:${r.path}`, `${t(r.labelKey)} ${t(r.descriptionKey)}`.toLowerCase());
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
}

export default function CommandPalette({
  open,
  onOpenChange,
  hotkeys = true,
}: CommandPaletteProps) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { token } = theme.useToken();
  const user = useAuthStore((s) => s.user);
  /** R5 角色门控：admin-only 静态动作/行内动作按此出键（对齐 ApplicationListPage） */
  const isAdmin = isAdminUser(user);
  const searchIndexRef = useWarmSearchIndex(open, isAdmin, t);
  const [keyword, setKeyword] = useState('');
  const debouncedKeyword = useDebounce(keyword, DEBOUNCE_MS);
  /** UX-AUDIT：加载失败后手动重试的触发键（递增即重跑四路请求）。 */
  const [retryToken, setRetryToken] = useState(0);
  /** UX-AUDIT：候选池截断告知——记录服务端命中总数，与已取回条数对比。 */
  const [totals, setTotals] = useState<{ task: number; execution: number }>({ task: 0, execution: 0 });
  const [results, setResults] = useState<SearchResults>(IDLE_RESULTS);
  const [activeIndex, setActiveIndex] = useState(0);
  /** UI-11 行内动作在途 id（触发/暂停/恢复 loading 态，与 TaskListPage togglingId 同语义） */
  const [actingKey, setActingKey] = useState<string | null>(null);
  /** 请求序号守卫：每次新搜索递增，过期响应落地前被丢弃 */
  const seqRef = useRef(0);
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
  const attachInput = useCallback((ref: InputRef | null) => {
    inputRef.current = ref;
    // A Portal may attach after the open effect. Wait for this commit, not an arbitrary timer.
    if (ref) queueMicrotask(focusSearch);
  }, [focusSearch]);

  // 每次打开重置为全新搜索，并使上一轮在途请求失效
  useEffect(() => {
    if (!open) return;
    seqRef.current += 1;
    setKeyword('');
    setResults(IDLE_RESULTS);
    setActiveIndex(0);
  }, [open]);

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
        if (cycle === focusCycle.current && trigger instanceof HTMLElement &&
            trigger !== document.body && trigger.isConnected) trigger.focus();
      });
    };
  }, [open, focusSearch]);

  // 防抖 300ms 后并行请求四个列表端点；各路独立 catch —— 单组失败降级为
  // 「加载失败」行，不阻塞其他组。取消以序号守卫实现（过期响应直接丢弃），
  // 与 api 层薄封装/既有 mock 风格兼容，语义等价于 AbortController。
  useEffect(() => {
    const kw = debouncedKeyword.trim();
    if (!kw) {
      seqRef.current += 1;
      setResults(IDLE_RESULTS);
      return;
    }
    const seq = ++seqRef.current;
    setResults(LOADING_RESULTS);
    const alive = () => seqRef.current === seq;

    tasksApi
      // FEAT-TASK-SEARCH：发 `q`（name OR description）而非 `name`。
      // 下方第 407 行的客户端过滤是 `contains(t.name) || contains(t.description)`，
      // 而服务端只按 name 预筛时描述那一半永远命中不到——同一个关键字在
      // /tasks 列表页（已改发 q）能找到、在 ⌘K 里却找不到。
      .list({ page: 1, pageSize: TASK_PAGE_SIZE, q: kw })
      .then((page) => {
        if (!alive()) return;
        setTotals((prev) => ({ ...prev, task: page.total ?? (page.items?.length ?? 0) }));
        setResults((prev) => ({ ...prev, task: { status: 'ok', items: page.items } }));
      })
      .catch(() => {
        if (!alive()) return;
        setResults((prev) => ({ ...prev, task: { status: 'error', items: [] } }));
      });

    executorsApi
      .list()
      .then((items) => {
        if (!alive()) return;
        setResults((prev) => ({ ...prev, executor: { status: 'ok', items: items ?? [] } }));
      })
      .catch(() => {
        if (!alive()) return;
        setResults((prev) => ({ ...prev, executor: { status: 'error', items: [] } }));
      });

    applicationsApi
      .list()
      .then((items) => {
        if (!alive()) return;
        setResults((prev) => ({ ...prev, application: { status: 'ok', items: items ?? [] } }));
      })
      .catch(() => {
        if (!alive()) return;
        setResults((prev) => ({ ...prev, application: { status: 'error', items: [] } }));
      });

    // P2-5 续：执行记录改为**服务端过滤**。此前只拉最近 5 条再客户端包含匹配，
    // 导致「最近 5 条之外的执行记录永远搜不到」——记录一多搜索就名存实亡。
    // allExecutions 的 taskName 后端已实现 ILIKE（含 LIKE 元字符转义），
    // 故此处透传关键词即可，UI/分组/键盘导航均不变。
    tasksApi
      .allExecutions({ page: 1, pageSize: EXECUTION_PAGE_SIZE, taskName: kw })
      .then((page) => {
        if (!alive()) return;
        setTotals((prev) => ({ ...prev, execution: page.total ?? (page.items?.length ?? 0) }));
        setResults((prev) => ({ ...prev, execution: { status: 'ok', items: page.items } }));
      })
      .catch(() => {
        if (!alive()) return;
        setResults((prev) => ({ ...prev, execution: { status: 'error', items: [] } }));
      });
  }, [debouncedKeyword, retryToken]);

  /** 手动重试：只重跑当前关键词的四路请求，不清空输入。 */
  const retrySearch = useCallback(() => setRetryToken((n) => n + 1), []);

  const kwLower = debouncedKeyword.trim().toLowerCase();

  /** UI-11 静态动作按角色过滤（admin-only 项对普通用户隐藏，优于跳转后 403） */
  const visibleActions = useMemo(
    () => getStaticActions(t, isAdmin).filter((a) => !a.adminOnly || isAdmin),
    [isAdmin, t],
  );

  // P1-6：静态页面导航——角色过滤后始终出现在「管理页面」分组；
  // 有关键词时再按标题/描述客户端包含匹配收窄，零输入时列出全部可达页面。
  const extraPageItems = useExtraCommandPaletteItems();
  const pageNavActions = useMemo(() => { const base = getPageNavActions(t, isAdmin); const seenTo = new Set(base.map((a) => a.to));
    return [...base, ...extraPageItems.filter((a) => !seenTo.has(a.to) && (!a.adminOnly || isAdmin))].filter((a) => !kwLower || (searchIndexRef.current.get(`page:${a.to ?? ''}`) ?? `${a.title} ${a.description}`.toLowerCase()).includes(kwLower)); }, [isAdmin, t, kwLower, extraPageItems]);

  // 单一模型：稳定 id 去重 + 全面板上限 120 + 常用命令白名单；分组偏移同步重算。
  const sections = useMemo<Section[]>(
    () => applyEntryBudget(computeSections({ results, kwLower, visibleActions, pageNavActions })),
    [results, kwLower, visibleActions, pageNavActions],
  );

  /** 扁平条目：kind + 实体 item（action 组为占位）+ 可选静态动作引用 */
  interface FlatEntry {
    kind: EntityKind;
    item: PaletteItem;
    action?: StaticAction;
  }

  const flatItems = useMemo<FlatEntry[]>(
    () =>
      sections.flatMap<FlatEntry>((s) =>
        s.kind === 'action' || s.kind === 'page'
          ? (s.statics ?? []).map((action) => ({
              kind: s.kind,
              // 占位 item（静态动作不携带实体详情，title 供键盘执行无歧义）
              item: { key: action.key, id: action.id, title: action.title },
              action,
            }))
          : s.items.map((item) => ({
              kind: s.kind,
              item,
              action: undefined,
            })),
      ),
    [sections],
  );

  const go = useCallback(
    (kind: EntityKind, item: PaletteItem) => {
      if (kind === 'task') nav(`/tasks/${item.id}`);
      else if (kind === 'executor') nav(`/executors/${item.id}`);
      else if (kind === 'application') nav(`/applications/${item.id}`);
      else nav(`/tasks/${item.taskId}/executions/${item.id}`);
      onOpenChange(false);
    },
    [nav, onOpenChange],
  );

  /** UI-11 静态动作执行：按预置路由跳转 */
  const runStaticAction = useCallback(
    (action: StaticAction) => {
      if (action.to) nav(action.to);
      onOpenChange(false);
    },
    [nav, onOpenChange],
  );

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
        nav(`/tasks/${item.id}`);
        onOpenChange(false);
      } catch (err: unknown) {
        showApiError(err, t('palette.actionFail', { action: label }));
      } finally {
        setActingKey(null);
      }
    },
    [actingKey, nav, onOpenChange, t],
  );

  // ⌘K / Ctrl+K 全局唤起/再按切换：window keydown，输入框焦点内同样生效
  useEffect(() => {
    if (!hotkeys) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        onOpenChange(!openRef.current);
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
    const el = listRef.current?.querySelector(`[data-palette-index="${activeIndex}"]`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, sections]);

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatItems.length) setActiveIndex((i) => (i + 1) % flatItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatItems.length) setActiveIndex((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === 'ArrowRight') {
      const btn = listRef.current?.querySelector<HTMLButtonElement>(
        `[data-palette-index="${activeIndex}"] button:not(:disabled)`,
      );
      if (btn) {
        e.preventDefault();
        btn.focus();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = flatItems[Math.min(activeIndex, Math.max(flatItems.length - 1, 0))];
      if (!entry) return;
      // 操作 / 管理页面分组条目走静态动作执行器（to 路由各异），其余走详情跳转
      if ((entry.kind === 'action' || entry.kind === 'page') && entry.action) runStaticAction(entry.action);
      else go(entry.kind, entry.item);
    } else if (e.key === 'Escape') {
      // 显式关闭（与 Modal keyboard 行为幂等，保证任意 antd 版本下 Esc 均生效）
      onOpenChange(false);
    }
  };

  const renderSection = (section: Section) => {
    const metaTitle = t(GROUP_TITLE_KEY[section.kind]);
    const metaIcon = GROUP_ICON[section.kind];
    // 操作 / 管理页面分组：静态条目始终可见（角色过滤后非空即渲染）
    if (section.kind === 'action' || section.kind === 'page') {
      if (!section.statics?.length) return null;
      return (
        <div key={section.kind} style={{ marginBottom: 4 }}>
          <Text type="secondary" style={{ fontSize: 12, paddingLeft: 4 }}>
            {metaIcon} {metaTitle}
          </Text>
          <div role="group" aria-label={section.kind === 'action' ? t('palette.aria.quickAction') : metaTitle}>
            {section.statics.map((action, idx) => {
              const flatIdx = section.offset + idx;
              const active = flatIdx === activeIndex;
              return (
                <div
                  key={action.key}
                  role="option"
                  id={`${OPTION_ID_PREFIX}${flatIdx}`}
                  aria-selected={active}
                  data-palette-index={flatIdx}
                  onClick={() => runStaticAction(action)}
                  onMouseEnter={() => setActiveIndex(flatIdx)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '7px 10px',
                    borderRadius: 8,
                    borderLeft: active ? '2px solid var(--color-link)' : '2px solid transparent',
                    cursor: 'pointer',
                    background: active ? token.colorBgTextHover : undefined,
                  }}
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
                      {action.title}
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
    const res = results[section.kind];
    const hasContent =
      res.status === 'loading' || res.status === 'error' || section.items.length > 0;
    if (!hasContent) return null;
    return (
      <div key={section.kind} style={{ marginBottom: 4 }}>
        <Text type="secondary" style={{ fontSize: 12, paddingLeft: 4 }}>
          {metaIcon} {metaTitle}
        </Text>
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
              const flatIdx = section.offset + idx;
              const active = flatIdx === activeIndex;
              return (
                <div
                  key={item.key}
                  role="presentation"
                  data-palette-index={flatIdx}
                  onClick={() => go(section.kind, item)}
                  onMouseEnter={() => setActiveIndex(flatIdx)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '7px 10px',
                    borderRadius: 8,
                    borderLeft: active ? '2px solid var(--color-link)' : '2px solid transparent',
                    cursor: 'pointer',
                    background: active ? token.colorBgTextHover : undefined,
                  }}
                >
                  {/* A11Y-P2：option 只承载标题/描述；行内按钮作为同级 group，不嵌进 option。 */}
                  <div role="option" id={`${OPTION_ID_PREFIX}${flatIdx}`} aria-selected={active}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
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
                        {item.title}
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
                          {item.description}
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
            <PaletteGroupTruncationHint total={section.total ?? section.items.length} shown={section.items.length} />
          </div>
        )}
      </div>
    );
  };

  const STATIC_KINDS = new Set<EntityKind>(['action', 'page']);
  const hasError = GROUP_ORDER.some(
    (kind) => !STATIC_KINDS.has(kind) && results[kind as EntityResultsKind].status === 'error',
  );
  const allSettled = GROUP_ORDER.every(
    (kind) => STATIC_KINDS.has(kind) || results[kind as EntityResultsKind].status === 'ok',
  );
  // PALETTE-EMPTY-01：全局空态判定。原实现 `flatItems.length === 0` **恒为
  // false**——操作分组（新建任务/创建应用）始终兜底至少 2 条，导致搜索无
  // 匹配时列表静默无反馈。改为：有关键词 + 四路请求均已 ok + 无实体命中
  // 时显示「无结果」；零输入（idle）不提示，error 态由各组的加载失败行兜底。
  const hasEntityResults = sections.some((s) => !STATIC_KINDS.has(s.kind) && s.items.length > 0);
  const showGlobalEmpty = allSettled && !hasError && !hasEntityResults && !!kwLower;

  return (
    <Modal
      open={open}
      onCancel={() => onOpenChange(false)}
      // UI-12：补可访问名——antd 已渲染 role="dialog" + aria-modal="true"，
      // 但本弹层为 closable=false 且无 title，dialog 长期无名；sr-only 标题
      // 只供读屏消费（antd 会据此设置 aria-labelledby），不占视觉版面。
      title={<span id="command-palette-title" style={SR_ONLY_STYLE}>{t('palette.dialogTitle')}</span>}
      afterOpenChange={visible => { if (visible) focusSearch(); }}
      footer={null}
      width={560}
      destroyOnHidden
      closable={false}
      style={{ top: LAYOUT_TOKENS.anchorScrollOffset }}
      styles={{
        header: { padding: 0, marginBottom: 0, background: 'transparent', borderBottom: 'none' },
        body: { paddingTop: 12 },
      }}
    >
      <Input
        ref={attachInput}
        size="large"
        variant="borderless"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        onKeyDown={onInputKeyDown}
        placeholder={t('palette.placeholder')}
        prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
        allowClear
        // UI-12：组合框语义——读屏据此播报「可编辑组合框」，并把候选列表与
        // 当前高亮项（aria-activedescendant）关联起来，↑↓ 移动可被感知。
        aria-label={t('palette.aria.search')}
        role="combobox"
        aria-expanded={flatItems.length > 0}
        aria-controls={LISTBOX_ID}
        aria-autocomplete="list"
        aria-activedescendant={
          flatItems.length > 0 ? `${OPTION_ID_PREFIX}${activeIndex}` : undefined
        }
      />
      <div
        ref={listRef}
        id={LISTBOX_ID}
        role="listbox"
        aria-label={t('palette.aria.results')}
        style={{ maxHeight: 380, overflowY: 'auto' }}
      >
        {sections.map(renderSection)}
        {/* UX-AUDIT：候选池截断告知（tasks 前 50 / executions 前 20），指向完整列表页。 */}
        <PaletteCandidateTruncation
          total={totals.task} shown={results.task.items.length}
          href={`/tasks?q=${encodeURIComponent(kwLower)}`} label={t('palette.viewFullList')}
        />
        <PaletteCandidateTruncation
          total={totals.execution} shown={results.execution.items.length}
          href={`/executions?q=${encodeURIComponent(kwLower)}`} label={t('palette.viewFullList')}
        />
        {showGlobalEmpty && (
          <Text type="secondary" style={{ display: 'block', textAlign: 'center', padding: '16px 0', fontSize: 13 }}>
            {t('palette.noResults')}
          </Text>
        )}
      </div>
      <div
        style={{
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          paddingTop: 8,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 16,
        }}
      >
        <Text type="secondary" style={{ fontSize: 12 }}>{t('palette.hint.navigate')}</Text>
        <Text type="secondary" style={{ fontSize: 12 }}>{t('palette.hint.enter')}</Text>
        <Text type="secondary" style={{ fontSize: 12 }}>{t('palette.hint.esc')}</Text>
        <Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>
          {t('palette.hint.inlineActions')}
        </Text>
      </div>
    </Modal>
  );
}
