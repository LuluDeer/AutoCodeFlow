// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 949 > 900、EvalFailureTaxonomyCard@L479 函数体 529 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 评测运行失败根因 Pareto 分析卡片（8 类标准根因桶 + 累计占比 + 修复建议）。
 *
 * 对接后端：
 *  - `GET /api/agent-evals/runs/:runId/failure-taxonomy`
 *  - `GET /api/agent-evals/taxonomy/categories`
 *
 * 契约类型单源定义在本文件，由 `src/api/evalTaxonomy.ts` 仅做 `export type` 重导出，
 * 以遵守 `check-web-type-drift` 守卫；双语文案采用本地 `COPY` 字典，避免未注册 `t()` 键。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Empty,
  Row,
  Skeleton,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  BarChartOutlined,
  BookOutlined,
  BulbOutlined,
  CheckCircleOutlined,
  FireOutlined,
  ReloadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  evalTaxonomyApi,
  type EvalFailureCategory,
} from '../../api/evalTaxonomy';
import StateError from '../../components/StateError';
import type { EvalRunStatus } from './types';

const { Text, Title } = Typography;

// ─── 契约类型（单源定义，由 src/api/evalTaxonomy.ts 经 export type 重导出） ───

export type EvalFailureOwnerLayer =
  | 'planner'
  | 'prompt'
  | 'tooling'
  | 'runtime'
  | 'policy'
  | 'model'
  | 'general';

export interface EvalFailureCategoryDescriptor {
  category: EvalFailureCategory;
  label: string;
  labelEn: string;
  ownerLayer: EvalFailureOwnerLayer;
  description: string;
  typicalSignals: string[];
  remediationHint: string;
}

export interface EvalFailureTaxonomyCatalog {
  categories: EvalFailureCategoryDescriptor[];
}

export interface EvalFailureTaxonomyBucket {
  category: EvalFailureCategory;
  label: string;
  labelEn: string;
  ownerLayer: EvalFailureOwnerLayer;
  count: number;
  percentage: number;
  cumulativePct: number;
  weightedCount: number;
  avgConfidence: number;
  sampleCaseIds: string[];
  remediationHint: string;
}

export interface EvalFailureTaxonomyCaseBreakdown {
  caseId: string;
  caseResultId: string | null;
  category: EvalFailureCategory;
  confidence: number;
  matchedSignals: string[];
  remediationHint: string;
}

export interface EvalRunFailureTaxonomy {
  runId: string;
  datasetId: string;
  runStatus: EvalRunStatus;
  passRate: number | null;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  undeterminedCases: number;
  topRootCause: EvalFailureTaxonomyBucket | null;
  pareto80Categories: EvalFailureCategory[];
  buckets: EvalFailureTaxonomyBucket[];
  classifiedFailures: EvalFailureTaxonomyCaseBreakdown[];
}

export interface EvalFailureTaxonomyCardProps {
  runId: string | null;
  runLabel?: string;
  compact?: boolean;
}

// ─── 本地双语文案 ──────────────────────────────────────────────────────────

const COPY = {
  zh: {
    cardTitle: '失败根因 Pareto 分析（8 类标准桶）',
    subtitle: '纯确定性零 LLM 成本归因，快速锁定贡献前 80% 失败的关键根因与修复路径。',
    refresh: '刷新分析',
    noRunSelected: '请选择一次评测运行以查看失败根因 Pareto 分布。',
    loadFailed: '加载失败根因分析报告失败',
    zeroFailuresTitle: '本次运行零失败用例',
    zeroFailuresDesc: '全部已结算用例均通过，无需根因拆分。',
    kpiTotal: '用例总数',
    kpiPassed: '通过',
    kpiFailed: '失败',
    kpiPending: '待结算',
    kpiPassRate: '通过率',
    topRootCauseLabel: '首要失败根因',
    pareto80Label: 'Pareto 80% 关键少数',
    pareto80Badge: 'Pareto 80%',
    paretoChartTitle: 'Pareto 根因分布与累计曲线',
    paretoLegendBar: '单桶失败占比 (%)',
    paretoLegendLine: '累计占比 (%)',
    paretoLegend80: '80% 聚焦基线',
    bucketCountUnit: '条失败',
    bucketWeight: '权重和',
    bucketConfidence: '均置信度',
    bucketCumulative: '累计',
    remediationTitle: '建议修复动作',
    sampleCasesLabel: '样本用例',
    caseBreakdownTitle: (n: number) => `逐条失败用例归因明细（${n} 条）`,
    colCaseId: '用例 ID',
    colCategory: '根因分类',
    colConfidence: '置信度',
    colSignals: '命中信号',
    colHint: '修复建议',
    catalogTitle: (n: number) => `查看标准根因分类目录与修复模式（${n} 类）`,
    ownerLayers: {
      planner: '规划层',
      prompt: '提示词层',
      tooling: '工具层',
      runtime: '运行时层',
      policy: '策略/权限层',
      model: '模型推理层',
      general: '通用兜底',
    } as Record<EvalFailureOwnerLayer, string>,
  },
  en: {
    cardTitle: 'Failure-Mode Pareto Taxonomy (8 Standard Buckets)',
    subtitle: 'Deterministic zero-LLM attribution pinpointing the vital few failure modes driving 80% of failures and their remediations.',
    refresh: 'Refresh',
    noRunSelected: 'Select an eval run to inspect its failure-mode Pareto breakdown.',
    loadFailed: 'Failed to load failure taxonomy report',
    zeroFailuresTitle: 'Zero Failed Cases in This Run',
    zeroFailuresDesc: 'All settled cases passed — no failure buckets to attribute.',
    kpiTotal: 'Total Cases',
    kpiPassed: 'Passed',
    kpiFailed: 'Failed',
    kpiPending: 'Pending',
    kpiPassRate: 'Pass Rate',
    topRootCauseLabel: 'Top Root Cause',
    pareto80Label: 'Pareto 80% Vital Few',
    pareto80Badge: 'Pareto 80%',
    paretoChartTitle: 'Pareto Breakdown & Cumulative Curve',
    paretoLegendBar: 'Bucket Share (%)',
    paretoLegendLine: 'Cumulative (%)',
    paretoLegend80: '80% Threshold',
    bucketCountUnit: 'failed',
    bucketWeight: 'Weight Sum',
    bucketConfidence: 'Avg Confidence',
    bucketCumulative: 'Cumulative',
    remediationTitle: 'Remediation Hint',
    sampleCasesLabel: 'Sample Cases',
    caseBreakdownTitle: (n: number) => `Classified Failure Cases (${n})`,
    colCaseId: 'Case ID',
    colCategory: 'Root Cause',
    colConfidence: 'Confidence',
    colSignals: 'Matched Signals',
    colHint: 'Remediation Hint',
    catalogTitle: (n: number) => `Standard Failure Taxonomy Catalog (${n} Categories)`,
    ownerLayers: {
      planner: 'Planner',
      prompt: 'Prompt',
      tooling: 'Tooling',
      runtime: 'Runtime',
      policy: 'Policy / RBAC',
      model: 'Model',
      general: 'General',
    } as Record<EvalFailureOwnerLayer, string>,
  },
} as const;

const OWNER_LAYER_TAG_COLOR: Record<EvalFailureOwnerLayer, string> = {
  planner: 'purple',
  prompt: 'geekblue',
  tooling: 'orange',
  runtime: 'cyan',
  policy: 'red',
  model: 'magenta',
  general: 'default',
};

const OWNER_LAYER_BAR_COLOR: Record<EvalFailureOwnerLayer, string> = {
  planner: 'var(--acf-color-primary)',
  prompt: 'var(--acf-color-info)',
  tooling: 'var(--acf-color-warning)',
  runtime: 'var(--acf-color-info-text)',
  policy: 'var(--acf-color-danger)',
  model: 'var(--acf-color-danger-text)',
  general: 'var(--acf-color-neutral-text)',
};

function formatPct(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return '—';
  return `${val.toFixed(1)}%`;
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

/** 轻量双轴 Pareto SVG 图（适配明暗双主题 `--acf-*` 令牌，零外置图表库）。 */
function ParetoSvgChart({
  buckets,
  isEn,
  copy,
}: {
  buckets: EvalFailureTaxonomyBucket[];
  isEn: boolean;
  copy: (typeof COPY)['zh'] | (typeof COPY)['en'];
}) {
  if (buckets.length === 0) return null;

  const width = 680;
  const height = 200;
  const padLeft = 38;
  const padRight = 38;
  const padTop = 20;
  const padBottom = 46;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const step = plotW / buckets.length;
  const barW = Math.max(18, Math.min(52, step * 0.52));

  const yForPct = (pct: number) =>
    padTop + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

  const linePoints = buckets
    .map((b, idx) => {
      const cx = padLeft + step * idx + step / 2;
      const cy = yForPct(b.cumulativePct);
      return `${cx.toFixed(1)},${cy.toFixed(1)}`;
    })
    .join(' ');

  const y80 = yForPct(80);

  return (
    <div
      style={{
        width: '100%',
        overflowX: 'auto',
        padding: '10px 12px',
        borderRadius: 'var(--acf-radius-md)',
        background: 'var(--acf-color-surface-raised)',
        border: '1px solid var(--acf-color-border)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 8,
        }}
      >
        <Text strong style={{ fontSize: 12 }}>
          {copy.paretoChartTitle}
        </Text>
        <Space size={12} wrap style={{ fontSize: 11 }}>
          <Space size={4}>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: 2,
                background: 'var(--acf-color-primary)',
              }}
            />
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.paretoLegendBar}
            </Text>
          </Space>
          <Space size={4}>
            <span
              style={{
                display: 'inline-block',
                width: 14,
                height: 2,
                background: 'var(--acf-color-danger)',
              }}
            />
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.paretoLegendLine}
            </Text>
          </Space>
          <Space size={4}>
            <span
              style={{
                display: 'inline-block',
                width: 14,
                borderTop: '2px dashed var(--acf-color-warning)',
              }}
            />
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.paretoLegend80}
            </Text>
          </Space>
        </Space>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={copy.paretoChartTitle}
        style={{ width: '100%', minWidth: 420, height: 'auto', display: 'block' }}
      >
        {/* 水平网格与刻度（0 / 25 / 50 / 75 / 100%） */}
        {[0, 25, 50, 75, 100].map((tick) => {
          const y = yForPct(tick);
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="var(--acf-color-chart-grid)"
                strokeWidth="1"
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="var(--acf-color-chart-axis)"
              >
                {tick}%
              </text>
            </g>
          );
        })}

        {/* 80% Pareto 阈值参考线 */}
        <line
          x1={padLeft}
          y1={y80}
          x2={width - padRight}
          y2={y80}
          stroke="var(--acf-color-warning)"
          strokeWidth="1.5"
          strokeDasharray="5 4"
        />
        <text
          x={width - padRight + 4}
          y={y80 + 3}
          textAnchor="start"
          fontSize="10"
          fontWeight="600"
          fill="var(--acf-color-warning)"
        >
          80%
        </text>

        {/* 单桶占比柱状图 */}
        {buckets.map((b, idx) => {
          const cx = padLeft + step * idx + step / 2;
          const barY = yForPct(b.percentage);
          const barH = Math.max(2, padTop + plotH - barY);
          const shortLabel = (isEn ? b.labelEn : b.label).slice(0, isEn ? 11 : 6);
          return (
            <g key={b.category}>
              <rect
                x={cx - barW / 2}
                y={barY}
                width={barW}
                height={barH}
                rx="3"
                fill={OWNER_LAYER_BAR_COLOR[b.ownerLayer] ?? 'var(--acf-color-primary)'}
                opacity={0.86}
              >
                <title>
                  {`${isEn ? b.labelEn : b.label}: ${b.count} (${b.percentage.toFixed(1)}%, cum ${b.cumulativePct.toFixed(1)}%)`}
                </title>
              </rect>
              <text
                x={cx}
                y={Math.max(padTop + 10, barY - 4)}
                textAnchor="middle"
                fontSize="10"
                fontWeight="600"
                fill="var(--acf-color-text)"
              >
                {b.percentage.toFixed(0)}%
              </text>
              <text
                x={cx}
                y={padTop + plotH + 15}
                textAnchor="middle"
                fontSize="10"
                fill="var(--acf-color-text-secondary)"
              >
                {shortLabel}
              </text>
              <text
                x={cx}
                y={padTop + plotH + 29}
                textAnchor="middle"
                fontSize="9"
                fill="var(--acf-color-text-tertiary)"
              >
                n={b.count}
              </text>
            </g>
          );
        })}

        {/* 累计占比 Pareto 折线与节点 */}
        <polyline
          fill="none"
          stroke="var(--acf-color-danger)"
          strokeWidth="2"
          points={linePoints}
        />
        {buckets.map((b, idx) => {
          const cx = padLeft + step * idx + step / 2;
          const cy = yForPct(b.cumulativePct);
          return (
            <g key={`${b.category}-pt`}>
              <circle
                cx={cx}
                cy={cy}
                r="3.5"
                fill="var(--acf-color-surface)"
                stroke="var(--acf-color-danger)"
                strokeWidth="2"
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export default function EvalFailureTaxonomyCard({
  runId,
  runLabel,
  compact = false,
}: EvalFailureTaxonomyCardProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || '').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const [report, setReport] = useState<EvalRunFailureTaxonomy | null>(null);
  const [catalog, setCatalog] = useState<EvalFailureCategoryDescriptor[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      if (!runId) {
        setReport(null);
        setLoadError(null);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const [taxonomyReport, taxonomyCatalog] = await Promise.all([
          evalTaxonomyApi.getRunFailureTaxonomy(runId, signal),
          evalTaxonomyApi.getCategories(signal).catch(() => null),
        ]);
        if (signal?.aborted) return;
        setReport(taxonomyReport);
        if (taxonomyCatalog?.categories) {
          setCatalog(taxonomyCatalog.categories);
        }
      } catch (err) {
        if (isCancel(err) || signal?.aborted) return;
        setLoadError(err);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [runId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const pareto80Set = useMemo(
    () => new Set<EvalFailureCategory>(report?.pareto80Categories ?? []),
    [report],
  );

  const categoryLabelMap = useMemo(() => {
    const map = new Map<EvalFailureCategory, string>();
    for (const c of catalog) {
      map.set(c.category, isEn ? c.labelEn : c.label);
    }
    for (const b of report?.buckets ?? []) {
      map.set(b.category, isEn ? b.labelEn : b.label);
    }
    return map;
  }, [catalog, report, isEn]);

  const caseColumns = useMemo<ColumnsType<EvalFailureTaxonomyCaseBreakdown>>(
    () => [
      {
        title: copy.colCaseId,
        dataIndex: 'caseId',
        key: 'caseId',
        width: 130,
        render: (value: string) => (
          <Tooltip title={value}>
            <code
              style={{
                fontFamily: 'var(--acf-font-family-mono)',
                fontSize: 12,
              }}
            >
              {shortId(value)}
            </code>
          </Tooltip>
        ),
      },
      {
        title: copy.colCategory,
        dataIndex: 'category',
        key: 'category',
        width: 170,
        render: (cat: EvalFailureCategory) => (
          <Tag color={pareto80Set.has(cat) ? 'red' : 'blue'}>
            {categoryLabelMap.get(cat) ?? cat}
          </Tag>
        ),
      },
      {
        title: copy.colConfidence,
        dataIndex: 'confidence',
        key: 'confidence',
        width: 90,
        render: (val: number) => `${Math.round(val * 100)}%`,
      },
      {
        title: copy.colSignals,
        dataIndex: 'matchedSignals',
        key: 'matchedSignals',
        width: 240,
        render: (signals: string[]) =>
          signals.length > 0 ? (
            <Space size={[4, 4]} wrap>
              {signals.map((sig) => (
                <Tag
                  key={sig}
                  style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 11 }}
                >
                  {sig}
                </Tag>
              ))}
            </Space>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: copy.colHint,
        dataIndex: 'remediationHint',
        key: 'remediationHint',
        render: (hint: string) => (
          <Text style={{ fontSize: 12 }}>{hint}</Text>
        ),
      },
    ],
    [copy, pareto80Set, categoryLabelMap],
  );

  if (!runId) {
    return (
      <Card
        size="small"
        data-testid="eval-failure-taxonomy-card"
        title={
          <Space size={8}>
            <BarChartOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <span>{copy.cardTitle}</span>
          </Space>
        }
      >
        <Empty description={copy.noRunSelected} />
      </Card>
    );
  }

  return (
    <Card
      size="small"
      data-testid="eval-failure-taxonomy-card"
      style={{
        borderColor: 'var(--acf-color-border)',
        background: 'var(--acf-color-surface)',
      }}
      title={
        <Space size={8} wrap>
          <BarChartOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{copy.cardTitle}</span>
          {runLabel && (
            <Tag style={{ fontFamily: 'var(--acf-font-family-mono)' }}>
              {runLabel}
            </Tag>
          )}
        </Space>
      }
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => void loadData()}
        >
          {copy.refresh}
        </Button>
      }
    >
      {loadError ? (
        <StateError
          error={loadError}
          title={copy.loadFailed}
          onRetry={() => void loadData()}
        />
      ) : loading && !report ? (
        <Skeleton active paragraph={{ rows: 5 }} />
      ) : !report ? (
        <Empty description={copy.noRunSelected} />
      ) : (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {!compact && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.subtitle}
            </Text>
          )}

          {/* 概览 KPI 条 */}
          <Row gutter={[10, 10]}>
            {[
              { label: copy.kpiTotal, value: String(report.totalCases), color: 'var(--acf-color-text)' },
              { label: copy.kpiPassed, value: String(report.passedCases), color: 'var(--acf-color-success)' },
              { label: copy.kpiFailed, value: String(report.failedCases), color: 'var(--acf-color-danger)' },
              { label: copy.kpiPending, value: String(report.undeterminedCases), color: 'var(--acf-color-warning)' },
              {
                label: copy.kpiPassRate,
                value: report.passRate == null ? '—' : formatPct(report.passRate),
                color: 'var(--acf-color-info)',
              },
            ].map((kpi) => (
              <Col key={kpi.label} xs={12} sm={8} md={4}>
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--acf-radius-sm)',
                    background: 'var(--acf-color-surface-raised)',
                    border: '1px solid var(--acf-color-border)',
                  }}
                >
                  <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
                    {kpi.label}
                  </Text>
                  <Text
                    strong
                    style={{
                      fontSize: 16,
                      color: kpi.color,
                      fontFamily: 'var(--acf-font-family-mono)',
                    }}
                  >
                    {kpi.value}
                  </Text>
                </div>
              </Col>
            ))}

            {report.topRootCause && (
              <Col xs={24} md={4}>
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--acf-radius-sm)',
                    background: 'var(--acf-color-danger-bg)',
                    border: '1px solid var(--acf-color-danger-border)',
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      display: 'block',
                      color: 'var(--acf-color-danger-text)',
                    }}
                  >
                    <FireOutlined /> {copy.topRootCauseLabel}
                  </Text>
                  <Text
                    strong
                    style={{
                      fontSize: 13,
                      color: 'var(--acf-color-danger-text)',
                    }}
                  >
                    {isEn ? report.topRootCause.labelEn : report.topRootCause.label} (
                    {report.topRootCause.percentage.toFixed(1)}%)
                  </Text>
                </div>
              </Col>
            )}
          </Row>

          {/* 零失败态 */}
          {report.failedCases === 0 ? (
            <Alert
              type="success"
              showIcon
              icon={<CheckCircleOutlined />}
              title={copy.zeroFailuresTitle}
              description={copy.zeroFailuresDesc}
            />
          ) : (
            <>
              {/* Pareto 80% 关键少数聚焦栏 */}
              {report.pareto80Categories.length > 0 && (
                <Space size={[6, 6]} wrap align="center">
                  <Text strong style={{ fontSize: 12 }}>
                    <WarningOutlined style={{ color: 'var(--acf-color-warning)' }} />{' '}
                    {copy.pareto80Label}:
                  </Text>
                  {report.pareto80Categories.map((cat) => (
                    <Tag key={cat} color="volcano">
                      {categoryLabelMap.get(cat) ?? cat}
                    </Tag>
                  ))}
                </Space>
              )}

              {/* Pareto 双轴 SVG 图 */}
              <ParetoSvgChart buckets={report.buckets} isEn={isEn} copy={copy} />

              {/* 逐桶明细 + 累计进度条 + 修复建议 */}
              <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                {report.buckets.map((bucket) => {
                  const isPareto80 = pareto80Set.has(bucket.category);
                  const barColor =
                    OWNER_LAYER_BAR_COLOR[bucket.ownerLayer] ??
                    'var(--acf-color-primary)';
                  return (
                    <div
                      key={bucket.category}
                      data-testid={`taxonomy-bucket-${bucket.category}`}
                      style={{
                        padding: '12px 14px',
                        borderRadius: 'var(--acf-radius-md)',
                        background: 'var(--acf-color-surface-raised)',
                        border: isPareto80
                          ? '1px solid var(--acf-color-warning-border)'
                          : '1px solid var(--acf-color-border)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 8,
                          marginBottom: 8,
                        }}
                      >
                        <Space size={6} wrap>
                          <Title level={5} style={{ margin: 0, fontSize: 14 }}>
                            {isEn ? bucket.labelEn : bucket.label}
                          </Title>
                          <Tag color={OWNER_LAYER_TAG_COLOR[bucket.ownerLayer]}>
                            {copy.ownerLayers[bucket.ownerLayer] ?? bucket.ownerLayer}
                          </Tag>
                          <code
                            style={{
                              fontFamily: 'var(--acf-font-family-mono)',
                              fontSize: 11,
                              color: 'var(--acf-color-text-secondary)',
                            }}
                          >
                            {bucket.category}
                          </code>
                          {isPareto80 && (
                            <Tag color="volcano" icon={<FireOutlined />}>
                              {copy.pareto80Badge}
                            </Tag>
                          )}
                        </Space>

                        <Space size={10} wrap>
                          <Text
                            strong
                            style={{
                              fontFamily: 'var(--acf-font-family-mono)',
                              fontSize: 13,
                            }}
                          >
                            {bucket.count} {copy.bucketCountUnit} ({bucket.percentage.toFixed(1)}%)
                          </Text>
                          <Tag color="geekblue">
                            {copy.bucketCumulative}: {bucket.cumulativePct.toFixed(1)}%
                          </Tag>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.bucketWeight}: {bucket.weightedCount}
                          </Text>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.bucketConfidence}: {Math.round(bucket.avgConfidence * 100)}%
                          </Text>
                        </Space>
                      </div>

                      {/* 双轨可视化条：占比条 + 80% 标记的累计条 */}
                      <div
                        style={{
                          position: 'relative',
                          height: 10,
                          borderRadius: 999,
                          background: 'var(--acf-color-border)',
                          overflow: 'hidden',
                          marginBottom: 8,
                        }}
                      >
                        <div
                          style={{
                            position: 'absolute',
                            inset: 0,
                            width: `${Math.min(100, bucket.cumulativePct)}%`,
                            background: 'var(--acf-color-warning-bg)',
                            borderRight: '2px solid var(--acf-color-warning)',
                          }}
                        />
                        <div
                          style={{
                            position: 'relative',
                            height: '100%',
                            width: `${Math.min(100, bucket.percentage)}%`,
                            background: barColor,
                            borderRadius: 999,
                          }}
                        />
                      </div>

                      {/* 修复建议 */}
                      <div
                        style={{
                          padding: '8px 10px',
                          borderRadius: 'var(--acf-radius-sm)',
                          background: 'var(--acf-color-info-bg)',
                          border: '1px solid var(--acf-color-info-border)',
                          color: 'var(--acf-color-info-text)',
                          fontSize: 12,
                          lineHeight: 1.5,
                        }}
                      >
                        <Space align="start" size={6}>
                          <BulbOutlined style={{ marginTop: 3 }} />
                          <span>
                            <strong>{copy.remediationTitle}: </strong>
                            {bucket.remediationHint}
                          </span>
                        </Space>
                      </div>

                      {bucket.sampleCaseIds.length > 0 && (
                        <Space
                          size={[6, 4]}
                          wrap
                          style={{ marginTop: 8, fontSize: 12 }}
                        >
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.sampleCasesLabel}:
                          </Text>
                          {bucket.sampleCaseIds.map((cid) => (
                            <Tooltip key={cid} title={cid}>
                              <Tag
                                style={{
                                  fontFamily: 'var(--acf-font-family-mono)',
                                  fontSize: 11,
                                }}
                              >
                                {shortId(cid)}
                              </Tag>
                            </Tooltip>
                          ))}
                        </Space>
                      )}
                    </div>
                  );
                })}
              </Space>

              {/* 逐条失败用例归因明细 & 标准目录 */}
              <Collapse
                size="small"
                items={[
                  {
                    key: 'cases',
                    label: copy.caseBreakdownTitle(report.classifiedFailures.length),
                    children: (
                      <Table<EvalFailureTaxonomyCaseBreakdown>
                        size="small"
                        rowKey={(r) => r.caseResultId ?? r.caseId}
                        columns={caseColumns}
                        dataSource={report.classifiedFailures}
                        pagination={{ pageSize: 8 }}
                        scroll={{ x: 760 }}
                      />
                    ),
                  },
                  ...(catalog.length > 0
                    ? [
                        {
                          key: 'catalog',
                          label: (
                            <Space size={6}>
                              <BookOutlined />
                              <span>{copy.catalogTitle(catalog.length)}</span>
                            </Space>
                          ),
                          children: (
                            <Row gutter={[10, 10]}>
                              {catalog.map((cat) => (
                                <Col key={cat.category} xs={24} md={12}>
                                  <div
                                    style={{
                                      padding: '8px 10px',
                                      borderRadius: 'var(--acf-radius-sm)',
                                      border: '1px solid var(--acf-color-border)',
                                      background: 'var(--acf-color-surface)',
                                      height: '100%',
                                    }}
                                  >
                                    <Space size={6} wrap style={{ marginBottom: 4 }}>
                                      <Text strong style={{ fontSize: 12 }}>
                                        {isEn ? cat.labelEn : cat.label}
                                      </Text>
                                      <Tag color={OWNER_LAYER_TAG_COLOR[cat.ownerLayer]}>
                                        {copy.ownerLayers[cat.ownerLayer]}
                                      </Tag>
                                    </Space>
                                    <Text
                                      type="secondary"
                                      style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                                    >
                                      {cat.description}
                                    </Text>
                                    <Text style={{ fontSize: 11, color: 'var(--acf-color-info-text)' }}>
                                      <BulbOutlined /> {cat.remediationHint}
                                    </Text>
                                  </div>
                                </Col>
                              ))}
                            </Row>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            </>
          )}
        </Space>
      )}
    </Card>
  );
}
