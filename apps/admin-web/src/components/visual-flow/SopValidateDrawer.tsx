// ALLOW: Wave 44–58 功能与测试集中本文件（SopValidateDrawer@L159 函数体 721 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Empty,
  Segmented,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleOutlined,
  CheckOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  FileSearchOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { sopsApi } from '../../api/sops';
import {
  assembleSopMarkdown,
  formatSopValidationReport,
  parseSopMarkdownToFlow,
  validateSopMarkdown,
} from '../../api/sopValidate';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  InteractiveFlowGraph,
  type FlowNode,
  type FlowNodeDiagnostic,
} from './InteractiveFlowGraph';

const { Text } = Typography;

// ── SOP Validation Contract Types (re-exported by src/api/sopValidate.ts) ────

export interface ValidateSopPayload {
  markdownContent: string;
  slug?: string;
  expectedHash?: string;
}

export interface SopValidationErrorItem {
  code: string;
  message: string;
  line?: number;
}

export interface SopValidationWarningItem {
  code: string;
  message: string;
}

export interface SopValidateParsedMeta {
  target: {
    application?: string;
    runtime?: string;
    manifestEntry?: string;
  } | null;
  capabilities: string[];
  acceptanceCount: number;
  allowedDomains: string[];
  maxDurationSec: number | null;
  clarification: {
    owner?: 'center-agent' | 'human';
    maxRounds?: number;
  } | null;
  scanSummary: string;
  scannedLines: number;
}

export interface ValidateSopResult {
  valid: boolean;
  contentHash: string | null;
  matchesRemoteHash?: boolean;
  errors: SopValidationErrorItem[];
  warnings: SopValidationWarningItem[];
  parsedMeta: SopValidateParsedMeta | null;
}

export interface SopDiagnosticEntry {
  id: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
  line?: number;
  nodeId: string;
  nodeLabel: string;
  suggestion: string;
}

export interface SopValidateDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 完整声明式 SOP Markdown（含 YAML front-matter 与正文）。 */
  markdown?: string;
  /** 可选 SOP ID：当未直接提供 markdown 时，将只读拉取该 SOP 并拼装 Markdown。 */
  sopId?: string;
  /** 可选 SOP slug（透传给 POST /api/sop/validate 执行只读远端哈希比对）。 */
  slug?: string;
  /** 可选期望 contentHash（用于乐观并发/GitOps 比对）。 */
  expectedHash?: string;
  /** 抽屉标题 / SOP 名称。 */
  title?: string;
  /** 可选分拆字段：未传完整 markdown 时自动拼装为带 front-matter 的 SOP Markdown。 */
  frontMatterYaml?: string | null;
  frontMatterJson?: Record<string, unknown> | null;
  bodyMarkdown?: string | null;
  /** 抽屉宽度（映射到 AntD 6 Drawer size，默认 960）。 */
  size?: number | string;
  /** 校验完成回调。 */
  onValidated?: (result: ValidateSopResult) => void;
}

type DiagnosticFilter = 'all' | 'error' | 'warning';

function isZhLocale(language?: string): boolean {
  return (language ?? 'zh').toLowerCase().startsWith('zh');
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; name?: unknown };
  return (
    rec.code === 'ERR_CANCELED' ||
    rec.name === 'CanceledError' ||
    rec.name === 'AbortError'
  );
}

// ── Main SopValidateDrawer Component ─────────────────────────────────────────

export function SopValidateDrawer({
  open,
  onClose,
  markdown,
  sopId,
  slug,
  expectedHash,
  title,
  frontMatterYaml,
  frontMatterJson,
  bodyMarkdown,
  size = 960,
  onValidated,
}: SopValidateDrawerProps) {
  const { i18n } = useTranslation();
  const isZh = isZhLocale(i18n.language);
  const { token } = theme.useToken();
  const drawerA11y = useDrawerA11y();

  const [loading, setLoading] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [resolvedMarkdown, setResolvedMarkdown] = useState<string>('');
  const [resolvedSlug, setResolvedSlug] = useState<string | undefined>(slug);
  const [resolvedTitle, setResolvedTitle] = useState<string | undefined>(title);
  const [result, setResult] = useState<ValidateSopResult | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activeDiagId, setActiveDiagId] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<DiagnosticFilter>('all');
  const [filterBySelectedNode, setFilterBySelectedNode] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);

  const onValidatedRef = useRef(onValidated);
  onValidatedRef.current = onValidated;
  const abortRef = useRef<AbortController | null>(null);
  const diagRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const copyTimerRef = useRef<number | null>(null);

  // Derive inline markdown if provided directly or via split fields.
  const directMarkdown = useMemo(() => {
    if (typeof markdown === 'string') return markdown;
    if (
      frontMatterYaml !== undefined ||
      frontMatterJson !== undefined ||
      bodyMarkdown !== undefined
    ) {
      return assembleSopMarkdown({
        frontMatterYaml,
        frontMatterJson,
        bodyMarkdown,
      });
    }
    return undefined;
  }, [markdown, frontMatterYaml, frontMatterJson, bodyMarkdown]);

  const runValidation = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setRequestError(null);
    setActiveDiagId(null);
    setFilterBySelectedNode(false);

    try {
      let mdToValidate = directMarkdown;
      let effectiveSlug = slug;
      let effectiveTitle = title;

      if (mdToValidate === undefined && sopId) {
        const fetched = await sopsApi.get(sopId);
        if (controller.signal.aborted) return;
        effectiveSlug = effectiveSlug ?? fetched.slug;
        effectiveTitle = effectiveTitle ?? fetched.title;
        mdToValidate = assembleSopMarkdown({
          frontMatterJson: fetched.frontMatterJson,
          bodyMarkdown: fetched.bodyMarkdown,
        });
      }

      const finalMarkdown = mdToValidate ?? '';
      setResolvedMarkdown(finalMarkdown);
      setResolvedSlug(effectiveSlug);
      setResolvedTitle(effectiveTitle);

      const payload: ValidateSopPayload = {
        markdownContent: finalMarkdown,
        ...(effectiveSlug?.trim() ? { slug: effectiveSlug.trim() } : {}),
        ...(expectedHash?.trim() ? { expectedHash: expectedHash.trim() } : {}),
      };

      const res = await validateSopMarkdown(payload, controller.signal);
      if (controller.signal.aborted) return;

      setResult(res);
      onValidatedRef.current?.(res);
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      setResult(null);
      setRequestError(
        getErrMsg(err, isZh ? 'SOP 静态校验请求失败' : 'SOP static validation request failed'),
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [directMarkdown, sopId, slug, title, expectedHash, isZh]);

  // Trigger validation automatically whenever the drawer opens or its target inputs change.
  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    void runValidation();
    return () => {
      abortRef.current?.abort();
    };
  }, [open, runValidation]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const parsedFlow = useMemo(
    () => parseSopMarkdownToFlow(resolvedMarkdown, result, isZh),
    [resolvedMarkdown, result, isZh],
  );

  // Auto-select first problem node when validation yields errors/warnings, if nothing selected yet.
  useEffect(() => {
    if (!result) return;
    if (parsedFlow.diagnostics.length > 0) {
      setSelectedNodeId((prev) => {
        if (prev && parsedFlow.nodes.some((n) => n.id === prev)) return prev;
        return parsedFlow.diagnostics[0].nodeId;
      });
    } else {
      setSelectedNodeId(null);
    }
  }, [result, parsedFlow]);

  const errorCount = result?.errors.length ?? 0;
  const warningCount = result?.warnings.length ?? 0;

  const filteredDiagnostics = useMemo(() => {
    return parsedFlow.diagnostics.filter((item) => {
      if (filterMode !== 'all' && item.severity !== filterMode) return false;
      if (filterBySelectedNode && selectedNodeId && item.nodeId !== selectedNodeId) return false;
      return true;
    });
  }, [parsedFlow.diagnostics, filterMode, filterBySelectedNode, selectedNodeId]);

  const handleSelectFlowNode = useCallback(
    (node: FlowNode | null) => {
      const nextId = node?.id ?? null;
      setSelectedNodeId(nextId);
      if (!nextId) {
        setActiveDiagId(null);
        setFilterBySelectedNode(false);
        return;
      }
      const matched = parsedFlow.diagnostics.find((d) => d.nodeId === nextId);
      if (matched) {
        setActiveDiagId(matched.id);
        setFilterMode('all');
        setFilterBySelectedNode(false);
        const rowEl = diagRowRefs.current.get(matched.id);
        if (rowEl && typeof rowEl.scrollIntoView === 'function') {
          rowEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      } else {
        setActiveDiagId(null);
        setFilterBySelectedNode(false);
      }
    },
    [parsedFlow.diagnostics],
  );

  const handleInspectorDiagnosticClick = useCallback(
    (diag: FlowNodeDiagnostic, node: FlowNode) => {
      const found = parsedFlow.diagnostics.find(
        (d) =>
          (diag.id && d.id === diag.id) ||
          (d.nodeId === node.id && d.code === diag.code && d.message === diag.message),
      );
      if (!found) return;
      setActiveDiagId(found.id);
      setFilterMode('all');
      setFilterBySelectedNode(false);
      const rowEl = diagRowRefs.current.get(found.id);
      if (rowEl && typeof rowEl.scrollIntoView === 'function') {
        rowEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    },
    [parsedFlow.diagnostics],
  );

  const handleSelectDiagnosticRow = useCallback((item: SopDiagnosticEntry) => {
    setActiveDiagId(item.id);
    setSelectedNodeId(item.nodeId);
  }, []);

  const handleCopyReport = useCallback(async () => {
    if (!result) return;
    const report = formatSopValidationReport({
      title: resolvedTitle,
      slug: resolvedSlug,
      result,
      diagnostics: parsedFlow.diagnostics,
      isZh,
    });
    const ok = await copyText(report);
    if (ok) {
      setCopiedReport(true);
      message.success(isZh ? '已复制 SOP 校验报告' : 'Validation report copied');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedReport(false), 2000);
    } else {
      message.error(isZh ? '复制失败，请检查剪贴板权限' : 'Copy failed — check clipboard permissions');
    }
  }, [result, resolvedTitle, resolvedSlug, parsedFlow.diagnostics, isZh]);

  const drawerHeading = resolvedTitle
    ? isZh
      ? `SOP 流程预览与静态校验 · ${resolvedTitle}`
      : `SOP Flow Preview & Validation · ${resolvedTitle}`
    : isZh
      ? 'SOP 流程预览与静态校验'
      : 'SOP Flow Preview & Validation';

  const bannerStatus = useMemo(() => {
    if (!result) return null;
    if (!result.valid || errorCount > 0) {
      return {
        type: 'error' as const,
        icon: <CloseCircleOutlined />,
        heading: isZh
          ? `校验未通过 · 发现 ${errorCount} 项阻断错误`
          : `Validation failed · ${errorCount} blocking error(s)`,
        summary:
          warningCount > 0
            ? isZh
              ? `同时检测到 ${warningCount} 项非阻断告警；点击上方标红节点可定位具体修复建议。`
              : `${warningCount} warning(s) also detected. Click highlighted nodes above to locate fixes.`
            : isZh
              ? '请按下方诊断明细修复阻断问题后重新校验（本校验为零副作用干跑，不写库）。'
              : 'Fix blocking issues below and re-validate (dry-run only, zero persistence side effects).',
      };
    }
    if (warningCount > 0) {
      return {
        type: 'warning' as const,
        icon: <WarningOutlined />,
        heading: isZh
          ? `校验通过（含 ${warningCount} 项告警）`
          : `Validation passed with ${warningCount} warning(s)`,
        summary: isZh
          ? '结构与发布门槛已满足，建议复核标黄节点的安全/能力告警。'
          : 'Publish schema checks passed; review amber-highlighted security or capability advisories.',
      };
    }
    return {
      type: 'success' as const,
      icon: <CheckCircleOutlined />,
      heading: isZh ? '校验全部通过 · 可安全发布' : 'All checks passed · Ready to publish',
      summary: isZh
        ? 'YAML front-matter、供应链安全扫描与流程步骤结构均无异常。'
        : 'YAML front-matter, supply-chain scan, and step flow structure are all clean.',
    };
  }, [result, errorCount, warningCount, isZh]);

  const selectedNodeObj = useMemo(
    () => parsedFlow.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [parsedFlow.nodes, selectedNodeId],
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      afterOpenChange={drawerA11y.afterOpenChange}
      size={size}
      destroyOnHidden
      title={
        <Space size={8} wrap>
          <SafetyCertificateOutlined style={{ color: token.colorPrimary }} />
          <span>{drawerHeading}</span>
          {resolvedSlug && (
            <Tag style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}>
              {resolvedSlug}
            </Tag>
          )}
        </Space>
      }
      extra={
        <Space size={8}>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void runValidation()}
            data-testid="sop-validate-rerun"
          >
            {isZh ? '重新校验' : 'Re-validate'}
          </Button>
          <Button
            size="small"
            type="primary"
            icon={copiedReport ? <CheckOutlined /> : <CopyOutlined />}
            disabled={!result || loading}
            onClick={() => void handleCopyReport()}
            data-testid="sop-validate-copy-report"
          >
            {copiedReport
              ? isZh
                ? '已复制报告'
                : 'Copied'
              : isZh
                ? '复制校验报告'
                : 'Copy Report'}
          </Button>
        </Space>
      }
    >
      <div
        ref={drawerA11y.contentRef}
        data-testid="sop-validate-drawer-body"
        style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
      >
        {/* Loading State */}
        {loading && (
          <div
            data-testid="sop-validate-loading"
            style={{
              padding: '40px 16px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusLG,
              background: token.colorFillQuaternary,
            }}
          >
            <Spin size="large" />
            <Text type="secondary">
              {isZh
                ? '正在执行零副作用 SOP 静态校验与步骤解析…'
                : 'Running dry-run SOP static validation and flow analysis…'}
            </Text>
          </div>
        )}

        {/* Request Error State */}
        {!loading && requestError && (
          <Alert
            type="error"
            showIcon
            data-testid="sop-validate-error-alert"
            title={isZh ? '无法完成 SOP 静态校验' : 'Unable to complete SOP validation'}
            description={
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                <Text>{requestError}</Text>
                <div>
                  <Button
                    size="small"
                    icon={<ReloadOutlined />}
                    onClick={() => void runValidation()}
                    data-testid="sop-validate-retry"
                  >
                    {isZh ? '重试校验' : 'Retry'}
                  </Button>
                </div>
              </Space>
            }
          />
        )}

        {/* Top Validation Conclusion Banner + Stat Badges */}
        {!loading && !requestError && result && bannerStatus && (
          <div data-testid="sop-validate-banner">
            <Alert
              type={bannerStatus.type}
              showIcon
              icon={bannerStatus.icon}
              title={
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <Text strong>{bannerStatus.heading}</Text>
                  <Space size={8} wrap>
                    <Badge
                      status={errorCount > 0 ? 'error' : 'success'}
                      text={isZh ? `错误 ${errorCount}` : `Errors ${errorCount}`}
                    />
                    <Badge
                      status={warningCount > 0 ? 'warning' : 'default'}
                      text={isZh ? `告警 ${warningCount}` : `Warnings ${warningCount}`}
                    />
                    {result.parsedMeta && (
                      <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                        {isZh
                          ? `验收项 ${result.parsedMeta.acceptanceCount}`
                          : `Acceptance ${result.parsedMeta.acceptanceCount}`}
                      </Tag>
                    )}
                    {result.parsedMeta && result.parsedMeta.capabilities.length > 0 && (
                      <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                        {result.parsedMeta.capabilities.join(', ')}
                      </Tag>
                    )}
                    {result.contentHash && (
                      <Tooltip title={result.contentHash}>
                        <Tag
                          style={{
                            marginInlineEnd: 0,
                            fontFamily: FONT_STACKS.mono,
                            fontSize: 11,
                          }}
                        >
                          {`sha256:${result.contentHash.slice(0, 10)}`}
                        </Tag>
                      </Tooltip>
                    )}
                    {result.matchesRemoteHash !== undefined && (
                      <Tag
                        color={result.matchesRemoteHash ? 'success' : 'warning'}
                        style={{ marginInlineEnd: 0 }}
                        data-testid="sop-validate-remote-hash"
                      >
                        {result.matchesRemoteHash
                          ? isZh
                            ? '远端哈希一致'
                            : 'Remote hash synced'
                          : isZh
                            ? '与远端哈希存在差异'
                            : 'Remote hash differs'}
                      </Tag>
                    )}
                  </Space>
                </div>
              }
              description={bannerStatus.summary}
            />
          </div>
        )}

        {/* Upper Section: Interactive SOP Step Flow Preview */}
        {!loading && !requestError && (
          <section aria-label={isZh ? 'SOP 步骤流程可视化' : 'SOP step flow visualization'}>
            <InteractiveFlowGraph
              nodes={parsedFlow.nodes}
              edges={parsedFlow.edges}
              selectedNodeId={selectedNodeId}
              onSelectNode={handleSelectFlowNode}
              onDiagnosticClick={handleInspectorDiagnosticClick}
              height={340}
              title={isZh ? 'SOP 步骤与审批流转预览' : 'SOP Step & Gate Flow Preview'}
              emptyText={
                isZh
                  ? '暂无可解析的 SOP 步骤（请检查 Markdown 内容）'
                  : 'No SOP steps parsed yet — provide valid SOP Markdown'
              }
            />
          </section>
        )}

        {/* Lower Section: Structured Diagnostics List */}
        {!loading && !requestError && result && (
          <section
            data-testid="sop-validate-diagnostics-section"
            aria-label={isZh ? '结构化校验诊断列表' : 'Structured validation diagnostics'}
            style={{
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusLG,
              background: token.colorBgContainer,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '10px 14px',
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                background: token.colorFillQuaternary,
              }}
            >
              <Space size={8} wrap>
                <FileSearchOutlined style={{ color: token.colorPrimary }} />
                <Text strong style={{ fontSize: 13.5 }}>
                  {isZh ? '诊断明细与修复建议' : 'Diagnostics & Fix Suggestions'}
                </Text>
                {selectedNodeObj && (
                  <Tag
                    color={filterBySelectedNode ? 'blue' : 'default'}
                    style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                    onClick={() => setFilterBySelectedNode((prev) => !prev)}
                    data-testid="sop-validate-node-filter-chip"
                  >
                    {filterBySelectedNode
                      ? isZh
                        ? `仅看节点: ${selectedNodeObj.label} (点击取消)`
                        : `Node: ${selectedNodeObj.label} (clear)`
                      : isZh
                        ? `已定位节点: ${selectedNodeObj.label}`
                        : `Focused: ${selectedNodeObj.label}`}
                  </Tag>
                )}
              </Space>

              <Segmented
                size="small"
                value={filterMode}
                onChange={(val) => setFilterMode(val as DiagnosticFilter)}
                options={[
                  {
                    value: 'all',
                    label: isZh
                      ? `全部 (${parsedFlow.diagnostics.length})`
                      : `All (${parsedFlow.diagnostics.length})`,
                  },
                  {
                    value: 'error',
                    label: isZh ? `错误 (${errorCount})` : `Errors (${errorCount})`,
                  },
                  {
                    value: 'warning',
                    label: isZh ? `告警 (${warningCount})` : `Warnings (${warningCount})`,
                  },
                ]}
              />
            </div>

            {filteredDiagnostics.length === 0 ? (
              <div style={{ padding: 24 }}>
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    parsedFlow.diagnostics.length === 0
                      ? isZh
                        ? '未发现任何错误或告警，当前 SOP 满足发布级校验要求'
                        : 'No errors or warnings found — SOP passes publish-grade validation'
                      : isZh
                        ? '当前筛选条件下暂无诊断条目'
                        : 'No diagnostics match the active filter'
                  }
                />
              </div>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  maxHeight: 320,
                  overflowY: 'auto',
                }}
              >
                {filteredDiagnostics.map((item, idx) => {
                  const isErr = item.severity === 'error';
                  const isActive =
                    activeDiagId === item.id ||
                    (!activeDiagId && selectedNodeId === item.nodeId);
                  return (
                    <div
                      key={item.id}
                      ref={(el) => {
                        if (el) diagRowRefs.current.set(item.id, el);
                        else diagRowRefs.current.delete(item.id);
                      }}
                      role="button"
                      tabIndex={0}
                      data-testid={`sop-diag-item-${item.id}`}
                      data-diag-code={item.code}
                      data-diag-node-id={item.nodeId}
                      data-diag-active={String(isActive)}
                      onClick={() => handleSelectDiagnosticRow(item)}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ') {
                          ev.preventDefault();
                          handleSelectDiagnosticRow(item);
                        }
                      }}
                      style={{
                        padding: '12px 14px',
                        borderTop: idx > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
                        borderLeft: `3px solid ${
                          isActive
                            ? isErr
                              ? token.colorError
                              : token.colorWarning
                            : 'transparent'
                        }`,
                        background: isActive
                          ? isErr
                            ? token.colorErrorBg
                            : token.colorWarningBg
                          : token.colorBgContainer,
                        cursor: 'pointer',
                        transitionProperty: 'background-color, border-color',
                        transitionDuration: '140ms',
                        transitionTimingFunction: 'ease',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 6,
                          marginBottom: 6,
                        }}
                      >
                        <Space size={6} wrap>
                          <Tag
                            color={isErr ? 'error' : 'warning'}
                            icon={isErr ? <ExclamationCircleOutlined /> : <WarningOutlined />}
                            style={{ marginInlineEnd: 0 }}
                          >
                            {isErr
                              ? isZh
                                ? '阻断错误'
                                : 'Error'
                              : isZh
                                ? '告警'
                                : 'Warning'}
                          </Tag>
                          <Tag
                            style={{
                              marginInlineEnd: 0,
                              fontFamily: FONT_STACKS.mono,
                              fontSize: 11.5,
                            }}
                          >
                            {item.code}
                          </Tag>
                          {item.line !== undefined && (
                            <Tag
                              color="default"
                              style={{
                                marginInlineEnd: 0,
                                fontFamily: FONT_STACKS.mono,
                                fontSize: 11.5,
                              }}
                            >
                              {isZh ? `第 ${item.line} 行` : `Line ${item.line}`}
                            </Tag>
                          )}
                        </Space>
                        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                          {item.nodeLabel}
                        </Tag>
                      </div>

                      <Text strong style={{ display: 'block', fontSize: 13, marginBottom: 4 }}>
                        {item.message}
                      </Text>

                      <div
                        style={{
                          marginTop: 4,
                          padding: '6px 10px',
                          borderRadius: token.borderRadiusSM,
                          background: token.colorFillQuaternary,
                          border: `1px solid ${token.colorBorderSecondary}`,
                        }}
                      >
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {isZh ? `修复建议 · ${item.suggestion}` : `Fix suggestion · ${item.suggestion}`}
                        </Text>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Scan Summary Footer */}
            {result.parsedMeta && (
              <div
                style={{
                  padding: '8px 14px',
                  borderTop: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorFillQuaternary,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {result.parsedMeta.scanSummary}
                </Text>
                <Space size={8} wrap>
                  <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
                    {isZh
                      ? `扫描正文 ${result.parsedMeta.scannedLines} 行`
                      : `Scanned ${result.parsedMeta.scannedLines} body lines`}
                  </Text>
                  {result.parsedMeta.maxDurationSec !== null && (
                    <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
                      {`maxDuration=${result.parsedMeta.maxDurationSec}s`}
                    </Text>
                  )}
                </Space>
              </div>
            )}
          </section>
        )}
      </div>
    </Drawer>
  );
}

export default SopValidateDrawer;
