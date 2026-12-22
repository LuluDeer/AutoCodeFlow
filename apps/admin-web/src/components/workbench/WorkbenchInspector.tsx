/**
 * Console V5 —— 右栏检查面板。
 *
 * 「事实 / 说明」两个页签：事实页是 3 个统计块 + 计划 / 审批 / 产物
 * 的行化列表（产物与「文件上下文」同源，已收口为唯一列表）；说明页是引导、
 * 只读说明、校验详情与历史。产物仍可预览/下载。
 * 审批处置仍然只在主时间线，这里只做只读摘要与跳转。既有 data-testid 全部保留。
 */
import { useContext, useEffect, useState } from 'react';
import { Alert, Collapse, Image, Modal, Spin, Tabs, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { fetchWorkbenchArtifactPreview } from '../../api/workbench';
import { artifactsApi } from '../../api/artifacts';
import type {
  WorkbenchApprovalItem,
  WorkbenchArtifact,
  WorkbenchArtifactPreview,
  WorkbenchSessionDetail,
} from '../../pages/workbench/types-public';
import type { WorkbenchApprovalAction } from './WorkbenchTimeline';
import { formatBytes, parseArtifactUrl } from '../../pages/workbench/format';
import { InspectorNavigation } from '../../pages/workbench/inspector-navigation';
import { artifactPreviewErrorLabel } from './statusLabel';
// 事实/说明两页签各自外提（本组件按最长函数体计量，页内局部片段不减少任何行）
import InspectorFacts from './inspector/InspectorFacts';
import InspectorNotes from './inspector/InspectorNotes';

const { Text } = Typography;

interface PreviewState {
  loading: boolean;
  data: WorkbenchArtifactPreview | null;
  error: string | null;
  imageUrl: string | null;
}

function useArtifactPreview(artifact: WorkbenchArtifact | null) {
  const [state, setState] = useState<PreviewState>({ loading: false, data: null, error: null, imageUrl: null });

  useEffect(() => {
    if (!artifact) return;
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
        const imageLike = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext);
        if (imageLike) {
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
        if (!controller.signal.aborted) setState({ loading: false, data, error: null, imageUrl: null });
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        setState({ loading: false, data: null, error: message, imageUrl: null });
      }
    })();

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artifact]);

  return state;
}

export interface WorkbenchInspectorProps {
  detail: WorkbenchSessionDetail | null;
  actingKey?: string | null;
  /** 保留兼容旧调用方；Inspector 不提供第二个审批处置入口。 */
  onDecide?: (key: string, decision: WorkbenchApprovalAction) => void;
  verification?: { cardHash?: string; policyGeneration?: string } | null;
}

export default function WorkbenchInspector({
  detail, verification,
}: WorkbenchInspectorProps) {
  const { t } = useTranslation();
  const [previewTarget, setPreviewTarget] = useState<WorkbenchArtifact | null>(null);
  const preview = useArtifactPreview(previewTarget);
  /**
   * IMAGE-FALLBACK：产物 kind 仅按扩展名判定，blob 可能不是可解码图片。
   * 图片解码失败时 rc-image 无内置 fallback，会留破图；这里把 onError 收敛到既有错误态。
   */
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  useEffect(() => { setImageLoadFailed(false); }, [preview.imageUrl]);
  const approvals: WorkbenchApprovalItem[] = detail?.approvalItems ?? [];
  const artifacts = detail?.artifacts ?? [];
  const hasPlan = Boolean(detail?.phase || detail?.waitingFor || detail?.conclusion);
  const pendingApprovals = approvals.filter((item) => item.status === 'pending').length;
  const decidedApprovals = approvals.length - pendingApprovals;
  const artifactLabel = t('workbench.inspector.artifacts', { count: '' }).replace(/[（(]\s*[）)]/, '');
  const navigate = useContext(InspectorNavigation);
  const focusTimeline = () => {
    const node = document.getElementById('wb-ux-center-timeline');
    if (!node) return;
    node.scrollIntoView({ block: 'nearest' });
    node.focus({ preventScroll: true });
  };
  /**
   * 产物 / 审批要能直接跳转：审批处置只在主时间线，所以跳转必须精确到那张卡，
   * 而不是把用户丢回时间线顶部再自己找。
   */
  const focusApproval = (approvalKey: string) => {
    const node = document.querySelector<HTMLElement>(
      `[data-testid="workbench-approval-card"][data-approval-key="${CSS.escape(approvalKey)}"]`,
    );
    if (!node) {
      focusTimeline();
      return;
    }
    const group = node.closest('details');
    if (group) group.open = true;
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.focus?.({ preventScroll: true });
  };
  /**
   * 最近步骤锚点：StepCard 根节点带 data-step-seq（只在主时间线内查，
   * 历史行按钮自身也带 data-step-seq，不能误命中）。折叠 / 截断未渲染时
   * 回落聚焦时间线壳层（与审批卡缺失时同款）；命中时滚到可见并临时给
   * tabIndex=-1 聚焦，失焦即还原，不改步骤卡的常态语义。
   */
  const focusStep = (seq: number) => {
    const node = document.querySelector<HTMLElement>(
      `[data-testid="workbench-timeline"] [data-step-seq="${seq}"]`,
    );
    if (!node) {
      focusTimeline();
      return;
    }
    if (!node.hasAttribute('tabindex')) {
      node.setAttribute('tabindex', '-1');
      node.addEventListener('blur', () => node.removeAttribute('tabindex'), { once: true });
    }
    node.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    node.focus?.({ preventScroll: true });
  };

  const facts = (
    <InspectorFacts
      detail={detail}
      hasPlan={hasPlan}
      approvals={approvals}
      artifacts={artifacts}
      pendingApprovals={pendingApprovals}
      decidedApprovals={decidedApprovals}
      artifactLabel={artifactLabel}
      onFocusTimeline={() => navigate(focusTimeline)}
      onFocusApproval={(key) => navigate(() => focusApproval(key))}
      onPreview={setPreviewTarget}
    />
  );

  const historySteps = [...(detail?.steps ?? [])].reverse().slice(0, 5);
  const hasVerification = Boolean(verification && (verification.cardHash || verification.policyGeneration));
  /** 说明页签：没有任何可校验记录时只给一段，不铺四段「暂无」。 */
  const notesHasBody = hasVerification || historySteps.length > 0;

  const notes = (
    <InspectorNotes
      detail={detail}
      verification={verification}
      historySteps={historySteps}
      hasVerification={hasVerification}
      notesHasBody={notesHasBody}
      onJumpToStep={(seq) => navigate(() => focusStep(seq))}
    />
  );

  return (
    <div data-testid="workbench-inspector" className="cxwb-inspector-body">
      <Tabs
        className="cxwb-inspector-tabs"
        defaultActiveKey="facts"
        items={[
          { key: 'facts', label: t('workbench.inspector.tabs.facts'), children: facts, forceRender: true },
          { key: 'notes', label: t('workbench.inspector.tabs.about'), children: notes, forceRender: true },
        ]}
      />

      <Modal
        open={previewTarget !== null}
        onCancel={() => setPreviewTarget(null)}
        title={previewTarget?.name ?? t('workbench.artifact.preview')}
        footer={null}
        width={720}
        destroyOnHidden
      >
        {preview.loading ? <div className="cxwb-preview-loading"><Spin /></div> : null}
        {preview.error ? (
          <div className="cxwb-fact-list">
            <Alert type="error" showIcon title={artifactPreviewErrorLabel(t, preview.error)} />
            <Collapse
              ghost
              size="small"
              items={[{
                key: 'artifact-error-detail',
                label: <Text type="secondary" className="cxwb-artifact-meta">{t('statusLabel.technicalDetails')}</Text>,
                children: <pre className="cxwb-code">{preview.error}</pre>,
              }]}
            />
          </div>
        ) : null}
        {preview.data ? (
          <div>
            <Text type="secondary" className="cxwb-artifact-meta">
              {preview.data.mimeType} · {formatBytes(preview.data.size)}
              {preview.data.truncated ? ` · ${t('workbench.artifact.truncated')}` : ''}
            </Text>
            {preview.data.kind === 'text' ? (
              <pre className="cxwb-code cxwb-code--preview">
                {preview.data.content ?? ''}
              </pre>
            ) : preview.data.kind === 'image' && preview.imageUrl ? (
              imageLoadFailed ? (
                <Alert type="error" showIcon title={t('statusLabel.artifact.failed')} />
              ) : (
                <Image
                  src={preview.imageUrl}
                  alt={previewTarget?.name}
                  className="cxwb-preview-image"
                  onError={() => setImageLoadFailed(true)}
                />
              )
            ) : (
              <Alert type="info" showIcon title={t('workbench.artifact.binary')} />
            )}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
