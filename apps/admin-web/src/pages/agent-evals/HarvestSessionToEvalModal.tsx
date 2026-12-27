// ALLOW: Wave 44–58 功能与测试集中本文件（HarvestSessionToEvalModal@L181 函数体 507 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 从脱敏生产会话采集回归评测用例弹窗（选数据集 + 会话 ID + 极性 → Dry-Run 脱敏预览 → 导入 EvalCase）。
 *
 * 对接后端：`POST /api/agent-evals/datasets/:datasetId/import-from-session`
 *
 * 契约类型单源定义在本文件并由 `src/api/evalTaxonomy.ts` 仅做 `export type` 重导出，
 * 以遵守 `check-web-type-drift` 守卫。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Divider,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  EyeOutlined,
  ImportOutlined,
  SafetyOutlined,
  ToolOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { agentApi, type AgentSession } from '../../api/agent';
import {
  evalTaxonomyApi,
  type EvalHarvestPolarity,
} from '../../api/evalTaxonomy';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { EvalCase, EvalDataset } from './types';

const { Text } = Typography;

// ─── 契约类型（单源定义，由 src/api/evalTaxonomy.ts 经 export type 重导出） ───

export interface ImportEvalCaseFromSessionPayload {
  sessionId: string;
  polarity?: EvalHarvestPolarity;
  tags?: string[];
  rubric?: string | null;
  weight?: number;
  orderIndex?: number;
  dryRun?: boolean;
}

export interface HarvestedEvalCasePreview {
  input: string;
  expectedOutput: string | null;
  rubric: string | null;
  weight: number;
  orderIndex: number;
}

export interface HarvestFromSessionResult {
  dryRun: boolean;
  datasetId: string;
  sessionId: string;
  polarity: EvalHarvestPolarity;
  tags: string[];
  expectedTools: string[];
  failedTools: string[];
  redactionsApplied: boolean;
  preview: HarvestedEvalCasePreview;
  createdCase: EvalCase | null;
}

export interface HarvestSessionToEvalModalProps {
  open: boolean;
  datasets: EvalDataset[];
  defaultDatasetId?: string | null;
  onClose: () => void;
  onImported?: (result: HarvestFromSessionResult) => void;
}

// ─── 本地双语文案 ──────────────────────────────────────────────────────────

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COPY = {
  zh: {
    modalTitle: '从生产会话采集回归评测用例',
    intro:
      '自动提取源会话的首轮提示词、助手最终结论与工具里程碑，先执行密钥与 PII（邮箱/手机/身份证）脱敏预览，确认无敏感泄露后再落库为回归用例。',
    datasetLabel: '目标评测集',
    datasetPlaceholder: '请选择目标评测集',
    noDatasetsWarn: '当前无可用评测集，请先创建一个评测集再采集会话用例。',
    recentSessionLabel: '快捷选择最近会话（可选）',
    recentSessionPlaceholder: '从可见的最近会话中选择，或在右侧直接粘贴会话 UUID',
    sessionIdLabel: '源会话 ID（UUID）',
    sessionIdPlaceholder: '例如 550e8400-e29b-41d4-a716-446655440000',
    sessionIdInvalid: '请输入标准 UUID 格式的会话 ID',
    polarityLabel: '样本极性',
    polarityPositive: '正向黄金样本 (positive)',
    polarityPositiveHint: '将助手最终输出与成功工具里程碑作为回归目标',
    polarityNegative: '反面防复现样本 (negative_anti_pattern)',
    polarityNegativeHint: '沉淀故障/报错反例，防止同类退化复现',
    tagsLabel: '分类标签（可选，回车添加）',
    tagsPlaceholder: '如 oncall, production-incident, rbac',
    weightLabel: '用例权重 (1–100)',
    rubricLabel: '自定义评分标准（可选）',
    rubricPlaceholder: '留空将由服务端根据极性与工具里程碑自动生成结构化评分标准',
    dryRunBtn: '脱敏试跑预览 (Dry-Run)',
    importBtn: '确认导入为评测用例',
    cancelBtn: '取消',
    previewHeader: '脱敏试跑预览结果（未落库）',
    redactedAppliedTitle: '已命中并自动脱敏敏感凭据或 PII 字段',
    redactedCleanTitle: '脱敏检查通过（未检测到敏感密钥或 PII）',
    stalePreviewWarn: '输入参数已变更，建议重新执行脱敏试跑预览以核对最新内容。',
    expectedToolsLabel: '成功工具里程碑 (expectedTools)',
    failedToolsLabel: '失败/受阻工具 (failedTools)',
    noTools: '无',
    previewInput: '提炼输入 (input)',
    previewExpected: '预期输出 / 反例摘要 (expectedOutput)',
    previewRubric: '生成评分标准与元数据尾注 (rubric)',
    previewEmptyText: '（无）',
    importSuccess: '已将脱敏会话导入为回归评测用例',
    errMissingDataset: '请先选择目标评测集',
    errInvalidSession: '请提供合法的会话 UUID',
  },
  en: {
    modalTitle: 'Harvest Eval Case from Production Session',
    intro:
      'Extracts opening prompt, final assistant conclusion, and tool milestones from a readable session with full secret & PII redaction before saving into your eval dataset.',
    datasetLabel: 'Target Dataset',
    datasetPlaceholder: 'Select a target eval dataset',
    noDatasetsWarn: 'No eval datasets available. Create a dataset first before harvesting.',
    recentSessionLabel: 'Quick Pick Recent Session (Optional)',
    recentSessionPlaceholder: 'Pick from recent readable sessions, or paste a session UUID',
    sessionIdLabel: 'Source Session ID (UUID)',
    sessionIdPlaceholder: 'e.g. 550e8400-e29b-41d4-a716-446655440000',
    sessionIdInvalid: 'Enter a valid UUID-formatted session ID',
    polarityLabel: 'Case Polarity',
    polarityPositive: 'Positive Golden Case (positive)',
    polarityPositiveHint: 'Captures final output & successful tool milestones as target behavior',
    polarityNegative: 'Negative Anti-Pattern (negative_anti_pattern)',
    polarityNegativeHint: 'Captures failure / error excerpt to guard against regression',
    tagsLabel: 'Tags (Optional, press Enter)',
    tagsPlaceholder: 'e.g. oncall, production-incident, rbac',
    weightLabel: 'Weight (1–100)',
    rubricLabel: 'Custom Rubric (Optional)',
    rubricPlaceholder: 'Leave empty to auto-generate rubric from polarity and tool milestones',
    dryRunBtn: 'Dry-Run Redacted Preview',
    importBtn: 'Import as EvalCase',
    cancelBtn: 'Cancel',
    previewHeader: 'Redacted Dry-Run Preview (Not Saved)',
    redactedAppliedTitle: 'Secrets or PII detected and automatically redacted',
    redactedCleanTitle: 'Redaction check passed (no secrets or PII detected)',
    stalePreviewWarn: 'Inputs changed since last preview — re-run Dry-Run to inspect updated output.',
    expectedToolsLabel: 'Tool Milestones (expectedTools)',
    failedToolsLabel: 'Failed / Denied Tools (failedTools)',
    noTools: 'None',
    previewInput: 'Extracted Input (input)',
    previewExpected: 'Expected Output / Anti-Pattern Excerpt (expectedOutput)',
    previewRubric: 'Generated Rubric & Metadata Footer (rubric)',
    previewEmptyText: '(empty)',
    importSuccess: 'Session harvested and imported as EvalCase',
    errMissingDataset: 'Select a target eval dataset first',
    errInvalidSession: 'Provide a valid UUID session ID',
  },
} as const;

export default function HarvestSessionToEvalModal({
  open,
  datasets,
  defaultDatasetId,
  onClose,
  onImported,
}: HarvestSessionToEvalModalProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || '').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const [datasetId, setDatasetId] = useState<string>('');
  const [sessionId, setSessionId] = useState<string>('');
  const [polarity, setPolarity] = useState<EvalHarvestPolarity>('positive');
  const [tags, setTags] = useState<string[]>([]);
  const [weight, setWeight] = useState<number>(1);
  const [rubric, setRubric] = useState<string>('');

  const [recentSessions, setRecentSessions] = useState<AgentSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [previewResult, setPreviewResult] =
    useState<HarvestFromSessionResult | null>(null);
  const [previewSignature, setPreviewSignature] = useState<string>('');

  useEffect(() => {
    if (!open) return;
    const preferred =
      defaultDatasetId && datasets.some((d) => d.id === defaultDatasetId)
        ? defaultDatasetId
        : datasets[0]?.id ?? '';
    setDatasetId(preferred);
    setSessionId('');
    setPolarity('positive');
    setTags([]);
    setWeight(1);
    setRubric('');
    setPreviewResult(null);
    setPreviewSignature('');

    const controller = new AbortController();
    setLoadingSessions(true);
    agentApi
      .list({ page: 1, pageSize: 20 }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setRecentSessions(res.items ?? []);
        }
      })
      .catch(() => {
        // 最近会话快捷列表非阻断；用户仍可直接粘贴会话 UUID
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSessions(false);
      });

    return () => controller.abort();
  }, [open, defaultDatasetId, datasets]);

  const currentSignature = useMemo(
    () =>
      JSON.stringify({
        datasetId,
        sessionId: sessionId.trim(),
        polarity,
        tags,
        weight,
        rubric: rubric.trim(),
      }),
    [datasetId, sessionId, polarity, tags, weight, rubric],
  );

  const isPreviewStale =
    previewResult !== null && previewSignature !== currentSignature;

  const trimmedSessionId = sessionId.trim();
  const isUuidValid = UUID_SHAPE_RE.test(trimmedSessionId);

  const buildPayload = useCallback(
    (dryRun: boolean): ImportEvalCaseFromSessionPayload => {
      const payload: ImportEvalCaseFromSessionPayload = {
        sessionId: trimmedSessionId,
        polarity,
        weight,
        dryRun,
      };
      if (tags.length > 0) {
        payload.tags = tags.slice(0, 20);
      }
      if (rubric.trim()) {
        payload.rubric = rubric.trim();
      }
      return payload;
    },
    [trimmedSessionId, polarity, weight, tags, rubric],
  );

  const validateBeforeSubmit = (): boolean => {
    if (!datasetId) {
      message.error(copy.errMissingDataset);
      return false;
    }
    if (!isUuidValid) {
      message.error(copy.errInvalidSession);
      return false;
    }
    return true;
  };

  const handleDryRun = async () => {
    if (!validateBeforeSubmit()) return;
    setPreviewing(true);
    try {
      const res = await evalTaxonomyApi.importCaseFromSession(
        datasetId,
        buildPayload(true),
      );
      setPreviewResult(res);
      setPreviewSignature(currentSignature);
    } catch (err) {
      showApiError(err);
    } finally {
      setPreviewing(false);
    }
  };

  const handleImport = async () => {
    if (!validateBeforeSubmit()) return;
    setImporting(true);
    try {
      const res = await evalTaxonomyApi.importCaseFromSession(
        datasetId,
        buildPayload(false),
      );
      message.success(copy.importSuccess);
      onImported?.(res);
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setImporting(false);
    }
  };

  const previewBlockStyle = {
    padding: '8px 10px',
    borderRadius: 'var(--acf-radius-sm)',
    background: 'var(--acf-color-surface)',
    border: '1px solid var(--acf-color-border)',
    fontFamily: 'var(--acf-font-family-mono)',
    fontSize: 12,
    whiteSpace: 'pre-wrap' as const,
    wordBreak: 'break-word' as const,
    maxHeight: 160,
    overflowY: 'auto' as const,
  };

  return (
    <Modal
      open={open}
      width={780}
      destroyOnHidden
      title={
        <Space size={8}>
          <ImportOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{copy.modalTitle}</span>
        </Space>
      }
      onCancel={onClose}
      footer={
        <Space wrap>
          <Button onClick={onClose}>{copy.cancelBtn}</Button>
          <Button
            icon={<EyeOutlined />}
            loading={previewing}
            disabled={!datasetId || !isUuidValid || importing}
            data-testid="harvest-dry-run-btn"
            onClick={() => void handleDryRun()}
          >
            {copy.dryRunBtn}
          </Button>
          <Button
            type="primary"
            icon={<ImportOutlined />}
            loading={importing}
            disabled={!datasetId || !isUuidValid || previewing}
            data-testid="harvest-confirm-import-btn"
            onClick={() => void handleImport()}
          >
            {copy.importBtn}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {copy.intro}
        </Text>

        {datasets.length === 0 && (
          <Alert type="warning" showIcon title={copy.noDatasetsWarn} />
        )}

        <Row gutter={[12, 12]}>
          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
              {copy.datasetLabel}
            </Text>
            <Select
              style={{ width: '100%' }}
              data-testid="harvest-dataset-select"
              value={datasetId || undefined}
              placeholder={copy.datasetPlaceholder}
              onChange={(val) => setDatasetId(val)}
              options={datasets.map((ds) => ({
                value: ds.id,
                label: `${ds.name} (${ds.scope}, ${ds.caseCount})`,
              }))}
            />
          </Col>

          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
              {copy.recentSessionLabel}
            </Text>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              loading={loadingSessions}
              style={{ width: '100%' }}
              placeholder={copy.recentSessionPlaceholder}
              value={
                recentSessions.some((s) => s.id === trimmedSessionId)
                  ? trimmedSessionId
                  : undefined
              }
              onChange={(val) => {
                if (val) setSessionId(val);
              }}
              options={recentSessions.map((s) => ({
                value: s.id,
                label: `${s.title || s.id.slice(0, 8)} [${s.status}] (${s.id.slice(0, 8)})`,
              }))}
            />
          </Col>
        </Row>

        <Row gutter={[12, 12]}>
          <Col xs={24} md={16}>
            <Text strong style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
              {copy.sessionIdLabel}
            </Text>
            <Input
              data-testid="harvest-session-id-input"
              value={sessionId}
              placeholder={copy.sessionIdPlaceholder}
              status={trimmedSessionId && !isUuidValid ? 'error' : undefined}
              onChange={(e) => setSessionId(e.target.value)}
            />
            {trimmedSessionId && !isUuidValid && (
              <Text
                style={{
                  fontSize: 11,
                  color: 'var(--acf-color-danger-text)',
                }}
              >
                {copy.sessionIdInvalid}
              </Text>
            )}
          </Col>

          <Col xs={24} md={8}>
            <Text strong style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
              {copy.weightLabel}
            </Text>
            <InputNumber
              min={1}
              max={100}
              precision={0}
              style={{ width: '100%' }}
              value={weight}
              onChange={(v) => setWeight(typeof v === 'number' ? v : 1)}
            />
          </Col>
        </Row>

        {/* 极性选择 */}
        <div>
          <Text strong style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
            {copy.polarityLabel}
          </Text>
          <Radio.Group
            data-testid="harvest-polarity-group"
            value={polarity}
            onChange={(e) => setPolarity(e.target.value as EvalHarvestPolarity)}
            style={{ width: '100%' }}
          >
            <Row gutter={[12, 8]}>
              <Col xs={24} sm={12}>
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--acf-radius-sm)',
                    border:
                      polarity === 'positive'
                        ? '1px solid var(--acf-color-success-border)'
                        : '1px solid var(--acf-color-border)',
                    background:
                      polarity === 'positive'
                        ? 'var(--acf-color-success-bg)'
                        : 'var(--acf-color-surface-raised)',
                  }}
                >
                  <Radio value="positive">{copy.polarityPositive}</Radio>
                  <Text
                    type="secondary"
                    style={{ display: 'block', fontSize: 11, marginTop: 4, paddingLeft: 24 }}
                  >
                    {copy.polarityPositiveHint}
                  </Text>
                </div>
              </Col>
              <Col xs={24} sm={12}>
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--acf-radius-sm)',
                    border:
                      polarity === 'negative_anti_pattern'
                        ? '1px solid var(--acf-color-danger-border)'
                        : '1px solid var(--acf-color-border)',
                    background:
                      polarity === 'negative_anti_pattern'
                        ? 'var(--acf-color-danger-bg)'
                        : 'var(--acf-color-surface-raised)',
                  }}
                >
                  <Radio value="negative_anti_pattern">
                    {copy.polarityNegative}
                  </Radio>
                  <Text
                    type="secondary"
                    style={{ display: 'block', fontSize: 11, marginTop: 4, paddingLeft: 24 }}
                  >
                    {copy.polarityNegativeHint}
                  </Text>
                </div>
              </Col>
            </Row>
          </Radio.Group>
        </div>

        <Row gutter={[12, 12]}>
          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
              {copy.tagsLabel}
            </Text>
            <Select
              mode="tags"
              style={{ width: '100%' }}
              value={tags}
              placeholder={copy.tagsPlaceholder}
              maxTagCount={6}
              onChange={(next) =>
                setTags(
                  next
                    .map((s) => s.trim().slice(0, 48))
                    .filter(Boolean)
                    .slice(0, 20),
                )
              }
            />
          </Col>

          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
              {copy.rubricLabel}
            </Text>
            <Input.TextArea
              rows={2}
              maxLength={8000}
              value={rubric}
              placeholder={copy.rubricPlaceholder}
              onChange={(e) => setRubric(e.target.value)}
            />
          </Col>
        </Row>

        {/* Dry-Run 脱敏预览区 */}
        {previewResult && (
          <div
            data-testid="harvest-dry-run-preview"
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--acf-radius-md)',
              background: 'var(--acf-color-surface-raised)',
              border: '1px solid var(--acf-color-border)',
            }}
          >
            <Space orientation="vertical" size={10} style={{ width: '100%' }}>
              <Space size={8} wrap>
                <SafetyOutlined style={{ color: 'var(--acf-color-primary)' }} />
                <Text strong>{copy.previewHeader}</Text>
                <Tag color={previewResult.polarity === 'positive' ? 'green' : 'red'}>
                  {previewResult.polarity}
                </Tag>
                <Tag>weight: {previewResult.preview.weight}</Tag>
                <Tag>orderIndex: {previewResult.preview.orderIndex}</Tag>
              </Space>

              {isPreviewStale && (
                <Alert
                  type="warning"
                  showIcon
                  icon={<WarningOutlined />}
                  title={copy.stalePreviewWarn}
                />
              )}

              <Alert
                type={previewResult.redactionsApplied ? 'warning' : 'success'}
                showIcon
                icon={
                  previewResult.redactionsApplied ? (
                    <SafetyOutlined />
                  ) : (
                    <CheckCircleOutlined />
                  )
                }
                title={
                  previewResult.redactionsApplied
                    ? copy.redactedAppliedTitle
                    : copy.redactedCleanTitle
                }
              />

              <Row gutter={[12, 8]}>
                <Col xs={24} sm={12}>
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                    <ToolOutlined /> {copy.expectedToolsLabel}
                  </Text>
                  {previewResult.expectedTools.length > 0 ? (
                    <Space size={[4, 4]} wrap>
                      {previewResult.expectedTools.map((tool) => (
                        <Tag key={tool} color="green">
                          {tool}
                        </Tag>
                      ))}
                    </Space>
                  ) : (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.noTools}
                    </Text>
                  )}
                </Col>
                <Col xs={24} sm={12}>
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                    <WarningOutlined /> {copy.failedToolsLabel}
                  </Text>
                  {previewResult.failedTools.length > 0 ? (
                    <Space size={[4, 4]} wrap>
                      {previewResult.failedTools.map((tool) => (
                        <Tag key={tool} color="orange">
                          {tool}
                        </Tag>
                      ))}
                    </Space>
                  ) : (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.noTools}
                    </Text>
                  )}
                </Col>
              </Row>

              <Divider style={{ margin: '4px 0' }} />

              <div>
                <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                  {copy.previewInput}
                </Text>
                <div style={previewBlockStyle}>
                  {previewResult.preview.input || copy.previewEmptyText}
                </div>
              </div>

              <div>
                <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                  {copy.previewExpected}
                </Text>
                <div style={previewBlockStyle}>
                  {previewResult.preview.expectedOutput || copy.previewEmptyText}
                </div>
              </div>

              <div>
                <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                  {copy.previewRubric}
                </Text>
                <div style={previewBlockStyle}>
                  {previewResult.preview.rubric || copy.previewEmptyText}
                </div>
              </div>
            </Space>
          </div>
        )}
      </Space>
    </Modal>
  );
}
