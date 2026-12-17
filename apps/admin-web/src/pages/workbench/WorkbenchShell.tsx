/**
 * Console V5 —— 工作台壳层：一条顶栏 + 卡片化三栏控制台。
 *
 * 职责：只做布局与顶栏（标题 / 会话计数 / 实时态 / 抽屉开关 / 新建会话），
 * 以及错误与降级横幅。不持业务状态、不发请求。
 *
 * 空态（0 个会话）只保留 rail 里的唯一新建入口，顶栏全局入口随之隐藏，
 * 避免「发起任务」与「新建会话」两个同义 CTA 同屏；非空态顶栏保留全局入口。
 * 单栏窄屏 rail 收在抽屉里，顶栏入口保留，避免空态没有任何可见的新建入口。
 *
 * 断点：≥1280 三栏（rail 264 / center / inspector 320）；820–1279 两栏
 * （inspector 走 Drawer）；<820 单栏（rail 与 inspector 都走 Drawer）。
 * 与 V4 兼容钩子 `v4-workspace` / `wb-ux-shell` / `v4-col` 逐字保留（单测断言 class）。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Drawer } from 'antd';
import { EyeOutlined, MenuOutlined, PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { getDesktopBridge } from '../../api/desktop-bridge';
import type { WorkbenchStreamStatus } from './stream';

export interface WorkbenchShellProps {
  isMobile: boolean;
  railOpen: boolean;
  inspectorOpen: boolean;
  rail: ReactNode;
  center: ReactNode;
  inspector: ReactNode;
  error: string | null;
  /** 面向用户的错误标题；缺省时退回原始 error 文案。 */
  errorTitle?: ReactNode;
  /** 可执行指引（如「去哪配置模型」）；缺省时只渲染标题。 */
  errorDescription?: ReactNode;
  fallback: boolean;
  onRetry?: () => void;
  /** 兼容既有调用点：工作态现在由会话头呈现，不在顶栏重复。 */
  working?: boolean;
  /** 兼容既有调用点：待审批数现在只在会话头 / 检查面板呈现。 */
  pendingApprovals?: number;
  /** 顶栏口径：会话总数 / 进行中数。错误态可传本地化占位「—」（string）。 */
  sessionCount?: number | string;
  activeCount?: number | string;
  /** 抽屉的上下文标题：当前会话名（无会话时留空，抽屉标题退回栏目名）。 */
  contextTitle?: string | null;
  /**
   * 中栏「检查面板」入口的请求序号：≤1279 时检查面板不在 DOM 里而是抽屉，
   * 这个计数一变就把抽屉打开；宽屏则走 onToggleInspector 的常驻列开关。
   */
  inspectorRequest?: number;
  /**
   * 会话流状态：connecting（建流中）/ live（SSE 直连）/ polling（降级轮询）。
   * null 表示尚未选中会话——此时不渲染连通状态 chip，避免「离线」误导用户
   * 以为平台或 Agent 不可用（真正原因只是还没有会话可订阅）。
   */
  streamStatus?: WorkbenchStreamStatus | null;
  onNewTask?: () => void;
  onOpenRail: () => void;
  onCloseRail: () => void;
  onToggleInspector: () => void;
  onCloseInspector: () => void;
}

function mediaMatches(query: string): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(query).matches;
}

function useMediaFlag(query: string): boolean {
  const [matches, setMatches] = useState(() => mediaMatches(query));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    setMatches(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** DL-21：桌面桥推送配置失效时给出明确提示；只读订阅，不回写配置。 */
function useDesktopConfigInvalid(): boolean {
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (typeof bridge?.onConfigChanged !== 'function') return;
    return bridge.onConfigChanged((payload) => {
      setInvalid((payload as { valid?: unknown } | null)?.valid === false);
    });
  }, []);
  return invalid;
}

export default function WorkbenchShell({
  isMobile, railOpen, inspectorOpen, rail, center, inspector,
  error, errorTitle, errorDescription, fallback, onRetry,
  streamStatus = null, sessionCount = 0, activeCount = 0,
  contextTitle = null, inspectorRequest = 0, onNewTask,
  onOpenRail, onCloseRail, onToggleInspector, onCloseInspector,
}: WorkbenchShellProps) {
  const { t } = useTranslation();
  const railToggleRef = useRef<HTMLButtonElement | null>(null);
  const inspectorToggleRef = useRef<HTMLButtonElement | null>(null);
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false);
  const wide = useMediaFlag('(min-width: 1280px)');
  const configInvalid = useDesktopConfigInvalid();
  const narrow = useMediaFlag('(max-width: 819px)');
  const singleColumn = isMobile || narrow;
  const inlineInspector = wide && !singleColumn;
  const shellLayout = inlineInspector ? 'three' : singleColumn ? 'one' : 'two';
  // 空态只保留一个新建入口：宽屏/两栏由 rail 空态 CTA 承担，顶栏全局入口隐藏。
  // 单栏时 rail 收在抽屉里，若也隐藏顶栏会让空态没有任何可见入口，故保留顶栏。
  // sessionCount 为 '—'（会话列表加载失败）时按未知处理，不隐藏。
  const showTopNewSession = singleColumn || sessionCount !== 0;

  // 中栏的「检查面板」入口在窄屏必须真的打开抽屉：只翻 inspectorOpen 时
  // 抽屉状态不动，用户点了没反应（390/1024 实测）。
  const lastInspectorRequest = useRef(inspectorRequest);
  useEffect(() => {
    if (inspectorRequest === lastInspectorRequest.current) return;
    lastInspectorRequest.current = inspectorRequest;
    if (!inlineInspector) setInspectorDrawerOpen(true);
  }, [inspectorRequest, inlineInspector]);

  const toggleInspector = () => {
    if (inlineInspector) onToggleInspector();
    else setInspectorDrawerOpen((v) => !v);
  };

  const workspaceClass = [
    'cxwb-body',
    'v4-workspace',
    'wb-ux-shell',
    singleColumn ? 'v4-workspace--one wb-ux-shell-mobile' : '',
    wide && !singleColumn ? 'wb-ux-shell-wide' : '',
    !wide && !singleColumn ? 'v4-workspace--two' : '',
  ].filter(Boolean).join(' ');

  // 三态各自可读：连接中（建 SSE）/ 实时（直连）/ 轮询（降级）。无会话不显示。
  // A11Y-ASYNC-05：chip 是可见状态且文字已随流变化，就地 role=status + aria-live
  // （同 Dashboard 重连 chip 范式）；点与 title 不进播报，无需新 locale 键。
  const streamLabel = streamStatus === 'live'
    ? t('workbench.v2.live')
    : streamStatus === 'polling'
      ? t('workbench.v2.polling')
      : streamStatus === 'connecting'
        ? t('workbench.v2.connecting')
        : null;
  const streamDot = streamStatus === 'live'
    ? 'cx-dot--live'
    : streamStatus === 'polling'
      ? 'cx-dot--warn'
      : 'cx-dot--idle';
  const streamTone = streamStatus === 'live'
    ? ''
    : streamStatus === 'polling'
      ? ' cxwb-live--degraded'
      : ' cxwb-live--idle';

  return (
    <>
      <div className="cxwb">
        <header className="cxwb-top" data-testid="page-header">
          <div
            className="cxwb-top-main"
            data-testid="workbench-shell-meta"
            aria-label={t('workbench.v2.sessionHead')}
          >
            <h1 className="cxwb-title">{t('workbench.page.title')}</h1>
            <span className="cxwb-meta">
              {t('console.wb.sessionCount', { count: sessionCount })}
              <span aria-hidden="true"> · </span>
              {t('console.wb.activeCount', { count: activeCount })}
            </span>
            {streamLabel ? (
              <span
                className={`cx-chip cxwb-live${streamTone}`}
                data-testid="workbench-stream-chip"
                data-status={streamStatus ?? undefined}
                title={t('workbench.stream.statusHint')}
                role="status"
                aria-live="polite"
              >
                <span className={`cx-dot ${streamDot}`} aria-hidden="true" />
                {streamLabel}
              </span>
            ) : null}
          </div>
          <div className="cx-actions">
            <Button
              ref={railToggleRef}
              className="cxwb-toggle"
              icon={<MenuOutlined aria-hidden />}
              onClick={() => {
                // 窄屏抽屉一键开/关：已开则关（抽屉 onClose 已把焦点回还到本按钮），
                // 未开则打开。aria-expanded 继续与 railOpen 同步。
                if (railOpen) onCloseRail();
                else onOpenRail();
              }}
              aria-expanded={railOpen}
              aria-controls="wb-ux-rail-drawer"
              data-testid="workbench-rail-toggle"
            >
              {t('console.wb.sessions')}
            </Button>
            <Button
              ref={inspectorToggleRef}
              className="cxwb-toggle"
              icon={<EyeOutlined aria-hidden />}
              onClick={toggleInspector}
              aria-expanded={inspectorOpen || inspectorDrawerOpen}
              aria-controls="wb-ux-inspector-drawer"
              data-testid="workbench-inspector-toggle"
            >
              {t('workbench.layout.inspector')}
            </Button>
            {showTopNewSession ? (
              <Button
                type="primary"
                className="wb2-primary"
                icon={<PlusOutlined aria-hidden />}
                onClick={onNewTask}
                data-testid="workbench-start-task"
              >
                {t('workbench.v2.startTask')}
              </Button>
            ) : null}
          </div>
        </header>

        {error || fallback ? (
          <div className="cxwb-banner">
            {error ? (
              <Alert
                type="error"
                showIcon
                title={errorTitle ?? error}
                description={errorDescription}
                closable
                action={onRetry ? <Button size="small" onClick={onRetry}>{t('workbench.action.retry')}</Button> : undefined}
              />
            ) : (
              <Alert type="warning" showIcon title={t('workbench.stream.fallback')} closable />
            )}
          </div>
        ) : null}
        {configInvalid ? (
          <div className="cxwb-banner">
            <Alert
              type="error"
              showIcon
              title={t('workbench.config.changed')}
              data-testid="workbench-config-changed"
            />
          </div>
        ) : null}

        <div className={workspaceClass} data-testid="workbench-shell" data-layout={shellLayout}>
          {singleColumn ? null : (
            <section
              className="v4-col cxwb-panel cxwb-rail"
              data-testid="workbench-rail-column"
              aria-label={t('workbench.layout.sessions')}
            >
              {rail}
            </section>
          )}
          <section className="cxwb-panel cxwb-center" aria-label={t('workbench.v2.conversation')}>
            {center}
          </section>
          {inlineInspector ? (
            <section
              className="v4-col cxwb-panel cxwb-inspector"
              data-testid="workbench-inspector-column"
              aria-label={t('workbench.layout.inspector')}
            >
              {inspector}
            </section>
          ) : null}
        </div>
      </div>

      <Drawer
        id="wb-ux-rail-drawer"
        rootClassName="wb-ux-drawer cxwb-drawer"
        open={singleColumn && railOpen}
        onClose={() => {
          onCloseRail();
          requestAnimationFrame(() => railToggleRef.current?.focus());
        }}
        title={(
          <span className="cxwb-drawer-title">
            <span className="cxwb-drawer-title-main">{t('console.wb.sessions')}</span>
            <span className="cxwb-drawer-title-sub">
              {t('console.wb.sessionCount', { count: sessionCount })}
              <span aria-hidden="true"> · </span>
              {t('console.wb.activeCount', { count: activeCount })}
            </span>
          </span>
        )}
        closeIcon={<span className="cxwb-drawer-close" aria-hidden="true">✕</span>}
        size={isMobile ? '100%' : 360}
        keyboard
        autoFocus
        destroyOnHidden
        styles={{ body: { padding: 0 } }}
      >
        {rail}
      </Drawer>
      <Drawer
        id="wb-ux-inspector-drawer"
        rootClassName="wb-ux-drawer cxwb-drawer"
        open={!inlineInspector && inspectorDrawerOpen}
        onClose={() => {
          setInspectorDrawerOpen(false);
          if (inspectorOpen) onCloseInspector();
          requestAnimationFrame(() => inspectorToggleRef.current?.focus());
        }}
        title={(
          <span className="cxwb-drawer-title">
            <span className="cxwb-drawer-title-main">{contextTitle || t('workbench.layout.inspector')}</span>
            <span className="cxwb-drawer-title-sub">
              {t('console.wb.sessionCount', { count: sessionCount })}
              <span aria-hidden="true"> · </span>
              {t('console.wb.activeCount', { count: activeCount })}
            </span>
          </span>
        )}
        closeIcon={<span className="cxwb-drawer-close" aria-hidden="true">✕</span>}
        size={isMobile ? '100%' : 400}
        keyboard
        autoFocus
        destroyOnHidden
        styles={{ body: { padding: 0 } }}
      >
        {inspector}
      </Drawer>
    </>
  );
}
