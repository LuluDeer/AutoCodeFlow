// ALLOW: Wave 44–58 功能与测试集中本文件（WorkbenchInspectorImpl@L421 函数体 318 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Console V5 —— 右栏检查面板。
 *
 * 「事实 / 说明 / 协作树」+ 按需停靠的「来源与产物预览」页签：
 * - 反劫持焦点纪律（Anti-Hijack）：显式区分用户手动折叠（按会话持久化）与后台自动打开事件，
 *   后台产物/工具/步骤更新绝不弹开用户已折叠的面板，也不抢走用户正在浏览的页签，仅以轻未读点提示；
 * - 非阻塞停靠预览：选中引用 `[n]` 或产物预览时在面板内侧并排呈现，不遮挡主对话与输入区；
 * - 审批处置仍然只在主时间线，这里只做只读摘要与跳转。既有 data-testid 全部保留。
 */
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button, Spin, Tabs, Tooltip } from 'antd';
import {
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { fetchWorkbenchArtifactPreview } from '../../api/workbench';
import { artifactsApi } from '../../api/artifacts';
import type {
  WorkbenchArtifact,
  WorkbenchArtifactPreview,
  WorkbenchSessionDetail,
} from '../../pages/workbench/types-public';
import type { WorkbenchApprovalAction } from './WorkbenchTimeline';
import { parseArtifactUrl } from '../../pages/workbench/format';
import { InspectorNavigation } from '../../pages/workbench/inspector-navigation';
import { showApiError } from '../../utils/error';
import type { MarkdownCitationItem } from '../markdown/CitationPill';
// 事实/说明/预览页签各自外提，保持主组件体量远低于函数行上限。
import InspectorFacts from './inspector/InspectorFacts';
import { InspectorDismiss } from './inspector/InspectorDismiss';
import { focusApprovalDom, focusTimelineDom } from './inspector/focusApproval';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import InspectorNotes from './inspector/InspectorNotes';
import InspectorSourcePreviewTab from './InspectorSourcePreviewTab';

import type { SubagentTreeNode } from '../../api/memoryAssetBridge';
import type { ArtifactLiveCanvasItem } from './ArtifactLiveCanvasDrawer';

// PERF-02 Slice 2A：子 Agent 协作树仅在切到 subagents Tab 时按需加载与挂载。
const SubagentTreePanel = lazy(() => import('./SubagentTreePanel'));
const SessionCapabilityManifestDrawer = lazy(
  () => import('./SessionCapabilityManifestDrawer'),
);
const ArtifactLiveCanvasDrawer = lazy(
  () => import('./ArtifactLiveCanvasDrawer'),
);
const InvestigationGraphTab = lazy(() => import('./InvestigationGraphTab'));

export type WorkbenchInspectorTabKey =
  | 'facts'
  | 'notes'
  | 'subagents'
  | 'investigation'
  | 'preview';

export interface WorkbenchInspectorAutoOpenEvent {
  tab?: WorkbenchInspectorTabKey;
  /** Monotonic nonce signaling a background auto-open request. */
  nonce: number;
}

export interface WorkbenchInspectorProps {
  detail: WorkbenchSessionDetail | null;
  actingKey?: string | null;
  /** 保留兼容旧调用方；Inspector 不提供第二个审批处置入口。 */
  onDecide?: (key: string, decision: WorkbenchApprovalAction) => void;
  verification?: { cardHash?: string; policyGeneration?: string } | null;
  /** 子 Agent 协作树点击跳转会话回调。 */
  onSelectSession?: (sessionId: string) => void;
  /** 子 Agent 协作树速览抽屉触发回调（不离开当前主会话）。 */
  onPeekSubSession?: (node: SubagentTreeNode) => void;
  /** 可选当前选中引用，在检查面板内停靠预览（带句子重叠高亮，不阻断输入区）。 */
  activeCitation?: MarkdownCitationItem | null;
  /** 可选引用句重叠高亮查询串。 */
  highlightQuery?: string | null;
  /** 清除停靠引用预览的回调。 */
  onClearActiveCitation?: () => void;
  /** 后台自动打开事件：遵守反劫持纪律，绝不强开已折叠面板或抢占当前页签。 */
  autoOpenEvent?: WorkbenchInspectorAutoOpenEvent | null;
  /** 可选受控折叠态（由用户显式折叠产生）。 */
  userCollapsed?: boolean;
  /** 用户显式折叠或展开面板时的回调。 */
  onUserCollapsedChange?: (collapsed: boolean) => void;
}

interface PreviewState {
  loading: boolean;
  data: WorkbenchArtifactPreview | null;
  error: string | null;
  imageUrl: string | null;
}

const INSPECTOR_COLLAPSE_STORAGE_PREFIX = 'acf.wb.inspector.userCollapsed.';

const INSPECTOR_BILINGUAL_COPY = {
  zh: {
    graphTab: '推理图谱',
  },
  en: {
    graphTab: 'Graph',
    graphTabTitle: 'Investigation Graph',
  },
} as const;

function readStoredUserCollapsed(sessionKey: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage?.getItem(`${INSPECTOR_COLLAPSE_STORAGE_PREFIX}${sessionKey}`) === '1';
  } catch {
    return false;
  }
}

function writeStoredUserCollapsed(sessionKey: string, collapsed: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(
      `${INSPECTOR_COLLAPSE_STORAGE_PREFIX}${sessionKey}`,
      collapsed ? '1' : '0',
    );
  } catch {
    /* 存储不可用时忽略持久化异常 */
  }
}

function computeFactsSignature(detail: WorkbenchSessionDetail | null): string {
  if (!detail) return '';
  const artifactSig = (detail.artifacts ?? []).map((a) => a.id).join(',');
  const approvalSig = (detail.approvalItems ?? [])
    .map((a) => `${a.approvalKey}:${a.status}`)
    .join(',');
  return `${artifactSig}|${approvalSig}|${detail.phase ?? ''}|${detail.waitingFor ?? ''}|${(detail.toolCalls ?? []).length}`;
}

function computeNotesSignature(
  detail: WorkbenchSessionDetail | null,
  verification: { cardHash?: string; policyGeneration?: string } | null | undefined,
): string {
  const steps = detail?.steps ?? [];
  const lastSeq = steps.length > 0 ? steps[steps.length - 1]?.seq ?? '' : '';
  return `${steps.length}:${lastSeq}|${verification?.cardHash ?? ''}|${verification?.policyGeneration ?? ''}`;
}

/** 最近步骤锚点：只在主时间线内查 data-step-seq，临时 tabIndex=-1 失焦即还原。 */
function focusStepDom(seq: number): void {
  const node = document.querySelector<HTMLElement>(
    `[data-testid="workbench-timeline"] [data-step-seq="${seq}"]`,
  );
  if (!node) {
    focusTimelineDom();
    return;
  }
  if (!node.hasAttribute('tabindex')) {
    node.setAttribute('tabindex', '-1');
    node.addEventListener('blur', () => node.removeAttribute('tabindex'), { once: true });
  }
  node.scrollIntoView?.({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  node.focus?.({ preventScroll: true });
}

function useArtifactPreview(artifact: WorkbenchArtifact | null) {
  const [state, setState] = useState<PreviewState>({
    loading: false,
    data: null,
    error: null,
    imageUrl: null,
  });

  useEffect(() => {
    if (!artifact) {
      setState({ loading: false, data: null, error: null, imageUrl: null });
      return;
    }
    const controller = new AbortController();
    const parsed = parseArtifactUrl(artifact);
    setState({ loading: true, data: null, error: null, imageUrl: null });
    if (!parsed) {
      setState({ loading: false, data: null, error: 'invalid artifact url', imageUrl: null });
      return;
    }

    let objectUrl: string | null = null;
    void (async () => {
      try {
        const ext = artifact.name.split('.').pop()?.toLowerCase() ?? '';
        if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) {
          const blob = await artifactsApi.fetchBlob(parsed.execId, parsed.name, controller.signal);
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setState({
            loading: false,
            data: {
              name: artifact.name,
              mimeType: blob.type || `image/${ext}`,
              size: blob.size,
              truncated: false,
              kind: 'image',
              content: null,
            },
            error: null,
            imageUrl: objectUrl,
          });
          return;
        }
        const data = await fetchWorkbenchArtifactPreview(artifact, controller.signal);
        if (!controller.signal.aborted) {
          setState({ loading: false, data, error: null, imageUrl: null });
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setState({ loading: false, data: null, error: msg, imageUrl: null });
      }
    })();

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artifact]);

  return state;
}

/**
 * 反劫持焦点纪律 Hook：
 * - 按会话持久化用户显式折叠态；
 * - 后台更新或 autoOpenEvent 绝不弹开已折叠面板或抢占当前页签，仅点亮未读指示点；
 * - 仅在用户主动切换页签/展开或显式点选引用/产物时才切页或展开。
 */
function useInspectorFocusDiscipline({
  sessionKey,
  factsSig,
  notesSig,
  autoOpenEvent,
  controlledCollapsed,
  onUserCollapsedChange,
  initialTab,
}: {
  sessionKey: string;
  factsSig: string;
  notesSig: string;
  autoOpenEvent?: WorkbenchInspectorAutoOpenEvent | null;
  controlledCollapsed?: boolean;
  onUserCollapsedChange?: (collapsed: boolean) => void;
  initialTab: WorkbenchInspectorTabKey;
}) {
  const [activeTab, setActiveTab] = useState<WorkbenchInspectorTabKey>(initialTab);
  const [internalCollapsed, setInternalCollapsed] = useState<boolean>(() =>
    readStoredUserCollapsed(sessionKey),
  );
  const [unreadTabs, setUnreadTabs] = useState<Set<WorkbenchInspectorTabKey>>(() => new Set());

  const isCollapsed = controlledCollapsed ?? internalCollapsed;
  const isCollapsedRef = useRef(isCollapsed);
  isCollapsedRef.current = isCollapsed;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const snapshotRef = useRef({ sessionKey, factsSig, notesSig });
  const lastAutoNonceRef = useRef<number | null>(autoOpenEvent?.nonce ?? null);

  const markUnread = useCallback((tab: WorkbenchInspectorTabKey) => {
    setUnreadTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  }, []);

  const clearUnread = useCallback((tab: WorkbenchInspectorTabKey) => {
    setUnreadTabs((prev) => {
      if (!prev.has(tab)) return prev;
      const next = new Set(prev);
      next.delete(tab);
      return next;
    });
  }, []);

  useEffect(() => {
    if (snapshotRef.current.sessionKey === sessionKey) return;
    snapshotRef.current = { sessionKey, factsSig, notesSig };
    setUnreadTabs(new Set());
    if (controlledCollapsed === undefined) {
      setInternalCollapsed(readStoredUserCollapsed(sessionKey));
    }
  }, [sessionKey, factsSig, notesSig, controlledCollapsed]);

  useEffect(() => {
    const prev = snapshotRef.current;
    if (prev.sessionKey !== sessionKey) return;
    const factsChanged = prev.factsSig !== factsSig;
    const notesChanged = prev.notesSig !== notesSig;
    if (!factsChanged && !notesChanged) return;
    snapshotRef.current = { sessionKey, factsSig, notesSig };

    if (factsChanged && (isCollapsedRef.current || activeTabRef.current !== 'facts')) {
      markUnread('facts');
    }
    if (notesChanged && (isCollapsedRef.current || activeTabRef.current !== 'notes')) {
      markUnread('notes');
    }
  }, [sessionKey, factsSig, notesSig, markUnread]);

  useEffect(() => {
    if (!autoOpenEvent || autoOpenEvent.nonce === lastAutoNonceRef.current) return;
    lastAutoNonceRef.current = autoOpenEvent.nonce;
    const targetTab: WorkbenchInspectorTabKey = autoOpenEvent.tab ?? 'facts';
    if (isCollapsedRef.current || activeTabRef.current !== targetTab) {
      markUnread(targetTab);
    }
  }, [autoOpenEvent, markUnread]);

  const setUserCollapsed = useCallback(
    (next: boolean) => {
      if (controlledCollapsed === undefined) setInternalCollapsed(next);
      writeStoredUserCollapsed(sessionKey, next);
      onUserCollapsedChange?.(next);
      if (!next) clearUnread(activeTabRef.current);
    },
    [controlledCollapsed, sessionKey, onUserCollapsedChange, clearUnread],
  );

  const selectTab = useCallback(
    (nextTab: WorkbenchInspectorTabKey) => {
      setActiveTab(nextTab);
      clearUnread(nextTab);
    },
    [clearUnread],
  );

  return { activeTab, isCollapsed, unreadTabs, selectTab, setUserCollapsed, markUnread };
}

function WorkbenchInspectorImpl({
  detail,
  verification,
  onSelectSession,
  onPeekSubSession,
  activeCitation = null,
  highlightQuery = null,
  onClearActiveCitation,
  autoOpenEvent = null,
  userCollapsed: controlledCollapsed,
  onUserCollapsedChange,
}: WorkbenchInspectorProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const biCopy = isEn ? INSPECTOR_BILINGUAL_COPY.en : INSPECTOR_BILINGUAL_COPY.zh;
  const navigate = useContext(InspectorNavigation);
  const dismiss = useContext(InspectorDismiss);
  const panel = useRef<HTMLDivElement>(null);
  const previewTrigger = useRef<HTMLElement | null>(null);
  const focusAfterTab = useRef<'preview' | 'facts' | null>(null);
  const sessionKey = detail?.sessionId ?? 'default';

  const [manifestOpen, setManifestOpen] = useState(false);
  const [liveCanvasOpen, setLiveCanvasOpen] = useState(false);

  const [previewTarget, setPreviewTarget] = useState<WorkbenchArtifact | null>(null);
  const [previewMode, setPreviewMode] = useState<'citation' | 'artifact'>(
    activeCitation ? 'citation' : 'artifact',
  );
  const [downloadingPreview, setDownloadingPreview] = useState(false);
  const preview = useArtifactPreview(previewTarget);
  /** IMAGE-FALLBACK：产物 kind 仅按扩展名判定，解码失败时收敛到既有错误态。 */
  const [imageLoadFailed, setImageLoadFailed] = useState(false);

  const { activeTab, isCollapsed, unreadTabs, selectTab, setUserCollapsed, markUnread } =
    useInspectorFocusDiscipline({
      sessionKey,
      factsSig: computeFactsSignature(detail),
      notesSig: computeNotesSignature(detail, verification),
      autoOpenEvent,
      controlledCollapsed: dismiss ? false : controlledCollapsed,
      onUserCollapsedChange,
      initialTab: activeCitation ? 'preview' : 'facts',
    });

  useEffect(() => { setImageLoadFailed(false); }, [preview.imageUrl]);
  useEffect(() => {
    setPreviewTarget(null);
    setManifestOpen(false);
    setLiveCanvasOpen(false);
    previewTrigger.current = null;
    focusAfterTab.current = null;
    if (activeTabRef.current === 'preview' && !prevCitationRef.current) selectTab('facts');
  }, [sessionKey, selectTab]);

  const prevCitationRef = useRef<MarkdownCitationItem | null>(activeCitation);
  const mountedRef = useRef(false);
  const isCollapsedRef = useRef(isCollapsed);
  isCollapsedRef.current = isCollapsed;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      if (activeCitation && isCollapsedRef.current) markUnread('preview');
      return;
    }
    if (activeCitation === prevCitationRef.current) return;
    prevCitationRef.current = activeCitation;
    if (activeCitation) {
      setPreviewMode('citation');
      if (isCollapsedRef.current) setUserCollapsed(false);
      selectTab('preview');
    } else if (!previewTarget && activeTabRef.current === 'preview') {
      selectTab('facts');
    }
  }, [activeCitation, previewTarget, markUnread, selectTab, setUserCollapsed]);

  useLayoutEffect(() => {
    if (!focusAfterTab.current || activeTab !== focusAfterTab.current) return;
    focusAfterTab.current = null;
    const button = activeTab === 'facts' ? previewTrigger.current : null;
    const target = button?.isConnected ? button : panel.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    target?.focus({ preventScroll: true });
    if (button?.isConnected) button.scrollIntoView?.({ block: 'nearest' });
  }, [activeTab]);

  const handleOpenArtifactPreview = (artifact: WorkbenchArtifact, trigger: HTMLElement) => {
    previewTrigger.current = trigger;
    focusAfterTab.current = 'preview';
    setPreviewTarget(artifact);
    setPreviewMode('artifact');
    if (isCollapsed) setUserCollapsed(false);
    selectTab('preview');
  };

  const handleOpenLiveCanvas = (artifact: WorkbenchArtifact) => {
    setPreviewTarget(artifact);
    setPreviewMode('artifact');
    setLiveCanvasOpen(true);
  };

  const liveCanvasItem: ArtifactLiveCanvasItem | null = previewTarget
    ? {
        id: previewTarget.id,
        title: previewTarget.name,
        content: preview.data?.content ?? '',
        updatedAt: previewTarget.createdAt ?? undefined,
      }
    : null;

  const handleClearArtifactPreview = () => {
    setPreviewTarget(null);
    if (!activeCitation && activeTab === 'preview') {
      focusAfterTab.current = 'facts';
      selectTab('facts');
    }
    else if (activeCitation) setPreviewMode('citation');
  };

  const handleClearCitation = () => {
    onClearActiveCitation?.();
    if (!previewTarget && activeTab === 'preview') selectTab('facts');
    else if (previewTarget) setPreviewMode('artifact');
  };

  const handleDownloadPreview = async (artifact: WorkbenchArtifact) => {
    const parsed = parseArtifactUrl(artifact);
    if (!parsed) return;
    setDownloadingPreview(true);
    try {
      await artifactsApi.downloadArtifact(parsed.execId, parsed.name);
    } catch (err) {
      showApiError(err, t('workbench.action.failed'));
    } finally {
      setDownloadingPreview(false);
    }
  };

  const renderTabLabel = (key: WorkbenchInspectorTabKey, text: string, title?: string) => (
    <span
      className="acf-inspector-tab-label"
      data-unread={unreadTabs.has(key) ? 'true' : 'false'}
      title={title}
    >
      <span>{text}</span>
      {unreadTabs.has(key) ? (
        <span
          className="acf-inspector-unread-dot"
          data-testid={`workbench-inspector-tab-unread-${key}`}
          aria-hidden="true"
        />
      ) : null}
    </span>
  );

  const historySteps = [...(detail?.steps ?? [])].reverse().slice(0, 5);
  const hasVerification = Boolean(verification && (verification.cardHash || verification.policyGeneration));
  const showPreviewTab =
    Boolean(activeCitation) || Boolean(previewTarget) || activeTab === 'preview' || unreadTabs.has('preview');

  // 预览紧跟事实，窄栏打开产物后仍能直接切回原列表，避免激活最末标签时两侧都被裁切。
  const previewTab = {
    key: 'preview',
    label: renderTabLabel('preview', t('workbench.inspector.tabs.preview')),
    children: (
      <InspectorSourcePreviewTab
        activeCitation={activeCitation}
        highlightQuery={highlightQuery}
        artifactTarget={previewTarget}
        artifactPreview={preview}
        imageLoadFailed={imageLoadFailed}
        onImageLoadFailed={() => setImageLoadFailed(true)}
        onDownloadArtifact={(art) => void handleDownloadPreview(art)}
        onOpenLiveCanvas={handleOpenLiveCanvas}
        downloadingArtifact={downloadingPreview}
        onClearCitation={onClearActiveCitation ? handleClearCitation : undefined}
        onClearArtifact={previewTarget ? handleClearArtifactPreview : undefined}
        mode={previewMode}
        onModeChange={setPreviewMode}
      />
    ),
  };

  const tabItems = [
    {
      key: 'facts',
      label: renderTabLabel('facts', t('workbench.inspector.tabs.facts')),
      forceRender: true,
      children: (
        <InspectorFacts
          key={detail?.sessionId}
          detail={detail}
          onFocusTimeline={() => navigate(focusTimelineDom)}
          onFocusApproval={(key) => navigate(() => focusApprovalDom(key))}
          onPreview={handleOpenArtifactPreview}
          onOpenCanvas={handleOpenLiveCanvas}
        />
      ),
    },
    ...(showPreviewTab ? [previewTab] : []),
    {
      key: 'notes',
      label: renderTabLabel('notes', t('workbench.inspector.tabs.about')),
      forceRender: true,
      children: (
        <InspectorNotes
          detail={detail}
          verification={verification}
          historySteps={historySteps}
          hasVerification={hasVerification}
          notesHasBody={hasVerification || historySteps.length > 0}
          onJumpToStep={(seq) => navigate(() => focusStepDom(seq))}
        />
      ),
    },
    {
      key: 'subagents',
      label: renderTabLabel('subagents', t('workbench.inspector.tabs.subagents')),
      children: activeTab === 'subagents' ? (
        <div data-testid="workbench-inspector-subagents" style={{ padding: '8px 0' }}>
          <Suspense fallback={<div style={{ padding: '16px 0', textAlign: 'center' }}><Spin size="small" /></div>}>
            <SubagentTreePanel
              sessionId={detail?.sessionId ?? null}
              activeSessionId={detail?.sessionId ?? null}
              onSelectSession={onSelectSession ? (sid) => navigate(() => onSelectSession(sid)) : undefined}
              onPeekSession={onPeekSubSession}
              compact
              bordered={false}
            />
          </Suspense>
        </div>
      ) : null,
    },
    {
      key: 'investigation',
      label: renderTabLabel(
        'investigation',
        biCopy.graphTab,
        isEn ? INSPECTOR_BILINGUAL_COPY.en.graphTabTitle : biCopy.graphTab,
      ),
      children: activeTab === 'investigation' ? (
        <div data-testid="workbench-inspector-investigation" style={{ padding: '8px 0' }}>
          <Suspense fallback={<div style={{ padding: '16px 0', textAlign: 'center' }}><Spin size="small" /></div>}>
            <InvestigationGraphTab
              sessionId={detail?.sessionId ?? null}
              refreshKey={detail?.stepCount}
              onJumpToStep={(seq) => navigate(() => focusStepDom(seq))}
            />
          </Suspense>
        </div>
      ) : null,
    },
  ];

  const manifestButton = detail?.sessionId ? (
    <Tooltip title={isEn ? 'Session Capability Manifest' : '会话能力清单'}>
      <Button
        size="small"
        type="text"
        className="acf-inspector-collapse-btn"
        data-testid="workbench-inspector-manifest-btn"
        aria-label={isEn ? 'Session Capability Manifest' : '会话能力清单'}
        icon={<SafetyCertificateOutlined aria-hidden="true" />}
        onClick={() => setManifestOpen(true)}
      />
    </Tooltip>
  ) : null;

  const collapseButton = (
    <Tooltip title={t('workbench.inspector.collapse')}>
      <Button
        size="small"
        type="text"
        className="acf-inspector-collapse-btn"
        data-testid="workbench-inspector-collapse"
        aria-label={t('workbench.inspector.collapse')}
        aria-expanded={!isCollapsed}
        icon={<MenuFoldOutlined aria-hidden="true" />}
        onClick={dismiss ?? (() => setUserCollapsed(true))}
      />
    </Tooltip>
  );

  return (
    <div
      ref={panel}
      data-testid="workbench-inspector"
      data-user-collapsed={isCollapsed ? 'true' : 'false'}
      className="cxwb-inspector-body"
    >
      {isCollapsed ? (
        <div className="acf-inspector-collapsed-bar" data-testid="workbench-inspector-collapsed">
          <span className="acf-inspector-collapsed-meta">
            <span>{t('workbench.layout.inspector')}</span>
            {unreadTabs.size > 0 ? (
              <span
                className="acf-inspector-collapsed-unread"
                data-testid="workbench-inspector-collapsed-unread"
                data-unread-count={unreadTabs.size}
              >
                <span className="acf-inspector-unread-dot" aria-hidden="true" />
                <span>{t('workbench.inspector.unreadUpdates', { count: unreadTabs.size })}</span>
              </span>
            ) : null}
          </span>
          <Tooltip title={t('workbench.inspector.expand')}>
            <Button
              size="small"
              type="text"
              className="acf-inspector-collapse-btn"
              data-testid="workbench-inspector-expand"
              aria-label={t('workbench.inspector.expand')}
              aria-expanded={false}
              icon={<MenuUnfoldOutlined aria-hidden="true" />}
              onClick={() => setUserCollapsed(false)}
            />
          </Tooltip>
        </div>
      ) : (
        <Tabs
          className="cxwb-inspector-tabs"
          activeKey={activeTab}
          onChange={(key) => selectTab(key as WorkbenchInspectorTabKey)}
          tabBarExtraContent={{
            right: (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                {manifestButton}
                {collapseButton}
              </span>
            ),
          }}
          items={tabItems}
        />
      )}
      {manifestOpen && detail?.sessionId ? (
        <Suspense fallback={null}>
          <SessionCapabilityManifestDrawer
            key={detail.sessionId}
            open={manifestOpen}
            sessionId={detail.sessionId}
            sessionTitle={detail.title ?? null}
            onClose={() => setManifestOpen(false)}
          />
        </Suspense>
      ) : null}
      {liveCanvasOpen && liveCanvasItem ? (
        <Suspense fallback={null}>
          <ArtifactLiveCanvasDrawer
            key={liveCanvasItem.id}
            open
            artifact={liveCanvasItem}
            loading={preview.loading}
            imageUrl={preview.imageUrl}
            onClose={() => setLiveCanvasOpen(false)}
            onDownload={previewTarget ? () => void handleDownloadPreview(previewTarget) : undefined}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

function areInspectorDetailsEqual(
  prev: WorkbenchSessionDetail | null,
  next: WorkbenchSessionDetail | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.sessionId === next.sessionId &&
    prev.status === next.status &&
    prev.phase === next.phase &&
    prev.waitingFor === next.waitingFor &&
    prev.stepCount === next.stepCount &&
    prev.steps === next.steps &&
    prev.toolCalls === next.toolCalls &&
    prev.approvalItems === next.approvalItems &&
    prev.artifacts === next.artifacts &&
    prev.conclusion === next.conclusion &&
    prev.errorMessage === next.errorMessage &&
    prev.usage === next.usage
  );
}

/**
 * 忽略流式 token 增量字段（`liveStreamText` / `liveReasoningText`）变化：
 * 右栏检查面板只消费结构化会话快照与回调，避免每个 SSE token 都触发重渲染。
 */
function areInspectorPropsEqual(
  prev: WorkbenchInspectorProps,
  next: WorkbenchInspectorProps,
): boolean {
  return (
    areInspectorDetailsEqual(prev.detail, next.detail) &&
    prev.actingKey === next.actingKey &&
    prev.onDecide === next.onDecide &&
    (prev.verification === next.verification ||
      (prev.verification?.cardHash === next.verification?.cardHash && // constant-time-exempt: 计划校验卡哈希去重比较（同源渲染结果），非秘密
        prev.verification?.policyGeneration === next.verification?.policyGeneration)) &&
    prev.onSelectSession === next.onSelectSession &&
    prev.onPeekSubSession === next.onPeekSubSession &&
    prev.activeCitation === next.activeCitation &&
    prev.highlightQuery === next.highlightQuery &&
    prev.onClearActiveCitation === next.onClearActiveCitation &&
    prev.autoOpenEvent === next.autoOpenEvent &&
    prev.userCollapsed === next.userCollapsed &&
    prev.onUserCollapsedChange === next.onUserCollapsedChange
  );
}

const WorkbenchInspector = memo(WorkbenchInspectorImpl, areInspectorPropsEqual);
WorkbenchInspector.displayName = 'WorkbenchInspector';

export default WorkbenchInspector;
