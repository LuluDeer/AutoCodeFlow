import React, { useEffect, useRef, useState } from 'react';
import StatusWindow from './pages/StatusWindow';
import ConfigPage from './pages/ConfigPage';
import HistoryPage from './pages/HistoryPage';
import AppsPage from './pages/AppsPage';
import LocalWorkbench from './pages/LocalWorkbench';
import AcfConsole from './pages/AcfConsole';
import Icon from './components/Icon';
import { subscribeLocalWorkbenchOpen } from './local-agent/events';
import {
  WORKBENCH_FOCUS_SESSION_EVENT,
  useWorkbenchAttention,
  type WorkbenchAttentionBadge,
  type WorkbenchFocusSessionDetail,
} from './local-agent/useWorkbenchAttention';
// L-UI 新增样式：在 main.tsx 的基础样式之后加载，localwb-* 可稳定覆盖遗留规则。
import './styles/local-workbench.css';
// P1：全屏日志查看器开合计数 —— 查看器本体 portal 到 document.body，
// 背景根节点在本文件按计数加/除 inert，实现浏览器原生的焦点/交互圈闭。
import { subscribeLogViewerCount } from './components/LogViewer';
// BRAND（2026-11-02）：品牌位图片由品牌流水线生成（见 build-fox-assets.py），
// 打包进渲染层后是 file:// 下可用的本地资源（CSP img-src 'self' 已放行）。
import foxImg from './assets/acf-fox.png';
import { TAB_SWITCH_EVENT, normalizeTabSwitchDetail } from './tab-switch';
// V4-5（I-07 门面四件第一件）：Tab 标题 / titlebar / 关窗提示 / 加载占位走
// 双语表（zh 值与原硬编码逐字一致，zh 系统渲染零变化）。
import { createCfgTexts, resolveRendererLocale } from './i18n';

/** 壳层文案：模块级解析一次 locale（与各页面同口径）。i18n-DESK-01：设置页可选
 *   「界面语言」（zh/en/auto，默认中文），main.tsx 启动时先把它灌进 i18n 的
 *   模块级设置，**然后**才动态 import 本模块——故这里求值时设置已就位；
 *   'auto'/未设置回落 navigator.language。语言不热切换：改语言后由设置页在保存
 *   成功时 reload 窗口，本模块随之重新求值。 */
const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

type Tab = 'status' | 'workbench' | 'config' | 'history' | 'apps' | 'console';

/**
 * Tab 顺序——roving tabindex 与 ←/→ 循环导航共用同一事实源。
 * V4-1（I-02）：状态 → 本地工作台 → 历史 → 应用 → 配置（低频配置靠边，
 * 排障主路径前移）；Round2 新增第六 tab「中台操作台」排在 config 前。
 * Ctrl+1..6 与 tooltip 文案随本数组自动跟随。
 * localStorage 持久化的是 tab key 而非位次，旧值无损。
 */
const TAB_ORDER: Tab[] = ['status', 'workbench', 'history', 'apps', 'console', 'config'];

/** Tab 持久化键：重开窗口记住上次停留的 Tab（与既有 localStorage 惯例一致）。 */
const TAB_STORAGE_KEY = 'autoflow-executor-tab';

/**
 * C-04：主窗 X 首次关闭提示的一次性标记（key 只看存在与否，值恒 '1'）。
 * 主窗 X 实际是隐藏进托盘（window-all-closed 为 no-op、app 常驻），首次
 * 点击必须教育一次，否则不懂托盘的用户会以为已退出。
 */
const CLOSE_TIP_STORAGE_KEY = 'acf-close-tip-shown';

/**
 * 是否已提示过关闭行为。读失败（隐私模式等 localStorage 不可用）当作
 * 已提示处理——降级为「不提示直接关」，宁可少打扰也不要每次关闭都拦一下。
 */
function readCloseTipShown(): boolean {
  try {
    return window.localStorage.getItem(CLOSE_TIP_STORAGE_KEY) === '1';
  } catch {
    return true;
  }
}

/**
 * 落一次性标记；返回是否写成功。
 *
 * TR-07：主进程的 close 教育读同一个 localStorage 键来避免重复弹框。写失败
 * 时不能只弹渲染层气泡（主进程读不到 → 关闭时再弹一次原生框），此时直接
 * 把本次关闭交给主进程做唯一一次教育（见 requestClose）。
 */
function markCloseTipShown(): boolean {
  try {
    window.localStorage.setItem(CLOSE_TIP_STORAGE_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

interface TabMeta {
  key: Tab;
  id: string;
  panel: string;
  label: string;
}

const TABS: TabMeta[] = [
  { key: 'status', id: 'status-tab', panel: 'status-panel', label: shellT('shell.tab.status') },
  { key: 'workbench', id: 'workbench-tab', panel: 'workbench-panel', label: shellT('shell.tab.workbench') },
  { key: 'history', id: 'history-tab', panel: 'history-panel', label: shellT('shell.tab.history') },
  { key: 'apps', id: 'apps-tab', panel: 'apps-panel', label: shellT('shell.tab.apps') },
  { key: 'console', id: 'console-tab', panel: 'console-panel', label: shellT('shell.tab.console') },
  { key: 'config', id: 'config-tab', panel: 'config-panel', label: shellT('shell.tab.config') },
];

function TabIcon({ kind }: { kind: Tab }) {
  // 收口到公共 Icon 组件（与页内图标同一套 24 viewBox 线条语言）
  const map: Record<Tab, Parameters<typeof Icon>[0]['name']> = {
    status: 'activity',
    workbench: 'bot',
    history: 'clock',
    apps: 'box',
    console: 'shield',
    config: 'gear',
  };
  return <Icon name={map[kind]} className="tab-icon" />;
}

/**
 * 读取持久化的上次 Tab；非法/缺失值回落 workbench（不得渲染未知 Tab）。
 * ONE-LINE-START：全新 userData 没有历史 Tab，第一眼就是单输入框 + 内联引导；
 * 老用户已有的 localStorage 值照旧生效，零迁移。
 */
function readInitialTab(): Tab {
  // R22：托盘新建主窗时主进程用 hash 指定初始页签（switch-tab 会早于本组件
  // 的 onSwitchTab 订阅而丢失）。只认 TAB_ORDER 白名单；`#main`（常规重开）
  // 不在白名单 → 继续走 localStorage，保持"记住上次页签"的既有行为。
  try {
    const hashTab = window.location.hash.replace('#', '');
    if ((TAB_ORDER as string[]).includes(hashTab)) return hashTab as Tab;
  } catch {
    /* location 不可用：回落 localStorage */
  }
  try {
    const v = window.localStorage.getItem(TAB_STORAGE_KEY);
    if (v && (TAB_ORDER as string[]).includes(v)) return v as Tab;
  } catch {
    /* localStorage 不可用（隐私模式等）时静默回落默认 */
  }
  return 'workbench';
}

// F-21（DEEP_REVIEW 0ef3bbe）：React.lazy 必须在模块顶层创建，避免每次 App 渲染
// 生成新组件类型导致 Wizard 子树在 StrictMode 双渲染或未来加 state 时反复重挂、输入丢失。
// 动态 import 本身仍保留代码分割（避免与 ConfigPage 等形成循环依赖）。
const Wizard = React.lazy(() => import('./pages/Wizard'));

export default function App() {
  // 根据 URL hash 判断是 wizard 还是主窗口
  const hash = window.location.hash.replace('#', '');

  if (hash === 'wizard') {
    return (
        // chunk 加载瞬间闪一句英文 Loading 会造成混语观感——占位文案走双语表
        // （zh 值「加载中...」与原硬编码逐字一致，见 UX走查⑤ 守卫）。
        <React.Suspense fallback={<div className="app-loading" role="status" aria-live="polite">{shellT('shell.loading')}</div>}>
        <Wizard />
      </React.Suspense>
    );
  }

  return <MainWindow />;
}

/**
 * P1 背景圈闭：全屏日志查看器打开期间给背景根节点加 inert——原生屏蔽整个
 * 子树（Tab 不能越过覆盖层进入状态页/历史页控件，读屏也不会读到被遮挡内容）。
 * 查看器经 portal 挂在 document.body，不在本节点内，不会被连带屏蔽。
 * 从 MainWindow 原样提取（纯重构），仅改为 hook 返回 ref。
 */
function useLogViewerInert(): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => subscribeLogViewerCount((count) => {
    const el = ref.current;
    if (!el) return;
    if (count > 0) el.setAttribute('inert', '');
    else el.removeAttribute('inert');
  }), []);
  return ref;
}

/**
 * REG-01：Tab 选择器。角标与目标会话用 ref 读取最新值——它会被空依赖的
 * Ctrl+1..6 键盘 effect 长期持有，不能用首次渲染的闭包快照。
 * 切到工作台且角标 > 0 时派发 focus 事件，角标清零交给 LocalWorkbench 选中回调。
 */
function useTabSelector(
  setTab: (tab: Tab) => void,
  badge: WorkbenchAttentionBadge,
  firstNeedSessionId: string | null,
): (next: Tab, focus?: boolean) => void {
  const badgeRef = useRef(badge);
  badgeRef.current = badge;
  const firstNeedSessionIdRef = useRef(firstNeedSessionId);
  firstNeedSessionIdRef.current = firstNeedSessionId;
  return (next: Tab, focus = false): void => {
    setTab(next);
    if (next === 'workbench') {
      const badgeCount = badgeRef.current.count;
      const sessionId = firstNeedSessionIdRef.current;
      if (badgeCount > 0 && sessionId) {
        window.requestAnimationFrame(() => {
          try {
            window.dispatchEvent(new CustomEvent<WorkbenchFocusSessionDetail>(
              WORKBENCH_FOCUS_SESSION_EVENT,
              { detail: { sessionId } },
            ));
          } catch {
            /* CustomEvent 不可用（极端环境）：保留角标，不阻断 Tab 切换 */
          }
        });
      }
    }
    if (focus) {
      const meta = TABS.find((t) => t.key === next);
      if (meta) document.getElementById(meta.id)?.focus();
    }
  };
}

function MainWindow() {
  // 初始态从 localStorage 恢复（重开窗口记住上次 Tab），而非恒为 status。
  const [tab, setTab] = useState<Tab>(readInitialTab);
  const [maximized, setMaximized] = useState(false);
  // C-04：主窗 X 首次关闭的一次性托盘驻留气泡（显隐仅由 state 控制；
  // 「是否提示过」以 localStorage 标记为准，见 readCloseTipShown）。
  const [showCloseTip, setShowCloseTip] = useState(false);

  // GAP-01（R4-S1）：跨 Tab 角标逻辑原样提取到 useWorkbenchAttention（纯重构，行为不变）。
  // REG-01：额外提供 firstNeedSessionId / markSeen——角标点击直达待处理会话，
  // 会话真正选中后才由 LocalWorkbench 回调 markSeen 清零。
  const { badge: workbenchBadge, firstNeedSessionId, markSeen } = useWorkbenchAttention(tab);
  const selectTab = useTabSelector(setTab, workbenchBadge, firstNeedSessionId);
  const appRootRef = useLogViewerInert();

  useEffect(() => {
    const api = window.electronAPI;
    let mounted = true;
    if (typeof api?.getWindowState === 'function') {
      void api.getWindowState()
        .then((state: { maximized?: boolean }) => { if (mounted) setMaximized(state?.maximized === true); })
        .catch(() => {});
    }
    const off = typeof api?.onWindowMaximizeChange === 'function'
      ? api.onWindowMaximizeChange((value: boolean) => setMaximized(value))
      : null;
    return () => { mounted = false; if (typeof off === 'function') off(); };
  }, []);

  function toggleMaximize() {
    const action = window.electronAPI?.toggleMaximizeWindow;
    if (typeof action !== 'function') return;
    void action()
      .then((state: { maximized?: boolean }) => setMaximized(state?.maximized === true))
      .catch(() => {});
  }

  /**
   * 主窗关闭按钮统一入口（C-04）。X 的真实语义是隐藏进托盘（app 常驻）：
   * 首次点击拦截本次关闭、弹一次性气泡并同时落 localStorage 标记——这样
   * 气泡出现期间用户改点最小化/再点 X 等任何离开路径都视为已教育，直接
   * 放行且此后不再提示。已标记则行为与从前一致（直接关闭）。
   */
  function requestClose() {
    if (readCloseTipShown()) {
      window.electronAPI?.closeWindow?.();
      return;
    }
    if (!markCloseTipShown()) {
      // 标记写不进去：渲染层气泡与主进程标记会失配，交给主进程 close 教育兜底。
      window.electronAPI?.closeWindow?.();
      return;
    }
    setShowCloseTip(true);
  }

  /** 「知道了」：收起气泡并执行本次被拦截的关闭。 */
  function confirmClose() {
    setShowCloseTip(false);
    window.electronAPI?.closeWindow?.();
  }

  // 持久化：每次切换即落盘；读取在 readInitialTab 已做合法性校验。
  useEffect(() => {
    try {
      window.localStorage.setItem(TAB_STORAGE_KEY, tab);
    } catch {
      /* 持久化失败不阻断切换 */
    }
  }, [tab]);

  // Listen for main-process tab-switch requests (tray menu / T1 任务通知点击)
  useEffect(() => {
    const api = window.electronAPI;
    if (typeof api?.onSwitchTab === 'function') {
      // 主进程/桥已归一一次，这里再按同一白名单收一次：非法 tab 不切。
      // T1/T3：对象载荷转成 DOM CustomEvent（全局唯一 Tab 事件流），HistoryPage
      // 的同一监听据此落到具体执行；纯字符串形态仍走同路径，不新增 IPC。
      const unsub = api.onSwitchTab((payload: unknown) => {
        const detail = normalizeTabSwitchDetail(payload);
        if (!detail) return;
        window.dispatchEvent(new CustomEvent(TAB_SWITCH_EVENT, { detail }));
      });
      return () => unsub?.();
    }
  }, []);

  // 本地工作台专用打开请求（状态页入口走这条，不经 tab-switch 白名单）。
  useEffect(() => subscribeLocalWorkbenchOpen(() => setTab('workbench')), []);

  // Ctrl+1..6（Cmd 同）直达对应 Tab：长期多任务使用的键盘动线；数字越界忽略。
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const idx = Number(e.key) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= TAB_ORDER.length) return;
      e.preventDefault();
      // 焦点跟随到新 Tab，否则旧按钮变 tabIndex=-1 后键盘焦点悬空（roving tabindex 约定）。
      // selectTab 只依赖 setTab 与常量 TABS，首次渲染的闭包即可安全复用。
      selectTab(TAB_ORDER[idx], true);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // 页内跨 Tab 跳转（应用页「无应用日志」→ 历史页看执行日志）。
  // 与托盘路径同款白名单校验：detail 非法时忽略，不切（否则所有面板被隐藏）。
  // V4 后续优化：detail 支持对象形态 { tab, historyStatusFilter }（过滤字段由
  // HistoryPage 自行监听同一事件消费），纯字符串形态保持兼容。
  useEffect(() => {
    const onSwitch = (e: Event) => {
      const detail = normalizeTabSwitchDetail((e as CustomEvent).detail);
      if (detail) setTab(detail.tab);
    };
    window.addEventListener(TAB_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(TAB_SWITCH_EVENT, onSwitch);
  }, []);

  /**
   * Roving tabindex 键盘导航（WAI-ARIA Tabs 模式）：
   * ←/→ 在 Tab 间循环切换并把焦点跟随到新 Tab；Home/End 跳到首/末。
   * 焦点只停在「当前选中 Tab」上（tabIndex 0），其余为 -1——Tab 键进入 tablist
   * 直接落在当前 Tab，再用方向键穿梭，符合读屏/键盘用户预期。
   */
  const onTabListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = TAB_ORDER.indexOf(tab);
    let next: Tab | null = null;
    if (e.key === 'ArrowRight') {
      next = TAB_ORDER[(idx + 1) % TAB_ORDER.length];
    } else if (e.key === 'ArrowLeft') {
      next = TAB_ORDER[(idx - 1 + TAB_ORDER.length) % TAB_ORDER.length];
    } else if (e.key === 'Home') {
      next = TAB_ORDER[0];
    } else if (e.key === 'End') {
      next = TAB_ORDER[TAB_ORDER.length - 1];
    }
    if (next) {
      e.preventDefault();
      selectTab(next, true);
    }
  };

  /**
   * 顶栏双击最大化（V4-1 顶栏合并）：双击空白区（brand/tabs 间隙）切换最大化，
   * 双击命中按钮（tab/窗控）不触发——否则快速双击 tab 会被当成标题栏双击。
   */
  function handleTopbarDoubleClick(e: React.MouseEvent) {
    if ((e.target as HTMLElement).closest('button')) return;
    toggleMaximize();
  }

  return (
    <div className="app" ref={appRootRef}>
      {/* 单行顶栏（≥900px）：brand + tabs + 窗控同排，纵向 90px→48px 让给日志工作区；
          窄窗（<900px）CSS 折行回两行。拖拽区 = brand 与 tabs 容器空白（按钮 no-drag）；
          双击空白区切换最大化（Windows 标题栏惯例，无边框下自行补上） */}
      <div className="topbar" onDoubleClick={handleTopbarDoubleClick}>
        <div className="topbar-brand">
          {/* BRAND（2026-11-02）：顶栏标志位从闪电换成**狐狸**。
              与中台侧边栏同一条判据：狐狸是产品形象（人看得见的地方），六边形 +
              箭头是状态语汇（托盘三态仍用它，本次刻意不动）。它不是图标语义，是
              「这是哪个产品」——所以 aria-hidden 保持装饰、alt 走空。
              资源来自 scripts/brand/build-fox-assets.py（与安装包图标同源）。 */}
          <img
            className="titlebar-mark"
            src={foxImg}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
          <span className="titlebar-title">AutoCodeFlow</span>
          <span className="titlebar-edition" aria-hidden="true">{shellT('shell.edition')}</span>
        </div>
        <div className="topbar-tabs">
          {/* Tab 导航：roving tabindex + ←/→/Home/End 键盘穿梭 */}
          <div
            className="tabs"
            role="tablist"
            aria-label={shellT('shell.tablistAria')}
            onKeyDown={onTabListKeyDown}
          >
            {TABS.map((meta, idx) => {
              const active = tab === meta.key;
              return (
                <React.Fragment key={meta.key}>
                  {/* R3/WB-03：视觉分组——工作台（默认落地页）之后加一道轻分隔，
                      把「状态监控 + 工作台」与「记录 / 管理」两组区分开。
                      纯装饰 aria-hidden 节点：不进 tablist 的 tab 序列，
                      不改变 TAB_ORDER / roving tabindex / 持久化键。 */}
                  {meta.key === 'history' && (
                    <span className="tab-divider" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    className={`tab${active ? ' active' : ''}`}
                    onClick={() => selectTab(meta.key)}
                    role="tab"
                    aria-selected={active}
                    aria-controls={meta.panel}
                    id={meta.id}
                    // P3-12①：快捷键提示走词条（zh 全角/en 半角括号，双语表
                    // shell.tabTooltip 承接），不再模板字符串硬拼全角括号。
                    title={shellT('shell.tabTooltip', meta.label, idx + 1)}
                    // GAP-01：角标同时进可访问名，不只靠视觉数字。
                    aria-label={
                      meta.key === 'workbench' && workbenchBadge.count > 0
                        ? shellT('shell.tabPendingAria', meta.label, workbenchBadge.count)
                        : undefined
                    }
                    // roving tabindex：仅当前选中 Tab 可被 Tab 键聚焦
                    tabIndex={active ? 0 : -1}
                  >
                    <TabIcon kind={meta.key} />
                    {meta.label}
                    {meta.key === 'workbench' && workbenchBadge.count > 0 && (
                      <span
                        className={`tab-badge${workbenchBadge.failed ? ' is-error' : ''}`}
                        data-testid="workbench-tab-badge"
                        aria-hidden="true"
                      >
                        {workbenchBadge.count > 99 ? '99+' : workbenchBadge.count}
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        </div>
        <div className="topbar-controls">
          <button
            className="titlebar-btn"
            onClick={() => window.electronAPI?.minimizeWindow?.()}
            title={shellT('shell.winMinTitle')}
            aria-label={shellT('shell.winMinAria')}
          >
            <svg className="titlebar-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M5 12h14" /></svg>
          </button>
          <button
            className="titlebar-btn"
            onClick={toggleMaximize}
            title={maximized ? shellT('shell.winRestoreTitle') : shellT('shell.winMaxTitle')}
            aria-label={maximized ? shellT('shell.winRestoreAria') : shellT('shell.winMaxAria')}
          >
            <svg className="titlebar-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true" focusable="false">
              {maximized ? <><path d="M8 7V4h11v11h-3" /><rect x="5" y="9" width="11" height="11" rx="1" /></> : <rect x="5" y="5" width="14" height="14" rx="1" />}
            </svg>
          </button>
          <button
            className="titlebar-btn titlebar-btn-close"
            onClick={requestClose}
            title={shellT('shell.winCloseTitle')}
            aria-label={shellT('shell.winCloseAria')}
          >
            <svg className="titlebar-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
      </div>

      {/* C-04：首次点 X 的一次性托盘驻留提示（非打断式：status + aria-live=polite；
          标记在气泡出现时已落盘，气泡期间再点 X / 最小化均直接放行）。
          V4-1（G-04）：文案改实——X 的语义是窗口关闭 + 应用驻留托盘（下次打开
          重建窗口），不是「最小化」，首次教育必须说准。 */}
      {showCloseTip && (
        <div className="close-tip" role="status" aria-live="polite">
          <p className="close-tip-line">{shellT('shell.closeTipLine1')}</p>
          <p className="close-tip-line">{shellT('shell.closeTipLine2')}</p>
          <button type="button" className="btn btn-sm btn-primary" onClick={confirmClose}>
            {shellT('shell.closeTipGotIt')}
          </button>
        </div>
      )}

      {/* 内容区 — 所有页面常驻 DOM，用 display 控制显隐，避免切 tab 时重新挂载导致闪烁。
          面板 DOM 序随六 Tab 顺序（状态→本地工作台→历史→应用→中台操作→配置），显隐由 hidden 控制。 */}
      <main className="main-content">
        <div id="status-panel" role="tabpanel" aria-labelledby="status-tab" hidden={tab !== 'status'} className={tab === 'status' ? 'tab-panel is-active' : 'tab-panel'}><StatusWindow active={tab === 'status'} /></div>
        <div id="workbench-panel" role="tabpanel" aria-labelledby="workbench-tab" hidden={tab !== 'workbench'} className={tab === 'workbench' ? 'tab-panel is-active' : 'tab-panel'}><LocalWorkbench active={tab === 'workbench'} onFocusSessionSeen={markSeen} /></div>
        <div id="history-panel" role="tabpanel" aria-labelledby="history-tab" hidden={tab !== 'history'} className={tab === 'history' ? 'tab-panel is-active' : 'tab-panel'}><HistoryPage active={tab === 'history'} /></div>
        <div id="apps-panel" role="tabpanel" aria-labelledby="apps-tab" hidden={tab !== 'apps'} className={tab === 'apps' ? 'tab-panel is-active' : 'tab-panel'}><AppsPage /></div>
        <div id="console-panel" role="tabpanel" aria-labelledby="console-tab" hidden={tab !== 'console'} className={tab === 'console' ? 'tab-panel is-active' : 'tab-panel'}><AcfConsole active={tab === 'console'} /></div>
        <div id="config-panel" role="tabpanel" aria-labelledby="config-tab" hidden={tab !== 'config'} className={tab === 'config' ? 'tab-panel is-active' : 'tab-panel'}><ConfigPage /></div>
      </main>
    </div>
  );
}
