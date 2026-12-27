// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2058 > 900、SopStepDebuggerDrawer@L395 函数体 1836 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Declarative SOP Parameterized Launch, Static Validator & Single-Step Dry-Run Debugger Drawer.
 *
 * Connects to backend `@Controller('sop-step-debug')`:
 *  1. `GET  /sop-step-debug/:sopId/schema`        -> Parameterized Launch Form (Tab 1)
 *  2. `POST /sop-step-debug/validate-markdown`    -> Static SOP Validator (Tab 2)
 *  3. `POST /sop-step-debug/:sopId/debug-step`    -> Isolated Single-Step Dry-Run Debugger (Tab 3)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Collapse,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Segmented,
  Select,
  Skeleton,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  AimOutlined,
  BugOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FormatPainterOutlined,
  KeyOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SlidersOutlined,
  ThunderboltOutlined,
  UndoOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  debugSopStep,
  getSopStepDebugSchema,
  validateSopMarkdownStatic,
} from '../../api/sopStepDebug';
import StateError from '../../components/StateError';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatLatencyMs } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  buildInitialParamValues,
  buildLaunchParamsPayload,
  buildNormalizedFindings,
  buildSampleMockUpstream,
  buildSampleOutputFromSchema,
  isRefParamType,
  isSelectParamType,
  parseJsonObjectStrict,
  parseOptionalJsonValue,
  resolveTemplatePreview,
  validateParamValues,
  type DebugSopStepResponse,
  type SopDiagnosticCategory,
  type SopParamFieldError,
  type SopParameterDef,
  type SopStaticDiagnosticSeverity,
  type SopStepDebugSchemaResponse,
  type SopStepDebuggerDrawerProps,
  type SopStepDebuggerTabKey,
  type SopValidatorFinding,
  type ValidateSopMarkdownResponse,
} from './sopStepDebugTypes';
import './sop-step-debugger.css';

const { Text } = Typography;

// ── Built-in bilingual dictionary [zh, en] (zero unregistered t() keys) ──────

const COPY = {
  drawerTitle: ['SOP 参数启动与单步调试', 'SOP Launch, Validator & Step Debugger'],
  drawerSubtitle: ['声明式契约校验 · 零变更干跑', 'Declarative Contract & Dry-Run'],
  refreshSchemaBtn: ['刷新契约', 'Refresh Schema'],
  noSopSelected: ['未指定 SOP，无法加载契约与步骤。', 'No SOP selected to inspect.'],
  schemaLoadFailed: ['加载 SOP 契约与步骤失败', 'Failed to load SOP schema and steps'],
  validatorLoadFailed: ['静态校验执行失败', 'Static validation failed'],
  debugRunFailed: ['单步干跑调试失败', 'Single-step dry-run failed'],

  tabParams: ['参数化启动', 'Parameterized Launch'],
  tabValidator: ['静态校验器', 'Static Validator'],
  tabDebugger: ['单步干跑调试', 'Single-Step Debugger'],

  metaSteps: ['{{count}} 个步骤', '{{count}} Steps'],
  metaParams: ['{{count}} 个参数', '{{count}} Params'],
  metaGates: ['{{count}} 个门禁', '{{count}} Gates'],
  metaVersion: ['版本 {{ver}}', 'v{{ver}}'],
  metaDraft: ['草稿', 'Draft'],
  metaFetchedAt: ['同步于 {{time}}', 'Synced {{time}}'],

  // Tab 1: Parameterized Launch Form
  paramsFormTitle: ['启动参数表单', 'Launch Parameters Form'],
  paramsFormSub: [
    '根据 SOP 声明式契约动态渲染类型控件与校验规则，支持一键校验、复制或导出启动参数 JSON。',
    'Dynamically rendered typed inputs from SOP schema with validation, live preview, and JSON export.',
  ],
  paramsEmpty: [
    '当前 SOP 未声明启动参数，可直接进入静态校验或单步调试。',
    'This SOP declares no launch parameters. You can proceed to static validation or step debugging.',
  ],
  paramDefaultTag: ['默认: {{val}}', 'Default: {{val}}'],
  paramRefHint: [
    '仅填写环境键或凭据引用名（如 ENV_KEY / secret://...），切勿填明文密钥。',
    'Enter an environment key or secret reference (e.g. ENV_KEY / secret://...), never raw secrets.',
  ],
  paramBoolOn: ['已开启 (true)', 'Enabled (true)'],
  paramBoolOff: ['已关闭 (false)', 'Disabled (false)'],
  paramSelectPlaceholder: ['请选择选项', 'Select an option'],
  paramNumberPlaceholder: ['请输入数值', 'Enter a number'],
  paramTextPlaceholder: ['请输入 {{name}}', 'Enter {{name}}'],
  paramErrRequired: ['此参数为必填项', 'This parameter is required'],
  paramErrNumber: ['请输入有效数值', 'Enter a valid finite number'],
  paramErrOption: ['取值必须在允许枚举内: {{detail}}', 'Value must be one of: {{detail}}'],
  paramErrPattern: ['格式不匹配正则表达式: {{detail}}', 'Value does not match pattern: {{detail}}'],
  paramErrBoolean: ['取值必须为布尔类型', 'Value must be a boolean'],

  candidatesTitle: ['检测到 {{count}} 处可参数化硬编码候选', '{{count}} Hardcoded Parameter Candidates Detected'],
  candidateCopyToken: ['复制占位符', 'Copy Token'],
  candidateLineRef: ['行 {{lines}}', 'Lines {{lines}}'],

  previewTitle: ['实时模板解析预览', 'Live Template Preview'],
  previewScopeAll: ['全部步骤 ({{count}})', 'All Steps ({{count}})'],
  previewResolvedBadge: ['已解析 {{count}} 处', '{{count}} Resolved'],
  previewUnresolvedBadge: ['待填写 {{count}} 处', '{{count}} Unresolved'],
  previewEmpty: ['暂无可预览的步骤模板内容。', 'No step template content available to preview.'],

  resetDefaultsBtn: ['恢复默认', 'Reset Defaults'],
  validateParamsBtn: ['校验参数', 'Validate Params'],
  copyJsonBtn: ['复制参数 JSON', 'Copy JSON'],
  exportJsonBtn: ['导出 JSON', 'Export JSON'],
  openDebuggerWithParamsBtn: ['带参数调试步骤', 'Debug with Params'],
  paramsCheckPassed: ['参数校验通过', 'Parameters valid'],
  paramsCheckFailedLocal: ['发现 {{count}} 个参数表单错误', '{{count}} parameter form errors found'],
  paramsCheckFailedRemote: ['服务端静态校验发现 {{count}} 处错误', 'Static validator found {{count}} errors'],
  copySuccess: ['已复制到剪贴板', 'Copied to clipboard'],
  copyFailed: ['复制失败，请检查浏览器剪贴板权限', 'Copy failed. Check browser clipboard permissions.'],
  exportSuccess: ['已导出启动参数 JSON', 'Exported launch parameters JSON'],

  // Tab 2: Static Validator
  validatorTitle: ['静态契约与安全校验', 'Static Contract & Reliability Validator'],
  validatorRunBtn: ['运行静态校验', 'Run Static Validator'],
  validatorStrictLabel: ['严格默认值检查', 'Strict Defaults'],
  validatorIncludeParamsLabel: ['联动表单参数', 'Validate Form Params'],
  validatorLastRun: ['最近校验 {{time}} · 耗时 {{latency}}', 'Validated {{time}} · {{latency}}'],
  validatorStatusPass: ['通过', 'Passed'],
  validatorStatusFail: ['阻断', 'Failed'],
  kpiStatus: ['校验结论', 'Status'],
  kpiErrors: ['错误 (Errors)', 'Errors'],
  kpiWarnings: ['警告 (Warnings)', 'Warnings'],
  kpiInfo: ['提示 (Info)', 'Info'],
  filterAll: ['全部 ({{count}})', 'All ({{count}})'],
  filterErrors: ['错误 ({{count}})', 'Errors ({{count}})'],
  filterWarnings: ['警告 ({{count}})', 'Warnings ({{count}})'],
  filterInfo: ['提示 ({{count}})', 'Info ({{count}})'],
  categoryAll: ['全部分类', 'All Categories'],
  catUnresolvedRef: ['未解析引用', 'Unresolved Ref'],
  catCycle: ['循环 / 顺序异常', 'Cycle / Order'],
  catTimeoutRetry: ['超时 / 门禁策略', 'Timeout / Gate'],
  catDestructiveGuard: ['高危 / 安全护栏', 'Security / Destructive'],
  catOrphanBranch: ['孤立分支 / 冗余', 'Orphan / Unused'],
  catSchemaParam: ['参数契约', 'Param Schema'],
  catStructure: ['结构 / YAML', 'Structure / YAML'],
  catSuggestedParam: ['参数化建议', 'Param Suggestion'],
  catGeneral: ['通用规则', 'General'],
  findingLineTag: ['行 {{line}}', 'L{{line}}'],
  findingStepTag: ['步骤 {{stepKey}}', 'Step {{stepKey}}'],
  findingParamTag: ['参数 {{param}}', 'Param {{param}}'],
  findingJumpStepBtn: ['定位步骤 {{stepKey}}', 'Inspect {{stepKey}}'],
  findingReplacementHint: ['建议替换 "{{literal}}" -> {{token}}', 'Replace "{{literal}}" -> {{token}}'],
  validatorEmptyClean: [
    '静态校验全部通过，未发现错误或风险项。',
    'All static checks passed with zero errors or warnings.',
  ],
  validatorEmptyFiltered: [
    '当前筛选条件下无匹配诊断项。',
    'No diagnostics match the active filter.',
  ],
  validatorNotRunYet: [
    '点击“运行静态校验”对当前 SOP 进行零副作用契约扫描。',
    'Click "Run Static Validator" to scan this SOP with zero side effects.',
  ],

  // Tab 3: Isolated Single-Step Dry-Run Debugger
  debuggerSafetyNotice: [
    '隔离单步干跑模式 (dryRunTools=true) · 零生产变更 · 自动脱敏敏感凭据',
    'Isolated single-step dry-run (dryRunTools=true) - zero production mutation, secrets scrubbed',
  ],
  debuggerStepSectionTitle: ['目标步骤选择', 'Target Step Selection'],
  debuggerStepPlaceholder: ['选择要隔离调试的步骤', 'Select a step to dry-run'],
  debuggerStepsEmpty: [
    '当前 SOP 未解析到可调试的步骤。',
    'No parsed steps were found in this SOP.',
  ],
  debuggerStepLines: ['行 {{start}}-{{end}}', 'Lines {{start}}-{{end}}'],
  debuggerGateRequired: ['需审批门禁 ({{policy}} · {{timeout}}m)', 'Approval Gate ({{policy}} · {{timeout}}m)'],
  debuggerGateSchema: ['输出契约 ({{enforcement}})', 'Output Schema ({{enforcement}})'],
  debuggerRawTemplateToggle: ['查看步骤原始模板', 'View Raw Step Template'],

  debuggerMockTitle: ['上游步骤模拟输出 (Mock Upstream Context JSON)', 'Mock Upstream Context JSON'],
  debuggerGenSampleBtn: ['生成示例 Mock', 'Generate Sample Mock'],
  debuggerFormatJsonBtn: ['格式化', 'Format'],
  debuggerClearBtn: ['清空', 'Clear'],
  debuggerJsonValid: ['JSON 语法有效 · {{count}} 个上游键', 'Valid JSON · {{count}} upstream keys'],
  debuggerJsonInvalid: ['JSON 语法错误: {{error}}', 'Invalid JSON: {{error}}'],
  debuggerMockPlaceholder: [
    '{\n  "step-1": { "status": "succeeded", "summary": "mock output" }\n}',
    '{\n  "step-1": { "status": "succeeded", "summary": "mock output" }\n}',
  ],

  debuggerSampleOutputHeader: [
    '可选：样本输出 JSON（用于验证步骤输出契约 Output Schema）',
    'Optional: Sample Output JSON (for Gate Output Schema Assertion)',
  ],
  debuggerGenOutputBtn: ['按契约生成样本输出', 'Generate Sample Output'],
  debuggerOptionalJsonValid: ['样本输出 JSON 有效', 'Valid sample output JSON'],
  debuggerOptionalJsonEmpty: ['未提供样本输出（跳过输出契约校验）', 'Empty (output schema check skipped)'],

  debuggerBoundParams: ['已绑定 {{count}} 个启动参数', '{{count}} Launch Params Bound'],
  debuggerEditParamsLink: ['编辑参数', 'Edit Params'],
  debuggerRunBtn: ['执行隔离单步干跑', 'Run Single-Step Dry-Run'],
  debuggerCancelBtn: ['取消', 'Cancel'],

  resultSectionTitle: ['单步干跑结果与诊断', 'Dry-Run Output & Diagnostics'],
  resultDryRunBadge: ['仅干跑 (DRY-RUN)', 'DRY-RUN ONLY'],
  resultLatencyTag: ['耗时 {{latency}}', 'Latency {{latency}}'],
  resultGateTriggeredTag: ['触发审批门禁', 'Approval Gate Triggered'],
  resultGateNoneTag: ['无审批门禁', 'No Approval Gate'],
  resultMissingParamsTitle: ['检测到缺失参数 ({{count}})', 'Missing Parameters ({{count}})'],
  resultFillParamsBtn: ['前往填写参数', 'Fill Missing Params'],
  resultResolvedPromptTitle: ['解析后的最终输入 Prompt（已脱敏）', 'Resolved Inputs & Prompt (Redacted)'],
  resultCopyPromptBtn: ['复制 Prompt', 'Copy Prompt'],

  resultAssertionsTitle: ['契约断言检查', 'Assertion Checks'],
  assertParamsLabel: ['参数完整性断言', 'Required Parameters Resolution'],
  assertParamsPass: ['全部必填及引用参数已解析。', 'All required and referenced parameters resolved.'],
  assertParamsFail: ['缺失参数: {{names}}', 'Missing parameters: {{names}}'],
  assertDryRunLabel: ['干跑隔离护栏', 'Dry-Run Tool Isolation'],
  assertDryRunPass: ['dryRunOnly=true 且 dryRunTools=true，未触达任何生产执行器。', 'dryRunOnly=true and dryRunTools=true; zero production mutations.'],
  assertGateLabel: ['审批门禁策略', 'Approval Gate Policy'],
  assertGateTriggered: ['触发 {{policy}} 审批策略，超时窗口 {{timeout}} 分钟。', 'Requires {{policy}} approval within {{timeout}} min timeout.'],
  assertGateNone: ['该步骤未配置阻断审批门禁。', 'No blocking approval gate configured for this step.'],
  assertSchemaLabel: ['输出契约校验 (Output Schema)', 'Output Schema Validation'],
  assertSchemaPass: ['样本输出满足步骤输出契约（{{enforcement}} 模式）。', 'Sample output satisfies step output schema ({{enforcement}} mode).'],
  assertSchemaBlocked: ['严格模式阻断: {{detail}}', 'Blocked in strict mode: {{detail}}'],
  assertSchemaWarn: ['告警模式提示: {{detail}}', 'Warn mode issues: {{detail}}'],
  assertSchemaSkipped: ['未提供样本输出或该步骤未声明输出契约。', 'No sample output supplied or step has no output schema.'],

  resultSimulatedOutputTitle: ['干跑模拟输出快照', 'Simulated / Sample Output Snapshot'],
  resultDiagnosticsTitle: ['运行时诊断与标准流 (Warnings / stdout / stderr)', 'Diagnostics & Streams (Warnings / stdout / stderr)'],
  resultWarningsHeading: ['告警与脱敏提示 ({{count}})', 'Warnings & Redactions ({{count}})'],
  resultStdoutHeading: ['stdout', 'stdout'],
  resultStderrHeading: ['stderr', 'stderr'],
  resultNoStreamOutput: ['纯干跑解析模式下未启动子进程，无 stdout / stderr 输出。', 'No child process executed in dry-run mode (no stdout / stderr output).'],
  resultNoWarnings: ['无告警诊断。', 'No warnings reported.'],
} as const;

type CopyKey = keyof typeof COPY;
type TextFn = (key: CopyKey, params?: Record<string, string | number>) => string;

function useDebuggerText(): { isZh: boolean; tx: TextFn } {
  const { i18n } = useTranslation();
  const isZh = (i18n.language || 'zh').toLowerCase().startsWith('zh');

  const tx = useCallback<TextFn>(
    (key, params) => {
      const pair = COPY[key];
      let text: string = isZh ? pair[0] : pair[1];
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          text = text.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
        }
      }
      return text;
    },
    [isZh],
  );

  return { isZh, tx };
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

function categoryCopyKey(cat: SopDiagnosticCategory): CopyKey {
  switch (cat) {
    case 'unresolved_ref':
      return 'catUnresolvedRef';
    case 'cycle':
      return 'catCycle';
    case 'timeout_retry':
      return 'catTimeoutRetry';
    case 'destructive_guard':
      return 'catDestructiveGuard';
    case 'orphan_branch':
      return 'catOrphanBranch';
    case 'schema_param':
      return 'catSchemaParam';
    case 'structure':
      return 'catStructure';
    case 'suggested_param':
      return 'catSuggestedParam';
    default:
      return 'catGeneral';
  }
}

function formatParamError(err: SopParamFieldError, tx: TextFn): string {
  switch (err.kind) {
    case 'required':
      return tx('paramErrRequired');
    case 'invalid_number':
      return tx('paramErrNumber');
    case 'invalid_option':
      return tx('paramErrOption', { detail: err.detail ?? '' });
    case 'pattern_mismatch':
      return tx('paramErrPattern', { detail: err.detail ?? '' });
    case 'invalid_boolean':
      return tx('paramErrBoolean');
  }
}

function severityTagColor(severity: SopStaticDiagnosticSeverity): string {
  if (severity === 'error') return 'error';
  if (severity === 'warning') return 'warning';
  return 'processing';
}

function categoryTagColor(category: SopDiagnosticCategory): string {
  switch (category) {
    case 'destructive_guard':
      return 'red';
    case 'cycle':
      return 'volcano';
    case 'unresolved_ref':
      return 'orange';
    case 'timeout_retry':
      return 'gold';
    case 'orphan_branch':
      return 'purple';
    case 'schema_param':
      return 'blue';
    case 'suggested_param':
      return 'cyan';
    default:
      return 'default';
  }
}

function statusTagColor(status: string): string {
  if (status === 'published') return 'success';
  if (status === 'deprecated') return 'default';
  return 'processing';
}

// ── Main Component ───────────────────────────────────────────────────────────

export function SopStepDebuggerDrawer({
  open,
  sopId,
  sopName,
  onClose,
  initialTab = 'params',
  markdown: propMarkdown,
}: SopStepDebuggerDrawerProps) {
  const { tx } = useDebuggerText();
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();
  const drawerA11y = useDrawerA11y();

  const schemaRace = useRaceGuard();
  const validateRace = useRaceGuard();
  const debugRace = useRaceGuard();

  const schemaAbortRef = useRef<AbortController | null>(null);
  const validateAbortRef = useRef<AbortController | null>(null);
  const debugAbortRef = useRef<AbortController | null>(null);
  const jumpTimersRef = useRef<number[]>([]);
  const debuggerStepPanelRef = useRef<HTMLDivElement | null>(null);

  const [activeTab, setActiveTab] = useState<SopStepDebuggerTabKey>(initialTab);

  // Schema state (Tab 1 + shared metadata/steps/gates)
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<unknown>(null);
  const [schema, setSchema] = useState<SopStepDebugSchemaResponse | null>(null);
  const [schemaFetchedAt, setSchemaFetchedAt] = useState<string | null>(null);

  // Tab 1: Launch form state
  const [paramValues, setParamValues] = useState<Record<string, unknown>>({});
  const [touchedAllParams, setTouchedAllParams] = useState(false);
  const [previewScope, setPreviewScope] = useState<string>('__all__');
  const [paramsValidationNote, setParamsValidationNote] = useState<{
    status: 'pass' | 'fail';
    text: string;
  } | null>(null);
  const [validatingFromParams, setValidatingFromParams] = useState(false);

  // Tab 2: Static validator state
  const [strictDefaults, setStrictDefaults] = useState(false);
  const [includeParamsInValidation, setIncludeParamsInValidation] = useState(true);
  const [validatorLoading, setValidatorLoading] = useState(false);
  const [validatorError, setValidatorError] = useState<unknown>(null);
  const [validationResult, setValidationResult] = useState<ValidateSopMarkdownResponse | null>(null);
  const [validatedAt, setValidatedAt] = useState<string | null>(null);
  const [validatorLatencyMs, setValidatorLatencyMs] = useState<number | null>(null);
  const [severityFilter, setSeverityFilter] = useState<'all' | SopStaticDiagnosticSeverity>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | SopDiagnosticCategory>('all');
  const autoValidatedSopRef = useRef<string | null>(null);

  // Tab 3: Single-step dry-run debugger state
  const [selectedStepKey, setSelectedStepKey] = useState<string>('');
  const [mockUpstreamText, setMockUpstreamText] = useState<string>('{}');
  const [sampleOutputText, setSampleOutputText] = useState<string>('');
  const [debugLoading, setDebugLoading] = useState(false);
  const [debugError, setDebugError] = useState<unknown>(null);
  const [debugResult, setDebugResult] = useState<DebugSopStepResponse | null>(null);
  const [debugLatencyMs, setDebugLatencyMs] = useState<number | null>(null);
  const [debugRanAt, setDebugRanAt] = useState<string | null>(null);
  const [lastSubmittedSampleOutput, setLastSubmittedSampleOutput] = useState<unknown>(undefined);
  const [focusedStepFlash, setFocusedStepFlash] = useState(false);

  const effectiveMarkdown = useMemo(() => {
    if (typeof propMarkdown === 'string' && propMarkdown.trim().length > 0) {
      return propMarkdown;
    }
    return schema?.markdown ?? '';
  }, [propMarkdown, schema?.markdown]);

  const parameters = useMemo<SopParameterDef[]>(
    () => schema?.parameters ?? validationResult?.parameters ?? [],
    [schema?.parameters, validationResult?.parameters],
  );

  const steps = useMemo(
    () => schema?.steps ?? validationResult?.steps ?? [],
    [schema?.steps, validationResult?.steps],
  );

  const stepGates = useMemo(
    () => schema?.stepGates ?? validationResult?.stepGates ?? [],
    [schema?.stepGates, validationResult?.stepGates],
  );

  const suggestedParams = useMemo(
    () => schema?.suggestedParams ?? validationResult?.suggestedParams ?? [],
    [schema?.suggestedParams, validationResult?.suggestedParams],
  );

  const clearJumpTimers = useCallback(() => {
    for (const id of jumpTimersRef.current) {
      window.clearTimeout(id);
    }
    jumpTimersRef.current = [];
  }, []);

  const abortAll = useCallback(() => {
    schemaAbortRef.current?.abort();
    schemaAbortRef.current = null;
    validateAbortRef.current?.abort();
    validateAbortRef.current = null;
    debugAbortRef.current?.abort();
    debugAbortRef.current = null;
    clearJumpTimers();
  }, [clearJumpTimers]);

  useEffect(() => () => clearJumpTimers(), [clearJumpTimers]);

  const loadSchema = useCallback(
    async (targetSopId: string) => {
      schemaAbortRef.current?.abort();
      const controller = new AbortController();
      schemaAbortRef.current = controller;
      const seq = schemaRace.next();

      setSchemaLoading(true);
      setSchemaError(null);

      try {
        const res = await getSopStepDebugSchema(targetSopId, controller.signal);
        if (controller.signal.aborted || !schemaRace.isLatest(seq)) return;
        setSchema(res);
        setSchemaFetchedAt(new Date().toISOString());
        setParamValues(buildInitialParamValues(res.parameters));
        setTouchedAllParams(false);
        setParamsValidationNote(null);
        setPreviewScope(res.steps.length > 0 ? res.steps[0].stepKey : '__all__');
        setSelectedStepKey((prev) =>
          prev && res.steps.some((s) => s.stepKey === prev)
            ? prev
            : (res.steps[0]?.stepKey ?? ''),
        );
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortLikeError(err) || !schemaRace.isLatest(seq)) {
          return;
        }
        setSchemaError(err);
      } finally {
        if (schemaRace.isLatest(seq)) {
          setSchemaLoading(false);
        }
      }
    },
    [schemaRace],
  );

  // Reset & load when drawer opens or sopId changes
  useEffect(() => {
    if (!open) {
      abortAll();
      schemaRace.next();
      validateRace.next();
      debugRace.next();
      setSchemaLoading(false);
      setValidatorLoading(false);
      setDebugLoading(false);
      return undefined;
    }

    setActiveTab(initialTab);
    setSchema(null);
    setSchemaFetchedAt(null);
    setSchemaError(null);
    setParamValues({});
    setTouchedAllParams(false);
    setPreviewScope('__all__');
    setSelectedStepKey('');
    setParamsValidationNote(null);
    setValidationResult(null);
    setValidatorError(null);
    setValidatedAt(null);
    setValidatorLatencyMs(null);
    setSeverityFilter('all');
    setCategoryFilter('all');
    setDebugResult(null);
    setDebugError(null);
    setDebugLatencyMs(null);
    setDebugRanAt(null);
    setMockUpstreamText('{}');
    setSampleOutputText('');
    setLastSubmittedSampleOutput(undefined);
    setFocusedStepFlash(false);
    autoValidatedSopRef.current = null;

    if (sopId) {
      void loadSchema(sopId);
    }

    return () => {
      abortAll();
    };
  }, [abortAll, debugRace, initialTab, loadSchema, open, schemaRace, sopId, validateRace]);

  // Tab 1 derived validation & preview
  const paramFieldErrors = useMemo(
    () => validateParamValues(parameters, paramValues),
    [parameters, paramValues],
  );
  const paramErrorCount = Object.keys(paramFieldErrors).length;

  const launchPayload = useMemo(
    () => buildLaunchParamsPayload(parameters, paramValues),
    [parameters, paramValues],
  );

  const previewTemplateText = useMemo(() => {
    if (steps.length === 0) return effectiveMarkdown;
    if (previewScope === '__all__') {
      return steps
        .map((s) => `## Step ${s.stepNumber}: ${s.title} (${s.stepKey})\n${s.body}`)
        .join('\n\n');
    }
    const target = steps.find((s) => s.stepKey === previewScope);
    return target ? target.body : effectiveMarkdown;
  }, [effectiveMarkdown, previewScope, steps]);

  const templatePreview = useMemo(
    () => resolveTemplatePreview(previewTemplateText, parameters, paramValues),
    [parameters, paramValues, previewTemplateText],
  );

  // Tab 2: Run Static Validator
  const runStaticValidation = useCallback(
    async (opts?: {
      markdownOverride?: string;
      paramsOverride?: Record<string, unknown>;
      strictOverride?: boolean;
      fromParamsTab?: boolean;
    }) => {
      const md = opts?.markdownOverride ?? effectiveMarkdown;
      if (!md.trim()) return null;

      validateAbortRef.current?.abort();
      const controller = new AbortController();
      validateAbortRef.current = controller;
      const seq = validateRace.next();

      if (opts?.fromParamsTab) {
        setValidatingFromParams(true);
      } else {
        setValidatorLoading(true);
      }
      setValidatorError(null);

      const started = performance.now();
      const useParams = opts?.paramsOverride ?? (includeParamsInValidation ? launchPayload : undefined);

      try {
        const res = await validateSopMarkdownStatic(
          {
            markdown: md,
            params: useParams,
            strictDefaults: opts?.strictOverride ?? strictDefaults,
          },
          controller.signal,
        );
        if (controller.signal.aborted || !validateRace.isLatest(seq)) return null;
        const elapsed = Math.max(0, Math.round(performance.now() - started));
        setValidationResult(res);
        setValidatedAt(new Date().toISOString());
        setValidatorLatencyMs(elapsed);
        return res;
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortLikeError(err) || !validateRace.isLatest(seq)) {
          return null;
        }
        setValidatorError(err);
        return null;
      } finally {
        if (validateRace.isLatest(seq)) {
          setValidatorLoading(false);
          setValidatingFromParams(false);
        }
      }
    },
    [effectiveMarkdown, includeParamsInValidation, launchPayload, strictDefaults, validateRace],
  );

  // Auto-run static validator once when switching into Tab 2 with loaded markdown
  useEffect(() => {
    if (!open || activeTab !== 'validator') return;
    if (!effectiveMarkdown.trim()) return;
    const key = `${sopId ?? 'draft'}::${effectiveMarkdown.length}`;
    if (autoValidatedSopRef.current === key || validationResult !== null || validatorLoading) {
      return;
    }
    autoValidatedSopRef.current = key;
    void runStaticValidation();
  }, [activeTab, effectiveMarkdown, open, runStaticValidation, sopId, validationResult, validatorLoading]);

  // Tab 1 actions
  const handleParamChange = useCallback((name: string, nextValue: unknown) => {
    setParamValues((prev) => ({ ...prev, [name]: nextValue }));
    setParamsValidationNote(null);
  }, []);

  const handleResetDefaults = useCallback(() => {
    setParamValues(buildInitialParamValues(parameters));
    setTouchedAllParams(false);
    setParamsValidationNote(null);
  }, [parameters]);

  const handleValidateParams = useCallback(async () => {
    setTouchedAllParams(true);
    if (paramErrorCount > 0) {
      setParamsValidationNote({
        status: 'fail',
        text: tx('paramsCheckFailedLocal', { count: paramErrorCount }),
      });
      return;
    }

    if (effectiveMarkdown.trim().length > 0) {
      const res = await runStaticValidation({
        markdownOverride: effectiveMarkdown,
        paramsOverride: launchPayload,
        strictOverride: true,
        fromParamsTab: true,
      });
      if (!res) return;
      if (res.errors.length > 0) {
        setParamsValidationNote({
          status: 'fail',
          text: tx('paramsCheckFailedRemote', { count: res.errors.length }),
        });
        return;
      }
    }

    setParamsValidationNote({
      status: 'pass',
      text: tx('paramsCheckPassed'),
    });
  }, [effectiveMarkdown, launchPayload, paramErrorCount, runStaticValidation, tx]);

  const handleCopyLaunchJson = useCallback(async () => {
    setTouchedAllParams(true);
    const json = JSON.stringify(launchPayload, null, 2);
    const ok = await copyText(json);
    if (ok) {
      message.success(tx('copySuccess'));
    } else {
      message.error(tx('copyFailed'));
    }
  }, [launchPayload, tx]);

  const handleExportLaunchJson = useCallback(() => {
    setTouchedAllParams(true);
    const slug = schema?.slug || sopId || 'sop';
    const content = JSON.stringify(
      {
        sopId: schema?.sopId ?? sopId,
        slug: schema?.slug ?? undefined,
        version: schema?.currentVersion ?? null,
        params: launchPayload,
      },
      null,
      2,
    );
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = `${slug}-launch-params.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      message.success(tx('exportSuccess'));
    } finally {
      URL.revokeObjectURL(url);
    }
  }, [launchPayload, schema?.currentVersion, schema?.slug, schema?.sopId, sopId, tx]);

  const handleCopyPlainText = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (ok) {
        message.success(tx('copySuccess'));
      } else {
        message.error(tx('copyFailed'));
      }
    },
    [tx],
  );

  // Tab 2 derived findings & filters
  const normalizedFindings = useMemo<SopValidatorFinding[]>(
    () => (validationResult ? buildNormalizedFindings(validationResult) : []),
    [validationResult],
  );

  const findingCounts = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    let info = 0;
    for (const f of normalizedFindings) {
      if (f.severity === 'error') errors += 1;
      else if (f.severity === 'warning') warnings += 1;
      else info += 1;
    }
    return { all: normalizedFindings.length, errors, warnings, info };
  }, [normalizedFindings]);

  const availableCategories = useMemo<SopDiagnosticCategory[]>(() => {
    const set = new Set<SopDiagnosticCategory>();
    for (const f of normalizedFindings) set.add(f.category);
    return [...set];
  }, [normalizedFindings]);

  const filteredFindings = useMemo(
    () =>
      normalizedFindings.filter((item) => {
        if (severityFilter !== 'all' && item.severity !== severityFilter) return false;
        if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
        return true;
      }),
    [categoryFilter, normalizedFindings, severityFilter],
  );

  // Step-ID jump from Tab 2 -> Tab 3
  const handleJumpToStep = useCallback(
    (stepKey: string) => {
      clearJumpTimers();
      setSelectedStepKey(stepKey);
      setActiveTab('debugger');
      setFocusedStepFlash(true);
      const focusTimer = window.setTimeout(() => {
        debuggerStepPanelRef.current?.scrollIntoView({
          behavior: reducedMotion ? 'auto' : 'smooth',
          block: 'nearest',
        });
        const selectEl = debuggerStepPanelRef.current?.querySelector<HTMLElement>(
          'input, button, [tabindex]',
        );
        selectEl?.focus();
      }, 40);
      const flashTimer = window.setTimeout(() => {
        setFocusedStepFlash(false);
      }, 1400);
      jumpTimersRef.current = [focusTimer, flashTimer];
    },
    [clearJumpTimers, reducedMotion],
  );

  // Tab 3 derived state & actions
  const selectedStep = useMemo(
    () => steps.find((s) => s.stepKey === selectedStepKey),
    [selectedStepKey, steps],
  );

  const activeStepGate = useMemo(
    () => stepGates.find((g) => g.stepKey === selectedStepKey) ?? null,
    [selectedStepKey, stepGates],
  );

  const mockParse = useMemo(
    () => parseJsonObjectStrict(mockUpstreamText),
    [mockUpstreamText],
  );

  const sampleOutputParse = useMemo(
    () => parseOptionalJsonValue(sampleOutputText),
    [sampleOutputText],
  );

  const handleGenerateSampleMock = useCallback(() => {
    const sample = buildSampleMockUpstream(selectedStep, steps);
    setMockUpstreamText(JSON.stringify(sample, null, 2));
  }, [selectedStep, steps]);

  const handleFormatMockJson = useCallback(() => {
    if (!mockParse.ok) return;
    setMockUpstreamText(JSON.stringify(mockParse.value, null, 2));
  }, [mockParse]);

  const handleGenerateSampleOutput = useCallback(() => {
    const sample = buildSampleOutputFromSchema(activeStepGate?.outputSchema);
    setSampleOutputText(JSON.stringify(sample, null, 2));
  }, [activeStepGate?.outputSchema]);

  const handleCancelDebug = useCallback(() => {
    debugAbortRef.current?.abort();
    debugAbortRef.current = null;
    debugRace.next();
    setDebugLoading(false);
  }, [debugRace]);

  const runSingleStepDebug = useCallback(async () => {
    if (!selectedStepKey || !mockParse.ok || !sampleOutputParse.ok) return;

    debugAbortRef.current?.abort();
    const controller = new AbortController();
    debugAbortRef.current = controller;
    const seq = debugRace.next();

    setDebugLoading(true);
    setDebugError(null);

    const targetId = sopId ?? 'draft';
    const started = performance.now();
    const sampleOutPayload = sampleOutputParse.hasValue ? sampleOutputParse.value : undefined;
    setLastSubmittedSampleOutput(sampleOutPayload);

    try {
      const res = await debugSopStep(
        targetId,
        {
          stepKey: selectedStepKey,
          markdown: propMarkdown || undefined,
          params: launchPayload,
          mockUpstreamOutputs: mockParse.value,
          ...(sampleOutputParse.hasValue ? { sampleOutput: sampleOutPayload } : {}),
          dryRunTools: true,
        },
        controller.signal,
      );
      if (controller.signal.aborted || !debugRace.isLatest(seq)) return;
      const measuredMs = Math.max(0, Math.round(performance.now() - started));
      setDebugResult(res);
      setDebugLatencyMs(typeof res.latencyMs === 'number' ? res.latencyMs : measuredMs);
      setDebugRanAt(new Date().toISOString());
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err) || !debugRace.isLatest(seq)) {
        return;
      }
      setDebugError(err);
    } finally {
      if (debugRace.isLatest(seq)) {
        setDebugLoading(false);
      }
    }
  }, [
    debugRace,
    launchPayload,
    mockParse,
    propMarkdown,
    sampleOutputParse,
    selectedStepKey,
    sopId,
  ]);

  // ── Render Helpers ─────────────────────────────────────────────────────────

  const renderParamControl = (param: SopParameterDef) => {
    const val = paramValues[param.name];
    const fieldError = touchedAllParams ? paramFieldErrors[param.name] : undefined;
    const inputId = `ssd-param-input-${param.name}`;
    const isFullWidth = param.type === 'textarea';

    return (
      <div
        key={param.name}
        className={`ssd-param-card${isFullWidth ? ' ssd-param-card--full' : ''}${
          fieldError ? ' ssd-param-card--error' : ''
        }`}
        data-testid={`ssd-param-card-${param.name}`}
      >
        <div className="ssd-param-head">
          <label className="ssd-param-label" htmlFor={inputId}>
            <span>{param.label || param.name}</span>
            {param.required ? (
              <span className="ssd-param-required" aria-hidden="true">
                *
              </span>
            ) : null}
          </label>
          <Space size={4} wrap>
            <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>{param.type}</Tag>
            <code className="ssd-param-key">{`{{params.${param.name}}}`}</code>
          </Space>
        </div>

        {param.type === 'boolean' ? (
          <Space size={8} align="center">
            <Switch
              id={inputId}
              checked={Boolean(val)}
              onChange={(checked) => handleParamChange(param.name, checked)}
              aria-label={param.label || param.name}
              data-testid={`ssd-param-control-${param.name}`}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {val ? tx('paramBoolOn') : tx('paramBoolOff')}
            </Text>
          </Space>
        ) : param.type === 'number' ? (
          <InputNumber
            id={inputId}
            style={{ width: '100%' }}
            value={typeof val === 'number' ? val : val === '' || val === undefined ? null : Number(val)}
            onChange={(next) => handleParamChange(param.name, next ?? '')}
            placeholder={param.placeholder || tx('paramNumberPlaceholder')}
            aria-label={param.label || param.name}
            status={fieldError ? 'error' : undefined}
            data-testid={`ssd-param-control-${param.name}`}
          />
        ) : isSelectParamType(param.type) ? (
          <Select
            id={inputId}
            style={{ width: '100%' }}
            value={val === '' || val === undefined || val === null ? undefined : String(val)}
            onChange={(next) => handleParamChange(param.name, next ?? '')}
            allowClear={!param.required}
            placeholder={param.placeholder || tx('paramSelectPlaceholder')}
            aria-label={param.label || param.name}
            status={fieldError ? 'error' : undefined}
            data-testid={`ssd-param-control-${param.name}`}
            options={(param.options ?? []).map((opt) => ({ label: opt, value: opt }))}
          />
        ) : param.type === 'textarea' ? (
          <Input.TextArea
            id={inputId}
            autoSize={{ minRows: 2, maxRows: 5 }}
            value={val === undefined || val === null ? '' : String(val)}
            onChange={(e) => handleParamChange(param.name, e.target.value)}
            placeholder={param.placeholder || tx('paramTextPlaceholder', { name: param.name })}
            aria-label={param.label || param.name}
            status={fieldError ? 'error' : undefined}
            data-testid={`ssd-param-control-${param.name}`}
          />
        ) : isRefParamType(param.type) ? (
          <>
            <Input
              id={inputId}
              prefix={<KeyOutlined aria-hidden="true" />}
              value={val === undefined || val === null ? '' : String(val)}
              onChange={(e) => handleParamChange(param.name, e.target.value)}
              placeholder={param.placeholder || 'ENV_KEY'}
              aria-label={param.label || param.name}
              status={fieldError ? 'error' : undefined}
              data-testid={`ssd-param-control-${param.name}`}
            />
            <span className="ssd-param-desc">{tx('paramRefHint')}</span>
          </>
        ) : (
          <Input
            id={inputId}
            value={val === undefined || val === null ? '' : String(val)}
            onChange={(e) => handleParamChange(param.name, e.target.value)}
            placeholder={param.placeholder || tx('paramTextPlaceholder', { name: param.name })}
            aria-label={param.label || param.name}
            status={fieldError ? 'error' : undefined}
            data-testid={`ssd-param-control-${param.name}`}
          />
        )}

        {param.description ? <span className="ssd-param-desc">{param.description}</span> : null}

        {param.default !== undefined && param.default !== null ? (
          <div>
            <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
              {tx('paramDefaultTag', { val: String(param.default) })}
            </Tag>
          </div>
        ) : null}

        {fieldError ? (
          <span
            className="ssd-param-error"
            role="alert"
            data-testid={`ssd-param-error-${param.name}`}
          >
            {formatParamError(fieldError, tx)}
          </span>
        ) : null}
      </div>
    );
  };

  const renderParamsTab = () => (
    <div className="ssd-root" data-testid="ssd-tab-params-panel">
      {/* Launch Form Section */}
      <section className="ssd-section">
        <div className="ssd-section-head">
          <div>
            <h3 className="ssd-section-title">
              <SlidersOutlined aria-hidden="true" />
              <span>{tx('paramsFormTitle')}</span>
            </h3>
            <div className="ssd-section-sub">{tx('paramsFormSub')}</div>
          </div>
          {paramsValidationNote ? (
            <Tag
              color={paramsValidationNote.status === 'pass' ? 'success' : 'error'}
              icon={
                paramsValidationNote.status === 'pass' ? (
                  <CheckCircleOutlined />
                ) : (
                  <CloseCircleOutlined />
                )
              }
              data-testid="ssd-params-validation-badge"
            >
              {paramsValidationNote.text}
            </Tag>
          ) : null}
        </div>

        {parameters.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={tx('paramsEmpty')}
            data-testid="ssd-params-empty"
          />
        ) : (
          <div className="ssd-param-grid">{parameters.map(renderParamControl)}</div>
        )}

        <div className="ssd-action-bar">
          <Space size={8} wrap>
            <Button
              size="small"
              icon={<UndoOutlined aria-hidden="true" />}
              onClick={handleResetDefaults}
              disabled={parameters.length === 0}
              data-testid="ssd-reset-defaults-btn"
            >
              {tx('resetDefaultsBtn')}
            </Button>
            <Button
              size="small"
              type="primary"
              ghost
              icon={<SafetyCertificateOutlined aria-hidden="true" />}
              loading={validatingFromParams}
              onClick={() => void handleValidateParams()}
              data-testid="ssd-validate-params-btn"
            >
              {tx('validateParamsBtn')}
            </Button>
          </Space>

          <Space size={8} wrap>
            <Button
              size="small"
              icon={<CopyOutlined aria-hidden="true" />}
              onClick={() => void handleCopyLaunchJson()}
              data-testid="ssd-copy-params-btn"
            >
              {tx('copyJsonBtn')}
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined aria-hidden="true" />}
              onClick={handleExportLaunchJson}
              data-testid="ssd-export-params-btn"
            >
              {tx('exportJsonBtn')}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<BugOutlined aria-hidden="true" />}
              disabled={steps.length === 0}
              onClick={() => setActiveTab('debugger')}
              data-testid="ssd-open-debugger-btn"
            >
              {tx('openDebuggerWithParamsBtn')}
            </Button>
          </Space>
        </div>
      </section>

      {/* Suggested Parameter Candidates */}
      {suggestedParams.length > 0 ? (
        <Collapse
          size="small"
          items={[
            {
              key: 'candidates',
              label: (
                <Space size={6}>
                  <ThunderboltOutlined aria-hidden="true" />
                  <span>{tx('candidatesTitle', { count: suggestedParams.length })}</span>
                </Space>
              ),
              children: (
                <div className="ssd-finding-list">
                  {suggestedParams.map((cand) => (
                    <div
                      key={`${cand.suggestedName}-${cand.literal}`}
                      className="ssd-finding-card ssd-finding-card--info"
                    >
                      <div className="ssd-finding-head">
                        <div className="ssd-finding-tags">
                          <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                            {cand.category}
                          </Tag>
                          <code className="ssd-finding-code">{cand.replacementToken}</code>
                          {cand.lines.length > 0 ? (
                            <Tag style={{ marginInlineEnd: 0 }}>
                              {tx('candidateLineRef', { lines: cand.lines.join(', ') })}
                            </Tag>
                          ) : null}
                        </div>
                        <Button
                          size="small"
                          type="text"
                          icon={<CopyOutlined aria-hidden="true" />}
                          onClick={() => void handleCopyPlainText(cand.replacementToken)}
                        >
                          {tx('candidateCopyToken')}
                        </Button>
                      </div>
                      <div className="ssd-finding-msg">
                        {cand.reason} ({tx('findingReplacementHint', {
                          literal: cand.literal,
                          token: cand.replacementToken,
                        })})
                      </div>
                    </div>
                  ))}
                </div>
              ),
            },
          ]}
        />
      ) : null}

      {/* Live Resolved Template Preview */}
      <section className="ssd-section" data-testid="ssd-template-preview-section">
        <div className="ssd-section-head">
          <h3 className="ssd-section-title">
            <CodeOutlined aria-hidden="true" />
            <span>{tx('previewTitle')}</span>
          </h3>
          <Space size={8} wrap>
            <Tag color="success" style={{ marginInlineEnd: 0 }}>
              {tx('previewResolvedBadge', { count: templatePreview.resolvedCount })}
            </Tag>
            {templatePreview.unresolvedNames.length > 0 ? (
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                {tx('previewUnresolvedBadge', { count: templatePreview.unresolvedNames.length })}
              </Tag>
            ) : null}
            {steps.length > 0 ? (
              <Select
                size="small"
                style={{ minWidth: 200 }}
                value={previewScope}
                onChange={setPreviewScope}
                aria-label={tx('previewTitle')}
                data-testid="ssd-preview-scope-select"
                options={[
                  {
                    value: '__all__',
                    label: tx('previewScopeAll', { count: steps.length }),
                  },
                  ...steps.map((s) => ({
                    value: s.stepKey,
                    label: `#${s.stepNumber} ${s.stepKey} - ${s.title}`,
                  })),
                ]}
              />
            ) : null}
          </Space>
        </div>

        {templatePreview.segments.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tx('previewEmpty')} />
        ) : (
          <pre className="ssd-preview-box" data-testid="ssd-live-template-preview">
            {templatePreview.segments.map((seg, index) => {
              if (seg.kind === 'resolved') {
                return (
                  <span key={index} className="ssd-tok-resolved" title={seg.tokenName}>
                    {seg.text}
                  </span>
                );
              }
              if (seg.kind === 'ref_masked') {
                return (
                  <span key={index} className="ssd-tok-ref" title={seg.tokenName}>
                    {seg.text}
                  </span>
                );
              }
              if (seg.kind === 'unresolved') {
                return (
                  <span key={index} className="ssd-tok-unresolved" title={seg.tokenName}>
                    {seg.text}
                  </span>
                );
              }
              return <span key={index}>{seg.text}</span>;
            })}
          </pre>
        )}
      </section>
    </div>
  );

  const renderValidatorTab = () => (
    <div className="ssd-root" data-testid="ssd-tab-validator-panel">
      <section className="ssd-section">
        <div className="ssd-section-head">
          <div>
            <h3 className="ssd-section-title">
              <SafetyCertificateOutlined aria-hidden="true" />
              <span>{tx('validatorTitle')}</span>
            </h3>
            {validatedAt ? (
              <div className="ssd-section-sub">
                {tx('validatorLastRun', {
                  time: formatDateTime(validatedAt),
                  latency: formatLatencyMs(validatorLatencyMs),
                })}
              </div>
            ) : null}
          </div>

          <Space size={12} wrap>
            <Space size={6}>
              <Switch
                size="small"
                checked={strictDefaults}
                onChange={setStrictDefaults}
                aria-label={tx('validatorStrictLabel')}
                data-testid="validator-strict-switch"
              />
              <Text style={{ fontSize: 12 }}>{tx('validatorStrictLabel')}</Text>
            </Space>
            <Space size={6}>
              <Switch
                size="small"
                checked={includeParamsInValidation}
                onChange={setIncludeParamsInValidation}
                aria-label={tx('validatorIncludeParamsLabel')}
                data-testid="validator-include-params-switch"
              />
              <Text style={{ fontSize: 12 }}>{tx('validatorIncludeParamsLabel')}</Text>
            </Space>
            <Button
              type="primary"
              size="small"
              icon={<ReloadOutlined aria-hidden="true" />}
              loading={validatorLoading}
              disabled={!effectiveMarkdown.trim()}
              onClick={() => void runStaticValidation()}
              data-testid="validator-run-btn"
            >
              {tx('validatorRunBtn')}
            </Button>
          </Space>
        </div>

        {validatorError !== null ? (
          <StateError
            error={validatorError}
            title={tx('validatorLoadFailed')}
            onRetry={() => void runStaticValidation()}
          />
        ) : null}

        {validatorLoading && !validationResult ? (
          <Skeleton active paragraph={{ rows: 4 }} />
        ) : !validationResult ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={tx('validatorNotRunYet')}
          />
        ) : (
          <>
            {/* Summary Badges */}
            <div className="ssd-summary-grid" data-testid="validator-summary-grid">
              <div
                className={`ssd-kpi-card ${
                  validationResult.valid ? 'ssd-kpi-card--pass' : 'ssd-kpi-card--error'
                }`}
                data-testid="validator-kpi-status"
              >
                <span className="ssd-kpi-label">{tx('kpiStatus')}</span>
                <span className="ssd-kpi-value">
                  {validationResult.valid ? tx('validatorStatusPass') : tx('validatorStatusFail')}
                </span>
              </div>
              <div
                className={`ssd-kpi-card${findingCounts.errors > 0 ? ' ssd-kpi-card--error' : ''}`}
                data-testid="validator-kpi-errors"
              >
                <span className="ssd-kpi-label">{tx('kpiErrors')}</span>
                <span className="ssd-kpi-value">{findingCounts.errors}</span>
              </div>
              <div
                className={`ssd-kpi-card${findingCounts.warnings > 0 ? ' ssd-kpi-card--warning' : ''}`}
                data-testid="validator-kpi-warnings"
              >
                <span className="ssd-kpi-label">{tx('kpiWarnings')}</span>
                <span className="ssd-kpi-value">{findingCounts.warnings}</span>
              </div>
              <div
                className={`ssd-kpi-card${findingCounts.info > 0 ? ' ssd-kpi-card--info' : ''}`}
                data-testid="validator-kpi-info"
              >
                <span className="ssd-kpi-label">{tx('kpiInfo')}</span>
                <span className="ssd-kpi-value">{findingCounts.info}</span>
              </div>
            </div>

            {/* Filter Bar */}
            <Space size={8} wrap>
              <Segmented
                size="small"
                value={severityFilter}
                onChange={(v) => setSeverityFilter(v as 'all' | SopStaticDiagnosticSeverity)}
                data-testid="validator-severity-filter"
                options={[
                  { value: 'all', label: tx('filterAll', { count: findingCounts.all }) },
                  { value: 'error', label: tx('filterErrors', { count: findingCounts.errors }) },
                  { value: 'warning', label: tx('filterWarnings', { count: findingCounts.warnings }) },
                  { value: 'info', label: tx('filterInfo', { count: findingCounts.info }) },
                ]}
              />
              {availableCategories.length > 1 ? (
                <Select
                  size="small"
                  style={{ minWidth: 168 }}
                  value={categoryFilter}
                  onChange={(v) => setCategoryFilter(v)}
                  aria-label={tx('categoryAll')}
                  data-testid="validator-category-filter"
                  options={[
                    { value: 'all', label: tx('categoryAll') },
                    ...availableCategories.map((cat) => ({
                      value: cat,
                      label: tx(categoryCopyKey(cat)),
                    })),
                  ]}
                />
              ) : null}
            </Space>

            {/* Categorized Finding Cards */}
            {filteredFindings.length === 0 ? (
              <Alert
                type={findingCounts.all === 0 ? 'success' : 'info'}
                showIcon
                title={
                  findingCounts.all === 0
                    ? tx('validatorEmptyClean')
                    : tx('validatorEmptyFiltered')
                }
                data-testid="validator-empty-alert"
              />
            ) : (
              <div className="ssd-finding-list" data-testid="validator-findings-list">
                {filteredFindings.map((finding) => (
                  <div
                    key={finding.id}
                    className={`ssd-finding-card ssd-finding-card--${finding.severity}`}
                    data-testid={`validator-finding-${finding.code}`}
                  >
                    <div className="ssd-finding-head">
                      <div className="ssd-finding-tags">
                        <Tag
                          color={severityTagColor(finding.severity)}
                          style={{ marginInlineEnd: 0, textTransform: 'uppercase' }}
                        >
                          {finding.severity}
                        </Tag>
                        <Tag
                          color={categoryTagColor(finding.category)}
                          style={{ marginInlineEnd: 0 }}
                        >
                          {tx(categoryCopyKey(finding.category))}
                        </Tag>
                        <code className="ssd-finding-code">{finding.code}</code>
                        {typeof finding.line === 'number' ? (
                          <Tag style={{ marginInlineEnd: 0 }}>
                            {tx('findingLineTag', { line: finding.line })}
                          </Tag>
                        ) : null}
                        {finding.paramName ? (
                          <Tag style={{ marginInlineEnd: 0 }}>
                            {tx('findingParamTag', { param: finding.paramName })}
                          </Tag>
                        ) : null}
                        {finding.stepKey ? (
                          <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                            {tx('findingStepTag', { stepKey: finding.stepKey })}
                          </Tag>
                        ) : null}
                      </div>

                      {finding.stepKey ? (
                        <Button
                          size="small"
                          type="link"
                          icon={<AimOutlined aria-hidden="true" />}
                          onClick={() => handleJumpToStep(finding.stepKey as string)}
                          data-testid={`validator-jump-step-${finding.stepKey}`}
                        >
                          {tx('findingJumpStepBtn', { stepKey: finding.stepKey })}
                        </Button>
                      ) : null}
                    </div>

                    <div className="ssd-finding-msg">{finding.message}</div>

                    {finding.literal && finding.replacementToken ? (
                      <div className="ssd-section-sub">
                        {tx('findingReplacementHint', {
                          literal: finding.literal,
                          token: finding.replacementToken,
                        })}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );

  const renderDebuggerTab = () => {
    const canRunDebug =
      Boolean(selectedStepKey) && mockParse.ok && sampleOutputParse.ok && !debugLoading;
    const boundParamCount = Object.keys(launchPayload).length;

    return (
      <div className="ssd-root" data-testid="ssd-tab-debugger-panel">
        {/* Safety Banner */}
        <div className="ssd-safety-strip" role="note" data-testid="debugger-safety-strip">
          <Space size={6}>
            <SafetyCertificateOutlined aria-hidden="true" />
            <span>{tx('debuggerSafetyNotice')}</span>
          </Space>
          <Tag color="blue" style={{ marginInlineEnd: 0 }}>
            dryRunTools: true
          </Tag>
        </div>

        {/* Target Step Selector Card */}
        <section
          ref={debuggerStepPanelRef}
          className={`ssd-section${focusedStepFlash ? ' ssd-step-focus-ring' : ''}`}
          data-testid="debugger-step-section"
        >
          <div className="ssd-section-head">
            <h3 className="ssd-section-title">
              <BugOutlined aria-hidden="true" />
              <span>{tx('debuggerStepSectionTitle')}</span>
            </h3>
            <Space size={6} wrap>
              <Tag color="default" style={{ marginInlineEnd: 0 }}>
                {tx('debuggerBoundParams', { count: boundParamCount })}
              </Tag>
              <Button
                size="small"
                type="link"
                onClick={() => setActiveTab('params')}
                style={{ paddingInline: 4 }}
              >
                {tx('debuggerEditParamsLink')}
              </Button>
            </Space>
          </div>

          {steps.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={tx('debuggerStepsEmpty')}
            />
          ) : (
            <>
              <Select
                style={{ width: '100%' }}
                value={selectedStepKey || undefined}
                onChange={(val) => {
                  setSelectedStepKey(val);
                  setDebugError(null);
                }}
                placeholder={tx('debuggerStepPlaceholder')}
                aria-label={tx('debuggerStepSectionTitle')}
                data-testid="debugger-step-select"
                options={steps.map((s) => ({
                  value: s.stepKey,
                  label: `Step #${s.stepNumber} · ${s.stepKey} - ${s.title}`,
                }))}
              />

              {selectedStep ? (
                <Space size={6} wrap data-testid="debugger-selected-step-meta">
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {tx('debuggerStepLines', {
                      start: selectedStep.lineStart,
                      end: selectedStep.lineEnd,
                    })}
                  </Tag>
                  {selectedStep.referencedParams.map((p) => (
                    <Tag key={p} color="blue" style={{ marginInlineEnd: 0 }}>
                      {`{{params.${p}}}`}
                    </Tag>
                  ))}
                  {selectedStep.referencedUpstreamKeys.map((u) => (
                    <Tag key={u} color="purple" style={{ marginInlineEnd: 0 }}>
                      {`{{steps.${u}.output}}`}
                    </Tag>
                  ))}
                  {activeStepGate?.requireApproval ? (
                    <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                      {tx('debuggerGateRequired', {
                        policy: activeStepGate.approverPolicy,
                        timeout: activeStepGate.timeoutMinutes,
                      })}
                    </Tag>
                  ) : null}
                  {activeStepGate?.outputSchema ? (
                    <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                      {tx('debuggerGateSchema', {
                        enforcement: activeStepGate.schemaEnforcement,
                      })}
                    </Tag>
                  ) : null}
                </Space>
              ) : null}

              {selectedStep ? (
                <Collapse
                  size="small"
                  items={[
                    {
                      key: 'raw-template',
                      label: tx('debuggerRawTemplateToggle'),
                      children: <pre className="ssd-console-block">{selectedStep.body}</pre>,
                    },
                  ]}
                />
              ) : null}
            </>
          )}
        </section>

        {/* Mock Upstream Context JSON Editor */}
        <section className="ssd-section">
          <div className="ssd-section-head">
            <h3 className="ssd-section-title">
              <CodeOutlined aria-hidden="true" />
              <span>{tx('debuggerMockTitle')}</span>
            </h3>
            <Space size={6} wrap>
              <Button
                size="small"
                icon={<ThunderboltOutlined aria-hidden="true" />}
                onClick={handleGenerateSampleMock}
                disabled={!selectedStep}
                data-testid="debugger-gen-mock-btn"
              >
                {tx('debuggerGenSampleBtn')}
              </Button>
              <Button
                size="small"
                icon={<FormatPainterOutlined aria-hidden="true" />}
                onClick={handleFormatMockJson}
                disabled={!mockParse.ok}
                data-testid="debugger-format-mock-btn"
              >
                {tx('debuggerFormatJsonBtn')}
              </Button>
              <Button
                size="small"
                onClick={() => setMockUpstreamText('{}')}
                data-testid="debugger-clear-mock-btn"
              >
                {tx('debuggerClearBtn')}
              </Button>
            </Space>
          </div>

          <Input.TextArea
            className="ssd-code-editor"
            rows={6}
            value={mockUpstreamText}
            onChange={(e) => setMockUpstreamText(e.target.value)}
            placeholder={tx('debuggerMockPlaceholder')}
            aria-label={tx('debuggerMockTitle')}
            aria-invalid={!mockParse.ok}
            status={mockParse.ok ? undefined : 'error'}
            data-testid="debugger-mock-json"
          />

          <div
            className={`ssd-json-status ${
              mockParse.ok ? 'ssd-json-status--ok' : 'ssd-json-status--err'
            }`}
            role={mockParse.ok ? 'status' : 'alert'}
            data-testid="debugger-mock-json-status"
          >
            {mockParse.ok ? (
              <>
                <CheckCircleOutlined aria-hidden="true" />
                <span>{tx('debuggerJsonValid', { count: mockParse.keyCount })}</span>
              </>
            ) : (
              <>
                <CloseCircleOutlined aria-hidden="true" />
                <span>{tx('debuggerJsonInvalid', { error: mockParse.error })}</span>
              </>
            )}
          </div>

          {/* Optional Sample Output JSON for Output Schema Gate Testing */}
          <Collapse
            size="small"
            defaultActiveKey={activeStepGate?.outputSchema ? ['sample-output'] : []}
            items={[
              {
                key: 'sample-output',
                label: tx('debuggerSampleOutputHeader'),
                children: (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                    <Space size={6} wrap>
                      <Button
                        size="small"
                        icon={<ExperimentOutlined aria-hidden="true" />}
                        onClick={handleGenerateSampleOutput}
                        data-testid="debugger-gen-output-btn"
                      >
                        {tx('debuggerGenOutputBtn')}
                      </Button>
                      <Button
                        size="small"
                        onClick={() => setSampleOutputText('')}
                      >
                        {tx('debuggerClearBtn')}
                      </Button>
                    </Space>
                    <Input.TextArea
                      className="ssd-code-editor"
                      rows={4}
                      value={sampleOutputText}
                      onChange={(e) => setSampleOutputText(e.target.value)}
                      placeholder='{ "status": "ok" }'
                      aria-label={tx('debuggerSampleOutputHeader')}
                      aria-invalid={!sampleOutputParse.ok}
                      status={sampleOutputParse.ok ? undefined : 'error'}
                      data-testid="debugger-sample-output-json"
                    />
                    <div
                      className={`ssd-json-status ${
                        sampleOutputParse.ok ? 'ssd-json-status--ok' : 'ssd-json-status--err'
                      }`}
                      role={sampleOutputParse.ok ? 'status' : 'alert'}
                      data-testid="debugger-sample-output-status"
                    >
                      {sampleOutputParse.ok ? (
                        <>
                          <CheckCircleOutlined aria-hidden="true" />
                          <span>
                            {sampleOutputParse.hasValue
                              ? tx('debuggerOptionalJsonValid')
                              : tx('debuggerOptionalJsonEmpty')}
                          </span>
                        </>
                      ) : (
                        <>
                          <CloseCircleOutlined aria-hidden="true" />
                          <span>
                            {tx('debuggerJsonInvalid', { error: sampleOutputParse.error })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                ),
              },
            ]}
          />

          <div className="ssd-action-bar">
            <Space size={8}>
              <Button
                type="primary"
                icon={<PlayCircleOutlined aria-hidden="true" />}
                disabled={!canRunDebug}
                loading={debugLoading}
                onClick={() => void runSingleStepDebug()}
                data-testid="debugger-run-btn"
              >
                {tx('debuggerRunBtn')}
              </Button>
              {debugLoading ? (
                <Button
                  danger
                  icon={<CloseCircleOutlined aria-hidden="true" />}
                  onClick={handleCancelDebug}
                  data-testid="debugger-cancel-btn"
                >
                  {tx('debuggerCancelBtn')}
                </Button>
              ) : null}
            </Space>
          </div>
        </section>

        {debugError !== null ? (
          <StateError
            error={debugError}
            title={tx('debugRunFailed')}
            onRetry={() => void runSingleStepDebug()}
          />
        ) : null}

        {/* Dry-Run Result Inspector */}
        {debugResult ? (
          <section className="ssd-section" data-testid="debugger-result-section">
            <div className="ssd-section-head">
              <h3 className="ssd-section-title">
                <ExperimentOutlined aria-hidden="true" />
                <span>{tx('resultSectionTitle')}</span>
              </h3>
              <Space size={6} wrap>
                <Tag color="success" style={{ marginInlineEnd: 0 }}>
                  {tx('resultDryRunBadge')}
                </Tag>
                <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                  {`${debugResult.stepKey} · ${debugResult.stepTitle}`}
                </Tag>
                <Tag
                  icon={<ClockCircleOutlined aria-hidden="true" />}
                  style={{ marginInlineEnd: 0 }}
                  data-testid="debugger-result-latency"
                >
                  {tx('resultLatencyTag', { latency: formatLatencyMs(debugLatencyMs) })}
                </Tag>
                <Tag
                  color={debugResult.gateTriggered ? 'warning' : 'default'}
                  style={{ marginInlineEnd: 0 }}
                >
                  {debugResult.gateTriggered
                    ? tx('resultGateTriggeredTag')
                    : tx('resultGateNoneTag')}
                </Tag>
                {debugRanAt ? (
                  <span className="ssd-meta-stamp">{formatDateTime(debugRanAt)}</span>
                ) : null}
              </Space>
            </div>

            {/* Missing Params Warning */}
            {debugResult.missingParams.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                title={tx('resultMissingParamsTitle', {
                  count: debugResult.missingParams.length,
                })}
                description={
                  <Space size={6} wrap>
                    {debugResult.missingParams.map((p) => (
                      <Tag key={p} color="warning" style={{ marginInlineEnd: 0 }}>
                        {`{{params.${p}}}`}
                      </Tag>
                    ))}
                  </Space>
                }
                action={
                  <Button size="small" onClick={() => setActiveTab('params')}>
                    {tx('resultFillParamsBtn')}
                  </Button>
                }
                data-testid="debugger-missing-params-alert"
              />
            ) : null}

            {/* Resolved Prompt / Inputs */}
            <div>
              <div className="ssd-section-head" style={{ marginBottom: 6 }}>
                <Text strong style={{ fontSize: 13 }}>
                  {tx('resultResolvedPromptTitle')}
                </Text>
                <Button
                  size="small"
                  type="text"
                  icon={<CopyOutlined aria-hidden="true" />}
                  onClick={() => void handleCopyPlainText(debugResult.resolvedPrompt)}
                  data-testid="debugger-copy-prompt-btn"
                >
                  {tx('resultCopyPromptBtn')}
                </Button>
              </div>
              <pre className="ssd-console-block" data-testid="debugger-resolved-prompt">
                {debugResult.resolvedPrompt}
              </pre>
            </div>

            {/* Assertion Checks */}
            <div>
              <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>
                {tx('resultAssertionsTitle')}
              </Text>
              <div className="ssd-assertion-list" data-testid="debugger-assertions-list">
                {/* 1. Required Parameters */}
                <div
                  className={`ssd-assertion-row ${
                    debugResult.missingParams.length === 0
                      ? 'ssd-assertion-row--pass'
                      : 'ssd-assertion-row--fail'
                  }`}
                >
                  <div>
                    <Text strong style={{ fontSize: 12 }}>
                      {tx('assertParamsLabel')}
                    </Text>
                    <div className="ssd-section-sub">
                      {debugResult.missingParams.length === 0
                        ? tx('assertParamsPass')
                        : tx('assertParamsFail', {
                            names: debugResult.missingParams.join(', '),
                          })}
                    </div>
                  </div>
                  <Tag color={debugResult.missingParams.length === 0 ? 'success' : 'error'}>
                    {debugResult.missingParams.length === 0 ? 'PASS' : 'FAIL'}
                  </Tag>
                </div>

                {/* 2. Dry-Run Tool Isolation */}
                <div className="ssd-assertion-row ssd-assertion-row--pass">
                  <div>
                    <Text strong style={{ fontSize: 12 }}>
                      {tx('assertDryRunLabel')}
                    </Text>
                    <div className="ssd-section-sub">{tx('assertDryRunPass')}</div>
                  </div>
                  <Tag color="success">PASS</Tag>
                </div>

                {/* 3. Approval Gate Policy */}
                <div
                  className={`ssd-assertion-row ${
                    debugResult.gateTriggered
                      ? 'ssd-assertion-row--warn'
                      : 'ssd-assertion-row--pass'
                  }`}
                >
                  <div>
                    <Text strong style={{ fontSize: 12 }}>
                      {tx('assertGateLabel')}
                    </Text>
                    <div className="ssd-section-sub">
                      {debugResult.gateTriggered && debugResult.gatePolicy
                        ? tx('assertGateTriggered', {
                            policy: debugResult.gatePolicy.approverPolicy,
                            timeout: debugResult.gatePolicy.timeoutMinutes,
                          })
                        : tx('assertGateNone')}
                    </div>
                  </div>
                  <Tag color={debugResult.gateTriggered ? 'warning' : 'success'}>
                    {debugResult.gateTriggered ? 'GATE' : 'PASS'}
                  </Tag>
                </div>

                {/* 4. Output Schema Validation */}
                {(() => {
                  const osr = debugResult.outputSchemaResult;
                  const rowVariant = !osr.checked
                    ? ''
                    : osr.valid
                      ? ' ssd-assertion-row--pass'
                      : osr.blocked
                        ? ' ssd-assertion-row--fail'
                        : ' ssd-assertion-row--warn';
                  const tagColor = !osr.checked
                    ? 'default'
                    : osr.valid
                      ? 'success'
                      : osr.blocked
                        ? 'error'
                        : 'warning';
                  const tagText = !osr.checked
                    ? 'SKIP'
                    : osr.valid
                      ? 'PASS'
                      : osr.blocked
                        ? 'BLOCKED'
                        : 'WARN';
                  const detailText = !osr.checked
                    ? tx('assertSchemaSkipped')
                    : osr.valid
                      ? tx('assertSchemaPass', { enforcement: osr.enforcement })
                      : osr.blocked
                        ? tx('assertSchemaBlocked', {
                            detail: osr.errors.join('; ') || 'Schema mismatch',
                          })
                        : tx('assertSchemaWarn', {
                            detail: osr.warnings.join('; ') || 'Schema warning',
                          });

                  return (
                    <div
                      className={`ssd-assertion-row${rowVariant}`}
                      data-testid="debugger-assertion-schema"
                    >
                      <div>
                        <Text strong style={{ fontSize: 12 }}>
                          {tx('assertSchemaLabel')}
                        </Text>
                        <div className="ssd-section-sub">{detailText}</div>
                      </div>
                      <Tag color={tagColor}>{tagText}</Tag>
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* Simulated / Sample Output Snapshot */}
            {debugResult.simulatedOutput !== undefined || lastSubmittedSampleOutput !== undefined ? (
              <div>
                <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>
                  {tx('resultSimulatedOutputTitle')}
                </Text>
                <pre className="ssd-console-block" data-testid="debugger-simulated-output">
                  {JSON.stringify(
                    debugResult.simulatedOutput !== undefined
                      ? debugResult.simulatedOutput
                      : lastSubmittedSampleOutput,
                    null,
                    2,
                  )}
                </pre>
              </div>
            ) : null}

            {/* Warnings & stdout/stderr Diagnostics */}
            <div data-testid="debugger-diagnostics-section">
              <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>
                {tx('resultDiagnosticsTitle')}
              </Text>
              {debugResult.warnings.length > 0 ? (
                <div style={{ marginBottom: 8 }}>
                  <Space size={4} style={{ marginBottom: 4 }}>
                    <WarningOutlined aria-hidden="true" />
                    <Text style={{ fontSize: 12 }}>
                      {tx('resultWarningsHeading', { count: debugResult.warnings.length })}
                    </Text>
                  </Space>
                  <ul className="ssd-diag-list" data-testid="debugger-warnings-list">
                    {debugResult.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="ssd-section-sub" style={{ marginBottom: 8 }}>
                  {tx('resultNoWarnings')}
                </div>
              )}

              {debugResult.stdout || debugResult.stderr ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                  {debugResult.stdout ? (
                    <div>
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        {tx('resultStdoutHeading')}
                      </Text>
                      <pre className="ssd-console-block" data-testid="debugger-stdout">
                        {debugResult.stdout}
                      </pre>
                    </div>
                  ) : null}
                  {debugResult.stderr ? (
                    <div>
                      <Text type="danger" style={{ fontSize: 11 }}>
                        {tx('resultStderrHeading')}
                      </Text>
                      <pre className="ssd-console-block" data-testid="debugger-stderr">
                        {debugResult.stderr}
                      </pre>
                    </div>
                  ) : null}
                </div>
              ) : (
                <pre className="ssd-console-block" data-testid="debugger-streams-empty">
                  {tx('resultNoStreamOutput')}
                </pre>
              )}
            </div>
          </section>
        ) : null}
      </div>
    );
  };

  const displayName = sopName || schema?.title || schema?.slug || sopId || '';

  return (
    <Drawer
      open={open}
      onClose={onClose}
      afterOpenChange={drawerA11y.afterOpenChange}
      size={isMobile ? '100%' : 960}
      destroyOnHidden
      data-testid="sop-step-debugger-drawer"
      title={
        <Space size={8} wrap align="center">
          <ExperimentOutlined style={{ color: 'var(--acf-color-primary)' }} aria-hidden="true" />
          <span>{tx('drawerTitle')}</span>
          {displayName ? (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {displayName}
            </Tag>
          ) : null}
          <Tag style={{ marginInlineEnd: 0, fontSize: 11, fontWeight: 400 }}>
            {tx('drawerSubtitle')}
          </Tag>
        </Space>
      }
      extra={
        sopId ? (
          <Tooltip title={tx('refreshSchemaBtn')}>
            <Button
              size="small"
              icon={<ReloadOutlined aria-hidden="true" />}
              loading={schemaLoading}
              onClick={() => void loadSchema(sopId)}
              data-testid="ssd-refresh-schema-btn"
            >
              {tx('refreshSchemaBtn')}
            </Button>
          </Tooltip>
        ) : null
      }
    >
      <div
        ref={drawerA11y.contentRef}
        className="ssd-root"
        data-testid="sop-step-debugger-body"
        data-reduced-motion={reducedMotion ? 'true' : 'false'}
      >
        {!sopId && !propMarkdown ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tx('noSopSelected')} />
        ) : schemaError !== null ? (
          <StateError
            error={schemaError}
            title={tx('schemaLoadFailed')}
            onRetry={() => {
              if (sopId) void loadSchema(sopId);
            }}
          />
        ) : schemaLoading && !schema ? (
          <Spin spinning>
            <Skeleton active paragraph={{ rows: 6 }} />
          </Spin>
        ) : (
          <>
            {/* SOP Meta Strip */}
            {schema ? (
              <div className="ssd-meta-bar" data-testid="ssd-meta-bar">
                <div className="ssd-meta-chips">
                  <code className="ssd-finding-code">{schema.slug}</code>
                  <Tag color={statusTagColor(schema.status)} style={{ marginInlineEnd: 0 }}>
                    {schema.status}
                  </Tag>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {schema.currentVersion
                      ? tx('metaVersion', { ver: schema.currentVersion })
                      : tx('metaDraft')}
                  </Tag>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {tx('metaSteps', { count: steps.length })}
                  </Tag>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {tx('metaParams', { count: parameters.length })}
                  </Tag>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {tx('metaGates', { count: stepGates.length })}
                  </Tag>
                </div>
                {schemaFetchedAt ? (
                  <span className="ssd-meta-stamp">
                    {tx('metaFetchedAt', { time: formatDateTime(schemaFetchedAt) })}
                  </span>
                ) : null}
              </div>
            ) : null}

            <Tabs
              activeKey={activeTab}
              onChange={(key) => setActiveTab(key as SopStepDebuggerTabKey)}
              data-testid="ssd-tabs"
              items={[
                {
                  key: 'params',
                  label: (
                    <Space size={6}>
                      <SlidersOutlined aria-hidden="true" />
                      <span>{tx('tabParams')}</span>
                      {parameters.length > 0 ? (
                        <Badge count={parameters.length} size="small" color="blue" />
                      ) : null}
                    </Space>
                  ),
                  children: renderParamsTab(),
                },
                {
                  key: 'validator',
                  label: (
                    <Space size={6}>
                      <SafetyCertificateOutlined aria-hidden="true" />
                      <span>{tx('tabValidator')}</span>
                      {findingCounts.errors > 0 ? (
                        <Badge count={findingCounts.errors} size="small" />
                      ) : findingCounts.warnings > 0 ? (
                        <Badge count={findingCounts.warnings} size="small" color="gold" />
                      ) : null}
                    </Space>
                  ),
                  children: renderValidatorTab(),
                },
                {
                  key: 'debugger',
                  label: (
                    <Space size={6}>
                      <BugOutlined aria-hidden="true" />
                      <span>{tx('tabDebugger')}</span>
                      {debugResult?.outputSchemaResult.blocked ? (
                        <ExclamationCircleOutlined
                          style={{ color: 'var(--acf-color-danger)' }}
                          aria-hidden="true"
                        />
                      ) : null}
                    </Space>
                  ),
                  children: renderDebuggerTab(),
                },
              ]}
            />
          </>
        )}
      </div>
    </Drawer>
  );
}

export default SopStepDebuggerDrawer;
