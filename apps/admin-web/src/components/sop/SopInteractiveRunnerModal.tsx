// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 3255 > 900、SopInteractiveRunnerModalInner@L1868 函数体 1603 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Divider,
  Empty,
  Input,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  ApartmentOutlined,
  AuditOutlined,
  CheckCircleFilled,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RocketOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UnorderedListOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  useInRouterContext,
  useNavigate,
  type NavigateFunction,
} from 'react-router-dom';
import { sopsApi, type Sop } from '../../api/sops';
import {
  assembleSopMarkdown,
  parseSopMarkdownToFlow,
  validateSopMarkdown,
  type FlowNode,
  type FlowNodeKind,
  type ValidateSopResult,
} from '../../api/sopValidate';
import { FONT_STACKS, SEMANTIC_COLORS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { message } from '../../utils/toast';
import { InteractiveFlowGraph } from '../visual-flow/InteractiveFlowGraph';

const { Text, Paragraph } = Typography;

// ============================================================================
// Exported Contract Types
// ============================================================================

export type SopRunnerParamType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'enum'
  | 'multiline';

export interface SopRunnerParamSpec {
  name: string;
  label?: string;
  description?: string;
  type: SopRunnerParamType;
  required: boolean;
  defaultValue?: string | number | boolean;
  options?: string[];
  placeholder?: string;
  source: 'frontmatter' | 'template';
}

export type SopRunnerStepRiskKind = 'approval' | 'write';

export interface SopRunnerStepItem {
  id: string;
  index: number;
  title: string;
  summary: string;
  rawText: string;
  lineStart: number;
  lineEnd: number;
  codeLangs: string[];
  hasApprovalGate: boolean;
  hasWriteOperation: boolean;
  approvalMatches: string[];
  writeMatches: string[];
  riskKinds: SopRunnerStepRiskKind[];
  flowKind: FlowNodeKind;
}

export interface SopRunnerChecklistItem {
  id: string;
  label: string;
  detail?: string;
  category: 'prerequisite' | 'capability' | 'constraint' | 'approval' | 'write';
  required: boolean;
}

export interface ParsedSopRunnerPlan {
  title: string;
  slug?: string;
  domain: string | null;
  targetApplication: string | null;
  targetRuntime: string | null;
  capabilities: string[];
  allowedDomains: string[];
  forbiddenRules: string[];
  maxDurationSec: number | null;
  estimatedSteps: number;
  estimatedDurationLabel: string | null;
  hasFrontMatter: boolean;
  frontMatterFallback: boolean;
  frontMatterRaw: Record<string, unknown>;
  parameters: SopRunnerParamSpec[];
  steps: SopRunnerStepItem[];
  checklist: SopRunnerChecklistItem[];
  acceptanceCount: number;
  approvalStepCount: number;
  writeStepCount: number;
  bodyMarkdown: string;
}

export type SopRunnerViewMode = 'checklist' | 'flow';

export interface SopInteractiveRunnerModalProps {
  open: boolean;
  onClose: () => void;
  /** 完整声明式 SOP Markdown（含 YAML frontmatter 与步骤正文）。 */
  markdown?: string;
  /** 可选分拆字段：未传完整 markdown 时自动拼装为带 frontmatter 的 SOP Markdown。 */
  frontMatterYaml?: string | null;
  frontMatterJson?: Record<string, unknown> | null;
  bodyMarkdown?: string | null;
  /** 可选 SOP 实体摘要（列表/详情页直接透传，优先级低于显式 markdown）。 */
  sop?: Pick<
    Sop,
    'id' | 'slug' | 'title' | 'frontMatterJson' | 'bodyMarkdown'
  > | null;
  /** 可选 SOP ID：当未直接提供内容时，打开弹窗自动只读拉取 `sopsApi.get(sopId)`。 */
  sopId?: string;
  /** 覆盖展示标题与 slug。 */
  title?: string;
  slug?: string;
  /** 打开弹窗时是否自动调用后端只读静态校验 `POST /api/sop/validate`（默认 false，可手动一键触发）。 */
  autoValidate?: boolean;
  /** 初始视图模式，默认 `'checklist'`。 */
  defaultView?: SopRunnerViewMode;
  /** 弹窗宽度，默认 1100。 */
  width?: number | string;
  /**
   * 点击「在工作台启动执行 / Launch in Workbench」时的回调。
   * 若未传入，则自动导航至 `/workbench?starter=...` 实现 SOP → 数字员工执行 1 步直达。
   */
  onLaunchInWorkbench?: (prompt: string, params: Record<string, string>) => void;
  /** 可选自定义路由跳转函数（未传 `onLaunchInWorkbench` 时优先于 router navigate 使用）。 */
  onNavigate?: (path: string) => void;
  /** 可选初始参数预填覆盖。 */
  initialParams?: Record<string, string | number | boolean>;
}

// ============================================================================
// Built-in Bilingual Copy (Zero Global i18n Key Mutations)
// ============================================================================

type LangKey = 'zh' | 'en';

interface RunnerCopy {
  modalTitle: string;
  modalSubtitle: string;
  viewChecklist: string;
  viewFlow: string;
  staticValidateBtn: string;
  staticValidateTooltip: string;
  staticValidatePass: string;
  staticValidateWarn: (count: number) => string;
  staticValidateFail: (errors: number, warnings: number) => string;
  loadingSop: string;
  loadErrorTitle: string;
  retryBtn: string;
  emptyTitle: string;
  emptyDesc: string;
  frontmatterFallbackWarn: string;
  metaDomain: string;
  metaCapabilities: string;
  metaNoCapabilities: string;
  metaParamsCount: (total: number, required: number) => string;
  metaStepsCount: (count: number) => string;
  metaDuration: (label: string) => string;
  metaApprovalBadge: (count: number) => string;
  metaWriteBadge: (count: number) => string;
  stepsSectionTitle: string;
  filterAll: (count: number) => string;
  filterApproval: (count: number) => string;
  filterWrite: (count: number) => string;
  approvalBadge: string;
  writeBadge: string;
  approvalHighlightHint: string;
  writeHighlightHint: (matches: string) => string;
  stepLineRange: (start: number, end: number) => string;
  stepEmptyFilter: string;
  stepInspectFlowBtn: string;
  checklistSectionTitle: string;
  checklistProgress: (checked: number, total: number) => string;
  checkAllBtn: string;
  uncheckAllBtn: string;
  checklistRequiredTag: string;
  checklistCatPrerequisite: string;
  checklistCatCapability: string;
  checklistCatConstraint: string;
  checklistCatApproval: string;
  checklistCatWrite: string;
  paramsSectionTitle: string;
  paramsEmptyHint: string;
  paramsResetBtn: string;
  paramRequiredBadge: string;
  paramOptionalBadge: string;
  paramFromTemplateTag: string;
  paramMissingError: (name: string) => string;
  paramBooleanOn: string;
  paramBooleanOff: string;
  paramPlaceholder: (name: string) => string;
  extraNoteLabel: string;
  extraNotePlaceholder: string;
  promptPreviewTitle: string;
  promptChars: (count: number) => string;
  copyPromptBtn: string;
  copiedBtn: string;
  copySuccessToast: string;
  copyErrorToast: string;
  readinessReadyTitle: string;
  readinessBlockedTitle: (missingParams: number, missingChecks: number) => string;
  readinessMissingParams: (names: string) => string;
  readinessMissingChecks: (count: number) => string;
  launchBlockedToast: string;
  launchSuccessToast: string;
  flowTitle: string;
  flowBackBtn: string;
  flowLegendApproval: string;
  flowLegendWrite: string;
  flowEmptyText: string;
  cancelBtn: string;
  launchBtn: string;
  footerReadyPill: string;
  footerPendingPill: (count: number) => string;
  untitledSop: string;
  defaultChecklistCap: (caps: string) => string;
  defaultChecklistCapDetail: string;
  defaultChecklistApproval: (count: number) => string;
  defaultChecklistApprovalDetail: string;
  defaultChecklistWrite: (count: number) => string;
  defaultChecklistWriteDetail: string;
  defaultChecklistDomain: (domains: string) => string;
  defaultChecklistBasic: string;
  defaultChecklistBasicDetail: string;
}

const COPY_BY_LANG: Record<LangKey, RunnerCopy> = {
  zh: {
    modalTitle: 'SOP 试跑预览与一键执行',
    modalSubtitle: '核对步骤风险、填写运行参数并确认前置准备，一键直达工作台发起执行',
    viewChecklist: '执行清单与参数',
    viewFlow: '可视化流程预览',
    staticValidateBtn: '静态干跑校验',
    staticValidateTooltip: '调用后端 POST /api/sop/validate 执行零副作用契约与安全扫描',
    staticValidatePass: '静态校验通过',
    staticValidateWarn: (count) => `通过 (${count} 告警)`,
    staticValidateFail: (errors, warnings) =>
      `校验阻断 (${errors} 错误 / ${warnings} 告警)`,
    loadingSop: '正在加载 SOP 定义与执行步骤...',
    loadErrorTitle: 'SOP 加载失败',
    retryBtn: '重试',
    emptyTitle: '暂无可预览的 SOP 内容',
    emptyDesc: '请先补充 SOP Markdown 内容或选择一份包含执行步骤的 SOP 文档。',
    frontmatterFallbackWarn:
      '未检测到标准 YAML frontmatter 或存在语法降级，已自动从正文解析步骤与占位参数。',
    metaDomain: '能力域',
    metaCapabilities: '声明能力',
    metaNoCapabilities: '未声明能力域',
    metaParamsCount: (total, required) =>
      required > 0 ? `${total} 项参数 · ${required} 必填` : `${total} 项参数`,
    metaStepsCount: (count) => `预计 ${count} 步`,
    metaDuration: (label) => `预计耗时 ${label}`,
    metaApprovalBadge: (count) => `${count} 处审批闸门`,
    metaWriteBadge: (count) => `${count} 处写操作/命令`,
    stepsSectionTitle: '步骤执行清单与风险高亮',
    filterAll: (count) => `全部 (${count})`,
    filterApproval: (count) => `审批闸门 (${count})`,
    filterWrite: (count) => `写操作/命令 (${count})`,
    approvalBadge: '人工审批闸门',
    writeBadge: '写操作 / 命令',
    approvalHighlightHint: '该步骤包含人工审批或签核闸门，执行到此将暂停等待确认',
    writeHighlightHint: (matches) => `检测到变更或命令执行信号: ${matches}`,
    stepLineRange: (start, end) => (start === end ? `L${start}` : `L${start}-L${end}`),
    stepEmptyFilter: '当前风险筛选条件下没有匹配步骤',
    stepInspectFlowBtn: '在流程图中定位',
    checklistSectionTitle: '前置准备交互式检查清单',
    checklistProgress: (checked, total) => `已确认 ${checked}/${total}`,
    checkAllBtn: '全部勾选',
    uncheckAllBtn: '清空勾选',
    checklistRequiredTag: '必选',
    checklistCatPrerequisite: '前置条件',
    checklistCatCapability: '能力就绪',
    checklistCatConstraint: '安全边界',
    checklistCatApproval: '审批准备',
    checklistCatWrite: '变更风控',
    paramsSectionTitle: '动态参数填写',
    paramsEmptyHint: '本 SOP 未声明动态参数，可直接确认前置清单后发起执行，或在下方补充上下文。',
    paramsResetBtn: '恢复默认',
    paramRequiredBadge: '必填',
    paramOptionalBadge: '可选',
    paramFromTemplateTag: '模板变量',
    paramMissingError: (name) => `请填写必填参数 ${name}`,
    paramBooleanOn: '启用 (true)',
    paramBooleanOff: '关闭 (false)',
    paramPlaceholder: (name) => `请输入 ${name}`,
    extraNoteLabel: '补充执行说明 (可选)',
    extraNotePlaceholder: '例如: 指定发布批次、关联工单号或特殊回滚要求...',
    promptPreviewTitle: '结构化启动指令实时预览',
    promptChars: (count) => `${count} 字符`,
    copyPromptBtn: '复制指令',
    copiedBtn: '已复制',
    copySuccessToast: '已复制结构化启动指令',
    copyErrorToast: '复制失败，请手动选中文本复制',
    readinessReadyTitle: '所有必填参数与前置检查已就绪，可直接启动工作台执行',
    readinessBlockedTitle: (missingParams, missingChecks) => {
      const parts: string[] = [];
      if (missingParams > 0) parts.push(`${missingParams} 个必填参数未填写`);
      if (missingChecks > 0) parts.push(`${missingChecks} 项前置准备未勾选`);
      return `尚有待确认项: ${parts.join(' · ')}`;
    },
    readinessMissingParams: (names) => `缺失必填参数: ${names}`,
    readinessMissingChecks: (count) => `请完成剩余 ${count} 项必选前置准备勾选`,
    launchBlockedToast: '请先补全标红必填参数并勾选必选前置准备条件',
    launchSuccessToast: '已生成执行指令并跳转至工作台',
    flowTitle: 'SOP 交互式流程预览',
    flowBackBtn: '返回执行清单',
    flowLegendApproval: '金色虚线框 = 人工审批闸门',
    flowLegendWrite: '红色角标 = 含写操作/命令步骤',
    flowEmptyText: '暂无可渲染的流程节点',
    cancelBtn: '取消',
    launchBtn: '在工作台启动执行',
    footerReadyPill: '校验通过 · 可启动',
    footerPendingPill: (count) => `待完成 ${count} 项校验`,
    untitledSop: '未命名 SOP',
    defaultChecklistCap: (caps) => `确认目标执行器已具备所需能力域 (${caps})`,
    defaultChecklistCapDetail: '执行前需确保能力域已授权且对应工具链在线可用',
    defaultChecklistApproval: (count) =>
      `已确认 ${count} 处人工审批闸门的审批人在线并知晓本次执行`,
    defaultChecklistApprovalDetail: '审批节点触发时工作台会挂起等待人工放行',
    defaultChecklistWrite: (count) =>
      `已核对 ${count} 处写操作/命令步骤的影响范围与回滚方案`,
    defaultChecklistWriteDetail: '建议先在测试或灰度环境验证后再扩大变更范围',
    defaultChecklistDomain: (domains) =>
      `确认网络出口已放通声明的目标域名 (${domains})`,
    defaultChecklistBasic: '已通读本 SOP 执行步骤与目标范围，确认立即试跑执行',
    defaultChecklistBasicDetail: '确认当前工作空间与目标环境匹配',
  },
  en: {
    modalTitle: 'SOP Dry-Run Checklist & One-Click Launch',
    modalSubtitle:
      'Review step risks, fill runtime parameters, verify prerequisites, and launch directly in Workbench',
    viewChecklist: 'Checklist & Params',
    viewFlow: 'Visual Flow Preview',
    staticValidateBtn: 'Static Dry-Run',
    staticValidateTooltip:
      'Call POST /api/sop/validate for zero-side-effect schema and security validation',
    staticValidatePass: 'Static check passed',
    staticValidateWarn: (count) => `Passed (${count} warning${count > 1 ? 's' : ''})`,
    staticValidateFail: (errors, warnings) =>
      `Blocked (${errors} error${errors > 1 ? 's' : ''} / ${warnings} warn)`,
    loadingSop: 'Loading SOP definition and execution steps...',
    loadErrorTitle: 'Failed to load SOP',
    retryBtn: 'Retry',
    emptyTitle: 'No SOP content available to preview',
    emptyDesc: 'Provide SOP Markdown content or choose a SOP document with execution steps.',
    frontmatterFallbackWarn:
      'Standard YAML frontmatter was missing or degraded; steps and placeholders were parsed from Markdown body.',
    metaDomain: 'Domain',
    metaCapabilities: 'Capabilities',
    metaNoCapabilities: 'No capabilities declared',
    metaParamsCount: (total, required) =>
      required > 0 ? `${total} params · ${required} required` : `${total} params`,
    metaStepsCount: (count) => `Est. ${count} step${count === 1 ? '' : 's'}`,
    metaDuration: (label) => `Est. ${label}`,
    metaApprovalBadge: (count) =>
      `${count} approval gate${count === 1 ? '' : 's'}`,
    metaWriteBadge: (count) => `${count} write / cmd step${count === 1 ? '' : 's'}`,
    stepsSectionTitle: 'Execution Steps & Risk Highlights',
    filterAll: (count) => `All (${count})`,
    filterApproval: (count) => `Approval (${count})`,
    filterWrite: (count) => `Write / Cmd (${count})`,
    approvalBadge: 'Approval Gate',
    writeBadge: 'Write / Command',
    approvalHighlightHint:
      'Contains a human approval or sign-off gate; execution pauses until approved',
    writeHighlightHint: (matches) => `Detected mutation or command signals: ${matches}`,
    stepLineRange: (start, end) => (start === end ? `L${start}` : `L${start}-L${end}`),
    stepEmptyFilter: 'No steps match the selected risk filter',
    stepInspectFlowBtn: 'Inspect in flow',
    checklistSectionTitle: 'Interactive Pre-Flight Checklist',
    checklistProgress: (checked, total) => `${checked}/${total} confirmed`,
    checkAllBtn: 'Check all',
    uncheckAllBtn: 'Clear all',
    checklistRequiredTag: 'Required',
    checklistCatPrerequisite: 'Prerequisite',
    checklistCatCapability: 'Capability',
    checklistCatConstraint: 'Boundary',
    checklistCatApproval: 'Approval',
    checklistCatWrite: 'Risk Guard',
    paramsSectionTitle: 'Dynamic Parameters',
    paramsEmptyHint:
      'No dynamic parameters declared in this SOP. Complete the pre-flight checks or add an optional note below.',
    paramsResetBtn: 'Reset defaults',
    paramRequiredBadge: 'Required',
    paramOptionalBadge: 'Optional',
    paramFromTemplateTag: 'Template var',
    paramMissingError: (name) => `Required parameter "${name}" cannot be empty`,
    paramBooleanOn: 'Enabled (true)',
    paramBooleanOff: 'Disabled (false)',
    paramPlaceholder: (name) => `Enter ${name}`,
    extraNoteLabel: 'Additional Execution Note (optional)',
    extraNotePlaceholder:
      'e.g. Target release batch, ticket reference, or rollback instruction...',
    promptPreviewTitle: 'Live Structured Launch Prompt',
    promptChars: (count) => `${count} chars`,
    copyPromptBtn: 'Copy Prompt',
    copiedBtn: 'Copied',
    copySuccessToast: 'Structured launch prompt copied',
    copyErrorToast: 'Copy failed; please select and copy manually',
    readinessReadyTitle:
      'All required parameters and pre-flight checks are complete — ready to launch',
    readinessBlockedTitle: (missingParams, missingChecks) => {
      const parts: string[] = [];
      if (missingParams > 0) {
        parts.push(
          `${missingParams} required parameter${missingParams > 1 ? 's' : ''} missing`,
        );
      }
      if (missingChecks > 0) {
        parts.push(
          `${missingChecks} pre-flight item${missingChecks > 1 ? 's' : ''} unchecked`,
        );
      }
      return `Pending readiness checks: ${parts.join(' · ')}`;
    },
    readinessMissingParams: (names) => `Missing required params: ${names}`,
    readinessMissingChecks: (count) =>
      `Confirm the remaining ${count} required pre-flight check${count > 1 ? 's' : ''}`,
    launchBlockedToast:
      'Please fill all required parameters and check all required pre-flight items first',
    launchSuccessToast: 'Launch prompt ready — opening Workbench',
    flowTitle: 'SOP Interactive Flow Preview',
    flowBackBtn: 'Back to Checklist',
    flowLegendApproval: 'Gold dashed node = Human Approval Gate',
    flowLegendWrite: 'Red badge = Write Operation / Command step',
    flowEmptyText: 'No flow nodes available to render',
    cancelBtn: 'Cancel',
    launchBtn: 'Launch in Workbench',
    footerReadyPill: 'Ready to launch',
    footerPendingPill: (count) => `${count} check${count > 1 ? 's' : ''} pending`,
    untitledSop: 'Untitled SOP',
    defaultChecklistCap: (caps) =>
      `Confirm target executor provides declared capabilities (${caps})`,
    defaultChecklistCapDetail:
      'Ensure required capabilities are authorized and online before launching',
    defaultChecklistApproval: (count) =>
      `Confirm reviewer availability for ${count} human approval gate${count > 1 ? 's' : ''}`,
    defaultChecklistApprovalDetail:
      'Workbench execution will pause at approval gates until manually approved',
    defaultChecklistWrite: (count) =>
      `Review blast radius and rollback plan for ${count} write / command step${count > 1 ? 's' : ''}`,
    defaultChecklistWriteDetail:
      'Verify staging or canary validation before applying production changes',
    defaultChecklistDomain: (domains) =>
      `Confirm outbound allowlist covers declared domains (${domains})`,
    defaultChecklistBasic:
      'Reviewed SOP execution steps and target scope, ready for dry-run launch',
    defaultChecklistBasicDetail:
      'Verify active workspace matches the intended execution target',
  },
};

function isZhLocale(language?: string): boolean {
  return (language ?? 'zh').toLowerCase().startsWith('zh');
}

function isDarkHexColor(color: string): boolean {
  const clean = color.trim().toLowerCase();
  if (clean.startsWith('#')) {
    const hex = clean.slice(1);
    const full =
      hex.length === 3
        ? hex
            .split('')
            .map((c) => c + c)
            .join('')
        : hex.slice(0, 6);
    if (full.length === 6) {
      const r = parseInt(full.slice(0, 2), 16);
      const g = parseInt(full.slice(2, 4), 16);
      const b = parseInt(full.slice(4, 6), 16);
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      return lum < 0.5;
    }
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(clean);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
  }
  return false;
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

// ============================================================================
// Lightweight Deterministic YAML Frontmatter Parser (Zero External Deps)
// ============================================================================

const FRONT_MATTER_OPEN_RE = /^---\s*$/;
const FRONT_MATTER_CLOSE_RE = /^(?:---|\.\.\.)\s*$/;
const CODE_FENCE_RE = /^(?:```|~~~)/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const ORDERED_STEP_RE = /^\s*(\d+)[.)、]\s+(.+)$/;
const CHECKBOX_ITEM_RE = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/;
const BULLET_ITEM_RE = /^\s*[-*+]\s+(.+)$/;
const TEMPLATE_VAR_RE =
  /\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]*)(?:\s*[:=]\s*([^}]+?))?\s*\}\}/g;
const PREREQ_HEADING_RE =
  /^(?:前置(?:条件|准备|检查|要求)|准备(?:事项|工作)|环境准备|prerequisites?|preconditions?|before\s+you\s+(?:start|begin)|preparation|checklist)\b/i;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function stripYamlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (
      ch === '#' &&
      !inSingle &&
      !inDouble &&
      (i === 0 || /\s/.test(line[i - 1]))
    ) {
      return line.slice(0, i);
    }
  }
  return line;
}

function findUnquotedColonIndex(text: string): number {
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && text[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === '{') braceDepth += 1;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (
        ch === ':' &&
        bracketDepth === 0 &&
        braceDepth === 0 &&
        (i === text.length - 1 || /\s/.test(text[i + 1]))
      ) {
        return i;
      }
    }
  }
  return -1;
}

function splitTopLevelCommas(inner: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
    } else if (ch === '"' && !inSingle && inner[i - 1] !== '\\') {
      inDouble = !inDouble;
      current += ch;
    } else if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') {
        depth += 1;
        current += ch;
      } else if (ch === ']' || ch === '}') {
        depth = Math.max(0, depth - 1);
        current += ch;
      } else if (ch === ',' && depth === 0) {
        if (current.trim().length > 0) parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts;
}

function unquoteYamlString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseYamlValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return unquoteYamlString(trimmed);
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevelCommas(inner).map((item) => parseYamlValue(item));
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return {};
    const obj: Record<string, unknown> = {};
    for (const entry of splitTopLevelCommas(inner)) {
      const colonIdx = findUnquotedColonIndex(entry);
      if (colonIdx === -1) continue;
      const key = unquoteYamlString(entry.slice(0, colonIdx));
      if (!key || UNSAFE_KEYS.has(key)) continue;
      obj[key] = parseYamlValue(entry.slice(colonIdx + 1));
    }
    return obj;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (lower === 'null' || lower === '~') return null;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return trimmed;
}

interface YamlTokenLine {
  indent: number;
  text: string;
  rawText: string;
}

function tokenizeYamlLines(yamlBlock: string): YamlTokenLine[] {
  const result: YamlTokenLine[] = [];
  for (const rawLine of yamlBlock.split('\n')) {
    const expanded = rawLine.replace(/\t/g, '  ');
    const stripped = stripYamlComment(expanded);
    const trimmed = stripped.trim();
    if (!trimmed) continue;
    const indent = expanded.length - expanded.trimStart().length;
    result.push({ indent, text: trimmed, rawText: expanded });
  }
  return result;
}

function parseYamlBlock(
  lines: YamlTokenLine[],
  startIdx: number,
  expectedIndent: number,
): { value: unknown; nextIdx: number } {
  if (startIdx >= lines.length) {
    return { value: null, nextIdx: startIdx };
  }

  const first = lines[startIdx];
  const isSeq =
    first.indent === expectedIndent &&
    (first.text === '-' || first.text.startsWith('- '));

  if (isSeq) {
    const arr: unknown[] = [];
    let idx = startIdx;
    while (idx < lines.length) {
      const cur = lines[idx];
      if (cur.indent < expectedIndent) break;
      if (cur.indent > expectedIndent) break;
      if (!(cur.text === '-' || cur.text.startsWith('- '))) break;

      const afterDash = cur.text === '-' ? '' : cur.text.slice(2).trim();
      idx += 1;

      if (!afterDash) {
        if (idx < lines.length && lines[idx].indent > expectedIndent) {
          const child = parseYamlBlock(lines, idx, lines[idx].indent);
          arr.push(child.value);
          idx = child.nextIdx;
        } else {
          arr.push(null);
        }
        continue;
      }

      const inlineColon = findUnquotedColonIndex(afterDash);
      if (inlineColon !== -1) {
        const obj: Record<string, unknown> = {};
        const key = unquoteYamlString(afterDash.slice(0, inlineColon));
        const valText = afterDash.slice(inlineColon + 1).trim();
        const itemContentIndent = expectedIndent + 2;

        if (key && !UNSAFE_KEYS.has(key)) {
          if (valText === '|' || valText === '>') {
            const blockLines: string[] = [];
            while (idx < lines.length && lines[idx].indent > expectedIndent) {
              blockLines.push(lines[idx].text);
              idx += 1;
            }
            obj[key] = blockLines.join(valText === '|' ? '\n' : ' ');
          } else if (valText === '') {
            if (idx < lines.length && lines[idx].indent > itemContentIndent) {
              const nested = parseYamlBlock(lines, idx, lines[idx].indent);
              obj[key] = nested.value;
              idx = nested.nextIdx;
            } else if (
              idx < lines.length &&
              lines[idx].indent === itemContentIndent &&
              (lines[idx].text === '-' || lines[idx].text.startsWith('- '))
            ) {
              const nested = parseYamlBlock(lines, idx, itemContentIndent);
              obj[key] = nested.value;
              idx = nested.nextIdx;
            } else {
              obj[key] = null;
            }
          } else {
            obj[key] = parseYamlValue(valText);
          }
        }

        // Consume additional sibling keys belonging to this sequence object item.
        if (idx < lines.length && lines[idx].indent > expectedIndent) {
          const propIndent = lines[idx].indent;
          const rest = parseYamlMapping(lines, idx, propIndent);
          for (const [k, v] of Object.entries(rest.value)) {
            if (!UNSAFE_KEYS.has(k)) obj[k] = v;
          }
          idx = rest.nextIdx;
        }

        arr.push(obj);
      } else {
        arr.push(parseYamlValue(afterDash));
      }
    }
    return { value: arr, nextIdx: idx };
  }

  return parseYamlMapping(lines, startIdx, expectedIndent);
}

function parseYamlMapping(
  lines: YamlTokenLine[],
  startIdx: number,
  mapIndent: number,
): { value: Record<string, unknown>; nextIdx: number } {
  const obj: Record<string, unknown> = {};
  let idx = startIdx;

  while (idx < lines.length) {
    const cur = lines[idx];
    if (cur.indent < mapIndent) break;
    if (cur.indent > mapIndent) {
      idx += 1;
      continue;
    }
    if (cur.text === '-' || cur.text.startsWith('- ')) break;

    const colonIdx = findUnquotedColonIndex(cur.text);
    if (colonIdx === -1) {
      idx += 1;
      continue;
    }

    const key = unquoteYamlString(cur.text.slice(0, colonIdx));
    const valText = cur.text.slice(colonIdx + 1).trim();
    idx += 1;

    if (!key || UNSAFE_KEYS.has(key)) continue;

    if (valText === '|' || valText === '>') {
      const blockLines: string[] = [];
      while (idx < lines.length && lines[idx].indent > mapIndent) {
        blockLines.push(lines[idx].text);
        idx += 1;
      }
      obj[key] = blockLines.join(valText === '|' ? '\n' : ' ');
    } else if (valText === '') {
      if (idx < lines.length && lines[idx].indent > mapIndent) {
        const nested = parseYamlBlock(lines, idx, lines[idx].indent);
        obj[key] = nested.value;
        idx = nested.nextIdx;
      } else if (
        idx < lines.length &&
        lines[idx].indent === mapIndent &&
        (lines[idx].text === '-' || lines[idx].text.startsWith('- '))
      ) {
        const nested = parseYamlBlock(lines, idx, mapIndent);
        obj[key] = nested.value;
        idx = nested.nextIdx;
      } else {
        obj[key] = null;
      }
    } else {
      obj[key] = parseYamlValue(valText);
    }
  }

  return { value: obj, nextIdx: idx };
}

function parseFrontMatterDocument(rawMarkdown: string): {
  hasFrontMatter: boolean;
  frontMatterFallback: boolean;
  frontMatter: Record<string, unknown>;
  bodyMarkdown: string;
  bodyStartLine: number;
  allLines: string[];
} {
  const normalized = rawMarkdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const allLines = normalized.split('\n');

  if (allLines.length === 0 || !FRONT_MATTER_OPEN_RE.test(allLines[0])) {
    return {
      hasFrontMatter: false,
      frontMatterFallback: false,
      frontMatter: {},
      bodyMarkdown: normalized,
      bodyStartLine: 1,
      allLines,
    };
  }

  let closingIdx = -1;
  for (let i = 1; i < allLines.length; i += 1) {
    if (FRONT_MATTER_CLOSE_RE.test(allLines[i])) {
      closingIdx = i;
      break;
    }
  }

  if (closingIdx === -1) {
    return {
      hasFrontMatter: true,
      frontMatterFallback: true,
      frontMatter: {},
      bodyMarkdown: normalized,
      bodyStartLine: 1,
      allLines,
    };
  }

  const yamlText = allLines.slice(1, closingIdx).join('\n');
  const bodyMarkdown = allLines.slice(closingIdx + 1).join('\n');
  const tokens = tokenizeYamlLines(yamlText);
  if (tokens.length === 0) {
    return {
      hasFrontMatter: true,
      frontMatterFallback: false,
      frontMatter: {},
      bodyMarkdown,
      bodyStartLine: closingIdx + 2,
      allLines,
    };
  }

  try {
    const parsed = parseYamlBlock(tokens, 0, tokens[0].indent);
    if (isPlainRecord(parsed.value)) {
      return {
        hasFrontMatter: true,
        frontMatterFallback: Object.keys(parsed.value).length === 0,
        frontMatter: parsed.value,
        bodyMarkdown,
        bodyStartLine: closingIdx + 2,
        allLines,
      };
    }
    return {
      hasFrontMatter: true,
      frontMatterFallback: true,
      frontMatter: {},
      bodyMarkdown,
      bodyStartLine: closingIdx + 2,
      allLines,
    };
  } catch {
    return {
      hasFrontMatter: true,
      frontMatterFallback: true,
      frontMatter: {},
      bodyMarkdown,
      bodyStartLine: closingIdx + 2,
      allLines,
    };
  }
}

// ============================================================================
// SOP Risk Detection, Parameter Normalization & Checklist Synthesis
// ============================================================================

const APPROVAL_SIGNAL_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /人工审批|审批闸门|人工确认|二次确认|人工放行|签核/i, label: '人工审批' },
  { re: /审批通过|需审批|复核确认|负责人批准/i, label: '审批确认' },
  { re: /human[_\s-]?approval|approval\s*gate/i, label: 'human_approval' },
  { re: /manual\s*(?:approval|confirm|sign-?off|review)|sign-?off/i, label: 'manual sign-off' },
  { re: /\bapprove\b|\bapproval\b/i, label: 'approval' },
];

const WRITE_CMD_FENCE_LANGS = new Set([
  'bash',
  'sh',
  'zsh',
  'shell',
  'powershell',
  'pwsh',
  'cmd',
  'sql',
]);

const WRITE_SIGNAL_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bkubectl\s+(?:apply|delete|patch|rollout|scale|set|edit|cordon|drain)\b/i, label: 'kubectl mutate' },
  { re: /\bhelm\s+(?:upgrade|install|uninstall|rollback)\b/i, label: 'helm mutate' },
  { re: /\bterraform\s+(?:apply|destroy)\b/i, label: 'terraform apply' },
  { re: /\bgit\s+(?:push|reset|revert|tag|merge)\b/i, label: 'git write' },
  { re: /\bdocker\s+(?:rm|rmi|push|restart|stop|compose\s+up)\b/i, label: 'docker write' },
  { re: /\bsystemctl\s+(?:restart|stop|reload|start)\b|\bservice\s+\S+\s+(?:restart|stop)\b/i, label: 'service restart' },
  { re: /\b(?:rm\s+-[a-z]*[rf]|chmod\s+|chown\s+|mv\s+|sed\s+-i|tee\s+)/i, label: 'shell file write' },
  { re: /\bcurl\b[^\n]*?(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--data|-d\s)/i, label: 'HTTP mutate (curl)' },
  { re: /\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|DROP\s+(?:TABLE|DATABASE|INDEX)|ALTER\s+TABLE|TRUNCATE\s+)/i, label: 'SQL write' },
  { re: /写操作|写入(?:配置|数据库|文件|表)|修改配置|更新配置|删除(?:数据|资源|记录|文件)|下发变更|发布上线|灰度发布|灰度切换|切换流量|重启服务|执行回滚|回滚版本/i, label: '写操作/变更' },
  { re: /执行命令|运行脚本|执行脚本|命令行执行/i, label: '命令执行' },
  { re: /\b(?:write\s+operation|execute\s+command|run\s+script|modify\s+config|deploy\s+to|rollout|rollback|restart\s+service|delete\s+(?:resource|record|table|file))\b/i, label: 'write / command' },
];

const CONDITION_KW_RE =
  /条件|分支|判断|分流|如果|若.+则|branch|condition|decide|switch|\bif\b|\belse\b/i;
const MERGE_KW_RE = /汇总|汇合|合并结果|归并|merge|aggregate|consolidat/i;
const EMPLOYEE_KW_RE =
  /数字员工|智能体|委派|协同|澄清|center-agent|employee|agent|delegate/i;
const WAIT_KW_RE = /等待|轮询|回调|休眠|webhook|wait|poll|sleep|timeout/i;
const END_KW_RE = /验收|完成确认|终态检查|acceptance|verify|verification/i;

function extractCodeFenceLangs(lines: string[]): string[] {
  const langs: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (CODE_FENCE_RE.test(trimmed)) {
      if (!inFence) {
        const lang = trimmed
          .replace(/^(?:```|~~~)\s*/, '')
          .split(/\s+/)[0]
          ?.toLowerCase();
        if (lang) langs.push(lang);
      }
      inFence = !inFence;
    }
  }
  return [...new Set(langs)];
}

function detectStepRisks(
  title: string,
  rawText: string,
  codeLangs: string[],
): {
  hasApprovalGate: boolean;
  hasWriteOperation: boolean;
  approvalMatches: string[];
  writeMatches: string[];
} {
  const combined = `${title}\n${rawText}`;
  const approvalMatches: string[] = [];
  for (const { re, label } of APPROVAL_SIGNAL_PATTERNS) {
    if (re.test(combined) && !approvalMatches.includes(label)) {
      approvalMatches.push(label);
    }
  }

  const writeMatches: string[] = [];
  for (const lang of codeLangs) {
    if (WRITE_CMD_FENCE_LANGS.has(lang)) {
      const chip = `${lang} cmd`;
      if (!writeMatches.includes(chip)) writeMatches.push(chip);
    }
  }
  for (const { re, label } of WRITE_SIGNAL_PATTERNS) {
    if (re.test(combined) && !writeMatches.includes(label)) {
      writeMatches.push(label);
    }
  }

  return {
    hasApprovalGate: approvalMatches.length > 0,
    hasWriteOperation: writeMatches.length > 0,
    approvalMatches,
    writeMatches,
  };
}

function inferStepFlowKind(
  title: string,
  rawText: string,
  hasApprovalGate: boolean,
  hasWriteOperation: boolean,
): FlowNodeKind {
  if (hasApprovalGate) return 'approval';
  if (CONDITION_KW_RE.test(title)) return 'condition';
  if (MERGE_KW_RE.test(title)) return 'merge';
  if (WAIT_KW_RE.test(title)) return 'wait';
  if (END_KW_RE.test(title)) return 'end';
  if (EMPLOYEE_KW_RE.test(`${title}\n${rawText}`)) return 'employee';
  if (hasWriteOperation) return 'script';
  return 'sop';
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (typeof item === 'number' || typeof item === 'boolean') return String(item);
        if (isPlainRecord(item)) {
          const candidate =
            item.label ?? item.title ?? item.text ?? item.name ?? item.run;
          if (typeof candidate === 'string') return candidate.trim();
        }
        return '';
      })
      .filter((s) => s.length > 0);
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(/[,;]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function inferParamType(
  rawType: unknown,
  defaultVal: unknown,
  options?: string[],
): SopRunnerParamType {
  if (options && options.length > 0) return 'enum';
  if (typeof rawType === 'string') {
    const normalized = rawType.trim().toLowerCase();
    if (normalized === 'number' || normalized === 'integer' || normalized === 'int' || normalized === 'float') {
      return 'number';
    }
    if (normalized === 'boolean' || normalized === 'bool') return 'boolean';
    if (normalized === 'enum' || normalized === 'select' || normalized === 'choice') {
      return 'enum';
    }
    if (normalized === 'multiline' || normalized === 'text' || normalized === 'textarea' || normalized === 'markdown') {
      return 'multiline';
    }
  }
  if (typeof defaultVal === 'boolean') return 'boolean';
  if (typeof defaultVal === 'number') return 'number';
  return 'string';
}

function coerceDefaultValue(
  value: unknown,
): string | number | boolean | undefined {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  return undefined;
}

function extractParameters(
  frontMatter: Record<string, unknown>,
  bodyMarkdown: string,
): SopRunnerParamSpec[] {
  const specs: SopRunnerParamSpec[] = [];
  const seen = new Set<string>();

  const pushSpec = (spec: SopRunnerParamSpec) => {
    const cleanName = spec.name.trim();
    if (!cleanName || seen.has(cleanName)) return;
    seen.add(cleanName);
    specs.push({ ...spec, name: cleanName });
  };

  const rawParamSource =
    frontMatter.parameters ??
    frontMatter.params ??
    frontMatter.inputs ??
    frontMatter.variables ??
    frontMatter.requiredParams ??
    frontMatter.required_params;

  if (Array.isArray(rawParamSource)) {
    for (const item of rawParamSource) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (!trimmed) continue;
        const optional = trimmed.endsWith('?');
        const body = optional ? trimmed.slice(0, -1) : trimmed;
        const eqIdx = body.search(/[:=]/);
        const name = (eqIdx === -1 ? body : body.slice(0, eqIdx)).trim();
        const defVal = eqIdx === -1 ? undefined : body.slice(eqIdx + 1).trim();
        pushSpec({
          name,
          type: 'string',
          required: !optional,
          defaultValue: defVal,
          source: 'frontmatter',
        });
      } else if (isPlainRecord(item)) {
        const name = String(item.name ?? item.key ?? item.id ?? '').trim();
        if (!name) continue;
        const options = toStringArray(item.options ?? item.enum ?? item.choices);
        const defaultValue = coerceDefaultValue(
          item.default ?? item.defaultValue ?? item.example,
        );
        const type = inferParamType(item.type, defaultValue, options);
        const required =
          typeof item.required === 'boolean'
            ? item.required
            : defaultValue === undefined;
        pushSpec({
          name,
          label:
            typeof item.label === 'string'
              ? item.label
              : typeof item.title === 'string'
                ? item.title
                : undefined,
          description:
            typeof item.description === 'string'
              ? item.description
              : typeof item.desc === 'string'
                ? item.desc
                : typeof item.hint === 'string'
                  ? item.hint
                  : undefined,
          type,
          required,
          defaultValue,
          options: options.length > 0 ? options : undefined,
          placeholder:
            typeof item.placeholder === 'string' ? item.placeholder : undefined,
          source: 'frontmatter',
        });
      }
    }
  } else if (isPlainRecord(rawParamSource)) {
    for (const [key, val] of Object.entries(rawParamSource)) {
      if (isPlainRecord(val)) {
        const options = toStringArray(val.options ?? val.enum ?? val.choices);
        const defaultValue = coerceDefaultValue(
          val.default ?? val.defaultValue ?? val.example,
        );
        const type = inferParamType(val.type, defaultValue, options);
        const required =
          typeof val.required === 'boolean'
            ? val.required
            : defaultValue === undefined;
        pushSpec({
          name: key,
          label:
            typeof val.label === 'string'
              ? val.label
              : typeof val.title === 'string'
                ? val.title
                : undefined,
          description:
            typeof val.description === 'string'
              ? val.description
              : typeof val.desc === 'string'
                ? val.desc
                : undefined,
          type,
          required,
          defaultValue,
          options: options.length > 0 ? options : undefined,
          placeholder:
            typeof val.placeholder === 'string' ? val.placeholder : undefined,
          source: 'frontmatter',
        });
      } else {
        const defaultValue = coerceDefaultValue(val);
        pushSpec({
          name: key,
          type: inferParamType(undefined, defaultValue),
          required: defaultValue === undefined,
          defaultValue,
          source: 'frontmatter',
        });
      }
    }
  }

  // Also support JSON-Schema-like `inputSchema` if present in frontmatter.
  if (isPlainRecord(frontMatter.inputSchema) && isPlainRecord(frontMatter.inputSchema.properties)) {
    const requiredSet = new Set(toStringArray(frontMatter.inputSchema.required));
    for (const [key, propVal] of Object.entries(frontMatter.inputSchema.properties)) {
      if (!isPlainRecord(propVal)) continue;
      const options = toStringArray(propVal.enum ?? propVal.options);
      const defaultValue = coerceDefaultValue(propVal.default);
      pushSpec({
        name: key,
        label: typeof propVal.title === 'string' ? propVal.title : undefined,
        description:
          typeof propVal.description === 'string' ? propVal.description : undefined,
        type: inferParamType(propVal.type, defaultValue, options),
        required: requiredSet.has(key),
        defaultValue,
        options: options.length > 0 ? options : undefined,
        source: 'frontmatter',
      });
    }
  }

  // Auto-discover `{{param}}` or `{{param=default}}` template placeholders in body Markdown.
  const bodyNoVarReset = bodyMarkdown;
  for (const match of bodyNoVarReset.matchAll(TEMPLATE_VAR_RE)) {
    const varName = match[1]?.trim();
    const inlineDefault = match[2]?.trim();
    if (!varName || seen.has(varName)) continue;
    pushSpec({
      name: varName,
      type: 'string',
      required: !inlineDefault,
      defaultValue: inlineDefault || undefined,
      source: 'template',
    });
  }

  return specs;
}

function formatDurationLabel(raw: unknown, maxDurationSec: number | null, isZh: boolean): string | null {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return isZh ? `${raw} 分钟` : `${raw}m`;
  }
  if (maxDurationSec !== null && maxDurationSec > 0) {
    if (maxDurationSec >= 60) {
      const mins = Math.round(maxDurationSec / 60);
      return isZh ? `≤ ${mins} 分钟` : `<= ${mins}m`;
    }
    return `<= ${maxDurationSec}s`;
  }
  return null;
}

function parseSopForRunner(params: {
  markdown: string;
  fallbackTitle?: string;
  fallbackSlug?: string;
  copy: RunnerCopy;
  isZh: boolean;
}): ParsedSopRunnerPlan {
  const { markdown, fallbackTitle, fallbackSlug, copy, isZh } = params;
  const doc = parseFrontMatterDocument(markdown);
  const fm = doc.frontMatter;

  // Scan body lines outside code fences for headings, ordered items, and checkboxes.
  const headings: Array<{ level: number; title: string; line: number }> = [];
  const orderedItems: Array<{ num: string; title: string; line: number }> = [];
  const bodyCheckboxes: Array<{ label: string; line: number }> = [];
  let inFence = false;

  for (let lineNo = doc.bodyStartLine; lineNo <= doc.allLines.length; lineNo += 1) {
    const rawLine = doc.allLines[lineNo - 1] ?? '';
    const trimmed = rawLine.trim();
    if (CODE_FENCE_RE.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const hMatch = HEADING_RE.exec(trimmed);
    if (hMatch) {
      headings.push({
        level: hMatch[1].length,
        title: hMatch[2].trim(),
        line: lineNo,
      });
      continue;
    }
    const cbMatch = CHECKBOX_ITEM_RE.exec(rawLine);
    if (cbMatch) {
      bodyCheckboxes.push({ label: cbMatch[2].trim(), line: lineNo });
      continue;
    }
    const oMatch = ORDERED_STEP_RE.exec(rawLine);
    if (oMatch) {
      orderedItems.push({
        num: oMatch[1],
        title: oMatch[2].trim(),
        line: lineNo,
      });
    }
  }

  const firstH1 = headings.find((h) => h.level === 1)?.title;
  const titleFromFm =
    typeof fm.title === 'string' && fm.title.trim()
      ? fm.title.trim()
      : typeof fm.name === 'string' && fm.name.trim()
        ? fm.name.trim()
        : undefined;
  const resolvedTitle =
    titleFromFm || fallbackTitle?.trim() || firstH1 || copy.untitledSop;

  const targetObj = isPlainRecord(fm.target) ? fm.target : null;
  const targetApplication =
    typeof targetObj?.application === 'string' && targetObj.application.trim()
      ? targetObj.application.trim()
      : typeof fm.application === 'string' && fm.application.trim()
        ? fm.application.trim()
        : null;
  const targetRuntime =
    typeof targetObj?.runtime === 'string' && targetObj.runtime.trim()
      ? targetObj.runtime.trim()
      : typeof fm.runtime === 'string' && fm.runtime.trim()
        ? fm.runtime.trim()
        : null;

  const domain =
    typeof fm.domain === 'string' && fm.domain.trim()
      ? fm.domain.trim()
      : typeof fm.capabilityDomain === 'string' && fm.capabilityDomain.trim()
        ? fm.capabilityDomain.trim()
        : typeof fm.capability_domain === 'string' && fm.capability_domain.trim()
          ? fm.capability_domain.trim()
          : typeof fm.category === 'string' && fm.category.trim()
            ? fm.category.trim()
            : targetApplication;

  const capabilities = toStringArray(
    fm.capabilities ?? fm.requiredCapabilities ?? fm.tools,
  );
  const constraintsObj = isPlainRecord(fm.constraints) ? fm.constraints : null;
  const allowedDomains = toStringArray(
    constraintsObj?.allowedDomains ?? fm.allowedDomains,
  );
  const forbiddenRules = toStringArray(
    constraintsObj?.forbidden ?? fm.forbidden,
  );
  const maxDurationRaw = constraintsObj?.maxDurationSec ?? fm.maxDurationSec;
  const maxDurationSec =
    typeof maxDurationRaw === 'number' && Number.isFinite(maxDurationRaw)
      ? maxDurationRaw
      : null;

  const acceptanceCount = Array.isArray(fm.acceptance) ? fm.acceptance.length : 0;

  // Extract prerequisite bullets from any dedicated prerequisite heading section.
  const prereqBullets: string[] = [];
  const prereqHeadingLines = new Set<number>();
  const subHeadings = headings.filter((h) => h.level >= 2);
  const allCandidateHeadings = subHeadings.length > 0 ? subHeadings : headings;

  for (let i = 0; i < allCandidateHeadings.length; i += 1) {
    const h = allCandidateHeadings[i];
    if (!PREREQ_HEADING_RE.test(h.title)) continue;
    prereqHeadingLines.add(h.line);
    const nextLine = allCandidateHeadings[i + 1]?.line ?? doc.allLines.length + 1;
    let fence = false;
    for (let ln = h.line + 1; ln < nextLine; ln += 1) {
      const raw = doc.allLines[ln - 1] ?? '';
      if (CODE_FENCE_RE.test(raw.trim())) {
        fence = !fence;
        continue;
      }
      if (fence) continue;
      const cb = CHECKBOX_ITEM_RE.exec(raw);
      if (cb) {
        prereqBullets.push(cb[2].trim());
        continue;
      }
      const b = BULLET_ITEM_RE.exec(raw);
      if (b) {
        prereqBullets.push(b[1].trim());
      }
    }
  }

  // Decide step anchors (excluding prerequisite-only headings when other step headings exist).
  const stepHeadings = allCandidateHeadings.filter(
    (h) => !prereqHeadingLines.has(h.line),
  );
  const effectiveHeadings =
    stepHeadings.length > 0 ? stepHeadings : allCandidateHeadings;

  let stepAnchors: Array<{ title: string; line: number }> = [];
  if (
    effectiveHeadings.length >= 2 ||
    (effectiveHeadings.length === 1 && orderedItems.length < 2)
  ) {
    stepAnchors = effectiveHeadings.map((h) => ({ title: h.title, line: h.line }));
  } else if (orderedItems.length > 0) {
    stepAnchors = orderedItems.map((o) => ({
      title: `${o.num}. ${o.title}`,
      line: o.line,
    }));
  }

  const totalLines = Math.max(doc.bodyStartLine, doc.allLines.length);
  const steps: SopRunnerStepItem[] = [];

  if (stepAnchors.length > 0) {
    stepAnchors.forEach((anchor, idx) => {
      const nextAnchor = stepAnchors[idx + 1];
      const lineStart = anchor.line;
      const lineEnd = nextAnchor
        ? Math.max(lineStart, nextAnchor.line - 1)
        : totalLines;
      const slice = doc.allLines.slice(lineStart - 1, lineEnd);
      const rawText = slice.join('\n').trim();
      const bodyExcerptLines = slice
        .slice(1)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !CODE_FENCE_RE.test(line));
      const summary = bodyExcerptLines.slice(0, 2).join(' · ');
      const codeLangs = extractCodeFenceLangs(slice);
      const cleanTitle =
        anchor.title.replace(/^[\d一二三四五六七八九十]+[.)、\s]+/, '').trim() ||
        anchor.title;
      const risks = detectStepRisks(cleanTitle, rawText, codeLangs);
      const riskKinds: SopRunnerStepRiskKind[] = [];
      if (risks.hasApprovalGate) riskKinds.push('approval');
      if (risks.hasWriteOperation) riskKinds.push('write');

      steps.push({
        id: `sop-step-${idx + 1}`,
        index: idx + 1,
        title: cleanTitle,
        summary,
        rawText,
        lineStart,
        lineEnd,
        codeLangs,
        hasApprovalGate: risks.hasApprovalGate,
        hasWriteOperation: risks.hasWriteOperation,
        approvalMatches: risks.approvalMatches,
        writeMatches: risks.writeMatches,
        riskKinds,
        flowKind: inferStepFlowKind(
          cleanTitle,
          rawText,
          risks.hasApprovalGate,
          risks.hasWriteOperation,
        ),
      });
    });
  } else if (doc.bodyMarkdown.trim().length > 0) {
    const slice = doc.allLines.slice(doc.bodyStartLine - 1);
    const rawText = doc.bodyMarkdown.trim();
    const codeLangs = extractCodeFenceLangs(slice);
    const risks = detectStepRisks(resolvedTitle, rawText, codeLangs);
    const riskKinds: SopRunnerStepRiskKind[] = [];
    if (risks.hasApprovalGate) riskKinds.push('approval');
    if (risks.hasWriteOperation) riskKinds.push('write');
    steps.push({
      id: 'sop-body',
      index: 1,
      title: isZh ? 'SOP 执行正文' : 'SOP Execution Body',
      summary: rawText.slice(0, 140),
      rawText,
      lineStart: Math.min(doc.bodyStartLine, totalLines),
      lineEnd: totalLines,
      codeLangs,
      hasApprovalGate: risks.hasApprovalGate,
      hasWriteOperation: risks.hasWriteOperation,
      approvalMatches: risks.approvalMatches,
      writeMatches: risks.writeMatches,
      riskKinds,
      flowKind: inferStepFlowKind(
        resolvedTitle,
        rawText,
        risks.hasApprovalGate,
        risks.hasWriteOperation,
      ),
    });
  }

  const approvalStepCount = steps.filter((s) => s.hasApprovalGate).length;
  const writeStepCount = steps.filter((s) => s.hasWriteOperation).length;

  const estimatedStepsFromFm = fm.estimatedSteps ?? fm.estimated_steps ?? fm.stepsCount;
  const estimatedSteps =
    typeof estimatedStepsFromFm === 'number' &&
    Number.isInteger(estimatedStepsFromFm) &&
    estimatedStepsFromFm > 0
      ? estimatedStepsFromFm
      : steps.length;

  const estimatedDurationLabel = formatDurationLabel(
    fm.estimatedDuration ?? fm.estimated_duration ?? fm.duration,
    maxDurationSec,
    isZh,
  );

  const parameters = extractParameters(fm, doc.bodyMarkdown);

  // Build interactive pre-flight checklist: explicit prerequisites first, then high-signal synthesized checks.
  const checklist: SopRunnerChecklistItem[] = [];
  const seenCheckLabels = new Set<string>();
  const addCheck = (
    label: string,
    category: SopRunnerChecklistItem['category'],
    required: boolean,
    detail?: string,
  ) => {
    const clean = label.trim();
    if (!clean) return;
    const norm = clean.toLowerCase();
    if (seenCheckLabels.has(norm)) return;
    seenCheckLabels.add(norm);
    checklist.push({
      id: `chk-${checklist.length + 1}`,
      label: clean,
      detail,
      category,
      required,
    });
  };

  const fmPrereqs = toStringArray(
    fm.prerequisites ?? fm.preconditions ?? fm.checklist,
  );
  for (const item of fmPrereqs) {
    addCheck(item, 'prerequisite', true);
  }
  for (const item of prereqBullets) {
    addCheck(item, 'prerequisite', true);
  }
  for (const cb of bodyCheckboxes) {
    addCheck(cb.label, 'prerequisite', true);
  }

  if (capabilities.length > 0) {
    addCheck(
      copy.defaultChecklistCap(capabilities.join(', ')),
      'capability',
      true,
      copy.defaultChecklistCapDetail,
    );
  }
  if (approvalStepCount > 0) {
    addCheck(
      copy.defaultChecklistApproval(approvalStepCount),
      'approval',
      true,
      copy.defaultChecklistApprovalDetail,
    );
  }
  if (writeStepCount > 0) {
    addCheck(
      copy.defaultChecklistWrite(writeStepCount),
      'write',
      true,
      copy.defaultChecklistWriteDetail,
    );
  }
  if (allowedDomains.length > 0) {
    addCheck(
      copy.defaultChecklistDomain(allowedDomains.join(', ')),
      'constraint',
      false,
    );
  }
  if (checklist.length === 0) {
    addCheck(
      copy.defaultChecklistBasic,
      'prerequisite',
      true,
      copy.defaultChecklistBasicDetail,
    );
  }

  return {
    title: resolvedTitle,
    slug:
      (typeof fm.slug === 'string' && fm.slug.trim()) ||
      fallbackSlug?.trim() ||
      undefined,
    domain,
    targetApplication,
    targetRuntime,
    capabilities,
    allowedDomains,
    forbiddenRules,
    maxDurationSec,
    estimatedSteps,
    estimatedDurationLabel,
    hasFrontMatter: doc.hasFrontMatter,
    frontMatterFallback: doc.frontMatterFallback,
    frontMatterRaw: fm,
    parameters,
    steps,
    checklist,
    acceptanceCount,
    approvalStepCount,
    writeStepCount,
    bodyMarkdown: doc.bodyMarkdown,
  };
}

function interpolateTemplateVars(
  text: string,
  values: Record<string, string>,
): string {
  return text.replace(TEMPLATE_VAR_RE, (full, name: string) => {
    const val = values[name];
    return val !== undefined && val.trim().length > 0 ? val : full;
  });
}

function buildStructuredLaunchPrompt(args: {
  plan: ParsedSopRunnerPlan;
  paramValues: Record<string, string>;
  checkedIds: ReadonlySet<string>;
  extraNote: string;
  isZh: boolean;
}): string {
  const { plan, paramValues, checkedIds, extraNote, isZh } = args;
  const lines: string[] = [];

  lines.push(
    isZh
      ? '请严格按照以下 SOP 清单与约束执行任务，并在遇到人工审批闸门时挂起等待确认:'
      : 'Execute the following SOP strictly within its declared constraints, pausing at every human approval gate:',
  );
  lines.push('');
  lines.push(isZh ? `## SOP 概览` : `## SOP Overview`);
  lines.push(`- ${isZh ? '标题' : 'Title'}: ${plan.title}`);
  if (plan.slug) {
    lines.push(`- Slug: ${plan.slug}`);
  }
  if (plan.domain) {
    lines.push(`- ${isZh ? '能力域 / 目标' : 'Domain / Target'}: ${plan.domain}`);
  }
  if (plan.capabilities.length > 0) {
    lines.push(
      `- ${isZh ? '声明能力' : 'Capabilities'}: ${plan.capabilities.join(', ')}`,
    );
  }
  lines.push(
    `- ${isZh ? '步骤与风险统计' : 'Steps & Risk Summary'}: ${plan.estimatedSteps} ${
      isZh ? '步' : 'step(s)'
    } (${plan.approvalStepCount} ${
      isZh ? '审批闸门' : 'approval gate(s)'
    }, ${plan.writeStepCount} ${isZh ? '写操作/命令' : 'write/cmd step(s)'})`,
  );

  if (plan.parameters.length > 0) {
    lines.push('');
    lines.push(isZh ? '## 运行参数' : '## Runtime Parameters');
    for (const param of plan.parameters) {
      const val = (paramValues[param.name] ?? '').trim();
      const displayVal = val || (isZh ? '<未填写>' : '<unset>');
      const labelSuffix =
        param.label && param.label !== param.name ? ` (${param.label})` : '';
      lines.push(`- ${param.name}${labelSuffix}: ${displayVal}`);
    }
  }

  if (plan.steps.length > 0) {
    lines.push('');
    lines.push(isZh ? '## 执行步骤清单' : '## Execution Steps');
    for (const step of plan.steps) {
      const markers: string[] = [];
      if (step.hasApprovalGate) {
        markers.push(isZh ? '人工审批闸门' : 'Approval Gate');
      }
      if (step.hasWriteOperation) {
        markers.push(isZh ? '写操作/命令' : 'Write/Command');
      }
      const markerSuffix =
        markers.length > 0 ? ` [${markers.join(' / ')}]` : '';
      const resolvedStepTitle = interpolateTemplateVars(step.title, paramValues);
      lines.push(`${step.index}. ${resolvedStepTitle}${markerSuffix}`);
    }
  }

  if (plan.checklist.length > 0) {
    const confirmedItems = plan.checklist.filter((c) => checkedIds.has(c.id));
    lines.push('');
    lines.push(
      isZh
        ? `## 前置准备核对 (${confirmedItems.length}/${plan.checklist.length})`
        : `## Pre-Flight Checklist (${confirmedItems.length}/${plan.checklist.length})`,
    );
    for (const item of plan.checklist) {
      const mark = checkedIds.has(item.id) ? '[x]' : '[ ]';
      lines.push(`- ${mark} ${item.label}`);
    }
  }

  const constraintFragments: string[] = [];
  if (plan.allowedDomains.length > 0) {
    constraintFragments.push(
      `${isZh ? '允许域名' : 'allowedDomains'}: ${plan.allowedDomains.join(', ')}`,
    );
  }
  if (plan.maxDurationSec !== null) {
    constraintFragments.push(
      `${isZh ? '最大时长' : 'maxDurationSec'}: ${plan.maxDurationSec}s`,
    );
  }
  if (plan.acceptanceCount > 0) {
    constraintFragments.push(
      `${isZh ? '验收标准' : 'acceptance checks'}: ${plan.acceptanceCount}`,
    );
  }
  if (constraintFragments.length > 0) {
    lines.push('');
    lines.push(
      `- ${isZh ? '约束与验收' : 'Constraints & Acceptance'}: ${constraintFragments.join(' · ')}`,
    );
  }

  const cleanNote = extraNote.trim();
  if (cleanNote) {
    lines.push('');
    lines.push(isZh ? '## 补充执行说明' : '## Additional Execution Note');
    lines.push(cleanNote);
  }

  return lines.join('\n');
}

function buildInitialParamValues(
  parameters: readonly SopRunnerParamSpec[],
  overrides?: Record<string, string | number | boolean>,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const param of parameters) {
    const override = overrides?.[param.name];
    if (override !== undefined) {
      values[param.name] = String(override);
    } else if (param.defaultValue !== undefined) {
      values[param.name] = String(param.defaultValue);
    } else if (param.type === 'boolean') {
      values[param.name] = 'false';
    } else {
      values[param.name] = '';
    }
  }
  return values;
}

function buildWorkbenchStarterUrl(prompt: string, slug?: string): string {
  const qs = new URLSearchParams();
  qs.set('starter', prompt);
  if (slug && slug.trim()) {
    qs.set('sop', slug.trim());
  }
  return `/workbench?${qs.toString()}`;
}

// ============================================================================
// Inner Modal Component
// ============================================================================

type StepRiskFilter = 'all' | 'approval' | 'write';

interface SopInteractiveRunnerModalInnerProps
  extends SopInteractiveRunnerModalProps {
  routerNavigate: NavigateFunction | null;
}

function SopInteractiveRunnerModalInner({
  open,
  onClose,
  markdown,
  frontMatterYaml,
  frontMatterJson,
  bodyMarkdown,
  sop,
  sopId,
  title,
  slug,
  autoValidate = false,
  defaultView = 'checklist',
  width = 1100,
  onLaunchInWorkbench,
  onNavigate,
  initialParams,
  routerNavigate,
}: SopInteractiveRunnerModalInnerProps) {
  const { i18n } = useTranslation();
  const isZh = isZhLocale(i18n.language);
  const copy = COPY_BY_LANG[isZh ? 'zh' : 'en'];
  const { token } = theme.useToken();
  const isDark = isDarkHexColor(token.colorBgContainer);

  const [loadingSop, setLoadingSop] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fetchedSop, setFetchedSop] = useState<Sop | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [viewMode, setViewMode] = useState<SopRunnerViewMode>(defaultView);
  const [stepFilter, setStepFilter] = useState<StepRiskFilter>('all');
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [touchedParams, setTouchedParams] = useState<Record<string, boolean>>({});
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [extraNote, setExtraNote] = useState('');
  const [attemptedLaunch, setAttemptedLaunch] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] =
    useState<ValidateSopResult | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const validateAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      validateAbortRef.current?.abort();
    };
  }, []);

  // Compute inline markdown when directly provided via props or `sop` object.
  const directMarkdown = useMemo(() => {
    if (typeof markdown === 'string' && markdown.trim().length > 0) {
      return markdown;
    }
    if (
      (frontMatterYaml && frontMatterYaml.trim().length > 0) ||
      (frontMatterJson && Object.keys(frontMatterJson).length > 0) ||
      (bodyMarkdown && bodyMarkdown.trim().length > 0)
    ) {
      return assembleSopMarkdown({
        frontMatterYaml,
        frontMatterJson,
        bodyMarkdown,
      });
    }
    if (
      sop &&
      ((sop.frontMatterJson && Object.keys(sop.frontMatterJson).length > 0) ||
        (sop.bodyMarkdown && sop.bodyMarkdown.trim().length > 0))
    ) {
      return assembleSopMarkdown({
        frontMatterJson: sop.frontMatterJson,
        bodyMarkdown: sop.bodyMarkdown,
      });
    }
    return '';
  }, [markdown, frontMatterYaml, frontMatterJson, bodyMarkdown, sop]);

  const effectiveSopId = sopId ?? sop?.id;

  // Fetch SOP via sopsApi.get when opened with only sopId and no direct content.
  useEffect(() => {
    if (!open) return;
    if (directMarkdown.trim().length > 0 || !effectiveSopId) {
      setLoadingSop(false);
      setLoadError(null);
      setFetchedSop(null);
      return;
    }

    let active = true;
    setLoadingSop(true);
    setLoadError(null);

    sopsApi
      .get(effectiveSopId)
      .then((loaded) => {
        if (!active) return;
        setFetchedSop(loaded);
      })
      .catch((err: unknown) => {
        if (!active || isAbortLikeError(err)) return;
        setLoadError(getErrMsg(err, copy.loadErrorTitle));
      })
      .finally(() => {
        if (active) setLoadingSop(false);
      });

    return () => {
      active = false;
    };
  }, [open, directMarkdown, effectiveSopId, reloadNonce, copy.loadErrorTitle]);

  const resolvedMarkdown = useMemo(() => {
    if (directMarkdown.trim().length > 0) return directMarkdown;
    if (fetchedSop) {
      return assembleSopMarkdown({
        frontMatterJson: fetchedSop.frontMatterJson,
        bodyMarkdown: fetchedSop.bodyMarkdown,
      });
    }
    return '';
  }, [directMarkdown, fetchedSop]);

  const resolvedTitle = title ?? sop?.title ?? fetchedSop?.title;
  const resolvedSlug = slug ?? sop?.slug ?? fetchedSop?.slug;

  const plan = useMemo(
    () =>
      parseSopForRunner({
        markdown: resolvedMarkdown,
        fallbackTitle: resolvedTitle,
        fallbackSlug: resolvedSlug,
        copy,
        isZh,
      }),
    [resolvedMarkdown, resolvedTitle, resolvedSlug, copy, isZh],
  );

  // Reset interactive state whenever modal opens or SOP content identity changes.
  const planContentKey = `${open ? '1' : '0'}::${resolvedSlug ?? ''}::${resolvedMarkdown}`;
  const prevPlanKeyRef = useRef<string>('');
  useEffect(() => {
    if (!open) {
      prevPlanKeyRef.current = '';
      validateAbortRef.current?.abort();
      return;
    }
    if (prevPlanKeyRef.current === planContentKey) return;
    prevPlanKeyRef.current = planContentKey;

    setViewMode(defaultView);
    setStepFilter('all');
    setSelectedStepId(plan.steps[0]?.id ?? null);
    setParamValues(buildInitialParamValues(plan.parameters, initialParams));
    setTouchedParams({});
    setCheckedIds(new Set());
    setExtraNote('');
    setAttemptedLaunch(false);
    setCopiedPrompt(false);
    setValidationResult(null);
    setValidationError(null);
  }, [open, planContentKey, defaultView, plan.steps, plan.parameters, initialParams]);

  // Run backend dry-run validation (`POST /api/sop/validate`).
  const runStaticValidate = useCallback(async () => {
    if (!resolvedMarkdown.trim()) return;
    validateAbortRef.current?.abort();
    const controller = new AbortController();
    validateAbortRef.current = controller;
    setValidating(true);
    setValidationError(null);
    try {
      const res = await validateSopMarkdown(
        {
          markdownContent: resolvedMarkdown,
          slug: plan.slug,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setValidationResult(res);
      }
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      setValidationError(getErrMsg(err, 'Validation failed'));
    } finally {
      if (!controller.signal.aborted) {
        setValidating(false);
      }
    }
  }, [resolvedMarkdown, plan.slug]);

  useEffect(() => {
    if (!open || !autoValidate || !resolvedMarkdown.trim()) return;
    void runStaticValidate();
  }, [open, autoValidate, resolvedMarkdown, runStaticValidate]);

  // Compute missing required params & unchecked required checklist items.
  const missingRequiredParams = useMemo(
    () =>
      plan.parameters.filter(
        (p) => p.required && !(paramValues[p.name] ?? '').trim(),
      ),
    [plan.parameters, paramValues],
  );

  const requiredChecklistItems = useMemo(
    () => plan.checklist.filter((item) => item.required),
    [plan.checklist],
  );

  const uncheckedRequiredItems = useMemo(
    () => requiredChecklistItems.filter((item) => !checkedIds.has(item.id)),
    [requiredChecklistItems, checkedIds],
  );

  const isReadyToLaunch =
    resolvedMarkdown.trim().length > 0 &&
    missingRequiredParams.length === 0 &&
    uncheckedRequiredItems.length === 0;

  const pendingBlockerCount =
    missingRequiredParams.length + uncheckedRequiredItems.length;

  const checklistProgressPercent =
    plan.checklist.length > 0
      ? Math.round((checkedIds.size / plan.checklist.length) * 100)
      : 100;

  const livePrompt = useMemo(
    () =>
      buildStructuredLaunchPrompt({
        plan,
        paramValues,
        checkedIds,
        extraNote,
        isZh,
      }),
    [plan, paramValues, checkedIds, extraNote, isZh],
  );

  // Build InteractiveFlowGraph nodes & edges by reusing `parseSopMarkdownToFlow`,
  // enriched with approval/write risk badges so both views share one mental model.
  const flowGraph = useMemo(() => {
    if (!resolvedMarkdown.trim()) {
      return { nodes: [] as FlowNode[], edges: [] };
    }
    const base = parseSopMarkdownToFlow(resolvedMarkdown, validationResult, isZh);
    const stepById = new Map(plan.steps.map((s) => [s.id, s]));

    const enrichedNodes: FlowNode[] = base.nodes.map((node) => {
      const matchedStep = stepById.get(node.id);
      if (!matchedStep) return node;
      const meta: Record<string, string | number | boolean | null | undefined> = {
        ...(node.meta ?? {}),
      };
      if (matchedStep.hasApprovalGate) {
        meta.approvalGate = isZh ? '人工审批闸门' : 'Human Approval Gate';
      }
      if (matchedStep.hasWriteOperation) {
        meta.writeSignals = matchedStep.writeMatches.join(', ');
      }
      return {
        ...node,
        kind: matchedStep.hasApprovalGate ? 'approval' : node.kind,
        badge:
          matchedStep.hasWriteOperation && !node.badge
            ? isZh
              ? '写操作'
              : 'Write'
            : node.badge,
        meta,
      };
    });

    return { nodes: enrichedNodes, edges: base.edges };
  }, [resolvedMarkdown, validationResult, isZh, plan.steps]);

  const filteredSteps = useMemo(() => {
    if (stepFilter === 'approval') {
      return plan.steps.filter((s) => s.hasApprovalGate);
    }
    if (stepFilter === 'write') {
      return plan.steps.filter((s) => s.hasWriteOperation);
    }
    return plan.steps;
  }, [plan.steps, stepFilter]);

  const handleParamChange = useCallback((name: string, value: string) => {
    setParamValues((prev) => ({ ...prev, [name]: value }));
    setTouchedParams((prev) => ({ ...prev, [name]: true }));
  }, []);

  const handleResetParams = useCallback(() => {
    setParamValues(buildInitialParamValues(plan.parameters, initialParams));
    setTouchedParams({});
  }, [plan.parameters, initialParams]);

  const handleToggleChecklistItem = useCallback((id: string, checked: boolean) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const handleToggleAllChecklist = useCallback(() => {
    if (checkedIds.size >= plan.checklist.length) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(plan.checklist.map((item) => item.id)));
    }
  }, [checkedIds.size, plan.checklist]);

  const handleCopyPrompt = useCallback(async () => {
    if (!livePrompt) return;
    const ok = await copyText(livePrompt);
    if (ok) {
      setCopiedPrompt(true);
      message.success(copy.copySuccessToast);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedPrompt(false);
      }, 2000);
    } else {
      message.error(copy.copyErrorToast);
    }
  }, [livePrompt, copy.copySuccessToast, copy.copyErrorToast]);

  const handleLaunch = useCallback(() => {
    setAttemptedLaunch(true);
    if (!isReadyToLaunch) {
      message.warning(copy.launchBlockedToast);
      return;
    }

    const normalizedParams: Record<string, string> = {};
    for (const p of plan.parameters) {
      normalizedParams[p.name] = (paramValues[p.name] ?? '').trim();
    }

    if (onLaunchInWorkbench) {
      onLaunchInWorkbench(livePrompt, normalizedParams);
      return;
    }

    const targetUrl = buildWorkbenchStarterUrl(livePrompt, plan.slug);
    message.success(copy.launchSuccessToast);
    if (onNavigate) {
      onNavigate(targetUrl);
    } else if (routerNavigate) {
      routerNavigate(targetUrl);
    } else if (typeof window !== 'undefined') {
      window.location.assign(targetUrl);
    }
    onClose();
  }, [
    isReadyToLaunch,
    copy.launchBlockedToast,
    copy.launchSuccessToast,
    plan.parameters,
    plan.slug,
    paramValues,
    onLaunchInWorkbench,
    livePrompt,
    onNavigate,
    routerNavigate,
    onClose,
  ]);

  // Theme-aware surface colors (light/dark adaptive)
  const approvalSurface = isDark ? 'rgba(245, 158, 11, 0.14)' : '#fffbeb';
  const approvalBorder = isDark ? 'rgba(251, 191, 36, 0.55)' : '#f59e0b';
  const writeSurface = isDark ? 'rgba(239, 68, 68, 0.12)' : '#fff2f0';
  const writeBorder = isDark ? 'rgba(248, 113, 113, 0.55)' : '#ff7875';
  const cardSurface = token.colorBgContainer;
  const subtleSurface = token.colorFillQuaternary;

  const categoryTagMeta = (
    category: SopRunnerChecklistItem['category'],
  ): { color: string; label: string } => {
    switch (category) {
      case 'capability':
        return { color: 'blue', label: copy.checklistCatCapability };
      case 'approval':
        return { color: 'gold', label: copy.checklistCatApproval };
      case 'write':
        return { color: 'volcano', label: copy.checklistCatWrite };
      case 'constraint':
        return { color: 'purple', label: copy.checklistCatConstraint };
      case 'prerequisite':
      default:
        return { color: 'default', label: copy.checklistCatPrerequisite };
    }
  };

  const renderStepCard = (step: SopRunnerStepItem) => {
    const isSelected = selectedStepId === step.id;
    let bg = cardSurface;
    let borderStyle = `1px solid ${isSelected ? token.colorPrimary : token.colorBorderSecondary}`;
    let leftBarColor = isSelected ? token.colorPrimary : token.colorBorder;

    if (step.hasApprovalGate && step.hasWriteOperation) {
      bg = approvalSurface;
      borderStyle = `1px dashed ${writeBorder}`;
      leftBarColor = approvalBorder;
    } else if (step.hasApprovalGate) {
      bg = approvalSurface;
      borderStyle = `1px dashed ${approvalBorder}`;
      leftBarColor = approvalBorder;
    } else if (step.hasWriteOperation) {
      bg = writeSurface;
      borderStyle = `1px solid ${writeBorder}`;
      leftBarColor = writeBorder;
    }

    const cardStyle: CSSProperties = {
      padding: '10px 12px',
      borderRadius: 8,
      background: bg,
      border: borderStyle,
      borderLeft: `4px solid ${leftBarColor}`,
      cursor: 'pointer',
      transition: 'border-color 150ms ease, background-color 150ms ease',
    };

    const resolvedRaw = interpolateTemplateVars(step.rawText, paramValues);

    return (
      <div
        key={step.id}
        role="button"
        tabIndex={0}
        data-testid={`sop-runner-step-${step.index}`}
        data-has-approval={step.hasApprovalGate ? 'true' : 'false'}
        data-has-write={step.hasWriteOperation ? 'true' : 'false'}
        onClick={() => setSelectedStepId(step.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setSelectedStepId(step.id);
          }
        }}
        style={cardStyle}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Space size={6} wrap align="center">
            <Tag
              color={
                step.hasApprovalGate
                  ? 'gold'
                  : step.hasWriteOperation
                    ? 'volcano'
                    : 'blue'
              }
              style={{
                marginInlineEnd: 0,
                fontFamily: FONT_STACKS.mono,
                fontWeight: 600,
              }}
            >
              {`#${step.index}`}
            </Tag>
            <Text strong style={{ fontSize: 13 }}>
              {interpolateTemplateVars(step.title, paramValues)}
            </Text>
          </Space>

          <Space size={4} wrap>
            {step.hasApprovalGate ? (
              <Tooltip title={copy.approvalHighlightHint}>
                <Tag
                  color="gold"
                  icon={<AuditOutlined />}
                  data-testid={`sop-runner-step-${step.index}-approval-tag`}
                  style={{ marginInlineEnd: 0, fontWeight: 500 }}
                >
                  {copy.approvalBadge}
                </Tag>
              </Tooltip>
            ) : null}
            {step.hasWriteOperation ? (
              <Tooltip
                title={copy.writeHighlightHint(step.writeMatches.join(', '))}
              >
                <Tag
                  color="volcano"
                  icon={<CodeOutlined />}
                  data-testid={`sop-runner-step-${step.index}-write-tag`}
                  style={{ marginInlineEnd: 0, fontWeight: 500 }}
                >
                  {copy.writeBadge}
                </Tag>
              </Tooltip>
            ) : null}
            <Tag
              style={{
                marginInlineEnd: 0,
                fontFamily: FONT_STACKS.mono,
                fontSize: 11,
              }}
            >
              {copy.stepLineRange(step.lineStart, step.lineEnd)}
            </Tag>
          </Space>
        </div>

        {step.summary && !isSelected ? (
          <Text
            type="secondary"
            ellipsis
            style={{ display: 'block', marginTop: 6, fontSize: 12 }}
          >
            {interpolateTemplateVars(step.summary, paramValues)}
          </Text>
        ) : null}

        {isSelected ? (
          <div style={{ marginTop: 8 }}>
            <pre
              style={{
                margin: 0,
                padding: '8px 10px',
                borderRadius: 6,
                background: token.colorBgElevated,
                border: `1px solid ${token.colorBorderSecondary}`,
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: 160,
                overflowY: 'auto',
                color: token.colorText,
              }}
            >
              {resolvedRaw}
            </pre>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginTop: 6,
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Space size={4} wrap>
                {step.codeLangs.map((lang) => (
                  <Tag
                    key={lang}
                    style={{
                      marginInlineEnd: 0,
                      fontFamily: FONT_STACKS.mono,
                      fontSize: 11,
                    }}
                  >
                    {lang}
                  </Tag>
                ))}
                {step.writeMatches.slice(0, 3).map((sig) => (
                  <Tag
                    key={sig}
                    color="red"
                    style={{ marginInlineEnd: 0, fontSize: 11 }}
                  >
                    {sig}
                  </Tag>
                ))}
              </Space>
              <Button
                type="link"
                size="small"
                icon={<ApartmentOutlined />}
                style={{ paddingInline: 4 }}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedStepId(step.id);
                  setViewMode('flow');
                }}
              >
                {copy.stepInspectFlowBtn}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  const renderParamField = (param: SopRunnerParamSpec) => {
    const val = paramValues[param.name] ?? '';
    const isEmpty = val.trim().length === 0;
    const showRequiredError =
      param.required && isEmpty && (attemptedLaunch || touchedParams[param.name]);

    return (
      <div
        key={param.name}
        data-testid={`sop-runner-param-field-${param.name}`}
        style={{
          padding: '10px 12px',
          borderRadius: 8,
          background: showRequiredError ? writeSurface : cardSurface,
          border: `1px solid ${
            showRequiredError ? token.colorError : token.colorBorderSecondary
          }`,
          transition: 'border-color 150ms ease, background-color 150ms ease',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 6,
            marginBottom: 6,
            flexWrap: 'wrap',
          }}
        >
          <Space size={6} wrap align="center">
            <label
              htmlFor={`sop-runner-input-${param.name}`}
              style={{ fontWeight: 600, fontSize: 13, color: token.colorText }}
            >
              {param.required ? (
                <span
                  aria-hidden="true"
                  style={{ color: token.colorError, marginInlineEnd: 4 }}
                >
                  *
                </span>
              ) : null}
              {param.label || param.name}
            </label>
            {param.label && param.label !== param.name ? (
              <Text
                code
                style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}
              >
                {param.name}
              </Text>
            ) : null}
          </Space>

          <Space size={4}>
            {param.source === 'template' ? (
              <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.paramFromTemplateTag}
              </Tag>
            ) : null}
            <Tag
              color={param.required ? 'error' : 'default'}
              style={{ marginInlineEnd: 0, fontSize: 11 }}
            >
              {param.required ? copy.paramRequiredBadge : copy.paramOptionalBadge}
            </Tag>
          </Space>
        </div>

        {param.description ? (
          <Text
            type="secondary"
            style={{ display: 'block', fontSize: 12, marginBottom: 6 }}
          >
            {param.description}
          </Text>
        ) : null}

        {param.type === 'enum' && param.options && param.options.length > 0 ? (
          <Select
            id={`sop-runner-input-${param.name}`}
            data-testid={`sop-runner-input-${param.name}`}
            style={{ width: '100%' }}
            value={val || undefined}
            status={showRequiredError ? 'error' : undefined}
            placeholder={param.placeholder || copy.paramPlaceholder(param.name)}
            allowClear={!param.required}
            options={param.options.map((opt) => ({ label: opt, value: opt }))}
            onChange={(nextVal) =>
              handleParamChange(param.name, nextVal ? String(nextVal) : '')
            }
          />
        ) : param.type === 'boolean' ? (
          <Space size={8} align="center">
            <Switch
              id={`sop-runner-input-${param.name}`}
              data-testid={`sop-runner-input-${param.name}`}
              checked={val.toLowerCase() === 'true'}
              onChange={(checked) =>
                handleParamChange(param.name, checked ? 'true' : 'false')
              }
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {val.toLowerCase() === 'true'
                ? copy.paramBooleanOn
                : copy.paramBooleanOff}
            </Text>
          </Space>
        ) : param.type === 'multiline' ? (
          <Input.TextArea
            id={`sop-runner-input-${param.name}`}
            data-testid={`sop-runner-input-${param.name}`}
            value={val}
            status={showRequiredError ? 'error' : undefined}
            autoSize={{ minRows: 2, maxRows: 4 }}
            placeholder={param.placeholder || copy.paramPlaceholder(param.name)}
            onChange={(e) => handleParamChange(param.name, e.target.value)}
          />
        ) : (
          <Input
            id={`sop-runner-input-${param.name}`}
            data-testid={`sop-runner-input-${param.name}`}
            type={param.type === 'number' ? 'number' : 'text'}
            value={val}
            status={showRequiredError ? 'error' : undefined}
            allowClear
            placeholder={param.placeholder || copy.paramPlaceholder(param.name)}
            onChange={(e) => handleParamChange(param.name, e.target.value)}
          />
        )}

        {showRequiredError ? (
          <Text
            type="danger"
            data-testid={`sop-runner-param-error-${param.name}`}
            style={{ display: 'block', marginTop: 4, fontSize: 12 }}
          >
            {copy.paramMissingError(param.label || param.name)}
          </Text>
        ) : null}
      </div>
    );
  };

  const validationStatusTag = useMemo(() => {
    if (!validationResult) return null;
    if (!validationResult.valid) {
      return (
        <Tag
          color="error"
          icon={<ExclamationCircleOutlined />}
          data-testid="sop-runner-static-validate-badge"
          style={{ marginInlineEnd: 0 }}
        >
          {copy.staticValidateFail(
            validationResult.errors.length,
            validationResult.warnings.length,
          )}
        </Tag>
      );
    }
    if (validationResult.warnings.length > 0) {
      return (
        <Tag
          color="warning"
          icon={<WarningOutlined />}
          data-testid="sop-runner-static-validate-badge"
          style={{ marginInlineEnd: 0 }}
        >
          {copy.staticValidateWarn(validationResult.warnings.length)}
        </Tag>
      );
    }
    return (
      <Tag
        color="success"
        icon={<CheckCircleOutlined />}
        data-testid="sop-runner-static-validate-badge"
        style={{ marginInlineEnd: 0 }}
      >
        {copy.staticValidatePass}
      </Tag>
    );
  }, [validationResult, copy]);

  const hasContent = resolvedMarkdown.trim().length > 0;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={width}
      destroyOnHidden
      style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
      styles={{
        body: {
          paddingTop: 10,
          maxHeight: 'calc(100vh - 190px)',
          overflowY: 'auto',
        },
      }}
      title={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Space size={8} wrap align="center">
            <PlayCircleOutlined style={{ color: token.colorPrimary, fontSize: 18 }} />
            <span>{copy.modalTitle}</span>
            {plan.slug ? (
              <Tag
                color="blue"
                data-testid="sop-runner-slug-tag"
                style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
              >
                {plan.slug}
              </Tag>
            ) : null}
          </Space>
          <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
            {copy.modalSubtitle}
          </Text>
        </div>
      }
      footer={
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div>
            {hasContent ? (
              isReadyToLaunch ? (
                <Tag
                  color="success"
                  icon={<CheckCircleFilled />}
                  data-testid="sop-runner-footer-status"
                  style={{ marginInlineEnd: 0 }}
                >
                  {copy.footerReadyPill}
                </Tag>
              ) : (
                <Tag
                  color="warning"
                  icon={<ExclamationCircleOutlined />}
                  data-testid="sop-runner-footer-status"
                  style={{ marginInlineEnd: 0 }}
                >
                  {copy.footerPendingPill(pendingBlockerCount)}
                </Tag>
              )
            ) : null}
          </div>

          <Space size={8}>
            <Button onClick={onClose} data-testid="sop-runner-cancel-btn">
              {copy.cancelBtn}
            </Button>
            <Button
              type="primary"
              icon={<RocketOutlined />}
              disabled={!hasContent || loadingSop}
              onClick={handleLaunch}
              data-testid="sop-runner-launch-btn"
            >
              {copy.launchBtn}
            </Button>
          </Space>
        </div>
      }
    >
      <div
        data-testid="sop-interactive-runner-modal"
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        {loadingSop ? (
          <div
            data-testid="sop-runner-loading"
            style={{
              minHeight: 240,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
            }}
          >
            <Spin size="large" />
            <Text type="secondary">{copy.loadingSop}</Text>
          </div>
        ) : loadError ? (
          <Alert
            type="error"
            showIcon
            data-testid="sop-runner-load-error"
            title={copy.loadErrorTitle}
            description={loadError}
            action={
              <Button
                size="small"
                icon={<ReloadOutlined />}
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                {copy.retryBtn}
              </Button>
            }
          />
        ) : !hasContent ? (
          <div data-testid="sop-runner-empty" style={{ padding: '40px 0' }}>
            <Empty
              description={
                <Space orientation="vertical" size={4}>
                  <Text strong>{copy.emptyTitle}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.emptyDesc}
                  </Text>
                </Space>
              }
            />
          </div>
        ) : (
          <>
            {/* Top Toolbar: SOP Frontmatter Metadata Summary + View Toggle + Static Dry-Run */}
            <div
              data-testid="sop-runner-meta-bar"
              style={{
                padding: '12px 14px',
                borderRadius: 10,
                background: subtleSurface,
                border: `1px solid ${token.colorBorderSecondary}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <Space size={8} wrap align="center">
                  <FileTextOutlined style={{ color: token.colorPrimary }} />
                  <Text
                    strong
                    data-testid="sop-runner-title"
                    style={{ fontSize: 15 }}
                  >
                    {plan.title}
                  </Text>
                  {plan.domain ? (
                    <Tag
                      color="geekblue"
                      data-testid="sop-runner-domain-tag"
                      style={{ marginInlineEnd: 0 }}
                    >
                      {`${copy.metaDomain}: ${plan.domain}`}
                    </Tag>
                  ) : null}
                  {plan.targetRuntime ? (
                    <Tag
                      style={{
                        marginInlineEnd: 0,
                        fontFamily: FONT_STACKS.mono,
                      }}
                    >
                      {plan.targetRuntime}
                    </Tag>
                  ) : null}
                </Space>

                <Space size={8} wrap align="center">
                  {validationStatusTag}
                  <Tooltip title={copy.staticValidateTooltip}>
                    <Button
                      size="small"
                      icon={<SafetyCertificateOutlined />}
                      loading={validating}
                      onClick={() => void runStaticValidate()}
                      data-testid="sop-runner-static-validate-btn"
                    >
                      {copy.staticValidateBtn}
                    </Button>
                  </Tooltip>
                  <Segmented<SopRunnerViewMode>
                    size="small"
                    value={viewMode}
                    onChange={(next) => setViewMode(next)}
                    data-testid="sop-runner-view-toggle"
                    options={[
                      {
                        value: 'checklist',
                        label: (
                          <Space size={4}>
                            <UnorderedListOutlined />
                            <span>{copy.viewChecklist}</span>
                          </Space>
                        ),
                      },
                      {
                        value: 'flow',
                        label: (
                          <Space size={4}>
                            <ApartmentOutlined />
                            <span>{copy.viewFlow}</span>
                          </Space>
                        ),
                      },
                    ]}
                  />
                </Space>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <Space size={6} wrap align="center">
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.metaCapabilities}
                  </Text>
                  {plan.capabilities.length > 0 ? (
                    plan.capabilities.map((cap) => (
                      <Tag
                        key={cap}
                        color="cyan"
                        data-testid={`sop-runner-cap-${cap}`}
                        style={{
                          marginInlineEnd: 0,
                          fontFamily: FONT_STACKS.mono,
                        }}
                      >
                        {cap}
                      </Tag>
                    ))
                  ) : (
                    <Tag style={{ marginInlineEnd: 0 }}>
                      {copy.metaNoCapabilities}
                    </Tag>
                  )}
                </Space>

                <Space size={6} wrap align="center">
                  <Tag
                    color="blue"
                    icon={<SettingOutlined />}
                    data-testid="sop-runner-params-count"
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.metaParamsCount(
                      plan.parameters.length,
                      plan.parameters.filter((p) => p.required).length,
                    )}
                  </Tag>
                  <Tag
                    data-testid="sop-runner-steps-count"
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.metaStepsCount(plan.estimatedSteps)}
                  </Tag>
                  {plan.estimatedDurationLabel ? (
                    <Tag
                      icon={<ClockCircleOutlined />}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {copy.metaDuration(plan.estimatedDurationLabel)}
                    </Tag>
                  ) : null}
                  {plan.approvalStepCount > 0 ? (
                    <Tag
                      color="gold"
                      icon={<AuditOutlined />}
                      data-testid="sop-runner-approval-count"
                      style={{ marginInlineEnd: 0 }}
                    >
                      {copy.metaApprovalBadge(plan.approvalStepCount)}
                    </Tag>
                  ) : null}
                  {plan.writeStepCount > 0 ? (
                    <Tag
                      color="volcano"
                      icon={<ThunderboltOutlined />}
                      data-testid="sop-runner-write-count"
                      style={{ marginInlineEnd: 0 }}
                    >
                      {copy.metaWriteBadge(plan.writeStepCount)}
                    </Tag>
                  ) : null}
                </Space>
              </div>
            </div>

            {plan.frontMatterFallback ? (
              <Alert
                type="warning"
                showIcon
                title={copy.frontmatterFallbackWarn}
                data-testid="sop-runner-frontmatter-fallback-alert"
              />
            ) : null}

            {validationError ? (
              <Alert
                type="warning"
                showIcon
                title={validationError}
                data-testid="sop-runner-validate-error"
              />
            ) : null}

            {/* View Mode 1: Interactive Execution Checklist + Dynamic Parameters + Prompt Preview */}
            {viewMode === 'checklist' ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))',
                  gap: 14,
                  alignItems: 'start',
                }}
              >
                {/* Left Column: Steps Risk List + Interactive Pre-Flight Checklist */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {/* Steps Section */}
                  <section
                    data-testid="sop-runner-steps-section"
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: subtleSurface,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <Text strong style={{ fontSize: 13 }}>
                        {copy.stepsSectionTitle}
                      </Text>
                      <Segmented<StepRiskFilter>
                        size="small"
                        value={stepFilter}
                        onChange={(next) => setStepFilter(next)}
                        data-testid="sop-runner-step-filter"
                        options={[
                          {
                            value: 'all',
                            label: copy.filterAll(plan.steps.length),
                          },
                          {
                            value: 'approval',
                            label: copy.filterApproval(plan.approvalStepCount),
                          },
                          {
                            value: 'write',
                            label: copy.filterWrite(plan.writeStepCount),
                          },
                        ]}
                      />
                    </div>

                    {filteredSteps.length === 0 ? (
                      <Text
                        type="secondary"
                        style={{ fontSize: 12, padding: '12px 4px' }}
                      >
                        {copy.stepEmptyFilter}
                      </Text>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                          maxHeight: 340,
                          overflowY: 'auto',
                          paddingRight: 2,
                        }}
                      >
                        {filteredSteps.map(renderStepCard)}
                      </div>
                    )}
                  </section>

                  {/* Pre-Flight Interactive Checklist Section */}
                  <section
                    data-testid="sop-runner-checklist-section"
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: subtleSurface,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <Space size={8} align="center">
                        <Text strong style={{ fontSize: 13 }}>
                          {copy.checklistSectionTitle}
                        </Text>
                        <Badge
                          count={copy.checklistProgress(
                            checkedIds.size,
                            plan.checklist.length,
                          )}
                          color={
                            uncheckedRequiredItems.length === 0
                              ? SEMANTIC_COLORS.success
                              : SEMANTIC_COLORS.warning
                          }
                        />
                      </Space>
                      <Button
                        size="small"
                        type="link"
                        onClick={handleToggleAllChecklist}
                        data-testid="sop-runner-check-all-btn"
                        style={{ paddingInline: 4 }}
                      >
                        {checkedIds.size >= plan.checklist.length
                          ? copy.uncheckAllBtn
                          : copy.checkAllBtn}
                      </Button>
                    </div>

                    <Progress
                      percent={checklistProgressPercent}
                      size="small"
                      showInfo={false}
                      strokeColor={
                        uncheckedRequiredItems.length === 0
                          ? SEMANTIC_COLORS.success
                          : token.colorPrimary
                      }
                    />

                    <div
                      style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                    >
                      {plan.checklist.map((item) => {
                        const checked = checkedIds.has(item.id);
                        const cat = categoryTagMeta(item.category);
                        const highlightUnchecked =
                          attemptedLaunch && item.required && !checked;

                        return (
                          <div
                            key={item.id}
                            data-testid={`sop-runner-check-row-${item.id}`}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 8,
                              background: highlightUnchecked
                                ? writeSurface
                                : cardSurface,
                              border: `1px solid ${
                                highlightUnchecked
                                  ? token.colorError
                                  : checked
                                    ? token.colorSuccessBorder
                                    : token.colorBorderSecondary
                              }`,
                              transition:
                                'border-color 150ms ease, background-color 150ms ease',
                            }}
                          >
                            <Checkbox
                              checked={checked}
                              data-testid={`sop-runner-check-${item.id}`}
                              onChange={(e) =>
                                handleToggleChecklistItem(
                                  item.id,
                                  e.target.checked,
                                )
                              }
                            >
                              <Space size={6} wrap align="center">
                                <Text
                                  style={{
                                    fontSize: 13,
                                    textDecoration: checked
                                      ? 'line-through'
                                      : 'none',
                                    color: checked
                                      ? token.colorTextSecondary
                                      : token.colorText,
                                  }}
                                >
                                  {item.label}
                                </Text>
                                <Tag
                                  color={cat.color}
                                  style={{ marginInlineEnd: 0, fontSize: 11 }}
                                >
                                  {cat.label}
                                </Tag>
                                {item.required ? (
                                  <Tag
                                    color="error"
                                    style={{ marginInlineEnd: 0, fontSize: 11 }}
                                  >
                                    {copy.checklistRequiredTag}
                                  </Tag>
                                ) : null}
                              </Space>
                            </Checkbox>
                            {item.detail ? (
                              <Text
                                type="secondary"
                                style={{
                                  display: 'block',
                                  marginLeft: 24,
                                  marginTop: 2,
                                  fontSize: 11,
                                }}
                              >
                                {item.detail}
                              </Text>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>

                    {/* Readiness Validation Banner */}
                    <Alert
                      type={
                        isReadyToLaunch
                          ? 'success'
                          : attemptedLaunch
                            ? 'error'
                            : 'info'
                      }
                      showIcon
                      data-testid="sop-runner-validation-alert"
                      title={
                        isReadyToLaunch
                          ? copy.readinessReadyTitle
                          : copy.readinessBlockedTitle(
                              missingRequiredParams.length,
                              uncheckedRequiredItems.length,
                            )
                      }
                      description={
                        isReadyToLaunch ? undefined : (
                          <Space orientation="vertical" size={2}>
                            {missingRequiredParams.length > 0 ? (
                              <Text style={{ fontSize: 12 }}>
                                {copy.readinessMissingParams(
                                  missingRequiredParams
                                    .map((p) => p.label || p.name)
                                    .join(', '),
                                )}
                              </Text>
                            ) : null}
                            {uncheckedRequiredItems.length > 0 ? (
                              <Text style={{ fontSize: 12 }}>
                                {copy.readinessMissingChecks(
                                  uncheckedRequiredItems.length,
                                )}
                              </Text>
                            ) : null}
                          </Space>
                        )
                      }
                    />
                  </section>
                </div>

                {/* Right Column: Dynamic Parameter Form + Live Launch Prompt Preview */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {/* Dynamic Parameter Form */}
                  <section
                    data-testid="sop-runner-params-section"
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: subtleSurface,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <Text strong style={{ fontSize: 13 }}>
                        {copy.paramsSectionTitle}
                      </Text>
                      {plan.parameters.length > 0 ? (
                        <Button
                          size="small"
                          type="link"
                          icon={<ReloadOutlined />}
                          onClick={handleResetParams}
                          data-testid="sop-runner-reset-params-btn"
                          style={{ paddingInline: 4 }}
                        >
                          {copy.paramsResetBtn}
                        </Button>
                      ) : null}
                    </div>

                    {plan.parameters.length === 0 ? (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.paramsEmptyHint}
                      </Text>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        {plan.parameters.map(renderParamField)}
                      </div>
                    )}

                    <Divider style={{ margin: '4px 0' }} />

                    <div>
                      <label
                        htmlFor="sop-runner-extra-note"
                        style={{
                          display: 'block',
                          fontSize: 12,
                          fontWeight: 500,
                          marginBottom: 4,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {copy.extraNoteLabel}
                      </label>
                      <Input.TextArea
                        id="sop-runner-extra-note"
                        data-testid="sop-runner-extra-note"
                        value={extraNote}
                        autoSize={{ minRows: 2, maxRows: 3 }}
                        placeholder={copy.extraNotePlaceholder}
                        onChange={(e) => setExtraNote(e.target.value)}
                      />
                    </div>
                  </section>

                  {/* Live Structured Launch Prompt Preview */}
                  <section
                    data-testid="sop-runner-prompt-section"
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: subtleSurface,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <Space size={6} align="center">
                        <Text strong style={{ fontSize: 13 }}>
                          {copy.promptPreviewTitle}
                        </Text>
                        <Tag
                          style={{
                            marginInlineEnd: 0,
                            fontFamily: FONT_STACKS.mono,
                            fontSize: 11,
                          }}
                        >
                          {copy.promptChars(livePrompt.length)}
                        </Tag>
                      </Space>
                      <Button
                        size="small"
                        icon={copiedPrompt ? <CheckOutlined /> : <CopyOutlined />}
                        type={copiedPrompt ? 'default' : 'primary'}
                        ghost={!copiedPrompt}
                        onClick={() => void handleCopyPrompt()}
                        data-testid="sop-runner-copy-prompt-btn"
                      >
                        {copiedPrompt ? copy.copiedBtn : copy.copyPromptBtn}
                      </Button>
                    </div>

                    <Paragraph
                      style={{ marginBottom: 0 }}
                    >
                      <pre
                        data-testid="sop-runner-prompt-preview"
                        style={{
                          margin: 0,
                          padding: '10px 12px',
                          borderRadius: 8,
                          background: cardSurface,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          fontFamily: FONT_STACKS.mono,
                          fontSize: 12,
                          lineHeight: 1.55,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          maxHeight: 280,
                          overflowY: 'auto',
                          color: token.colorText,
                        }}
                      >
                        {livePrompt}
                      </pre>
                    </Paragraph>
                  </section>
                </div>
              </div>
            ) : (
              /* View Mode 2: Interactive Visual Flow Preview (reusing InteractiveFlowGraph) */
              <div
                data-testid="sop-runner-flow-view"
                style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: subtleSurface,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <Space size={8} wrap>
                    <Tag color="gold" icon={<AuditOutlined />} style={{ marginInlineEnd: 0 }}>
                      {copy.flowLegendApproval}
                    </Tag>
                    <Tag color="volcano" icon={<CodeOutlined />} style={{ marginInlineEnd: 0 }}>
                      {copy.flowLegendWrite}
                    </Tag>
                  </Space>
                  <Button
                    size="small"
                    icon={<UnorderedListOutlined />}
                    onClick={() => setViewMode('checklist')}
                    data-testid="sop-runner-flow-back-btn"
                  >
                    {copy.flowBackBtn}
                  </Button>
                </div>

                <InteractiveFlowGraph
                  nodes={flowGraph.nodes}
                  edges={flowGraph.edges}
                  title={copy.flowTitle}
                  height={440}
                  selectedNodeId={selectedStepId}
                  onSelectNode={(node) => setSelectedStepId(node?.id ?? null)}
                  emptyText={copy.flowEmptyText}
                  showInspector
                  showToolbar
                />
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

// ============================================================================
// Router-Safe Public Wrapper
// ============================================================================

function SopRunnerRouterBridge({
  children,
}: {
  children: (navigate: NavigateFunction) => ReactNode;
}) {
  const navigate = useNavigate();
  return <>{children(navigate)}</>;
}

export function SopInteractiveRunnerModal(
  props: SopInteractiveRunnerModalProps,
) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <SopRunnerRouterBridge>
        {(navigate) => (
          <SopInteractiveRunnerModalInner
            {...props}
            routerNavigate={navigate}
          />
        )}
      </SopRunnerRouterBridge>
    );
  }
  return <SopInteractiveRunnerModalInner {...props} routerNavigate={null} />;
}

export default SopInteractiveRunnerModal;
