// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1594 > 900、CompliancePostureCardInner@L896 函数体 800 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 企业治理合规态势卡片（INNOV-22，对接并发 `INNOV-18` 的 `GET /api/evidence-packs/compliance-posture`）。
 *
 * 核心能力：
 * 1. 合规总分环形仪表（0–100）+ A/B/C/D 合规等级徽章 + 审计就绪态与 SHA-256 报告指纹；
 * 2. 8–10 项企业治理控制点矩阵表（支持 pass / warn / fail / degraded，优先暴露未达标与降级项，支持状态筛选）；
 * 3. 单项控制点「一键跳转修复」直达对应治理配置页（覆盖全部 10 项内置治理控制域并校验站内安全路由）；
 * 4. 「一键复制合规就绪 Markdown 报告」与在线预览弹窗（优先采用服务端 `markdownReport`，缺失时本地兜底生成）；
 * 5. 内置中英双语（零未注册全局 i18n key）、完整亮 / 暗双主题适配、仅使用非布局精准过渡属性。
 *
 * 契约类型声明位于本文件并由 `src/api/compliancePosture.ts` 经 `export type` 重导出，
 * 严格满足 `scripts/check-web-type-drift.mjs` 守卫约束。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Modal,
  Progress,
  Segmented,
  Skeleton,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ArrowRightOutlined,
  CheckCircleFilled,
  CheckOutlined,
  CloseCircleFilled,
  CopyOutlined,
  ExclamationCircleFilled,
  EyeOutlined,
  FileMarkdownOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';

import { getCompliancePosture } from '../../api/compliancePosture';
import StateError from '../../components/StateError';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import {
  DARK_TOKENS,
  FONT_STACKS,
  LIGHT_TOKENS,
  SEMANTIC_COLORS,
  SEMANTIC_TEXT,
} from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text, Title, Paragraph } = Typography;

/* ── 后端契约类型（对齐 INNOV-18 DTO，由 `src/api/compliancePosture.ts` 重导出） ── */

export type CompliancePostureGrade = 'A' | 'B' | 'C' | 'D';

export type ComplianceControlStatus = 'pass' | 'warn' | 'fail' | 'degraded';

export type ComplianceControlCategory =
  | 'execution_isolation'
  | 'content_security'
  | 'identity_credentials'
  | 'integration_security'
  | 'cost_governance'
  | 'human_in_the_loop'
  | 'emergency_control'
  | 'audit_compliance';

export type ComplianceControlId =
  | 'sandbox_isolation_coverage'
  | 'outbound_guardrail_enabled'
  | 'credential_hygiene'
  | 'mcp_probe_health'
  | 'budget_cap_and_alerts'
  | 'approval_policy_coverage'
  | 'kill_switch_readiness'
  | 'high_risk_tool_boundary_guard'
  | 'data_retention_governance'
  | 'audit_chain_and_evidence_readiness';

export type ComplianceMetricValue = number | string | boolean | null;

export type CompliancePostureFilter = 'all' | 'fail' | 'warn' | 'pass';

export interface CompliancePostureQuery {
  expiringWithinDays?: number;
  staleApprovalHours?: number;
  mcpStaleProbeHours?: number;
  includeMarkdown?: boolean;
}

export interface CompliancePostureParameters {
  expiringWithinDays: number;
  staleApprovalHours: number;
  mcpStaleProbeHours: number;
}

export interface CompliancePostureSummary {
  totalControls?: number;
  passCount?: number;
  warnCount?: number;
  failCount?: number;
  degradedCount?: number;
  maxPossibleScore?: number;
  earnedScore?: number;
  topRisks?: string[];
  /** 兼容精简计数字段别名。 */
  total?: number;
  pass?: number;
  warn?: number;
  fail?: number;
  degraded?: number;
}

export interface CompliancePostureControl {
  id: ComplianceControlId | string;
  category?: ComplianceControlCategory | string;
  title?: string | null;
  titleZh?: string | null;
  titleEn?: string | null;
  code?: string | null;
  status: ComplianceControlStatus | string;
  weight?: number | null;
  maxScore?: number | null;
  score?: number | null;
  scoreRatio?: number | null;
  summary?: string | null;
  summaryZh?: string | null;
  summaryEn?: string | null;
  metrics?: Record<string, ComplianceMetricValue> | null;
  recommendations?: string[] | null;
  remediation?: string | null;
  remediationZh?: string | null;
  remediationEn?: string | null;
  remediationRoute?: string | null;
  actionRoute?: string | null;
  route?: string | null;
  dataSources?: string[] | null;
  frameworks?: string[] | null;
  degradedReason?: string | null;
  degraded?: boolean;
}

export interface CompliancePostureReport {
  generatedAt: string;
  overallScore: number;
  grade: CompliancePostureGrade | string;
  auditReady?: boolean;
  summary?: CompliancePostureSummary | null;
  parameters?: CompliancePostureParameters | null;
  controls: CompliancePostureControl[];
  markdownReport?: string | null;
  summaryMarkdown?: string | null;
  reportSha256?: string | null;
  degradedSections?: string[] | null;
}

export interface CompliancePostureCardProps {
  /** 挂载后是否自动拉取合规态势评估（默认 true）。 */
  autoLoad?: boolean;
  /** 可选后端评估阈值参数。 */
  query?: CompliancePostureQuery;
  /** 外部刷新触发信号（值递增时自动重新评估，便于与父页刷新按钮联动）。 */
  refreshSignal?: number;
  /** 评估数据加载完成时的可选回调。 */
  onPostureLoaded?: (report: CompliancePostureReport) => void;
}

/* ── 内部归一化视图模型（不导出，保持 react-refresh 边界洁净） ───────────── */

interface NormalizedControl {
  id: string;
  code: string | null;
  categoryKey: string | null;
  status: ComplianceControlStatus;
  score: number | null;
  weight: number | null;
  scoreRatio: number | null;
  title: string;
  summary: string;
  recommendations: string[];
  remediationRoute: string | null;
  frameworks: string[];
  degradedReason: string | null;
  originalIndex: number;
}

interface NormalizedPosture {
  generatedAt: string | null;
  score: number;
  grade: CompliancePostureGrade;
  auditReady: boolean;
  controls: NormalizedControl[];
  counts: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
    degraded: number;
  };
  topRisks: string[];
  degradedItems: Array<{ id: string; title: string; reason: string | null }>;
  serverMarkdown: string | null;
  reportSha256: string | null;
}

/* ── 内置中英双语词典与 10 项治理控制域元数据（零全局 locale 改动） ───────── */

const CONTROL_META: Record<
  ComplianceControlId,
  { route: string; titleZh: string; titleEn: string }
> = {
  sandbox_isolation_coverage: {
    route: '/sandbox-policies',
    titleZh: '沙箱隔离策略覆盖',
    titleEn: 'Sandbox Isolation Coverage',
  },
  outbound_guardrail_enabled: {
    route: '/guardrails',
    titleZh: '出站内容安全护栏',
    titleEn: 'Outbound Security Guardrails',
  },
  credential_hygiene: {
    route: '/me/credentials',
    titleZh: '凭据与密钥健康度',
    titleEn: 'Credential & Key Hygiene',
  },
  mcp_probe_health: {
    route: '/mcp-servers',
    titleZh: 'MCP 外部服务探活健康',
    titleEn: 'MCP Server Probe Health',
  },
  budget_cap_and_alerts: {
    route: '/llm-gateway/spend',
    titleZh: 'AI 预算上限与告警',
    titleEn: 'AI Spend Caps & Alerts',
  },
  approval_policy_coverage: {
    route: '/approval-center',
    titleZh: '人工审批策略与时效',
    titleEn: 'Approval Policy & SLA Coverage',
  },
  kill_switch_readiness: {
    route: '/agent-sessions',
    titleZh: '应急停机熔断就绪度',
    titleEn: 'Kill-Switch Readiness',
  },
  high_risk_tool_boundary_guard: {
    route: '/settings?tab=tool-permissions',
    titleZh: '高危工具权限边界防护',
    titleEn: 'High-Risk Tool Boundary Guard',
  },
  data_retention_governance: {
    route: '/data-retention',
    titleZh: '数据保留与清理治理',
    titleEn: 'Data Retention Governance',
  },
  audit_chain_and_evidence_readiness: {
    route: '/audit',
    titleZh: '审计哈希链与证据就绪',
    titleEn: 'Audit Hash Chain & Evidence Readiness',
  },
};

const FALLBACK_CONTROL_ROUTES: ReadonlyArray<{ pattern: RegExp; route: string }> = [
  { pattern: /sandbox|isolation/i, route: '/sandbox-policies' },
  { pattern: /guardrail|dlp|outbound/i, route: '/guardrails' },
  { pattern: /credential|secret|encrypt/i, route: '/me/credentials' },
  { pattern: /mcp/i, route: '/mcp-servers' },
  { pattern: /budget|spend|cost|quota/i, route: '/llm-gateway/spend' },
  { pattern: /approval|hitl/i, route: '/approval-center' },
  { pattern: /kill[_-]?switch|emergency/i, route: '/agent-sessions' },
  { pattern: /tool[_-]?permission|tool[_-]?boundary|high[_-]?risk/i, route: '/settings?tab=tool-permissions' },
  { pattern: /retention|legal[_-]?hold/i, route: '/data-retention' },
  { pattern: /audit|hash[_-]?chain|evidence/i, route: '/audit' },
  { pattern: /access[_-]?review/i, route: '/access-reviews' },
  { pattern: /compliance[_-]?check|waiver/i, route: '/compliance-checks' },
  { pattern: /network|egress/i, route: '/executor-network-policies' },
  { pattern: /scim|sso/i, route: '/scim' },
];

const CATEGORY_LABELS: Record<
  ComplianceControlCategory,
  { zh: string; en: string }
> = {
  execution_isolation: { zh: '执行隔离', en: 'Execution Isolation' },
  content_security: { zh: '内容安全', en: 'Content Security' },
  identity_credentials: { zh: '身份与凭据', en: 'Identity & Credentials' },
  integration_security: { zh: '集成安全', en: 'Integration Security' },
  cost_governance: { zh: '成本治理', en: 'Cost Governance' },
  human_in_the_loop: { zh: '人工审批', en: 'Human-in-the-Loop' },
  emergency_control: { zh: '应急熔断', en: 'Emergency Control' },
  audit_compliance: { zh: '审计合规', en: 'Audit & Compliance' },
};

const COPY = {
  zh: {
    title: '企业治理合规态势',
    subtitle: '只读评估沙箱隔离、护栏策略、凭据健康、MCP 探活、预算治理、审批边界、数据保留与审计链就绪度。',
    readOnlyTag: '只读评估',
    readOnlyTip: '纯只读态势聚合，零写库、零策略变更，可随时刷新复评。',
    auditReadyTag: '审计就绪',
    auditNotReadyTag: '待整改送审',
    evaluatedAt: '评估时间',
    shaLabel: 'SHA-256',
    shaCopyTip: '点击复制报告完整性 SHA-256 指纹',
    toastShaOk: '报告 SHA-256 指纹已复制',
    copyMarkdown: '复制合规报告 (MD)',
    copiedMarkdown: '已复制报告',
    previewMarkdown: '预览报告',
    refresh: '刷新评估',
    scoreUnit: '/ 100',
    scoreAria: (score: number, grade: CompliancePostureGrade) =>
      `合规总分 ${score} 分，等级 ${grade}`,
    gradeLabel: (grade: CompliancePostureGrade) => `${grade} 级`,
    gradeVerdict: {
      A: '审计就绪',
      B: '良好可控',
      C: '需优先整改',
      D: '高风险缺口',
    } as Record<CompliancePostureGrade, string>,
    gradeDesc: {
      A: '全部核心治理控制点达标，可直接复制审计就绪报告并归档留证。',
      B: '主体治理基线稳健，建议优先消除剩余告警项以达到 A 级标准。',
      C: '存在未达标或薄弱控制点，请通过下方修复入口直达对应治理页整改。',
      D: '多项关键治理控制点缺失或未达标，建议立即整改后再进入审计流程。',
    } as Record<CompliancePostureGrade, string>,
    counts: {
      total: (n: number) => `控制点 ${n}`,
      pass: (n: number) => `通过 ${n}`,
      warn: (n: number) => `告警 ${n}`,
      fail: (n: number) => `未达标 ${n}`,
      degraded: (n: number) => `降级 ${n}`,
    },
    filterLabels: {
      all: (n: number) => `全部 (${n})`,
      fail: (n: number) => `未达标 (${n})`,
      warn: (n: number) => `告警 (${n})`,
      pass: (n: number) => `通过 (${n})`,
    },
    statusLabel: {
      pass: '通过',
      warn: '告警',
      fail: '未达标',
      degraded: '降级',
    } as Record<ComplianceControlStatus, string>,
    columns: {
      control: '治理控制点',
      status: '状态',
      score: '得分',
      evidence: '核查结论与整改建议',
      action: '修复入口',
    },
    remediationPrefix: '整改建议',
    degradedReasonPrefix: '降级原因',
    topRisksTitle: '优先整改风险摘要',
    degradedAlertTitle: '部分治理控制点查询降级',
    degradedAlertDesc: (sections: string) =>
      `以下控制点本次只读采集触发容错降级，不影响其余维度展示: ${sections}`,
    actionFix: '去修复',
    actionInspect: '查看配置',
    actionUnavailableTip: '当前控制点暂无可用的站内跳转路径',
    emptyTitle: '暂无可展示的治理控制点',
    emptyFilterTitle: '当前筛选状态下无匹配控制点',
    resetFilter: '查看全部控制点',
    errorTitle: '合规态势评估加载失败',
    toastCopyOk: '合规就绪 Markdown 报告已复制到剪贴板',
    toastCopyFail: '复制失败，请通过「预览报告」手动复制',
    modalTitle: '企业治理合规就绪报告（Markdown）',
    modalHint: '已按脱敏治理口径整理，可直接粘贴至审计工单、合规评审单或管理层周报。',
    modalClose: '关闭',
    listSep: '、',
    md: {
      heading: '# 企业治理合规就绪报告',
      generatedAt: '评估时间',
      overallScore: '合规总分',
      grade: '合规等级',
      auditReady: '审计就绪',
      yes: '是',
      no: '否',
      summary: '控制点概览',
      summaryLine: (pass: number, warn: number, fail: number, degraded: number, total: number) =>
        degraded > 0
          ? `通过 ${pass} 项 / 告警 ${warn} 项 / 未达标 ${fail} 项 / 降级 ${degraded} 项（共 ${total} 项）`
          : `通过 ${pass} 项 / 告警 ${warn} 项 / 未达标 ${fail} 项（共 ${total} 项）`,
      matrixHeading: '## 治理控制点矩阵',
      tableHeader: '| # | 控制点 | 状态 | 得分 | 核查结论 | 整改建议 | 治理页路径 |',
      degradedHeading: '## 降级控制点',
      actionHeading: '## 优先整改清单',
      allPassedNote: '所有治理控制点均已通过核查，暂无待整改项。',
    },
  },
  en: {
    title: 'Enterprise Compliance Posture',
    subtitle:
      'Read-only assessment across sandbox isolation, guardrails, credentials, MCP health, spend caps, approvals, retention, and audit chain readiness.',
    readOnlyTag: 'Read-Only',
    readOnlyTip: 'Strictly read-only aggregation with zero database writes or policy mutations.',
    auditReadyTag: 'Audit Ready',
    auditNotReadyTag: 'Action Needed',
    evaluatedAt: 'Evaluated',
    shaLabel: 'SHA-256',
    shaCopyTip: 'Copy full report integrity SHA-256 fingerprint',
    toastShaOk: 'Report SHA-256 fingerprint copied',
    copyMarkdown: 'Copy Report (MD)',
    copiedMarkdown: 'Report Copied',
    previewMarkdown: 'Preview',
    refresh: 'Refresh',
    scoreUnit: '/ 100',
    scoreAria: (score: number, grade: CompliancePostureGrade) =>
      `Compliance posture score ${score} out of 100, Grade ${grade}`,
    gradeLabel: (grade: CompliancePostureGrade) => `Grade ${grade}`,
    gradeVerdict: {
      A: 'Audit Ready',
      B: 'Strong Posture',
      C: 'Needs Attention',
      D: 'Critical Gaps',
    } as Record<CompliancePostureGrade, string>,
    gradeDesc: {
      A: 'Core governance controls are in place and ready for external audit export.',
      B: 'Baseline governance is solid; resolve remaining warnings to reach Grade A.',
      C: 'Several controls need remediation. Use the action links below to jump directly to each governance page.',
      D: 'Critical governance gaps detected. Remediate non-compliant controls before audit sign-off.',
    } as Record<CompliancePostureGrade, string>,
    counts: {
      total: (n: number) => `${n} Controls`,
      pass: (n: number) => `${n} Pass`,
      warn: (n: number) => `${n} Warn`,
      fail: (n: number) => `${n} Fail`,
      degraded: (n: number) => `${n} Degraded`,
    },
    filterLabels: {
      all: (n: number) => `All (${n})`,
      fail: (n: number) => `Fail (${n})`,
      warn: (n: number) => `Warn (${n})`,
      pass: (n: number) => `Pass (${n})`,
    },
    statusLabel: {
      pass: 'Pass',
      warn: 'Warning',
      fail: 'Non-Compliant',
      degraded: 'Degraded',
    } as Record<ComplianceControlStatus, string>,
    columns: {
      control: 'Governance Control',
      status: 'Status',
      score: 'Score',
      evidence: 'Finding & Remediation',
      action: 'Action',
    },
    remediationPrefix: 'Remediation',
    degradedReasonPrefix: 'Degraded',
    topRisksTitle: 'Priority Risks',
    degradedAlertTitle: 'Partial Control Checks Degraded',
    degradedAlertDesc: (sections: string) =>
      `The following controls degraded fail-open during read-only collection without blocking other checks: ${sections}`,
    actionFix: 'Remediate',
    actionInspect: 'Inspect',
    actionUnavailableTip: 'No internal remediation route available for this control',
    emptyTitle: 'No governance controls reported',
    emptyFilterTitle: 'No controls match the selected status filter',
    resetFilter: 'Show All Controls',
    errorTitle: 'Failed to Load Compliance Posture',
    toastCopyOk: 'Compliance readiness Markdown report copied to clipboard',
    toastCopyFail: 'Copy failed — open Preview to copy manually',
    modalTitle: 'Enterprise Compliance Readiness Report (Markdown)',
    modalHint:
      'Sanitized posture snapshot ready to paste into audit packets, review tickets, or executive briefs.',
    modalClose: 'Close',
    listSep: ', ',
    md: {
      heading: '# Enterprise Compliance Readiness Report',
      generatedAt: 'Evaluated At',
      overallScore: 'Overall Score',
      grade: 'Posture Grade',
      auditReady: 'Audit Ready',
      yes: 'Yes',
      no: 'No',
      summary: 'Control Summary',
      summaryLine: (pass: number, warn: number, fail: number, degraded: number, total: number) =>
        degraded > 0
          ? `${pass} Pass / ${warn} Warn / ${fail} Fail / ${degraded} Degraded (${total} total)`
          : `${pass} Pass / ${warn} Warn / ${fail} Fail (${total} total)`,
      matrixHeading: '## Governance Controls Matrix',
      tableHeader: '| # | Control | Status | Score | Finding | Remediation | Route |',
      degradedHeading: '## Degraded Controls',
      actionHeading: '## Priority Remediation Checklist',
      allPassedNote: 'All evaluated governance controls passed. No open remediation items.',
    },
  },
} as const;

const STATUS_SORT_ORDER: Record<ComplianceControlStatus, number> = {
  fail: 0,
  degraded: 1,
  warn: 2,
  pass: 3,
};

function nonEmpty(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isSafeInternalRoute(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//') && value.length > 1;
}

function normalizeStatus(
  raw: string | null | undefined,
  degradedFlag?: boolean,
): ComplianceControlStatus {
  const key = (raw ?? '').trim().toLowerCase();
  if (key === 'degraded' || degradedFlag === true) return 'degraded';
  if (
    key === 'pass' ||
    key === 'passed' ||
    key === 'ok' ||
    key === 'healthy' ||
    key === 'compliant'
  ) {
    return 'pass';
  }
  if (
    key === 'fail' ||
    key === 'failed' ||
    key === 'non_compliant' ||
    key === 'non-compliant' ||
    key === 'critical' ||
    key === 'problem' ||
    key === 'error' ||
    key === 'missing'
  ) {
    return 'fail';
  }
  return 'warn';
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function computeGrade(
  score: number,
  rawGrade: string | null | undefined,
): CompliancePostureGrade {
  const candidate = (rawGrade ?? '').trim().toUpperCase();
  if (candidate === 'A' || candidate === 'B' || candidate === 'C' || candidate === 'D') {
    return candidate;
  }
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  return 'D';
}

function resolveControlRoute(control: CompliancePostureControl, id: string): string | null {
  const explicitRaw =
    control.remediationRoute ?? control.actionRoute ?? control.route;

  if (typeof explicitRaw === 'string' && explicitRaw.trim().length > 0) {
    const trimmed = explicitRaw.trim();
    // 显式给出但非站内安全路径时直接拒绝（防开放重定向 / javascript: 注入）
    return isSafeInternalRoute(trimmed) ? trimmed : null;
  }

  if (id in CONTROL_META) {
    return CONTROL_META[id as ComplianceControlId].route;
  }

  for (const entry of FALLBACK_CONTROL_ROUTES) {
    if (entry.pattern.test(id)) return entry.route;
  }
  return null;
}

function resolveCategoryLabel(categoryKey: string | null, isEn: boolean): string | null {
  if (!categoryKey) return null;
  if (categoryKey in CATEGORY_LABELS) {
    const entry = CATEGORY_LABELS[categoryKey as ComplianceControlCategory];
    return isEn ? entry.en : entry.zh;
  }
  return categoryKey;
}

function resolveControlTitle(
  raw: CompliancePostureControl,
  id: string,
  isEn: boolean,
): string {
  const known = id in CONTROL_META ? CONTROL_META[id as ComplianceControlId] : null;
  if (isEn) {
    return (
      nonEmpty(raw.titleEn) ??
      known?.titleEn ??
      nonEmpty(raw.title) ??
      nonEmpty(raw.titleZh) ??
      id
    );
  }
  return (
    nonEmpty(raw.titleZh) ??
    nonEmpty(raw.title) ??
    known?.titleZh ??
    nonEmpty(raw.titleEn) ??
    id
  );
}

function normalizeControl(
  raw: CompliancePostureControl,
  index: number,
  isEn: boolean,
): NormalizedControl {
  const id = nonEmpty(raw.id) ?? `control-${index + 1}`;
  const status = normalizeStatus(raw.status, raw.degraded);
  const title = resolveControlTitle(raw, id, isEn);

  const summary =
    (isEn
      ? nonEmpty(raw.summaryEn) ?? nonEmpty(raw.summary) ?? nonEmpty(raw.summaryZh)
      : nonEmpty(raw.summaryZh) ?? nonEmpty(raw.summary) ?? nonEmpty(raw.summaryEn)) ??
    '';

  const recs: string[] = [];
  if (Array.isArray(raw.recommendations)) {
    for (const item of raw.recommendations) {
      const cleaned = nonEmpty(item);
      if (cleaned) recs.push(cleaned);
    }
  }
  const singleRec = isEn
    ? nonEmpty(raw.remediationEn) ?? nonEmpty(raw.remediation) ?? nonEmpty(raw.remediationZh)
    : nonEmpty(raw.remediationZh) ?? nonEmpty(raw.remediation) ?? nonEmpty(raw.remediationEn);
  if (singleRec && !recs.includes(singleRec)) {
    recs.push(singleRec);
  }

  const score =
    typeof raw.score === 'number' && Number.isFinite(raw.score) ? raw.score : null;
  const weightRaw = raw.weight ?? raw.maxScore;
  const weight =
    typeof weightRaw === 'number' && Number.isFinite(weightRaw) && weightRaw > 0
      ? weightRaw
      : null;
  const scoreRatio =
    typeof raw.scoreRatio === 'number' && Number.isFinite(raw.scoreRatio)
      ? Math.max(0, Math.min(100, Math.round(raw.scoreRatio)))
      : null;

  const frameworks = Array.isArray(raw.frameworks)
    ? raw.frameworks
        .map((item) => nonEmpty(item))
        .filter((item): item is string => item !== null)
    : [];

  return {
    id,
    code: nonEmpty(raw.code),
    categoryKey: nonEmpty(raw.category),
    status,
    score,
    weight,
    scoreRatio,
    title,
    summary,
    recommendations: recs,
    remediationRoute: resolveControlRoute(raw, id),
    frameworks,
    degradedReason: nonEmpty(raw.degradedReason),
    originalIndex: index,
  };
}

function normalizePostureReport(
  report: CompliancePostureReport,
  isEn: boolean,
): NormalizedPosture {
  const rawList = Array.isArray(report.controls) ? report.controls : [];

  const controls = rawList
    .map((item, idx) => normalizeControl(item, idx, isEn))
    .sort((a, b) => {
      const diff = STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status];
      return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
    });

  let pass = 0;
  let warn = 0;
  let fail = 0;
  let degraded = 0;
  for (const ctrl of controls) {
    if (ctrl.status === 'pass') pass += 1;
    else if (ctrl.status === 'warn') warn += 1;
    else if (ctrl.status === 'fail') fail += 1;
    else degraded += 1;
  }

  const rawSummary = report.summary;
  const counts =
    controls.length > 0
      ? { total: controls.length, pass, warn, fail, degraded }
      : {
          total: rawSummary?.totalControls ?? rawSummary?.total ?? 0,
          pass: rawSummary?.passCount ?? rawSummary?.pass ?? 0,
          warn: rawSummary?.warnCount ?? rawSummary?.warn ?? 0,
          fail: rawSummary?.failCount ?? rawSummary?.fail ?? 0,
          degraded: rawSummary?.degradedCount ?? rawSummary?.degraded ?? 0,
        };

  let score: number;
  if (typeof report.overallScore === 'number' && Number.isFinite(report.overallScore)) {
    score = clampScore(report.overallScore);
  } else if (controls.length > 0) {
    const weighted = controls.every((c) => c.score !== null && c.weight !== null);
    if (weighted) {
      const earnedSum = controls.reduce((acc, c) => acc + (c.score ?? 0), 0);
      const maxSum = controls.reduce((acc, c) => acc + (c.weight ?? 0), 0);
      score = maxSum > 0 ? clampScore((earnedSum / maxSum) * 100) : 0;
    } else {
      score = clampScore(((pass + warn * 0.5) / controls.length) * 100);
    }
  } else {
    score = 0;
  }

  const grade = computeGrade(score, report.grade);
  const auditReady =
    typeof report.auditReady === 'boolean'
      ? report.auditReady
      : score >= 80 && counts.fail === 0 && counts.degraded === 0;

  const degradedMap = new Map<string, { id: string; title: string; reason: string | null }>();
  for (const ctrl of controls) {
    if (ctrl.status === 'degraded') {
      degradedMap.set(ctrl.id, {
        id: ctrl.id,
        title: ctrl.title,
        reason: ctrl.degradedReason,
      });
    }
  }
  if (Array.isArray(report.degradedSections)) {
    for (const sec of report.degradedSections) {
      const cleaned = nonEmpty(sec);
      if (cleaned && !degradedMap.has(cleaned)) {
        degradedMap.set(cleaned, { id: cleaned, title: cleaned, reason: null });
      }
    }
  }

  const topRisks = Array.isArray(rawSummary?.topRisks)
    ? rawSummary.topRisks
        .map((r) => nonEmpty(r))
        .filter((r): r is string => r !== null)
    : [];

  return {
    generatedAt: nonEmpty(report.generatedAt),
    score,
    grade,
    auditReady,
    controls,
    counts,
    topRisks,
    degradedItems: Array.from(degradedMap.values()),
    serverMarkdown:
      nonEmpty(report.markdownReport) ?? nonEmpty(report.summaryMarkdown),
    reportSha256: nonEmpty(report.reportSha256),
  };
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—';
}

function buildFallbackMarkdown(
  posture: NormalizedPosture,
  isEn: boolean,
): string {
  const copy = isEn ? COPY.en : COPY.zh;
  const lines: string[] = [
    copy.md.heading,
    '',
    `- **${copy.md.generatedAt}**: ${posture.generatedAt ?? new Date().toISOString()}`,
    `- **${copy.md.overallScore}**: ${posture.score} / 100`,
    `- **${copy.md.grade}**: ${copy.gradeLabel(posture.grade)} (${copy.gradeVerdict[posture.grade]})`,
    `- **${copy.md.auditReady}**: ${posture.auditReady ? copy.md.yes : copy.md.no}`,
    `- **${copy.md.summary}**: ${copy.md.summaryLine(
      posture.counts.pass,
      posture.counts.warn,
      posture.counts.fail,
      posture.counts.degraded,
      posture.counts.total,
    )}`,
    '',
    copy.md.matrixHeading,
    '',
    copy.md.tableHeader,
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  posture.controls.forEach((ctrl, idx) => {
    const scoreStr =
      ctrl.score !== null && ctrl.weight !== null
        ? `${ctrl.score}/${ctrl.weight}`
        : ctrl.score !== null
          ? String(ctrl.score)
          : '—';
    const labelWithCode = ctrl.code ? `${ctrl.code} ${ctrl.title}` : ctrl.title;
    const recText = ctrl.recommendations.join(copy.listSep);
    lines.push(
      `| ${idx + 1} | ${escapeMdCell(labelWithCode)} | ${copy.statusLabel[ctrl.status]} | ${scoreStr} | ${escapeMdCell(ctrl.summary)} | ${escapeMdCell(recText)} | ${ctrl.remediationRoute ? `\`${ctrl.remediationRoute}\`` : '—'} |`,
    );
  });

  if (posture.degradedItems.length > 0) {
    lines.push('', copy.md.degradedHeading, '');
    for (const item of posture.degradedItems) {
      const reason = item.reason ? ` (${item.reason})` : '';
      lines.push(`- \`${item.id}\` ${item.title}${reason}`);
    }
  }

  const actionable = posture.controls.filter((c) => c.status !== 'pass');
  lines.push('', copy.md.actionHeading, '');
  if (actionable.length === 0) {
    lines.push(`- ${copy.md.allPassedNote}`);
  } else {
    for (const item of actionable) {
      const statusTag = copy.statusLabel[item.status];
      const routeSuffix = item.remediationRoute ? ` -> \`${item.remediationRoute}\`` : '';
      const guidance =
        item.recommendations[0] || item.degradedReason || item.summary || item.title;
      lines.push(`- [ ] **[${statusTag}] ${item.title}**: ${guidance}${routeSuffix}`);
    }
  }

  return lines.join('\n');
}

function gradePalette(grade: CompliancePostureGrade, isDark: boolean) {
  switch (grade) {
    case 'A':
      return {
        ring: SEMANTIC_COLORS.success,
        text: isDark ? SEMANTIC_TEXT.success.dark : SEMANTIC_TEXT.success.light,
        bg: isDark ? 'rgba(34, 197, 94, 0.14)' : 'rgba(21, 128, 61, 0.08)',
        border: isDark ? 'rgba(74, 222, 128, 0.35)' : 'rgba(21, 128, 61, 0.28)',
      };
    case 'B':
      return {
        ring: SEMANTIC_COLORS.info,
        text: isDark ? SEMANTIC_TEXT.info.dark : SEMANTIC_TEXT.info.light,
        bg: isDark ? 'rgba(59, 130, 246, 0.16)' : 'rgba(37, 99, 235, 0.08)',
        border: isDark ? 'rgba(96, 165, 250, 0.38)' : 'rgba(37, 99, 235, 0.28)',
      };
    case 'C':
      return {
        ring: SEMANTIC_COLORS.warning,
        text: isDark ? SEMANTIC_TEXT.warning.dark : SEMANTIC_TEXT.warning.light,
        bg: isDark ? 'rgba(245, 158, 11, 0.15)' : 'rgba(180, 83, 9, 0.09)',
        border: isDark ? 'rgba(251, 191, 36, 0.38)' : 'rgba(180, 83, 9, 0.3)',
      };
    case 'D':
      return {
        ring: SEMANTIC_COLORS.error,
        text: isDark ? SEMANTIC_TEXT.danger.dark : SEMANTIC_TEXT.danger.light,
        bg: isDark ? 'rgba(239, 68, 68, 0.16)' : 'rgba(180, 35, 24, 0.08)',
        border: isDark ? 'rgba(252, 165, 165, 0.38)' : 'rgba(180, 35, 24, 0.3)',
      };
  }
}

function CompliancePostureCardInner({
  autoLoad = true,
  query,
  refreshSignal,
  onPostureLoaded,
  navigate,
}: CompliancePostureCardProps & { navigate: (route: string) => void }) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const isDark = resolvedTheme === 'dark';

  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const [report, setReport] = useState<CompliancePostureReport | null>(null);
  const [loading, setLoading] = useState<boolean>(autoLoad);
  const [error, setError] = useState<unknown>(null);
  const [statusFilter, setStatusFilter] = useState<CompliancePostureFilter>('all');
  const [copied, setCopied] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const onLoadedRef = useRef(onPostureLoaded);
  onLoadedRef.current = onPostureLoaded;

  const expiringWithinDays = query?.expiringWithinDays;
  const staleApprovalHours = query?.staleApprovalHours;
  const mcpStaleProbeHours = query?.mcpStaleProbeHours;
  const includeMarkdown = query?.includeMarkdown;

  const fetchPosture = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    const effectiveQuery: CompliancePostureQuery | undefined =
      expiringWithinDays !== undefined ||
      staleApprovalHours !== undefined ||
      mcpStaleProbeHours !== undefined ||
      includeMarkdown !== undefined
        ? {
            ...(expiringWithinDays !== undefined ? { expiringWithinDays } : {}),
            ...(staleApprovalHours !== undefined ? { staleApprovalHours } : {}),
            ...(mcpStaleProbeHours !== undefined ? { mcpStaleProbeHours } : {}),
            ...(includeMarkdown !== undefined ? { includeMarkdown } : {}),
          }
        : undefined;

    setLoading(true);
    setError(null);
    try {
      const data = await getCompliancePosture(effectiveQuery, controller.signal);
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;
      setReport(data);
      onLoadedRef.current?.(data);
    } catch (err: unknown) {
      if (controller.signal.aborted || isCancel(err) || seq !== reqSeqRef.current) {
        return;
      }
      setError(err);
    } finally {
      if (!controller.signal.aborted && seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [expiringWithinDays, staleApprovalHours, mcpStaleProbeHours, includeMarkdown]);

  useEffect(() => {
    if (!autoLoad) return () => abortRef.current?.abort();
    void fetchPosture();
    return () => {
      abortRef.current?.abort();
    };
  }, [autoLoad, fetchPosture]);

  const prevRefreshSignalRef = useRef<number | undefined>(refreshSignal);
  useEffect(() => {
    if (
      typeof refreshSignal === 'number' &&
      prevRefreshSignalRef.current !== undefined &&
      refreshSignal !== prevRefreshSignalRef.current
    ) {
      void fetchPosture();
    }
    prevRefreshSignalRef.current = refreshSignal;
  }, [refreshSignal, fetchPosture]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const posture = useMemo(
    () => (report ? normalizePostureReport(report, isEn) : null),
    [report, isEn],
  );

  const warnAndDegradedCount = posture
    ? posture.counts.warn + posture.counts.degraded
    : 0;

  const filteredControls = useMemo(() => {
    if (!posture) return [];
    if (statusFilter === 'all') return posture.controls;
    if (statusFilter === 'warn') {
      return posture.controls.filter(
        (ctrl) => ctrl.status === 'warn' || ctrl.status === 'degraded',
      );
    }
    return posture.controls.filter((ctrl) => ctrl.status === statusFilter);
  }, [posture, statusFilter]);

  const markdownReport = useMemo(() => {
    if (!posture) return '';
    return posture.serverMarkdown ?? buildFallbackMarkdown(posture, isEn);
  }, [posture, isEn]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!markdownReport) return;
    const ok = await copyText(markdownReport);
    if (ok) {
      message.success(copy.toastCopyOk);
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => setCopied(false), 2400);
    } else {
      message.error(copy.toastCopyFail);
    }
  }, [markdownReport, copy.toastCopyOk, copy.toastCopyFail]);

  const handleCopySha = useCallback(async () => {
    if (!posture?.reportSha256) return;
    const ok = await copyText(posture.reportSha256);
    if (ok) message.success(copy.toastShaOk);
    else message.error(copy.toastCopyFail);
  }, [posture?.reportSha256, copy.toastShaOk, copy.toastCopyFail]);

  const handleNavigateRemediation = useCallback(
    (route: string | null) => {
      if (!route || !isSafeInternalRoute(route)) return;
      navigate(route);
    },
    [navigate],
  );

  const surfaceSubtle = isDark ? DARK_TOKENS.muted : LIGHT_TOKENS.muted;
  const surfaceBorder = isDark ? DARK_TOKENS.border : LIGHT_TOKENS.border;
  const railColor = isDark ? 'rgba(148, 163, 184, 0.2)' : 'rgba(15, 23, 42, 0.08)';
  const palette = posture ? gradePalette(posture.grade, isDark) : null;

  const columns: ColumnsType<NormalizedControl> = useMemo(
    () => [
      {
        title: copy.columns.control,
        key: 'control',
        width: 248,
        render: (_val, record) => {
          const categoryLabel = resolveCategoryLabel(record.categoryKey, isEn);
          return (
            <Space orientation="vertical" size={4} style={{ minWidth: 0 }}>
              <Space size={6} wrap align="center">
                {record.code ? (
                  <Text
                    code
                    style={{
                      fontFamily: FONT_STACKS.mono,
                      fontSize: 11,
                      margin: 0,
                    }}
                  >
                    {record.code}
                  </Text>
                ) : null}
                <Text strong style={{ fontSize: 13 }}>
                  {record.title}
                </Text>
              </Space>
              {categoryLabel || record.frameworks.length > 0 ? (
                <Space size={4} wrap>
                  {categoryLabel ? (
                    <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      {categoryLabel}
                    </Tag>
                  ) : null}
                  {record.frameworks.map((fw) => (
                    <Tag
                      key={fw}
                      color="blue"
                      style={{ marginInlineEnd: 0, fontSize: 11 }}
                    >
                      {fw}
                    </Tag>
                  ))}
                </Space>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: copy.columns.status,
        key: 'status',
        width: 118,
        render: (_val, record) => {
          const statusColor =
            record.status === 'pass'
              ? 'success'
              : record.status === 'fail'
                ? 'error'
                : 'warning';
          const statusIcon =
            record.status === 'pass' ? (
              <CheckCircleFilled />
            ) : record.status === 'fail' ? (
              <CloseCircleFilled />
            ) : record.status === 'degraded' ? (
              <WarningOutlined />
            ) : (
              <ExclamationCircleFilled />
            );
          return (
            <Tag
              color={statusColor}
              icon={statusIcon}
              data-testid={`compliance-control-status-${record.id}`}
              style={{ marginInlineEnd: 0, fontWeight: 500 }}
            >
              {copy.statusLabel[record.status]}
            </Tag>
          );
        },
      },
      {
        title: copy.columns.score,
        key: 'score',
        width: 86,
        align: 'right',
        render: (_val, record) => {
          if (record.score === null) {
            return (
              <Text type="secondary" style={{ fontFamily: FONT_STACKS.mono }}>
                —
              </Text>
            );
          }
          const scoreText =
            record.weight !== null
              ? `${record.score}/${record.weight}`
              : String(record.score);
          const color =
            record.status === 'pass'
              ? isDark
                ? SEMANTIC_TEXT.success.dark
                : SEMANTIC_TEXT.success.light
              : record.status === 'fail'
                ? isDark
                  ? SEMANTIC_TEXT.danger.dark
                  : SEMANTIC_TEXT.danger.light
                : isDark
                  ? SEMANTIC_TEXT.warning.dark
                  : SEMANTIC_TEXT.warning.light;
          return (
            <Text
              strong
              style={{
                fontFamily: FONT_STACKS.mono,
                fontVariantNumeric: 'tabular-nums',
                color,
              }}
            >
              {scoreText}
            </Text>
          );
        },
      },
      {
        title: copy.columns.evidence,
        key: 'evidence',
        render: (_val, record) => (
          <Space orientation="vertical" size={3} style={{ minWidth: 0 }}>
            {record.summary ? (
              <Text style={{ fontSize: 13 }}>{record.summary}</Text>
            ) : (
              <Text type="secondary">—</Text>
            )}
            {record.degradedReason ? (
              <Text
                style={{
                  fontSize: 12,
                  color: isDark
                    ? SEMANTIC_TEXT.warning.dark
                    : SEMANTIC_TEXT.warning.light,
                }}
              >
                {copy.degradedReasonPrefix} · {record.degradedReason}
              </Text>
            ) : null}
            {record.status !== 'pass' && record.recommendations.length > 0 ? (
              <Text
                style={{
                  fontSize: 12,
                  color:
                    record.status === 'fail'
                      ? isDark
                        ? SEMANTIC_TEXT.danger.dark
                        : SEMANTIC_TEXT.danger.light
                      : isDark
                        ? SEMANTIC_TEXT.warning.dark
                        : SEMANTIC_TEXT.warning.light,
                }}
              >
                {copy.remediationPrefix} ·{' '}
                {record.recommendations.join(copy.listSep)}
              </Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: copy.columns.action,
        key: 'action',
        width: 128,
        align: 'right',
        render: (_val, record) => {
          const disabled = !record.remediationRoute;
          const isFix = record.status !== 'pass';
          const btn = (
            <Button
              size="small"
              type={record.status === 'fail' ? 'primary' : isFix ? 'default' : 'link'}
              danger={record.status === 'fail'}
              disabled={disabled}
              icon={<ArrowRightOutlined />}
              iconPlacement="end"
              data-testid={`compliance-control-action-${record.id}`}
              onClick={() => handleNavigateRemediation(record.remediationRoute)}
              style={{
                transition:
                  'border-color 150ms ease, background-color 150ms ease, color 150ms ease',
              }}
            >
              {isFix ? copy.actionFix : copy.actionInspect}
            </Button>
          );
          if (disabled) {
            return <Tooltip title={copy.actionUnavailableTip}>{btn}</Tooltip>;
          }
          return btn;
        },
      },
    ],
    [copy, isDark, isEn, handleNavigateRemediation],
  );

  return (
    <>
      <Card
        size="small"
        data-testid="compliance-posture-card"
        styles={{
          header: {
            borderBottom: `1px solid ${surfaceBorder}`,
            paddingBlock: 12,
          },
          body: {
            padding: 16,
          },
        }}
        title={
          <Space orientation="vertical" size={2} style={{ minWidth: 0 }}>
            <Space size={8} wrap align="center">
              <SafetyCertificateOutlined
                style={{
                  color: palette?.ring ?? token.colorPrimary,
                  fontSize: 16,
                }}
              />
              <Text strong style={{ fontSize: token.fontSizeLG }}>
                {copy.title}
              </Text>
              <Tooltip title={copy.readOnlyTip}>
                <Tag
                  color="processing"
                  style={{ marginInlineEnd: 0, fontSize: 11 }}
                >
                  {copy.readOnlyTag}
                </Tag>
              </Tooltip>
              {posture ? (
                <Tag
                  color={posture.auditReady ? 'success' : 'warning'}
                  icon={
                    posture.auditReady ? (
                      <CheckCircleFilled />
                    ) : (
                      <ExclamationCircleFilled />
                    )
                  }
                  data-testid="compliance-posture-audit-ready-tag"
                  style={{ marginInlineEnd: 0, fontSize: 11 }}
                >
                  {posture.auditReady
                    ? copy.auditReadyTag
                    : copy.auditNotReadyTag}
                </Tag>
              ) : null}
            </Space>
            <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              {copy.subtitle}
            </Text>
          </Space>
        }
        extra={
          <Space wrap size="small">
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              data-testid="compliance-posture-refresh-btn"
              onClick={() => void fetchPosture()}
            >
              {copy.refresh}
            </Button>
            <Button
              size="small"
              icon={<EyeOutlined />}
              disabled={!posture || loading}
              data-testid="compliance-posture-preview-md-btn"
              onClick={() => setPreviewOpen(true)}
            >
              {copy.previewMarkdown}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={copied ? <CheckOutlined /> : <CopyOutlined />}
              disabled={!posture || loading}
              data-testid="compliance-posture-copy-md-btn"
              onClick={() => void handleCopyMarkdown()}
            >
              {copied ? copy.copiedMarkdown : copy.copyMarkdown}
            </Button>
          </Space>
        }
      >
        {loading && !posture ? (
          <div data-testid="compliance-posture-loading">
            <Skeleton active paragraph={{ rows: 4 }} />
          </div>
        ) : error && !posture ? (
          <div data-testid="compliance-posture-error">
            <StateError
              error={error}
              title={copy.errorTitle}
              onRetry={() => void fetchPosture()}
            />
          </div>
        ) : posture ? (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            {error ? (
              <div data-testid="compliance-posture-error">
                <StateError
                  error={error}
                  title={copy.errorTitle}
                  onRetry={() => void fetchPosture()}
                />
              </div>
            ) : null}

            {/* 顶部态势总览：总分环 + A/B/C/D 等级徽章 + 分布统计 + 状态筛选 */}
            <div
              data-testid="compliance-posture-hero"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 20,
                padding: 16,
                borderRadius: token.borderRadiusLG,
                backgroundColor: surfaceSubtle,
                border: `1px solid ${surfaceBorder}`,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 20,
                  flex: '1 1 380px',
                  minWidth: 0,
                }}
              >
                <div
                  data-testid="compliance-posture-score-ring"
                  aria-label={copy.scoreAria(posture.score, posture.grade)}
                  style={{ flexShrink: 0 }}
                >
                  <Progress
                    type="dashboard"
                    percent={posture.score}
                    size={112}
                    strokeWidth={9}
                    strokeColor={palette?.ring ?? token.colorPrimary}
                    railColor={railColor}
                    gapPlacement="bottom"
                    format={() => (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          lineHeight: 1.15,
                        }}
                      >
                        <span
                          data-testid="compliance-posture-score-value"
                          style={{
                            fontSize: 28,
                            fontWeight: 700,
                            fontFamily: FONT_STACKS.mono,
                            fontVariantNumeric: 'tabular-nums',
                            color: palette?.text ?? token.colorText,
                          }}
                        >
                          {posture.score}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            color: token.colorTextSecondary,
                            fontFamily: FONT_STACKS.mono,
                          }}
                        >
                          {copy.scoreUnit}
                        </span>
                      </div>
                    )}
                  />
                </div>

                <Space orientation="vertical" size={8} style={{ flex: 1, minWidth: 220 }}>
                  <Space wrap size={10} align="center">
                    <span
                      data-testid="compliance-posture-grade-badge"
                      data-grade={posture.grade}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '4px 12px',
                        borderRadius: 999,
                        backgroundColor: palette?.bg,
                        border: `1px solid ${palette?.border}`,
                        color: palette?.text,
                        fontWeight: 700,
                        fontSize: 14,
                        letterSpacing: '0.02em',
                      }}
                    >
                      <span
                        style={{
                          fontFamily: FONT_STACKS.mono,
                          fontSize: 16,
                        }}
                      >
                        {posture.grade}
                      </span>
                      <span>·</span>
                      <span>{copy.gradeVerdict[posture.grade]}</span>
                    </span>
                    {posture.generatedAt ? (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.evaluatedAt} · {formatDateTime(posture.generatedAt)}
                      </Text>
                    ) : null}
                    {posture.reportSha256 ? (
                      <Tooltip title={`${copy.shaCopyTip} (${posture.reportSha256})`}>
                        <Button
                          size="small"
                          type="text"
                          icon={<LockOutlined />}
                          data-testid="compliance-posture-sha-btn"
                          onClick={() => void handleCopySha()}
                          style={{
                            paddingInline: 6,
                            height: 24,
                            fontSize: 11,
                            fontFamily: FONT_STACKS.mono,
                          }}
                        >
                          {copy.shaLabel} {posture.reportSha256.slice(0, 10)}
                        </Button>
                      </Tooltip>
                    ) : null}
                  </Space>

                  <Paragraph
                    type="secondary"
                    style={{ margin: 0, fontSize: 13, maxWidth: 580 }}
                  >
                    {copy.gradeDesc[posture.grade]}
                  </Paragraph>

                  <Space wrap size={8} data-testid="compliance-posture-counts">
                    <Tag style={{ marginInlineEnd: 0 }}>
                      {copy.counts.total(posture.counts.total)}
                    </Tag>
                    <Tag
                      color="success"
                      icon={<CheckCircleFilled />}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {copy.counts.pass(posture.counts.pass)}
                    </Tag>
                    <Tag
                      color="warning"
                      icon={<ExclamationCircleFilled />}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {copy.counts.warn(posture.counts.warn)}
                    </Tag>
                    <Tag
                      color="error"
                      icon={<CloseCircleFilled />}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {copy.counts.fail(posture.counts.fail)}
                    </Tag>
                    {posture.counts.degraded > 0 ? (
                      <Tag
                        color="orange"
                        icon={<WarningOutlined />}
                        style={{ marginInlineEnd: 0 }}
                      >
                        {copy.counts.degraded(posture.counts.degraded)}
                      </Tag>
                    ) : null}
                  </Space>
                </Space>
              </div>

              <Segmented
                size="small"
                value={statusFilter}
                data-testid="compliance-posture-status-filter"
                onChange={(val) => setStatusFilter(val as CompliancePostureFilter)}
                options={[
                  {
                    label: copy.filterLabels.all(posture.counts.total),
                    value: 'all',
                  },
                  {
                    label: copy.filterLabels.fail(posture.counts.fail),
                    value: 'fail',
                  },
                  {
                    label: copy.filterLabels.warn(warnAndDegradedCount),
                    value: 'warn',
                  },
                  {
                    label: copy.filterLabels.pass(posture.counts.pass),
                    value: 'pass',
                  },
                ]}
              />
            </div>

            {/* 优先整改风险摘要（若后端返回 topRisks） */}
            {posture.topRisks.length > 0 ? (
              <Alert
                type={posture.counts.fail > 0 ? 'error' : 'warning'}
                showIcon
                data-testid="compliance-posture-top-risks"
                title={copy.topRisksTitle}
                description={
                  <Space orientation="vertical" size={2} style={{ width: '100%' }}>
                    {posture.topRisks.slice(0, 3).map((risk, idx) => (
                      <Text key={`${idx}-${risk}`} style={{ fontSize: 12 }}>
                        · {risk}
                      </Text>
                    ))}
                  </Space>
                }
              />
            ) : null}

            {/* 降级维度温和提示（不阻塞其余控制点展示） */}
            {posture.degradedItems.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                data-testid="compliance-posture-degraded-alert"
                title={copy.degradedAlertTitle}
                description={copy.degradedAlertDesc(
                  posture.degradedItems.map((d) => d.title).join(copy.listSep),
                )}
              />
            ) : null}

            {/* 8–10 项企业治理控制点矩阵表 */}
            {posture.controls.length === 0 ? (
              <div data-testid="compliance-posture-empty" style={{ paddingBlock: 16 }}>
                <Empty description={copy.emptyTitle} />
              </div>
            ) : filteredControls.length === 0 ? (
              <div data-testid="compliance-posture-filter-empty" style={{ paddingBlock: 16 }}>
                <Empty description={copy.emptyFilterTitle}>
                  <Button size="small" onClick={() => setStatusFilter('all')}>
                    {copy.resetFilter}
                  </Button>
                </Empty>
              </div>
            ) : (
              <div data-testid="compliance-posture-matrix">
                <Table<NormalizedControl>
                  size="small"
                  rowKey={(r) => r.id}
                  columns={columns}
                  dataSource={filteredControls}
                  pagination={false}
                  loading={loading}
                  scroll={{ x: 760 }}
                />
              </div>
            )}
          </Space>
        ) : (
          <div data-testid="compliance-posture-empty" style={{ paddingBlock: 16 }}>
            <Empty description={copy.emptyTitle} />
          </div>
        )}
      </Card>

      <Modal
        open={previewOpen}
        onCancel={() => setPreviewOpen(false)}
        width={760}
        title={
          <Space size={8} align="center">
            <FileMarkdownOutlined style={{ color: token.colorPrimary }} />
            <Title level={5} style={{ margin: 0 }}>
              {copy.modalTitle}
            </Title>
          </Space>
        }
        footer={
          <Space>
            <Button onClick={() => setPreviewOpen(false)}>{copy.modalClose}</Button>
            <Button
              type="primary"
              icon={copied ? <CheckOutlined /> : <CopyOutlined />}
              data-testid="compliance-posture-modal-copy-btn"
              onClick={() => void handleCopyMarkdown()}
            >
              {copied ? copy.copiedMarkdown : copy.copyMarkdown}
            </Button>
          </Space>
        }
      >
        <Space
          orientation="vertical"
          size={12}
          style={{ width: '100%' }}
          data-testid="compliance-posture-markdown-modal"
        >
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.modalHint}
          </Text>
          <pre
            data-testid="compliance-posture-markdown-pre"
            style={{
              margin: 0,
              padding: 14,
              maxHeight: 440,
              overflow: 'auto',
              borderRadius: token.borderRadius,
              border: `1px solid ${surfaceBorder}`,
              backgroundColor: surfaceSubtle,
              color: isDark ? DARK_TOKENS.text : LIGHT_TOKENS.text,
              fontFamily: FONT_STACKS.mono,
              fontSize: 12,
              lineHeight: 1.6,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {markdownReport}
          </pre>
        </Space>
      </Modal>
    </>
  );
}

function CompliancePostureCardWithRouter(props: CompliancePostureCardProps) {
  const navigate = useNavigate();
  return <CompliancePostureCardInner {...props} navigate={navigate} />;
}

export default function CompliancePostureCard(props: CompliancePostureCardProps) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <CompliancePostureCardWithRouter {...props} />;
  }
  return (
    <CompliancePostureCardInner
      {...props}
      navigate={(route) => {
        if (typeof window !== 'undefined') window.location.assign(route);
      }}
    />
  );
}
