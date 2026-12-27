// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1110 > 900、BranchCompareColumn@L371 函数体 419 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Empty,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  BranchesOutlined,
  FileOutlined,
  PaperClipOutlined,
  ReloadOutlined,
  SwapOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  agentApi,
  type AgentSession,
  type AgentStep,
  type AgentToolCall,
} from '../../api/agent';
import { client } from '../../api/client';
import { listSessionBranches } from '../../api/sessionCheckpoints';
import { getErrMsg } from '../../utils/error';
import {
  AGENT_SESSION_STATUS_COLOR,
  AGENT_TOOL_STATUS_COLOR,
} from '../../utils/status-color';
import { formatDateTime, formatDurationShort } from '../../utils/timeFormat';
import { sessionStatusLabel, toolStatusLabel } from './statusLabel';
import { safeSessionHref } from './WorkbenchSessionPanel';

const { Text, Paragraph } = Typography;

export type SessionBranchesResponse = Awaited<
  ReturnType<typeof listSessionBranches>
>;
export type SessionBranchSummary = SessionBranchesResponse['branches'][number];

export interface BranchArtifactItem {
  id: string;
  name: string;
  size: number;
  source: 'artifact' | 'attachment';
  downloadUrl?: string | null;
  sha256?: string | null;
}

interface BranchDetailBundle {
  session: AgentSession;
  steps: AgentStep[];
  toolCalls: AgentToolCall[];
  artifacts: BranchArtifactItem[];
}

interface BranchFetchState {
  loading: boolean;
  data: BranchDetailBundle | null;
  error: string | null;
}

export interface SessionBranchCompareModalProps {
  open: boolean;
  onClose: () => void;
  /** 可选：宿主已拉取好的兄弟分支列表；未传时按 currentSessionId 自动拉取。 */
  branches?: SessionBranchSummary[];
  /** 当前会话 id（用于默认选中左栏或独立拉取分支列表）。 */
  currentSessionId?: string | null;
  initialLeftSessionId?: string | null;
  initialRightSessionId?: string | null;
  /** 点击「切换到此分支」时的回调。 */
  onSwitchToSession?: (sessionId: string) => void;
}

interface CompareCopy {
  modalTitle: string;
  leftBranch: string;
  rightBranch: string;
  swapBranches: string;
  refresh: string;
  selectPlaceholder: string;
  needTwoBranches: string;
  sameBranchWarning: string;
  switchToBranch: string;
  rootTag: string;
  forkTag: string;
  rewindTag: string;
  currentTag: string;
  forkPoint: string;
  rootOrigin: string;
  stepSeq: (seq: number) => string;
  statusLabel: string;
  stepCountLabel: string;
  stepUnit: (n: number) => string;
  toolCallCountLabel: string;
  tokenUsageLabel: string;
  updatedAtLabel: string;
  summarySection: string;
  noSummary: string;
  lastAssistantReply: string;
  followUpPromptLabel: string;
  errorMessageLabel: string;
  toolCallsSection: string;
  noToolCalls: string;
  artifactsSection: string;
  noArtifacts: string;
  diffLeftOnly: string;
  diffRightOnly: string;
  diffBoth: string;
  diffStatusChanged: string;
  diffSizeChanged: string;
  artifactBadge: string;
  attachmentBadge: string;
  commonForkBanner: (seq: number | null) => string;
  stepDeltaLabel: (delta: number) => string;
  loadDetailFail: string;
  loadBranchesFail: string;
  untitledSession: (index: number) => string;
  download: string;
}

function getCompareCopy(isEn: boolean): CompareCopy {
  if (isEn) {
    return {
      modalTitle: 'Compare Session Branches',
      leftBranch: 'Left Branch',
      rightBranch: 'Right Branch',
      swapBranches: 'Swap',
      refresh: 'Refresh',
      selectPlaceholder: 'Select a branch',
      needTwoBranches: 'Fork a branch first to compare sibling branches side by side.',
      sameBranchWarning: 'Left and right are currently pointing to the same branch. Choose another sibling to inspect differences.',
      switchToBranch: 'Switch to branch',
      rootTag: 'Root',
      forkTag: 'Fork',
      rewindTag: 'Rewind',
      currentTag: 'Current',
      forkPoint: 'Fork point',
      rootOrigin: 'Original root',
      stepSeq: (seq) => `Step #${seq}`,
      statusLabel: 'Status',
      stepCountLabel: 'Steps',
      stepUnit: (n) => `${n} steps`,
      toolCallCountLabel: 'Tool calls',
      tokenUsageLabel: 'Tokens',
      updatedAtLabel: 'Updated',
      summarySection: 'Conclusion & Summary',
      noSummary: 'No conclusion summary recorded yet.',
      lastAssistantReply: 'Latest assistant reply',
      followUpPromptLabel: 'Fork follow-up prompt',
      errorMessageLabel: 'Error / Stop reason',
      toolCallsSection: 'Tool Calls Comparison',
      noToolCalls: 'No tool calls in this branch.',
      artifactsSection: 'Artifacts & Attachments Diff',
      noArtifacts: 'No artifacts or attachments in this branch.',
      diffLeftOnly: 'Left only',
      diffRightOnly: 'Right only',
      diffBoth: 'Shared',
      diffStatusChanged: 'Status differs',
      diffSizeChanged: 'Size differs',
      artifactBadge: 'Artifact',
      attachmentBadge: 'Attachment',
      commonForkBanner: (seq) =>
        seq !== null
          ? `Fork reference point: Step #${seq}`
          : 'Comparing sibling branches from the same root session',
      stepDeltaLabel: (delta) =>
        delta === 0 ? 'Same steps' : delta > 0 ? `Right +${delta} steps` : `Left +${Math.abs(delta)} steps`,
      loadDetailFail: 'Failed to load branch details',
      loadBranchesFail: 'Failed to load session branches',
      untitledSession: (idx) => `Branch #${idx}`,
      download: 'Download',
    };
  }
  return {
    modalTitle: '兄弟分支并排对比',
    leftBranch: '左侧分支',
    rightBranch: '右侧分支',
    swapBranches: '对调左右',
    refresh: '刷新',
    selectPlaceholder: '选择要对比的分支',
    needTwoBranches: '当前会话尚无其他同源分支，先「复刻分支」即可进行双栏对比。',
    sameBranchWarning: '左右两栏当前选择了同一分支，请在任一侧切换另一个兄弟分支以查看差异。',
    switchToBranch: '切换到此分支',
    rootTag: '源会话',
    forkTag: '复刻',
    rewindTag: '回退',
    currentTag: '当前',
    forkPoint: '分叉点',
    rootOrigin: '原始根会话',
    stepSeq: (seq) => `第 ${seq} 步`,
    statusLabel: '状态',
    stepCountLabel: '步数',
    stepUnit: (n) => `${n} 步`,
    toolCallCountLabel: '工具调用',
    tokenUsageLabel: 'Token 用量',
    updatedAtLabel: '更新时间',
    summarySection: '结论摘要',
    noSummary: '暂无结论摘要',
    lastAssistantReply: '最近一条助手回复',
    followUpPromptLabel: '分叉续跑指令',
    errorMessageLabel: '异常 / 中止原因',
    toolCallsSection: '工具调用列表对比',
    noToolCalls: '该分支暂无工具调用记录',
    artifactsSection: '产物与附件差异',
    noArtifacts: '该分支暂无产物或附件',
    diffLeftOnly: '仅左侧',
    diffRightOnly: '仅右侧',
    diffBoth: '双方共有',
    diffStatusChanged: '状态不同',
    diffSizeChanged: '大小不同',
    artifactBadge: '产物',
    attachmentBadge: '附件',
    commonForkBanner: (seq) =>
      seq !== null
        ? `分叉参考点：第 ${seq} 步（此前历史一致，之后各自独立演进）`
        : '同源兄弟分支对比（共享同一根会话谱系）',
    stepDeltaLabel: (delta) =>
      delta === 0 ? '步数相同' : delta > 0 ? `右侧多 ${delta} 步` : `左侧多 ${Math.abs(delta)} 步`,
    loadDetailFail: '加载分支详情失败',
    loadBranchesFail: '加载同源分支列表失败',
    untitledSession: (idx) => `分支 #${idx}`,
    download: '下载',
  };
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTokenCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0';
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(Math.round(count));
}

function branchDisplayName(
  branch: SessionBranchSummary,
  index: number,
  copy: CompareCopy,
): string {
  const title = branch.label?.trim() || branch.title?.trim();
  return title || copy.untitledSession(index + 1);
}

function branchKindLabel(
  kind: SessionBranchSummary['branchKind'],
  copy: CompareCopy,
): { label: string; color: string } {
  if (kind === 'root') return { label: copy.rootTag, color: 'geekblue' };
  if (kind === 'rewind') return { label: copy.rewindTag, color: 'purple' };
  return { label: copy.forkTag, color: 'cyan' };
}

function latestAssistantPreview(steps: readonly AgentStep[]): string | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step.role === 'assistant' && step.content && step.content.trim()) {
      const text = step.content.trim();
      return text.length > 360 ? `${text.slice(0, 360)}…` : text;
    }
  }
  return null;
}

/**
 * 并行拉取单个分支的完整会话详情 + 尽力获取产物（workbench）与附件（attachments）。
 * 产物/附件接口采用 skipGlobalToast + skipRetry，不可用时静默降级不弹冗余报错。
 */
async function fetchBranchDetailBundle(
  sessionId: string,
  signal: AbortSignal,
): Promise<BranchDetailBundle> {
  const [detail, workbenchResult, attachmentsResult] = await Promise.all([
    agentApi.detail(sessionId),
    client
      .get<{
        artifacts?: Array<{
          id: string;
          name: string;
          size: number;
          downloadUrl?: string | null;
        }>;
      }>(`/workbench/sessions/${encodeURIComponent(sessionId)}`, {
        signal,
        skipGlobalToast: true,
        skipRetry: true,
      })
      .catch(() => null),
    client
      .get<{
        items?: Array<{
          id: string;
          filename: string;
          sizeBytes: number;
          sha256?: string | null;
          downloadPath?: string | null;
        }>;
      }>(`/agent/sessions/${encodeURIComponent(sessionId)}/attachments`, {
        signal,
        skipGlobalToast: true,
        skipRetry: true,
      })
      .catch(() => null),
  ]);

  const artifactMap = new Map<string, BranchArtifactItem>();
  for (const item of workbenchResult?.artifacts ?? []) {
    if (!item?.id || !item?.name) continue;
    artifactMap.set(`artifact:${item.id}`, {
      id: item.id,
      name: item.name,
      size: typeof item.size === 'number' ? item.size : 0,
      source: 'artifact',
      downloadUrl: item.downloadUrl ?? null,
    });
  }
  for (const att of attachmentsResult?.items ?? []) {
    if (!att?.id || !att?.filename) continue;
    artifactMap.set(`attachment:${att.id}`, {
      id: att.id,
      name: att.filename,
      size: typeof att.sizeBytes === 'number' ? att.sizeBytes : 0,
      source: 'attachment',
      downloadUrl: att.downloadPath ?? null,
      sha256: att.sha256 ?? null,
    });
  }

  return {
    session: detail.session,
    steps: detail.steps ?? [],
    toolCalls: detail.toolCalls ?? [],
    artifacts: [...artifactMap.values()],
  };
}

interface BranchColumnProps {
  side: 'left' | 'right';
  branch: SessionBranchSummary | null;
  branchIndex: number;
  state: BranchFetchState;
  counterpartToolMap: Map<string, Set<string>>;
  counterpartArtifactMap: Map<string, BranchArtifactItem>;
  copy: CompareCopy;
  onSwitch?: (sessionId: string) => void;
}

function BranchCompareColumn({
  side,
  branch,
  branchIndex,
  state,
  counterpartToolMap,
  counterpartArtifactMap,
  copy,
  onSwitch,
}: BranchColumnProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();

  if (!branch) {
    return (
      <div
        data-testid={`branch-compare-col-${side}`}
        style={{
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 10,
          padding: 16,
          minHeight: 320,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.selectPlaceholder} />
      </div>
    );
  }

  const kindInfo = branchKindLabel(branch.branchKind, copy);
  const status = state.data?.session.status ?? branch.status;
  const stepCount = state.data?.steps.length ?? branch.stepCount;
  const toolCalls = state.data?.toolCalls ?? [];
  const artifacts = state.data?.artifacts ?? [];
  const tokensIn = state.data?.session.totalTokensIn ?? 0;
  const tokensOut = state.data?.session.totalTokensOut ?? 0;
  const summaryText =
    state.data?.session.summary?.trim() || branch.summaryPreview || null;
  const errorText = state.data?.session.errorMessage?.trim() || null;
  const assistantPreview =
    !summaryText && state.data ? latestAssistantPreview(state.data.steps) : null;

  return (
    <div
      data-testid={`branch-compare-col-${side}`}
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 10,
        padding: 14,
        background: token.colorBgContainer,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        height: '100%',
      }}
    >
      {/* 头部标题 + 切换按钮 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <Space size={6} wrap>
            <Tag color={kindInfo.color} style={{ marginInlineEnd: 0 }}>
              {kindInfo.label}
            </Tag>
            {branch.isCurrent ? (
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                {copy.currentTag}
              </Tag>
            ) : null}
            <Text strong ellipsis={{ tooltip: branchDisplayName(branch, branchIndex, copy) }}>
              {branchDisplayName(branch, branchIndex, copy)}
            </Text>
          </Space>
          <div style={{ marginTop: 4 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.updatedAtLabel}: {formatDateTime(state.data?.session.updatedAt ?? branch.updatedAt)}
            </Text>
          </div>
        </div>
        {onSwitch && !branch.isCurrent ? (
          <Button
            size="small"
            type="link"
            onClick={() => onSwitch(branch.id)}
            data-testid={`branch-compare-switch-${side}`}
            style={{ paddingInline: 4, flexShrink: 0 }}
          >
            {copy.switchToBranch}
          </Button>
        ) : null}
      </div>

      {/* 核心指标条：分叉点 / 状态 / 步数 / 工具调用数 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 8,
          padding: 10,
          borderRadius: 8,
          background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <div>
          <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
            {copy.forkPoint}
          </Text>
          <Text strong style={{ fontSize: 13 }}>
            {branch.forkedAtStepSeq !== null
              ? copy.stepSeq(branch.forkedAtStepSeq)
              : copy.rootOrigin}
          </Text>
        </div>
        <div>
          <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
            {copy.statusLabel}
          </Text>
          <Tag
            color={AGENT_SESSION_STATUS_COLOR[status] ?? 'default'}
            style={{ marginTop: 2, marginInlineEnd: 0 }}
          >
            {sessionStatusLabel(t, status)}
          </Tag>
        </div>
        <div>
          <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
            {copy.stepCountLabel}
          </Text>
          <Text strong style={{ fontSize: 13 }}>
            {copy.stepUnit(stepCount)}
          </Text>
        </div>
        <div>
          <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
            {copy.toolCallCountLabel} / {copy.tokenUsageLabel}
          </Text>
          <Text strong style={{ fontSize: 13 }}>
            {state.data ? toolCalls.length : branch.toolCallCount}
            {tokensIn + tokensOut > 0 ? (
              <Text type="secondary" style={{ fontSize: 11, fontWeight: 400, marginLeft: 6 }}>
                ({formatTokenCount(tokensIn + tokensOut)} tok)
              </Text>
            ) : null}
          </Text>
        </div>
      </div>

      {branch.followUpPrompt ? (
        <div
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            background: 'rgba(22, 119, 255, 0.06)',
            border: '1px solid rgba(22, 119, 255, 0.2)',
          }}
        >
          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 2 }}>
            {copy.followUpPromptLabel}
          </Text>
          <Paragraph style={{ marginBottom: 0, fontSize: 12 }} ellipsis={{ rows: 3, expandable: true }}>
            {branch.followUpPrompt}
          </Paragraph>
        </div>
      ) : null}

      {state.loading ? (
        <div style={{ padding: '24px 0', textAlign: 'center' }}>
          <Spin size="small" />
        </div>
      ) : state.error ? (
        <Alert type="error" showIcon message={copy.loadDetailFail} description={state.error} />
      ) : (
        <>
          {/* 结论摘要 */}
          <div>
            <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {copy.summarySection}
            </Text>
            {summaryText ? (
              <Paragraph
                style={{
                  marginBottom: 0,
                  fontSize: 12,
                  padding: 10,
                  borderRadius: 8,
                  background: token.colorFillAlter,
                  whiteSpace: 'pre-wrap',
                }}
                ellipsis={{ rows: 4, expandable: true }}
              >
                {summaryText}
              </Paragraph>
            ) : assistantPreview ? (
              <div
                style={{
                  padding: 10,
                  borderRadius: 8,
                  background: token.colorFillAlter,
                }}
              >
                <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
                  {copy.lastAssistantReply}
                </Text>
                <Paragraph style={{ marginBottom: 0, fontSize: 12, whiteSpace: 'pre-wrap' }} ellipsis={{ rows: 4, expandable: true }}>
                  {assistantPreview}
                </Paragraph>
              </div>
            ) : (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.noSummary}
              </Text>
            )}
            {errorText && errorText !== summaryText ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginTop: 8 }}
                message={copy.errorMessageLabel}
                description={errorText}
              />
            ) : null}
          </div>

          {/* 工具调用列表对比 */}
          <div>
            <Space size={6} style={{ marginBottom: 6 }}>
              <ToolOutlined style={{ fontSize: 12 }} />
              <Text strong style={{ fontSize: 12 }}>
                {copy.toolCallsSection} ({toolCalls.length})
              </Text>
            </Space>
            {toolCalls.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                {copy.noToolCalls}
              </Text>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  maxHeight: 210,
                  overflowY: 'auto',
                  paddingRight: 2,
                }}
              >
                {toolCalls.map((tc) => {
                  const otherStatuses = counterpartToolMap.get(tc.toolName);
                  const onlyHere = !otherStatuses;
                  const statusDiffers = Boolean(
                    otherStatuses && !otherStatuses.has(tc.status),
                  );
                  return (
                    <div
                      key={tc.id}
                      style={{
                        padding: '6px 8px',
                        borderRadius: 6,
                        border: onlyHere
                          ? '1px solid rgba(22, 119, 255, 0.35)'
                          : statusDiffers
                            ? '1px solid rgba(250, 140, 22, 0.45)'
                            : `1px solid ${token.colorBorderSecondary}`,
                        background: onlyHere
                          ? 'rgba(22, 119, 255, 0.04)'
                          : statusDiffers
                            ? 'rgba(250, 140, 22, 0.05)'
                            : 'transparent',
                        fontSize: 12,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <Space size={4} wrap>
                          <Text code style={{ fontSize: 11 }}>
                            {tc.toolName}
                          </Text>
                          <Tag
                            color={AGENT_TOOL_STATUS_COLOR[tc.status] ?? 'default'}
                            style={{ marginInlineEnd: 0, fontSize: 11 }}
                          >
                            {toolStatusLabel(t, tc.status)}
                          </Tag>
                          {onlyHere ? (
                            <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 10 }}>
                              {side === 'left' ? copy.diffLeftOnly : copy.diffRightOnly}
                            </Tag>
                          ) : statusDiffers ? (
                            <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 10 }}>
                              {copy.diffStatusChanged}
                            </Tag>
                          ) : null}
                        </Space>
                        <Text type="secondary" style={{ fontSize: 11, flexShrink: 0 }}>
                          {formatDurationShort(tc.durationMs)}
                        </Text>
                      </div>
                      {tc.errorMessage ? (
                        <Text type="danger" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
                          {tc.errorMessage}
                        </Text>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 产物与附件差异 */}
          <div>
            <Space size={6} style={{ marginBottom: 6 }}>
              <FileOutlined style={{ fontSize: 12 }} />
              <Text strong style={{ fontSize: 12 }}>
                {copy.artifactsSection} ({artifacts.length})
              </Text>
            </Space>
            {artifacts.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                {copy.noArtifacts}
              </Text>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  maxHeight: 170,
                  overflowY: 'auto',
                  paddingRight: 2,
                }}
              >
                {artifacts.map((art) => {
                  const key = `${art.source}:${art.name}`;
                  const peer = counterpartArtifactMap.get(key);
                  const onlyHere = !peer;
                  const sizeDiffers = Boolean(
                    peer &&
                      (peer.size !== art.size ||
                        (art.sha256 && peer.sha256 && art.sha256 !== peer.sha256)),
                  );
                  const safeHref = safeSessionHref(art.downloadUrl);
                  return (
                    <div
                      key={`${art.source}-${art.id}`}
                      style={{
                        padding: '6px 8px',
                        borderRadius: 6,
                        border: onlyHere
                          ? '1px solid rgba(22, 119, 255, 0.35)'
                          : sizeDiffers
                            ? '1px solid rgba(250, 140, 22, 0.45)'
                            : `1px solid ${token.colorBorderSecondary}`,
                        background: onlyHere
                          ? 'rgba(22, 119, 255, 0.04)'
                          : sizeDiffers
                            ? 'rgba(250, 140, 22, 0.05)'
                            : 'transparent',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: 12,
                      }}
                    >
                      <Space size={6} style={{ minWidth: 0, flex: 1 }}>
                        {art.source === 'attachment' ? (
                          <PaperClipOutlined style={{ fontSize: 12 }} />
                        ) : (
                          <FileOutlined style={{ fontSize: 12 }} />
                        )}
                        <Text ellipsis={{ tooltip: art.name }} style={{ fontSize: 12 }}>
                          {art.name}
                        </Text>
                        <Tag style={{ marginInlineEnd: 0, fontSize: 10 }}>
                          {art.source === 'attachment' ? copy.attachmentBadge : copy.artifactBadge}
                        </Tag>
                        {onlyHere ? (
                          <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 10 }}>
                            {side === 'left' ? copy.diffLeftOnly : copy.diffRightOnly}
                          </Tag>
                        ) : sizeDiffers ? (
                          <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 10 }}>
                            {copy.diffSizeChanged}
                          </Tag>
                        ) : (
                          <Tag color="green" style={{ marginInlineEnd: 0, fontSize: 10 }}>
                            {copy.diffBoth}
                          </Tag>
                        )}
                      </Space>
                      <Space size={8} style={{ flexShrink: 0 }}>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {formatByteSize(art.size)}
                        </Text>
                        {safeHref ? (
                          <a href={safeHref} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11 }}>
                            {copy.download}
                          </a>
                        ) : null}
                      </Space>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default function SessionBranchCompareModal({
  open,
  onClose,
  branches: providedBranches,
  currentSessionId,
  initialLeftSessionId,
  initialRightSessionId,
  onSwitchToSession,
}: SessionBranchCompareModalProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = useMemo(() => getCompareCopy(isEn), [isEn]);

  const [fetchedBranches, setFetchedBranches] = useState<SessionBranchSummary[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [branchesError, setBranchesError] = useState<string | null>(null);

  const branches = providedBranches ?? fetchedBranches;

  const [leftId, setLeftId] = useState<string | null>(null);
  const [rightId, setRightId] = useState<string | null>(null);
  const [detailsById, setDetailsById] = useState<Record<string, BranchFetchState>>({});
  const inflightRef = useRef<Map<string, AbortController>>(new Map());

  // 未传 branches prop 时按 currentSessionId 自动加载
  useEffect(() => {
    if (!open || providedBranches || !currentSessionId) return;
    const controller = new AbortController();
    setBranchesLoading(true);
    setBranchesError(null);
    void listSessionBranches(currentSessionId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setFetchedBranches(res.branches);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setBranchesError(getErrMsg(err, copy.loadBranchesFail));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setBranchesLoading(false);
        }
      });
    return () => controller.abort();
  }, [open, providedBranches, currentSessionId, copy.loadBranchesFail]);

  // 弹窗打开或分支集合变化时初始化左右选中项
  useEffect(() => {
    if (!open) return;
    if (branches.length === 0) {
      setLeftId(null);
      setRightId(null);
      return;
    }
    const validIds = new Set(branches.map((b) => b.id));
    const preferredLeft =
      (initialLeftSessionId && validIds.has(initialLeftSessionId) ? initialLeftSessionId : null) ??
      (currentSessionId && validIds.has(currentSessionId) ? currentSessionId : null) ??
      branches[0].id;

    const preferredRight =
      (initialRightSessionId &&
      validIds.has(initialRightSessionId) &&
      initialRightSessionId !== preferredLeft
        ? initialRightSessionId
        : null) ??
      branches.find((b) => b.id !== preferredLeft)?.id ??
      preferredLeft;

    setLeftId((prev) => (prev && validIds.has(prev) ? prev : preferredLeft));
    setRightId((prev) => (prev && validIds.has(prev) ? prev : preferredRight));
  }, [open, branches, currentSessionId, initialLeftSessionId, initialRightSessionId]);

  const loadDetail = useCallback(
    (sessionId: string, force = false) => {
      if (!sessionId) return;
      setDetailsById((prev) => {
        const existing = prev[sessionId];
        if (!force && existing && (existing.loading || existing.data)) {
          return prev;
        }
        return {
          ...prev,
          [sessionId]: { loading: true, data: existing?.data ?? null, error: null },
        };
      });

      const prevCtrl = inflightRef.current.get(sessionId);
      if (prevCtrl && !force) return;
      if (prevCtrl) prevCtrl.abort();

      const controller = new AbortController();
      inflightRef.current.set(sessionId, controller);

      void fetchBranchDetailBundle(sessionId, controller.signal)
        .then((bundle) => {
          if (controller.signal.aborted) return;
          setDetailsById((prev) => ({
            ...prev,
            [sessionId]: { loading: false, data: bundle, error: null },
          }));
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setDetailsById((prev) => ({
            ...prev,
            [sessionId]: {
              loading: false,
              data: null,
              error: getErrMsg(err, copy.loadDetailFail),
            },
          }));
        })
        .finally(() => {
          if (inflightRef.current.get(sessionId) === controller) {
            inflightRef.current.delete(sessionId);
          }
        });
    },
    [copy.loadDetailFail],
  );

  // 关闭时取消在途请求并重置缓存，确保下次打开获取最新进度
  useEffect(() => {
    if (open) return;
    for (const ctrl of inflightRef.current.values()) {
      ctrl.abort();
    }
    inflightRef.current.clear();
    setDetailsById({});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (leftId) loadDetail(leftId);
    if (rightId && rightId !== leftId) loadDetail(rightId);
  }, [open, leftId, rightId, loadDetail]);

  const leftIndex = useMemo(
    () => (leftId ? branches.findIndex((b) => b.id === leftId) : -1),
    [branches, leftId],
  );
  const rightIndex = useMemo(
    () => (rightId ? branches.findIndex((b) => b.id === rightId) : -1),
    [branches, rightId],
  );
  const leftBranch = leftIndex >= 0 ? branches[leftIndex] : null;
  const rightBranch = rightIndex >= 0 ? branches[rightIndex] : null;

  const emptyState: BranchFetchState = { loading: false, data: null, error: null };
  const leftState = (leftId && detailsById[leftId]) || emptyState;
  const rightState = (rightId && detailsById[rightId]) || emptyState;

  // 构建对侧工具调用映射与产物映射用于差异高亮
  const leftToolMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const tc of leftState.data?.toolCalls ?? []) {
      const set = map.get(tc.toolName) ?? new Set<string>();
      set.add(tc.status);
      map.set(tc.toolName, set);
    }
    return map;
  }, [leftState.data]);

  const rightToolMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const tc of rightState.data?.toolCalls ?? []) {
      const set = map.get(tc.toolName) ?? new Set<string>();
      set.add(tc.status);
      map.set(tc.toolName, set);
    }
    return map;
  }, [rightState.data]);

  const leftArtifactMap = useMemo(() => {
    const map = new Map<string, BranchArtifactItem>();
    for (const art of leftState.data?.artifacts ?? []) {
      map.set(`${art.source}:${art.name}`, art);
    }
    return map;
  }, [leftState.data]);

  const rightArtifactMap = useMemo(() => {
    const map = new Map<string, BranchArtifactItem>();
    for (const art of rightState.data?.artifacts ?? []) {
      map.set(`${art.source}:${art.name}`, art);
    }
    return map;
  }, [rightState.data]);

  const selectOptions = useMemo(
    () =>
      branches.map((branch, idx) => {
        const name = branchDisplayName(branch, idx, copy);
        const forkSuffix =
          branch.forkedAtStepSeq !== null
            ? ` · @${branch.forkedAtStepSeq}`
            : ` · ${copy.rootTag}`;
        return {
          value: branch.id,
          label: `#${idx + 1} ${name}${forkSuffix} (${copy.stepUnit(branch.stepCount)})`,
        };
      }),
    [branches, copy],
  );

  const referenceForkSeq = useMemo(() => {
    if (!leftBranch || !rightBranch) return null;
    if (leftBranch.parentSessionId === rightBranch.id) {
      return leftBranch.forkedAtStepSeq;
    }
    if (rightBranch.parentSessionId === leftBranch.id) {
      return rightBranch.forkedAtStepSeq;
    }
    if (
      leftBranch.forkedAtStepSeq !== null &&
      rightBranch.forkedAtStepSeq !== null
    ) {
      return Math.min(leftBranch.forkedAtStepSeq, rightBranch.forkedAtStepSeq);
    }
    return leftBranch.forkedAtStepSeq ?? rightBranch.forkedAtStepSeq;
  }, [leftBranch, rightBranch]);

  const leftSteps = leftState.data?.steps.length ?? leftBranch?.stepCount ?? 0;
  const rightSteps = rightState.data?.steps.length ?? rightBranch?.stepCount ?? 0;
  const stepDelta = rightSteps - leftSteps;

  const handleSwap = () => {
    setLeftId(rightId);
    setRightId(leftId);
  };

  const handleRefresh = () => {
    if (leftId) loadDetail(leftId, true);
    if (rightId && rightId !== leftId) loadDetail(rightId, true);
  };

  const handleSwitch = onSwitchToSession
    ? (targetId: string) => {
        onSwitchToSession(targetId);
        onClose();
      }
    : undefined;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width="min(1080px, 96vw)"
      destroyOnHidden
      title={
        <Space size={8}>
          <BranchesOutlined />
          <span>{copy.modalTitle}</span>
        </Space>
      }
      data-testid="session-branch-compare-modal"
    >
      {branchesLoading ? (
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : branchesError ? (
        <Alert type="error" showIcon message={copy.loadBranchesFail} description={branchesError} />
      ) : branches.length < 2 ? (
        <Empty description={copy.needTwoBranches} style={{ padding: '24px 0' }} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* 顶部左右选择器 + 对调 + 刷新 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ flex: 1, minWidth: 220 }}>
              <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
                {copy.leftBranch}
              </Text>
              <Select
                style={{ width: '100%' }}
                value={leftId ?? undefined}
                onChange={(val) => setLeftId(val)}
                options={selectOptions}
                placeholder={copy.selectPlaceholder}
                data-testid="branch-compare-select-left"
              />
            </div>

            <div style={{ paddingTop: 18 }}>
              <Space size={4}>
                <Tooltip title={copy.swapBranches}>
                  <Button
                    icon={<SwapOutlined />}
                    onClick={handleSwap}
                    data-testid="branch-compare-swap"
                    aria-label={copy.swapBranches}
                  />
                </Tooltip>
                <Tooltip title={copy.refresh}>
                  <Button
                    icon={<ReloadOutlined />}
                    onClick={handleRefresh}
                    data-testid="branch-compare-refresh"
                    aria-label={copy.refresh}
                  />
                </Tooltip>
              </Space>
            </div>

            <div style={{ flex: 1, minWidth: 220 }}>
              <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
                {copy.rightBranch}
              </Text>
              <Select
                style={{ width: '100%' }}
                value={rightId ?? undefined}
                onChange={(val) => setRightId(val)}
                options={selectOptions}
                placeholder={copy.selectPlaceholder}
                data-testid="branch-compare-select-right"
              />
            </div>
          </div>

          {leftId && rightId && leftId === rightId ? (
            <Alert type="info" showIcon message={copy.sameBranchWarning} />
          ) : (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                padding: '6px 12px',
                borderRadius: 8,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
                fontSize: 12,
              }}
            >
              <Text type="secondary">{copy.commonForkBanner(referenceForkSeq)}</Text>
              <Tag color={stepDelta === 0 ? 'default' : 'blue'} style={{ marginInlineEnd: 0 }}>
                {copy.stepDeltaLabel(stepDelta)}
              </Tag>
            </div>
          )}

          {/* 双栏并排主体 */}
          <Row gutter={[12, 12]} align="stretch">
            <Col xs={24} md={12}>
              <BranchCompareColumn
                side="left"
                branch={leftBranch}
                branchIndex={leftIndex}
                state={leftState}
                counterpartToolMap={rightToolMap}
                counterpartArtifactMap={rightArtifactMap}
                copy={copy}
                onSwitch={handleSwitch}
              />
            </Col>
            <Col xs={24} md={12}>
              <BranchCompareColumn
                side="right"
                branch={rightBranch}
                branchIndex={rightIndex}
                state={rightState}
                counterpartToolMap={leftToolMap}
                counterpartArtifactMap={leftArtifactMap}
                copy={copy}
                onSwitch={handleSwitch}
              />
            </Col>
          </Row>
        </div>
      )}
    </Modal>
  );
}
