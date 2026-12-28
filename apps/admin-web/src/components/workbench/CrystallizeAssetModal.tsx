// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2455 > 900、CrystallizeAssetModal@L698 函数体 1838 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Collapse,
  Descriptions,
  Empty,
  Input,
  Modal,
  Progress,
  Result,
  Row,
  Col,
  Segmented,
  Select,
  Space,
  Spin,
  Steps,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ButtonProps } from 'antd';
import {
  ApiOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  EyeOutlined,
  FileTextOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ScheduleOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import '../../i18n';
import {
  CRYSTALLIZE_ACTION_TYPES,
  CRYSTALLIZE_BODY_MARKDOWN_MAX,
  CRYSTALLIZE_CRON_PRESETS,
  CRYSTALLIZE_DESCRIPTION_MAX,
  CRYSTALLIZE_MAX_PARAMS,
  CRYSTALLIZE_PARAM_LABEL_MAX,
  CRYSTALLIZE_PARAM_TYPES,
  CRYSTALLIZE_PARAM_VALUE_MAX,
  CRYSTALLIZE_PROMPT_TEMPLATE_MAX,
  CRYSTALLIZE_TITLE_MAX,
  commitSessionCrystallize,
  crystallizeSession,
  describeCronExpression,
  isValidCron5FieldClient,
  isValidCrystallizeParamName,
  isValidCrystallizeSopSlug,
  previewSessionCrystallize,
  sanitizeParamNameDraft,
  sanitizeSopSlugDraft,
  type CrystallizeActionType,
  type CrystallizeParamType,
  type CrystallizeTarget,
  type CrystallizeTriggerType,
} from '../../api/sessionCrystallize';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { CARD_RADIUS, FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import MarkdownView from '../MarkdownView';

const { Text, Paragraph } = Typography;

export type SessionCrystallizeResponse = Awaited<ReturnType<typeof crystallizeSession>>;
export type CrystallizeSessionPayload = Parameters<typeof crystallizeSession>[1];
export type CrystallizeParamSchemaItem = SessionCrystallizeResponse['paramsSchema'][number];
export type CrystallizeDetectedTool = SessionCrystallizeResponse['detectedTools'][number];
export type CrystallizeSopDraftPreview = SessionCrystallizeResponse['sopDraftPreview'];
export type CrystallizeAutomationPreview = SessionCrystallizeResponse['automationPreview'];
export type CrystallizeCreatedAsset = NonNullable<SessionCrystallizeResponse['created']>;

export interface CrystallizeAssetModalProps {
  /** 是否打开向导弹窗。 */
  open: boolean;
  /** 源会话 UUID；为空时禁止发起蒸馏请求。 */
  sessionId: string | null | undefined;
  /** 可选会话标题，用于加载态副标题展示。 */
  sessionTitle?: string | null;
  /** 初始沉淀目标，默认 `sop_draft`。 */
  defaultTarget?: CrystallizeTarget;
  /** 关闭弹窗回调。 */
  onClose: () => void;
  /** 落库成功回调（便于工作台刷新角标或上报埋点）。 */
  onCreated?: (created: CrystallizeCreatedAsset, response: SessionCrystallizeResponse) => void;
  /** 可选自定义导航回调；未传时在 Router 上下文内使用 `useNavigate`，否则回退整页跳转。 */
  onNavigate?: (path: string) => void;
}

export interface CrystallizeAssetButtonProps {
  /** 源会话 UUID；为空时按钮自动禁用并给出提示。 */
  sessionId: string | null | undefined;
  /** 可选会话标题，透传给弹窗。 */
  sessionTitle?: string | null;
  /** 初始沉淀目标，默认 `sop_draft`。 */
  defaultTarget?: CrystallizeTarget;
  /** Ant Design 按钮尺寸，默认 `small` 贴合工作台顶栏/会话操作栏。 */
  size?: ButtonProps['size'];
  /** Ant Design 按钮变体，默认 `default`。 */
  type?: ButtonProps['type'];
  /** 附加样式类（如工作台顶栏 `cxwb-toggle`）。 */
  className?: string;
  /** 额外禁用开关。 */
  disabled?: boolean;
  /** 自定义按钮文案（未传时自动适配中英文）。 */
  label?: string;
  /** 仅显示图标模式（适合紧凑会话菜单或图标工具条）。 */
  iconOnly?: boolean;
  /** 测试定位 `data-testid`。 */
  testId?: string;
  /** 落库成功回调。 */
  onCreated?: (created: CrystallizeCreatedAsset, response: SessionCrystallizeResponse) => void;
  /** 可选自定义导航回调。 */
  onNavigate?: (path: string) => void;
}

interface EditableParamRow extends CrystallizeParamSchemaItem {
  /** 稳定前端行键，避免编辑 `name` 时输入框失焦。 */
  _rowId: string;
}

type MarkdownViewMode = 'edit' | 'preview';

interface CrystallizeCopy {
  buttonLabel: string;
  buttonTooltip: string;
  noSessionTooltip: string;
  modalTitle: string;
  modalSubtitle: string;
  stepExtractTitle: string;
  stepExtractDesc: string;
  stepDoneTitle: string;
  stepDoneDesc: string;
  targetSopLabel: string;
  targetSopBadge: string;
  targetAutoLabel: string;
  targetAutoBadge: string;
  loadingTitle: string;
  loadingDesc: string;
  noSessionTitle: string;
  noSessionDesc: string;
  loadErrorTitle: string;
  retryExtract: string;
  reExtract: string;
  goalSummaryLabel: string;
  statTools: (count: number) => string;
  statSuccessRate: (pct: number) => string;
  statParams: (count: number) => string;
  safetySopTitle: string;
  safetySopDesc: string;
  safetyAutoTitle: string;
  safetyAutoDesc: string;
  toolsSectionTitle: string;
  toolsEmpty: string;
  toolCallsSummary: (calls: number, ok: number, pct: number) => string;
  toolSampleArgsTitle: string;
  tierRead: string;
  tierWrite: string;
  tierDangerous: string;
  tierUnknown: string;
  paramsSectionTitle: string;
  paramsAdd: string;
  paramsLimitReached: string;
  paramsEmptyTitle: string;
  paramsEmptyHint: string;
  paramsInsertHint: string;
  paramNamePlaceholder: string;
  paramLabelPlaceholder: string;
  paramDefaultPlaceholder: string;
  paramRequired: string;
  paramExamplePrefix: string;
  paramInsertTooltip: (name: string) => string;
  paramInsertedToast: (name: string) => string;
  paramDeleteTooltip: string;
  paramNameInvalid: string;
  paramNameDuplicate: string;
  paramTypeLabels: Record<CrystallizeParamType, string>;
  configSectionTitle: string;
  titleLabel: string;
  titlePlaceholder: string;
  titleRequiredError: string;
  slugLabel: string;
  slugPlaceholder: string;
  slugAutoGenerate: string;
  slugHint: string;
  slugInvalidError: string;
  bodyMarkdownLabel: string;
  bodyMarkdownPlaceholder: string;
  viewModeEdit: string;
  viewModePreview: string;
  frontMatterLabel: string;
  copyContent: string;
  copiedToast: string;
  copyFailToast: string;
  descriptionLabel: string;
  descriptionPlaceholder: string;
  triggerTypeLabel: string;
  triggerLabels: Record<CrystallizeTriggerType, string>;
  cronPresetsLabel: string;
  cronInputLabel: string;
  cronPlaceholder: string;
  cronInvalidError: string;
  webhookHintTitle: string;
  webhookHintDesc: string;
  manualHintTitle: string;
  manualHintDesc: string;
  eventTriggerHint: (triggerLabel: string) => string;
  actionSectionLabel: string;
  actionLabels: Record<CrystallizeActionType, string>;
  employeeIdLabel: string;
  employeeIdPlaceholder: string;
  employeeIdRequiredError: string;
  notifySummaryLabel: string;
  taskIdLabel: string;
  taskIdPlaceholder: string;
  taskIdRequiredError: string;
  actionNotifyNote: string;
  actionRecordNote: string;
  promptTemplateLabel: string;
  promptTemplatePlaceholder: string;
  promptTemplateRequiredError: string;
  insertParamPrefix: string;
  validationSummaryTitle: string;
  cancelBtn: string;
  submitSopBtn: string;
  submitAutoBtn: string;
  submittingBtn: string;
  resultSopTitle: string;
  resultSopSubTitle: string;
  resultAutoTitle: string;
  resultAutoSubTitle: string;
  resultFieldTitle: string;
  resultFieldStatus: string;
  resultFieldSlug: string;
  resultFieldTrigger: string;
  resultFieldAssetId: string;
  resultFieldSourceSession: string;
  statusDraftBadge: string;
  statusDisabledBadge: string;
  goToSopBtn: string;
  goToWorkbenchDraftBtn: string;
  goToAutoBtn: string;
  nonAdminSopHint: string;
  crystallizeOtherSopBtn: string;
  crystallizeOtherAutoBtn: string;
  stayWorkbenchBtn: string;
}

function getCopy(isEn: boolean): CrystallizeCopy {
  if (isEn) {
    return {
      buttonLabel: 'Crystallize Asset',
      buttonTooltip: 'Turn this session into a reusable SOP draft or personal automation rule',
      noSessionTooltip: 'Start or open a session first to crystallize it',
      modalTitle: 'Crystallize Session into Automation Asset',
      modalSubtitle: 'Extract verified tools, parameter slots, and reusable templates from this run',
      stepExtractTitle: 'Extract & Refine',
      stepExtractDesc: 'Review trajectory, edit params & template',
      stepDoneTitle: 'Asset Saved',
      stepDoneDesc: 'Safe initial state, ready for review',
      targetSopLabel: 'Standard Operating Procedure (SOP Draft)',
      targetSopBadge: 'Draft',
      targetAutoLabel: 'Personal Schedule / Webhook Automation',
      targetAutoBadge: 'Disabled',
      loadingTitle: 'Analyzing session trajectory…',
      loadingDesc: 'Extracting tool invocations, parameter slots, SOP Markdown, and schedule suggestions.',
      noSessionTitle: 'No active session selected',
      noSessionDesc: 'Open a completed or active workbench session before crystallizing it.',
      loadErrorTitle: 'Failed to extract preview from this session',
      retryExtract: 'Retry Extraction',
      reExtract: 'Re-extract',
      goalSummaryLabel: 'Extracted Goal Summary',
      statTools: (count) => `${count} tools`,
      statSuccessRate: (pct) => `${pct}% ok`,
      statParams: (count) => `${count} params`,
      safetySopTitle: 'Safety guarantee: Saved as SOP Draft (never auto-published)',
      safetySopDesc:
        'Persisted with status = draft and linked to source_session_id. Review and publish manually in SOP Management before assigning to executors.',
      safetyAutoTitle: 'Safety guarantee: Saved in Disabled state (never runs automatically)',
      safetyAutoDesc:
        'Persisted with enabled = false so unverified schedules or webhooks never fire unexpectedly. Review your rule in Personal Automations and toggle it on when ready.',
      toolsSectionTitle: 'Detected Tools & Capabilities',
      toolsEmpty:
        'No external tool calls were recorded in this session. It will be saved as a pure instruction template.',
      toolCallsSummary: (calls, ok, pct) => `${calls} call${calls > 1 ? 's' : ''} · ${ok}/${calls} (${pct}%)`,
      toolSampleArgsTitle: 'Redacted sample args',
      tierRead: 'Read',
      tierWrite: 'Write',
      tierDangerous: 'High Risk',
      tierUnknown: 'Tool',
      paramsSectionTitle: 'Parameter Schema',
      paramsAdd: 'Add Param',
      paramsLimitReached: `Up to ${CRYSTALLIZE_MAX_PARAMS} parameters supported`,
      paramsEmptyTitle: 'No variable parameters detected',
      paramsEmptyHint: 'Add placeholders such as service_name or env to make this workflow reusable.',
      paramsInsertHint: 'Click {{name}} to insert placeholder into the active template',
      paramNamePlaceholder: 'param_name (snake_case)',
      paramLabelPlaceholder: 'Display label',
      paramDefaultPlaceholder: 'Default value (optional)',
      paramRequired: 'Required',
      paramExamplePrefix: 'Sample:',
      paramInsertTooltip: (name) => `Insert {{${name}}} into editor`,
      paramInsertedToast: (name) => `Inserted {{${name}}}`,
      paramDeleteTooltip: 'Remove parameter',
      paramNameInvalid: 'Start with a lowercase letter; use a-z, 0-9, _ (1-64 chars)',
      paramNameDuplicate: 'Duplicate parameter name',
      paramTypeLabels: {
        string: 'String',
        number: 'Number',
        boolean: 'Boolean',
        date: 'Date',
        enum: 'Enum',
      },
      configSectionTitle: 'Target Asset Configuration',
      titleLabel: 'Asset Title',
      titlePlaceholder: 'e.g., Daily Order Service Health Check',
      titleRequiredError: 'Please enter a title for the asset.',
      slugLabel: 'SOP Slug',
      slugPlaceholder: 'daily-order-service-check',
      slugAutoGenerate: 'From Title',
      slugHint: 'Lowercase letters, digits, hyphens (1-128). Leave blank to auto-generate.',
      slugInvalidError: 'Slug must start with a-z/0-9 and contain only lowercase letters, digits, and hyphens.',
      bodyMarkdownLabel: 'SOP Markdown Body',
      bodyMarkdownPlaceholder: 'Edit the structured SOP steps, parameters, and acceptance criteria…',
      viewModeEdit: 'Edit',
      viewModePreview: 'Preview',
      frontMatterLabel: 'Declarative Front-Matter YAML (auto-validated)',
      copyContent: 'Copy',
      copiedToast: 'Copied to clipboard',
      copyFailToast: 'Copy failed',
      descriptionLabel: 'Rule Description',
      descriptionPlaceholder: 'Describe what this automation checks or automates…',
      triggerTypeLabel: 'Trigger Type',
      triggerLabels: {
        schedule: 'Schedule (Cron)',
        webhook: 'Inbound Webhook',
        manual: 'Manual Trigger',
        task_failed: 'Task Failed Event',
        approval_pending: 'Approval Pending',
        mention: 'Mention Event',
      },
      cronPresetsLabel: 'Quick Schedule Presets',
      cronInputLabel: '5-Field Cron Expression',
      cronPlaceholder: '0 9 * * 1-5',
      cronInvalidError: 'Enter a valid 5-field cron expression (minute hour day month weekday).',
      webhookHintTitle: 'Inbound Webhook workflow',
      webhookHintDesc:
        'After saving in disabled state, open Personal Automations to generate your secret webhook token and enable external triggers (CI/CD, alerts, bots).',
      manualHintTitle: 'On-demand execution',
      manualHintDesc: 'Run manually anytime from Personal Automations after enabling.',
      eventTriggerHint: (triggerLabel) =>
        `Triggered by "${triggerLabel}" events once enabled in Personal Automations.`,
      actionSectionLabel: 'Execution Action',
      actionLabels: {
        run_employee: 'Run Digital Employee',
        notify: 'Send Summary Notification',
        run_task: 'Run Scheduled Task',
        record: 'Record Run Only',
      },
      employeeIdLabel: 'Bound Digital Employee ID',
      employeeIdPlaceholder: 'Enter Digital Employee ID',
      employeeIdRequiredError: 'Digital Employee ID is required for "Run Digital Employee" action.',
      notifySummaryLabel: 'Push summary notification after execution',
      taskIdLabel: 'Target Task ID',
      taskIdPlaceholder: 'Enter Task ID',
      taskIdRequiredError: 'Task ID is required for "Run Scheduled Task" action.',
      actionNotifyNote: 'The parameterized prompt template below will be used as the notification body.',
      actionRecordNote: 'Only records an execution log entry when triggered.',
      promptTemplateLabel: 'Parameterized Prompt Template',
      promptTemplatePlaceholder: 'Instruction template using {{param}} placeholders…',
      promptTemplateRequiredError: 'Prompt template cannot be empty when running a Digital Employee.',
      insertParamPrefix: 'Insert:',
      validationSummaryTitle: 'Please fix the following before saving',
      cancelBtn: 'Cancel',
      submitSopBtn: 'Save as SOP Draft',
      submitAutoBtn: 'Save Automation (Disabled)',
      submittingBtn: 'Saving…',
      resultSopTitle: 'SOP Draft Saved Successfully',
      resultSopSubTitle:
        'Saved in draft status with full parameter schema and source session lineage. It will not execute until reviewed and published.',
      resultAutoTitle: 'Personal Automation Rule Saved (Disabled)',
      resultAutoSubTitle:
        'Saved with enabled = false for safety. Review the schedule or webhook token on Personal Automations and enable it in one click.',
      resultFieldTitle: 'Asset Title',
      resultFieldStatus: 'Initial State',
      resultFieldSlug: 'SOP Slug',
      resultFieldTrigger: 'Trigger',
      resultFieldAssetId: 'Asset ID',
      resultFieldSourceSession: 'Source Session',
      statusDraftBadge: 'Draft (Not Published)',
      statusDisabledBadge: 'Disabled (Pending Review)',
      goToSopBtn: 'View SOP Draft',
      goToWorkbenchDraftBtn: 'Open Draft in Workbench',
      goToAutoBtn: 'Go Enable Automation',
      nonAdminSopHint:
        'SOP Management requires admin review to publish. Your draft ID & slug are saved—share them with an admin or return to the workbench.',
      crystallizeOtherSopBtn: 'Also Save as SOP Draft',
      crystallizeOtherAutoBtn: 'Also Save as Automation',
      stayWorkbenchBtn: 'Stay in Workbench',
    };
  }

  return {
    buttonLabel: '沉淀为资产',
    buttonTooltip: '将当前会话一键蒸馏为可复用的 SOP 草稿或个人自动化规则',
    noSessionTooltip: '请先打开或发起一个会话后再沉淀资产',
    modalTitle: '一键沉淀为自动化资产',
    modalSubtitle: '自动提炼本次会话的工具调用链、可变参数槽位与可执行模板',
    stepExtractTitle: '轨迹提炼与微调',
    stepExtractDesc: '确认工具链、编辑参数与模板',
    stepDoneTitle: '安全落库完成',
    stepDoneDesc: '初始隔离态，核对后启用',
    targetSopLabel: '标准作业程序（SOP 草稿）',
    targetSopBadge: '草稿态',
    targetAutoLabel: '个人定时 / Webhook 自动化规则',
    targetAutoBadge: '默认禁用',
    loadingTitle: '正在提炼会话轨迹与参数结构…',
    loadingDesc: '自动分析工具调用记录、脱敏参数槽位、SOP Markdown 正文与推荐定时表达式。',
    noSessionTitle: '尚未选择会话',
    noSessionDesc: '请先在工作台打开任意会话，再将其蒸馏沉淀为 SOP 草稿或自动化规则。',
    loadErrorTitle: '会话轨迹提炼失败',
    retryExtract: '重新提炼',
    reExtract: '重新提炼',
    goalSummaryLabel: '提炼目标摘要',
    statTools: (count) => `识别工具 ${count} 个`,
    statSuccessRate: (pct) => `调用成功率 ${pct}%`,
    statParams: (count) => `参数槽位 ${count} 个`,
    safetySopTitle: '安全落库说明：SOP 落库恒为「草稿态（不自动发布）」',
    safetySopDesc:
      '系统仅保存为 status = draft 并保留来源会话血缘（source_session_id），绝不会自动发布或下发至执行器；请前往 SOP 管理页审阅校验后手动发布。',
    safetyAutoTitle: '安全落库说明：个人自动化落库恒为「默认禁用态（核对后一键开启）」',
    safetyAutoDesc:
      '系统强制以 enabled = false 落库，避免未经人工核对的定时任务或 Webhook 立即触发；保存后请前往个人自动化页核对配置并一键开启。',
    toolsSectionTitle: '自动识别的工具与能力清单',
    toolsEmpty: '本次会话未调用外部工具，将按纯指令模板沉淀为可复用资产。',
    toolCallsSummary: (calls, ok, pct) => `调用 ${calls} 次 · 成功 ${ok}/${calls}（${pct}%）`,
    toolSampleArgsTitle: '脱敏参数示例',
    tierRead: '只读',
    tierWrite: '写入',
    tierDangerous: '高危',
    tierUnknown: '工具',
    paramsSectionTitle: '可编辑参数 Schema',
    paramsAdd: '新增参数',
    paramsLimitReached: `最多支持 ${CRYSTALLIZE_MAX_PARAMS} 个参数槽位`,
    paramsEmptyTitle: '暂未识别出可变参数',
    paramsEmptyHint: '可按需手动添加如 service_name、env 等参数，便于后续跨环境复用。',
    paramsInsertHint: '点击 {{参数名}} 可快速插入到右侧正文 / 提示词模板',
    paramNamePlaceholder: '参数标识（如 service_name）',
    paramLabelPlaceholder: '展示名称（如 目标服务）',
    paramDefaultPlaceholder: '默认值（可选）',
    paramRequired: '必填',
    paramExamplePrefix: '提取示例：',
    paramInsertTooltip: (name) => `点击插入 {{${name}}} 到右侧模板`,
    paramInsertedToast: (name) => `已插入占位符 {{${name}}}`,
    paramDeleteTooltip: '删除该参数',
    paramNameInvalid: '须以小写字母开头，仅含小写字母/数字/下划线（1–64 位）',
    paramNameDuplicate: '参数标识重复',
    paramTypeLabels: {
      string: '文本',
      number: '数字',
      boolean: '布尔',
      date: '日期',
      enum: '枚举',
    },
    configSectionTitle: '目标资产配置与预览编辑',
    titleLabel: '资产标题',
    titlePlaceholder: '例如：订单服务每日巡检与异常排查',
    titleRequiredError: '请填写资产标题。',
    slugLabel: 'SOP 唯一标识（Slug）',
    slugPlaceholder: 'daily-order-service-check',
    slugAutoGenerate: '按标题生成',
    slugHint: '仅允许小写字母、数字与连字符（1–128 位）；留空由服务端自动生成唯一标识。',
    slugInvalidError: 'Slug 须以小写字母或数字开头，且仅包含小写字母、数字和连字符。',
    bodyMarkdownLabel: 'SOP Markdown 正文',
    bodyMarkdownPlaceholder: '编辑结构化 SOP 目标、参数表、步骤清单与验收标准…',
    viewModeEdit: '源码编辑',
    viewModePreview: '渲染预览',
    frontMatterLabel: '声明式 Front-Matter YAML（已通过草稿校验）',
    copyContent: '复制',
    copiedToast: '已复制到剪贴板',
    copyFailToast: '复制失败',
    descriptionLabel: '规则说明',
    descriptionPlaceholder: '补充自动化规则的业务用途与触发背景…',
    triggerTypeLabel: '触发方式',
    triggerLabels: {
      schedule: '定时调度（Cron）',
      webhook: 'Webhook 入站',
      manual: '手动触发',
      task_failed: '任务失败事件',
      approval_pending: '审批待处理事件',
      mention: '提及事件',
    },
    cronPresetsLabel: '快捷定时预设',
    cronInputLabel: '5 字段 Cron 定时表达式',
    cronPlaceholder: '0 9 * * 1-5',
    cronInvalidError: '请输入合法的 5 字段标准 Cron（分 时 日 月 周）。',
    webhookHintTitle: 'Webhook 入站触发说明',
    webhookHintDesc:
      '保存后规则默认为禁用态；前往「个人自动化」页面生成/复制专属 Webhook 令牌并开启规则，即可对接告警平台、CI/CD 或 IM 机器人触发。',
    manualHintTitle: '手动按需触发',
    manualHintDesc: '保存并开启后，可在个人自动化列表中随时点击一键运行。',
    eventTriggerHint: (triggerLabel) =>
      `开启后将监听「${triggerLabel}」事件自动执行。`,
    actionSectionLabel: '触发执行动作',
    actionLabels: {
      run_employee: '调用数字员工执行',
      notify: '推送摘要通知',
      run_task: '触发平台任务',
      record: '仅记录运行台账',
    },
    employeeIdLabel: '绑定数字员工 ID',
    employeeIdPlaceholder: '请输入数字员工 ID',
    employeeIdRequiredError: '「调用数字员工执行」动作需要填写绑定的数字员工 ID。',
    notifySummaryLabel: '执行完成后自动推送摘要通知',
    taskIdLabel: '目标任务 ID',
    taskIdPlaceholder: '请输入任务 ID',
    taskIdRequiredError: '「触发平台任务」动作需要填写目标任务 ID。',
    actionNotifyNote: '下方参数化提示词模板将作为通知正文摘要推送。',
    actionRecordNote: '触发时仅写入个人自动化运行台账，不外发通知。',
    promptTemplateLabel: '提炼后的提示词模板',
    promptTemplatePlaceholder: '可使用 {{param}} 参数占位符编写执行指令模板…',
    promptTemplateRequiredError: '「调用数字员工执行」动作的提示词模板不能为空。',
    insertParamPrefix: '插入参数：',
    validationSummaryTitle: '提交前请先修正以下配置',
    cancelBtn: '取消',
    submitSopBtn: '保存为 SOP 草稿',
    submitAutoBtn: '保存为自动化规则（默认禁用）',
    submittingBtn: '正在落库…',
    resultSopTitle: 'SOP 草稿已成功沉淀',
    resultSopSubTitle:
      '已按草稿态安全落库并保留完整参数 Schema 与来源会话血缘，审阅发布前不会自动执行。',
    resultAutoTitle: '个人自动化规则已保存（默认禁用）',
    resultAutoSubTitle:
      '规则已按默认禁用态安全落库，不会自动触发；请前往个人自动化页核对定时 / Webhook 配置后一键开启。',
    resultFieldTitle: '资产标题',
    resultFieldStatus: '落库初始态',
    resultFieldSlug: 'SOP Slug',
    resultFieldTrigger: '触发配置',
    resultFieldAssetId: '资产 ID',
    resultFieldSourceSession: '来源会话',
    statusDraftBadge: '草稿态（未发布）',
    statusDisabledBadge: '默认禁用（待开启）',
    goToSopBtn: '前往查看 SOP 草稿',
    goToWorkbenchDraftBtn: '在工作台查看草稿',
    goToAutoBtn: '前往开启自动化规则',
    nonAdminSopHint:
      'SOP 管理台需要管理员权限进行审阅与发布；草稿 ID 与 Slug 已落库保存，可复制发给管理员或返回工作台查看。',
    crystallizeOtherSopBtn: '继续沉淀为 SOP 草稿',
    crystallizeOtherAutoBtn: '继续沉淀为自动化规则',
    stayWorkbenchBtn: '留在工作台',
  };
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { code?: unknown; name?: unknown; __CANCEL__?: unknown };
  return (
    candidate.__CANCEL__ === true ||
    candidate.code === 'ERR_CANCELED' ||
    candidate.name === 'AbortError' ||
    candidate.name === 'CanceledError'
  );
}

function toolTierMeta(
  tier: string,
  copy: CrystallizeCopy,
): { color: string; label: string } {
  const normalized = (tier ?? '').toLowerCase();
  if (normalized === 'dangerous') return { color: 'error', label: copy.tierDangerous };
  if (normalized === 'write') return { color: 'warning', label: copy.tierWrite };
  if (normalized === 'read') return { color: 'blue', label: copy.tierRead };
  return { color: 'default', label: copy.tierUnknown };
}

function RouterAwareNavigateButton({
  path,
  label,
  icon,
  type = 'primary',
  testId,
  onNavigate,
  onAfterNavigate,
}: {
  path: string;
  label: string;
  icon?: React.ReactNode;
  type?: ButtonProps['type'];
  testId?: string;
  onNavigate?: (path: string) => void;
  onAfterNavigate?: () => void;
}) {
  const navigate = useNavigate();
  return (
    <Button
      type={type}
      icon={icon}
      data-testid={testId}
      onClick={() => {
        onAfterNavigate?.();
        if (onNavigate) {
          onNavigate(path);
        } else {
          navigate(path);
        }
      }}
    >
      {label}
    </Button>
  );
}

function SmartNavigateButton({
  path,
  label,
  icon,
  type = 'primary',
  testId,
  onNavigate,
  onAfterNavigate,
}: {
  path: string;
  label: string;
  icon?: React.ReactNode;
  type?: ButtonProps['type'];
  testId?: string;
  onNavigate?: (path: string) => void;
  onAfterNavigate?: () => void;
}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <RouterAwareNavigateButton
        path={path}
        label={label}
        icon={icon}
        type={type}
        testId={testId}
        onNavigate={onNavigate}
        onAfterNavigate={onAfterNavigate}
      />
    );
  }
  return (
    <Button
      type={type}
      icon={icon}
      data-testid={testId}
      onClick={() => {
        onAfterNavigate?.();
        if (onNavigate) {
          onNavigate(path);
        } else if (typeof window !== 'undefined') {
          window.location.assign(path);
        }
      }}
    >
      {label}
    </Button>
  );
}

/**
 * 工作台会话一键蒸馏双步向导弹窗。
 *
 * Step 1：打开自动调 `POST /api/agent/sessions/:id/crystallize` (`dryRun: true`) 提炼会话轨迹，
 * 支持在 SOP 草稿与个人定时/Webhook 自动化之间切换，并实时微调工具/参数/标题/Slug/Cron/模板；
 * Step 2：提交落库（`dryRun: false`）后呈现资产定位卡与一键直达入口。
 */
export function CrystallizeAssetModal({
  open,
  sessionId,
  sessionTitle,
  defaultTarget = 'sop_draft',
  onClose,
  onCreated,
  onNavigate,
}: CrystallizeAssetModalProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const currentUser = useAuthStore((s) => s.user);
  const isEn = (i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = useMemo(() => getCopy(isEn), [isEn]);

  const trimmedSessionId = (sessionId ?? '').trim();

  // 向导状态
  const [target, setTarget] = useState<CrystallizeTarget>(defaultTarget);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SessionCrystallizeResponse | null>(null);

  // 可编辑表单态（跨目标切换时保留各自字段编辑成果）
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [bodyMarkdown, setBodyMarkdown] = useState('');
  const [markdownViewMode, setMarkdownViewMode] = useState<MarkdownViewMode>('edit');
  const [params, setParams] = useState<EditableParamRow[]>([]);

  const [description, setDescription] = useState('');
  const [triggerType, setTriggerType] = useState<CrystallizeTriggerType>('schedule');
  const [cron, setCron] = useState('0 9 * * 1-5');
  const [actionType, setActionType] = useState<CrystallizeActionType>('notify');
  const [employeeId, setEmployeeId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [notifySummary, setNotifySummary] = useState(true);
  const [promptTemplate, setPromptTemplate] = useState('');

  // 提交与结果态
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<{
    asset: CrystallizeCreatedAsset;
    response: SessionCrystallizeResponse;
  } | null>(null);

  const rowSeqRef = useRef(0);
  const extractSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const nextRowId = useCallback(() => {
    rowSeqRef.current += 1;
    return `cryst-param-${rowSeqRef.current}`;
  }, []);

  const hydrateFromPreview = useCallback(
    (data: SessionCrystallizeResponse) => {
      setPreview(data);
      setTitle(data.suggestedTitle || data.sopDraftPreview.title || '');
      setSlug(data.sopDraftPreview.slug || '');
      setBodyMarkdown(data.sopDraftPreview.bodyMarkdown || '');
      setParams(
        (data.paramsSchema ?? []).map((item) => ({
          ...item,
          defaultValue: item.defaultValue ?? null,
          example: item.example ?? '',
          _rowId: nextRowId(),
        })),
      );
      setDescription(data.automationPreview.description || '');
      setTriggerType(data.automationPreview.triggerType || data.suggestedTriggerType || 'schedule');
      const previewCron =
        typeof data.automationPreview.triggerConfig?.cron === 'string' &&
        data.automationPreview.triggerConfig.cron.trim()
          ? data.automationPreview.triggerConfig.cron.trim()
          : data.suggestedCron || '0 9 * * 1-5';
      setCron(previewCron);
      setActionType(data.automationPreview.actionType || 'notify');
      const rawEmpId = data.automationPreview.actionConfig?.employeeId;
      setEmployeeId(typeof rawEmpId === 'string' ? rawEmpId : '');
      const rawTaskId =
        data.automationPreview.actionConfig?.taskId ??
        data.automationPreview.triggerConfig?.taskId;
      setTaskId(typeof rawTaskId === 'string' ? rawTaskId : '');
      const rawNotifySummary = data.automationPreview.actionConfig?.notifySummary;
      setNotifySummary(typeof rawNotifySummary === 'boolean' ? rawNotifySummary : true);
      const rawPrompt = data.automationPreview.actionConfig?.promptTemplate;
      setPromptTemplate(
        typeof rawPrompt === 'string' && rawPrompt.trim()
          ? rawPrompt
          : data.promptTemplate || '',
      );
      setValidationErrors([]);
      setSubmitError(null);
    },
    [nextRowId],
  );

  const runDryRunPreview = useCallback(
    async (sid: string, preferredTarget: CrystallizeTarget) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqSeq = extractSeqRef.current + 1;
      extractSeqRef.current = reqSeq;

      setLoadingPreview(true);
      setPreviewError(null);
      setSubmitError(null);
      setValidationErrors([]);
      try {
        const res = await previewSessionCrystallize(
          sid,
          { target: preferredTarget },
          controller.signal,
        );
        if (controller.signal.aborted || extractSeqRef.current !== reqSeq) return;
        hydrateFromPreview(res);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortLikeError(err)) return;
        if (extractSeqRef.current !== reqSeq) return;
        setPreviewError(getErrMsg(err, copy.loadErrorTitle));
      } finally {
        if (!controller.signal.aborted && extractSeqRef.current === reqSeq) {
          setLoadingPreview(false);
        }
      }
    },
    [copy.loadErrorTitle, hydrateFromPreview],
  );

  // 打开弹窗时自动触发 dryRun: true 提炼
  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    setTarget(defaultTarget);
    setCreatedResult(null);
    setMarkdownViewMode('edit');
    setPreview(null);
    setPreviewError(null);
    setSubmitError(null);
    setValidationErrors([]);

    if (!trimmedSessionId) {
      setLoadingPreview(false);
      return;
    }
    void runDryRunPreview(trimmedSessionId, defaultTarget);

    return () => {
      abortRef.current?.abort();
    };
  }, [open, trimmedSessionId, defaultTarget, runDryRunPreview]);

  // 参数名重复检测集合
  const duplicateParamNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of params) {
      const normalized = row.name.trim();
      if (!normalized) continue;
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, count] of counts.entries()) {
      if (count > 1) dups.add(k);
    }
    return dups;
  }, [params]);

  // 工具链聚合指标
  const toolStats = useMemo(() => {
    const tools = preview?.detectedTools ?? [];
    const totalCalls = tools.reduce((sum, item) => sum + item.callCount, 0);
    const totalOk = tools.reduce((sum, item) => sum + item.okCount, 0);
    const successRate = totalCalls > 0 ? Math.round((totalOk / totalCalls) * 100) : 100;
    return { count: tools.length, totalCalls, totalOk, successRate };
  }, [preview?.detectedTools]);

  // 参数增删改
  const handleAddParam = useCallback(() => {
    if (params.length >= CRYSTALLIZE_MAX_PARAMS) return;
    const existing = new Set(params.map((item) => item.name.trim()));
    let idx = params.length + 1;
    let candidate = `param_${idx}`;
    while (existing.has(candidate)) {
      idx += 1;
      candidate = `param_${idx}`;
    }
    setParams((prev) => [
      ...prev,
      {
        _rowId: nextRowId(),
        name: candidate,
        label: isEn ? `Parameter ${idx}` : `参数 ${idx}`,
        type: 'string',
        required: false,
        defaultValue: null,
        example: '',
      },
    ]);
  }, [isEn, nextRowId, params]);

  const handleUpdateParam = useCallback(
    <K extends keyof CrystallizeParamSchemaItem>(
      rowId: string,
      field: K,
      value: CrystallizeParamSchemaItem[K],
    ) => {
      setParams((prev) =>
        prev.map((row) => (row._rowId === rowId ? { ...row, [field]: value } : row)),
      );
      setValidationErrors([]);
    },
    [],
  );

  const handleRemoveParam = useCallback((rowId: string) => {
    setParams((prev) => prev.filter((row) => row._rowId !== rowId));
    setValidationErrors([]);
  }, []);

  // 点击参数名插入 `{{param}}` 到右侧当前模板编辑器
  const handleInsertPlaceholder = useCallback(
    (rawName: string) => {
      const cleanName = rawName.trim();
      if (!isValidCrystallizeParamName(cleanName)) return;
      const placeholder = `{{${cleanName}}}`;
      if (target === 'sop_draft') {
        setBodyMarkdown((prev) => (prev ? `${prev}\n${placeholder}` : placeholder));
        setMarkdownViewMode('edit');
      } else {
        setPromptTemplate((prev) => {
          const next = prev ? `${prev} ${placeholder}` : placeholder;
          return next.slice(0, CRYSTALLIZE_PROMPT_TEMPLATE_MAX);
        });
      }
      message.success(copy.paramInsertedToast(cleanName));
    },
    [copy, target],
  );

  const handleCopyText = useCallback(
    async (value: string) => {
      const ok = await copyText(value);
      if (ok) {
        message.success(copy.copiedToast);
      } else {
        message.error(copy.copyFailToast);
      }
    },
    [copy.copiedToast, copy.copyFailToast],
  );

  // 触发类型 Segmented 选项（含基础 3 项 + 若后端推荐了事件型触发器则动态保留）
  const triggerOptions = useMemo(() => {
    const base: CrystallizeTriggerType[] = ['schedule', 'webhook', 'manual'];
    const list: CrystallizeTriggerType[] = [...base];
    const suggested = preview?.automationPreview.triggerType;
    if (suggested && !list.includes(suggested)) {
      list.push(suggested);
    }
    if (!list.includes(triggerType)) {
      list.push(triggerType);
    }
    return list.map((value) => ({
      value,
      label: (
        <Space size={4}>
          {value === 'schedule' ? (
            <ScheduleOutlined />
          ) : value === 'webhook' ? (
            <ApiOutlined />
          ) : value === 'manual' ? (
            <ThunderboltOutlined />
          ) : (
            <ClockCircleOutlined />
          )}
          <span>{copy.triggerLabels[value]}</span>
        </Space>
      ),
    }));
  }, [copy.triggerLabels, preview?.automationPreview.triggerType, triggerType]);

  const cronDescription = useMemo(
    () => describeCronExpression(cron, isEn),
    [cron, isEn],
  );
  const cronValid = triggerType !== 'schedule' || isValidCron5FieldClient(cron);
  const slugValid = !slug.trim() || isValidCrystallizeSopSlug(slug);

  // 表单校验（提交前与后端 DTO 约束逐条对齐）
  const validateBeforeSubmit = useCallback((): string[] => {
    const errors: string[] = [];
    if (!title.trim()) {
      errors.push(copy.titleRequiredError);
    }

    let hasInvalidParamName = false;
    let hasDupParamName = false;
    const seen = new Set<string>();
    for (const row of params) {
      const name = row.name.trim();
      if (!isValidCrystallizeParamName(name)) {
        hasInvalidParamName = true;
      } else if (seen.has(name)) {
        hasDupParamName = true;
      } else {
        seen.add(name);
      }
    }
    if (hasInvalidParamName) errors.push(copy.paramNameInvalid);
    if (hasDupParamName) errors.push(copy.paramNameDuplicate);

    if (target === 'sop_draft') {
      if (slug.trim() && !isValidCrystallizeSopSlug(slug)) {
        errors.push(copy.slugInvalidError);
      }
    } else {
      if (triggerType === 'schedule' && !isValidCron5FieldClient(cron)) {
        errors.push(copy.cronInvalidError);
      }
      if (actionType === 'run_employee') {
        if (!employeeId.trim()) errors.push(copy.employeeIdRequiredError);
        if (!promptTemplate.trim()) errors.push(copy.promptTemplateRequiredError);
      }
      if (actionType === 'run_task' && !taskId.trim()) {
        errors.push(copy.taskIdRequiredError);
      }
    }

    return errors;
  }, [
    actionType,
    copy.cronInvalidError,
    copy.employeeIdRequiredError,
    copy.paramNameDuplicate,
    copy.paramNameInvalid,
    copy.promptTemplateRequiredError,
    copy.slugInvalidError,
    copy.taskIdRequiredError,
    copy.titleRequiredError,
    cron,
    employeeId,
    params,
    promptTemplate,
    slug,
    target,
    taskId,
    title,
    triggerType,
  ]);

  // Step 2：提交落库（dryRun: false）
  const handleCommit = useCallback(async () => {
    if (!trimmedSessionId || submitting) return;
    const errors = validateBeforeSubmit();
    if (errors.length > 0) {
      setValidationErrors(errors);
      return;
    }

    setValidationErrors([]);
    setSubmitError(null);
    setSubmitting(true);

    const normalizedParams: CrystallizeParamSchemaItem[] = params.map((row) => ({
      name: row.name.trim(),
      label: row.label.trim().slice(0, CRYSTALLIZE_PARAM_LABEL_MAX) || row.name.trim(),
      type: row.type,
      required: Boolean(row.required),
      defaultValue:
        row.defaultValue !== null && row.defaultValue.trim()
          ? row.defaultValue.trim().slice(0, CRYSTALLIZE_PARAM_VALUE_MAX)
          : null,
      example: (row.example ?? '').trim().slice(0, CRYSTALLIZE_PARAM_VALUE_MAX),
    }));

    try {
      const payload =
        target === 'sop_draft'
          ? {
              target: 'sop_draft' as const,
              title: title.trim(),
              ...(slug.trim() ? { slug: slug.trim() } : {}),
              promptTemplate: promptTemplate.trim() || undefined,
              bodyMarkdown: bodyMarkdown.trim() || undefined,
              paramsSchema: normalizedParams,
            }
          : {
              target: 'personal_automation' as const,
              title: title.trim(),
              description: description.trim() || undefined,
              promptTemplate: promptTemplate.trim() || undefined,
              paramsSchema: normalizedParams,
              triggerType,
              ...(triggerType === 'schedule' ? { cron: cron.trim() } : {}),
              actionType,
              ...(actionType === 'run_employee' && employeeId.trim()
                ? { employeeId: employeeId.trim(), notifySummary }
                : {}),
              ...((actionType === 'run_task' || triggerType === 'task_failed') && taskId.trim()
                ? { taskId: taskId.trim() }
                : {}),
            };

      const res = await commitSessionCrystallize(trimmedSessionId, payload);
      if (!res.created) {
        throw new Error(copy.loadErrorTitle);
      }
      setCreatedResult({ asset: res.created, response: res });
      onCreated?.(res.created, res);
    } catch (err: unknown) {
      if (isAbortLikeError(err)) return;
      const errMsg = getErrMsg(err);
      setSubmitError(errMsg);
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  }, [
    actionType,
    bodyMarkdown,
    copy.loadErrorTitle,
    cron,
    description,
    employeeId,
    notifySummary,
    onCreated,
    params,
    promptTemplate,
    slug,
    submitting,
    target,
    taskId,
    title,
    triggerType,
    trimmedSessionId,
    validateBeforeSubmit,
  ]);

  // 结果页目标直达路径
  const createdNavigation = useMemo(() => {
    if (!createdResult) return null;
    const { asset } = createdResult;
    if (asset.target === 'personal_automation') {
      return {
        path: '/personal-automations',
        label: copy.goToAutoBtn,
        nonAdminSop: false,
      };
    }
    const canVisitSopConsole = !currentUser || isAdminUser(currentUser);
    if (canVisitSopConsole) {
      return {
        path: `/sops?sop=${encodeURIComponent(asset.id)}`,
        label: copy.goToSopBtn,
        nonAdminSop: false,
      };
    }
    const qp = new URLSearchParams({
      session: asset.sourceSessionId,
      draft: asset.id,
    });
    return {
      path: `/workbench?${qp.toString()}`,
      label: copy.goToWorkbenchDraftBtn,
      nonAdminSop: true,
    };
  }, [copy.goToAutoBtn, copy.goToSopBtn, copy.goToWorkbenchDraftBtn, createdResult, currentUser]);

  const panelSurfaceStyle = useMemo(
    () => ({
      background: token.colorBgContainer,
      border: `1px solid ${token.colorBorderSecondary}`,
      borderRadius: CARD_RADIUS,
      padding: 14,
    }),
    [token.colorBgContainer, token.colorBorderSecondary],
  );

  const subtleSurfaceStyle = useMemo(
    () => ({
      background: token.colorFillAlter,
      border: `1px solid ${token.colorBorderSecondary}`,
      borderRadius: token.borderRadiusLG,
      padding: 12,
    }),
    [token.borderRadiusLG, token.colorBorderSecondary, token.colorFillAlter],
  );

  const activeStep = createdResult ? 1 : 0;

  const modalHeader = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingRight: 24 }}>
      <Space size={10} align="center">
        <span
          aria-hidden
          style={{
            width: 34,
            height: 34,
            borderRadius: token.borderRadiusLG,
            background: token.colorPrimaryBg,
            border: `1px solid ${token.colorPrimaryBorder}`,
            color: token.colorPrimary,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 17,
            flexShrink: 0,
          }}
        >
          <ExperimentOutlined />
        </span>
        <div>
          <div style={{ fontSize: 16, fontWeight: 600, color: token.colorText, lineHeight: 1.3 }}>
            {copy.modalTitle}
          </div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {sessionTitle?.trim() ? `${sessionTitle.trim()} · ${copy.modalSubtitle}` : copy.modalSubtitle}
          </Text>
        </div>
      </Space>
    </div>
  );

  const modalFooter = createdResult ? null : (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
      <Space size={6}>
        <SafetyCertificateOutlined style={{ color: target === 'sop_draft' ? token.colorPrimary : token.colorWarning }} />
        <Text type="secondary" style={{ fontSize: 12 }}>
          {target === 'sop_draft' ? copy.statusDraftBadge : copy.statusDisabledBadge}
        </Text>
      </Space>
      <Space>
        <Button onClick={onClose} disabled={submitting} data-testid="crystallize-cancel-btn">
          {copy.cancelBtn}
        </Button>
        <Button
          type="primary"
          loading={submitting}
          disabled={!preview || loadingPreview || !trimmedSessionId}
          icon={target === 'sop_draft' ? <FileTextOutlined /> : <ThunderboltOutlined />}
          onClick={() => void handleCommit()}
          data-testid="crystallize-submit-btn"
        >
          {submitting
            ? copy.submittingBtn
            : target === 'sop_draft'
              ? copy.submitSopBtn
              : copy.submitAutoBtn}
        </Button>
      </Space>
    </div>
  );

  return (
    <Modal
      open={open}
      onCancel={submitting ? undefined : onClose}
      closable={!submitting}
      maskClosable={!submitting}
      destroyOnHidden
      width={1060}
      centered
      title={modalHeader}
      footer={modalFooter}
      styles={{
        body: {
          maxHeight: '76vh',
          overflowY: 'auto',
          paddingTop: 12,
        },
      }}
      data-testid="crystallize-asset-modal"
    >
      <Space orientation="vertical" size={14} style={{ width: '100%' }}>
        {/* 双步向导进度条 */}
        <div
          style={{
            ...subtleSurfaceStyle,
            padding: '10px 16px',
          }}
        >
          <Steps
            size="small"
            current={activeStep}
            items={[
              {
                title: copy.stepExtractTitle,
                subTitle: copy.stepExtractDesc,
              },
              {
                title: copy.stepDoneTitle,
                subTitle: copy.stepDoneDesc,
              },
            ]}
          />
        </div>

        {/* 异常与空态保护 */}
        {!trimmedSessionId ? (
          <Alert
            type="warning"
            showIcon
            title={copy.noSessionTitle}
            description={copy.noSessionDesc}
            data-testid="crystallize-no-session"
          />
        ) : loadingPreview ? (
          <div
            style={{
              ...panelSurfaceStyle,
              padding: '56px 24px',
              textAlign: 'center',
            }}
            data-testid="crystallize-loading"
          >
            <Space orientation="vertical" size={12} align="center">
              <Spin size="large" />
              <Text strong style={{ fontSize: 15 }}>
                {copy.loadingTitle}
              </Text>
              <Text type="secondary" style={{ maxWidth: 460 }}>
                {copy.loadingDesc}
              </Text>
            </Space>
          </div>
        ) : previewError ? (
          <Alert
            type="error"
            showIcon
            title={copy.loadErrorTitle}
            description={previewError}
            action={
              <Button
                size="small"
                icon={<ReloadOutlined />}
                onClick={() => void runDryRunPreview(trimmedSessionId, target)}
                data-testid="crystallize-retry-btn"
              >
                {copy.retryExtract}
              </Button>
            }
            data-testid="crystallize-preview-error"
          />
        ) : createdResult ? (
          /* Step 2：落库成功结果卡片 */
          <div style={panelSurfaceStyle} data-testid="crystallize-success-card">
            <Result
              status="success"
              icon={<CheckCircleOutlined style={{ color: token.colorSuccess }} />}
              title={
                createdResult.asset.target === 'sop_draft'
                  ? copy.resultSopTitle
                  : copy.resultAutoTitle
              }
              subTitle={
                createdResult.asset.target === 'sop_draft'
                  ? copy.resultSopSubTitle
                  : copy.resultAutoSubTitle
              }
              extra={
                <Space wrap size={10}>
                  {createdNavigation ? (
                    <SmartNavigateButton
                      path={createdNavigation.path}
                      label={createdNavigation.label}
                      icon={<ArrowRightOutlined />}
                      type="primary"
                      testId="crystallize-goto-asset-btn"
                      onNavigate={onNavigate}
                      onAfterNavigate={onClose}
                    />
                  ) : null}
                  <Button
                    icon={
                      createdResult.asset.target === 'sop_draft' ? (
                        <ThunderboltOutlined />
                      ) : (
                        <FileTextOutlined />
                      )
                    }
                    onClick={() => {
                      const otherTarget: CrystallizeTarget =
                        createdResult.asset.target === 'sop_draft'
                          ? 'personal_automation'
                          : 'sop_draft';
                      setTarget(otherTarget);
                      setCreatedResult(null);
                      setSubmitError(null);
                      setValidationErrors([]);
                    }}
                    data-testid="crystallize-switch-other-btn"
                  >
                    {createdResult.asset.target === 'sop_draft'
                      ? copy.crystallizeOtherAutoBtn
                      : copy.crystallizeOtherSopBtn}
                  </Button>
                  <Button onClick={onClose} data-testid="crystallize-done-close-btn">
                    {copy.stayWorkbenchBtn}
                  </Button>
                </Space>
              }
            />

            <Descriptions
              bordered
              size="small"
              column={{ xs: 1, sm: 2 }}
              style={{ marginTop: 8 }}
            >
              <Descriptions.Item label={copy.resultFieldTitle}>
                <Text strong>{createdResult.asset.title}</Text>
              </Descriptions.Item>
              <Descriptions.Item label={copy.resultFieldStatus}>
                {createdResult.asset.target === 'sop_draft' ? (
                  <Tag color="blue" icon={<FileTextOutlined />}>
                    {copy.statusDraftBadge} · {createdResult.asset.status}
                  </Tag>
                ) : (
                  <Tag color="orange" icon={<SafetyCertificateOutlined />}>
                    {copy.statusDisabledBadge} · {createdResult.asset.status}
                  </Tag>
                )}
              </Descriptions.Item>
              {createdResult.asset.target === 'sop_draft' && createdResult.asset.slug ? (
                <Descriptions.Item label={copy.resultFieldSlug}>
                  <Space size={6}>
                    <Text code style={{ fontFamily: FONT_STACKS.mono }}>
                      {createdResult.asset.slug}
                    </Text>
                    <Button
                      type="text"
                      size="small"
                      icon={<CopyOutlined />}
                      aria-label={copy.copyContent}
                      onClick={() => void handleCopyText(createdResult.asset.slug ?? '')}
                    />
                  </Space>
                </Descriptions.Item>
              ) : null}
              {createdResult.asset.target === 'personal_automation' ? (
                <Descriptions.Item label={copy.resultFieldTrigger}>
                  <Space size={6} wrap>
                    <Tag color="geekblue">
                      {copy.triggerLabels[createdResult.response.automationPreview.triggerType]}
                    </Tag>
                    {createdResult.response.automationPreview.triggerType === 'schedule' &&
                    typeof createdResult.response.automationPreview.triggerConfig?.cron === 'string' ? (
                      <Text code style={{ fontFamily: FONT_STACKS.mono }}>
                        {createdResult.response.automationPreview.triggerConfig.cron}
                      </Text>
                    ) : null}
                  </Space>
                </Descriptions.Item>
              ) : null}
              <Descriptions.Item label={copy.resultFieldAssetId}>
                <Space size={6}>
                  <Text code style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
                    {createdResult.asset.id}
                  </Text>
                  <Button
                    type="text"
                    size="small"
                    icon={<CopyOutlined />}
                    aria-label={copy.copyContent}
                    onClick={() => void handleCopyText(createdResult.asset.id)}
                  />
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={copy.resultFieldSourceSession}>
                <Text code style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
                  {createdResult.asset.sourceSessionId}
                </Text>
              </Descriptions.Item>
            </Descriptions>

            {createdNavigation?.nonAdminSop ? (
              <Alert
                type="info"
                showIcon
                style={{ marginTop: 12 }}
                title={copy.nonAdminSopHint}
              />
            ) : null}
          </div>
        ) : preview ? (
          /* Step 1：预览与双栏配置编辑 */
          <>
            {/* 顶部目标 Segmented 切换器 */}
            <Segmented<CrystallizeTarget>
              block
              size="large"
              value={target}
              onChange={(next) => {
                setTarget(next);
                setValidationErrors([]);
                setSubmitError(null);
              }}
              data-testid="crystallize-target-segmented"
              options={[
                {
                  value: 'sop_draft',
                  label: (
                    <Space size={8} style={{ paddingBlock: 4 }}>
                      <FileTextOutlined />
                      <span style={{ fontWeight: 600 }}>{copy.targetSopLabel}</span>
                      <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                        {copy.targetSopBadge}
                      </Tag>
                    </Space>
                  ),
                },
                {
                  value: 'personal_automation',
                  label: (
                    <Space size={8} style={{ paddingBlock: 4 }}>
                      <ThunderboltOutlined />
                      <span style={{ fontWeight: 600 }}>{copy.targetAutoLabel}</span>
                      <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                        {copy.targetAutoBadge}
                      </Tag>
                    </Space>
                  ),
                },
              ]}
            />

            {/* 醒目安全落库说明 */}
            <Alert
              type={target === 'sop_draft' ? 'info' : 'warning'}
              showIcon
              icon={<SafetyCertificateOutlined />}
              title={target === 'sop_draft' ? copy.safetySopTitle : copy.safetyAutoTitle}
              description={target === 'sop_draft' ? copy.safetySopDesc : copy.safetyAutoDesc}
              data-testid="crystallize-safety-banner"
            />

            {/* 会话目标摘要 + 关键指标 + 重新提炼 */}
            <div style={subtleSurfaceStyle}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ flex: 1, minWidth: 240 }}>
                  <Space size={8} style={{ marginBottom: 4 }} wrap>
                    <Text strong style={{ fontSize: 12, color: token.colorTextSecondary }}>
                      {copy.goalSummaryLabel}
                    </Text>
                    <Tag color="blue">{copy.statTools(toolStats.count)}</Tag>
                    {toolStats.totalCalls > 0 ? (
                      <Tag color={toolStats.successRate === 100 ? 'success' : 'warning'}>
                        {copy.statSuccessRate(toolStats.successRate)}
                      </Tag>
                    ) : null}
                    <Tag color="purple">{copy.statParams(params.length)}</Tag>
                  </Space>
                  <Paragraph
                    style={{ marginBottom: 0, fontSize: 13, color: token.colorText }}
                    ellipsis={{ rows: 2, expandable: true }}
                  >
                    {preview.goalSummary}
                  </Paragraph>
                </div>
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => void runDryRunPreview(trimmedSessionId, target)}
                  data-testid="crystallize-reextract-btn"
                >
                  {copy.reExtract}
                </Button>
              </div>
            </div>

            {/* 校验/提交错误摘要 */}
            {validationErrors.length > 0 ? (
              <Alert
                type="error"
                showIcon
                title={copy.validationSummaryTitle}
                description={
                  <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                    {validationErrors.map((msg) => (
                      <li key={msg}>{msg}</li>
                    ))}
                  </ul>
                }
                data-testid="crystallize-validation-alert"
              />
            ) : null}

            {submitError ? (
              <Alert
                type="error"
                showIcon
                closable
                onClose={() => setSubmitError(null)}
                title={submitError}
                data-testid="crystallize-submit-error"
              />
            ) : null}

            {/* 双栏主工作区 */}
            <Row gutter={[16, 16]} align="top">
              {/* 左栏：识别出的工具与能力清单 + 可编辑参数 Schema */}
              <Col xs={24} lg={10}>
                <Space orientation="vertical" size={14} style={{ width: '100%' }}>
                  {/* 1. 自动识别的工具与能力清单 */}
                  <div style={panelSurfaceStyle} data-testid="crystallize-detected-tools">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginBottom: 10,
                      }}
                    >
                      <Space size={6}>
                        <ToolOutlined style={{ color: token.colorPrimary }} />
                        <Text strong>{copy.toolsSectionTitle}</Text>
                      </Space>
                      <Badge
                        count={preview.detectedTools.length}
                        showZero
                        color={token.colorPrimary}
                      />
                    </div>

                    {preview.detectedTools.length === 0 ? (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.toolsEmpty}
                          </Text>
                        }
                        style={{ marginBlock: 8 }}
                      />
                    ) : (
                      <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                        {preview.detectedTools.map((tool) => {
                          const rate =
                            tool.callCount > 0
                              ? Math.round((tool.okCount / tool.callCount) * 100)
                              : 0;
                          const tierMeta = toolTierMeta(tool.tier, copy);
                          const sampleText =
                            tool.sampleArgs && Object.keys(tool.sampleArgs).length > 0
                              ? JSON.stringify(tool.sampleArgs, null, 2)
                              : null;
                          return (
                            <div
                              key={tool.toolName}
                              style={{
                                background: token.colorFillAlter,
                                border: `1px solid ${token.colorBorderSecondary}`,
                                borderRadius: token.borderRadius,
                                padding: '8px 10px',
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  flexWrap: 'wrap',
                                }}
                              >
                                <Space size={6} wrap>
                                  <Text
                                    code
                                    style={{
                                      fontFamily: FONT_STACKS.mono,
                                      fontSize: 12,
                                      fontWeight: 600,
                                    }}
                                  >
                                    {tool.toolName}
                                  </Text>
                                  <Tag color={tierMeta.color} style={{ marginInlineEnd: 0 }}>
                                    {tierMeta.label}
                                  </Tag>
                                  {tool.capabilityKey ? (
                                    <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                                      {tool.capabilityKey}
                                    </Tag>
                                  ) : null}
                                </Space>
                                {sampleText ? (
                                  <Tooltip
                                    title={
                                      <pre
                                        style={{
                                          margin: 0,
                                          maxWidth: 320,
                                          maxHeight: 200,
                                          overflow: 'auto',
                                          fontFamily: FONT_STACKS.mono,
                                          fontSize: 11,
                                        }}
                                      >
                                        {`${copy.toolSampleArgsTitle}:\n${sampleText}`}
                                      </pre>
                                    }
                                  >
                                    <CodeOutlined
                                      style={{
                                        color: token.colorTextSecondary,
                                        cursor: 'help',
                                      }}
                                    />
                                  </Tooltip>
                                ) : null}
                              </div>

                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 10,
                                  marginTop: 6,
                                }}
                              >
                                <Text type="secondary" style={{ fontSize: 11 }}>
                                  {copy.toolCallsSummary(tool.callCount, tool.okCount, rate)}
                                </Text>
                                <div style={{ width: 84, flexShrink: 0 }}>
                                  <Progress
                                    percent={rate}
                                    size="small"
                                    showInfo={false}
                                    status={
                                      rate === 100
                                        ? 'success'
                                        : rate > 0
                                          ? 'active'
                                          : 'exception'
                                    }
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </Space>
                    )}
                  </div>

                  {/* 2. 可编辑参数 Schema 列表 */}
                  <div style={panelSurfaceStyle} data-testid="crystallize-params-schema">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        marginBottom: 4,
                      }}
                    >
                      <Space size={6}>
                        <CodeOutlined style={{ color: token.colorPrimary }} />
                        <Text strong>{copy.paramsSectionTitle}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          ({params.length}/{CRYSTALLIZE_MAX_PARAMS})
                        </Text>
                      </Space>
                      <Tooltip
                        title={
                          params.length >= CRYSTALLIZE_MAX_PARAMS
                            ? copy.paramsLimitReached
                            : undefined
                        }
                      >
                        <Button
                          size="small"
                          type="dashed"
                          icon={<PlusOutlined />}
                          disabled={params.length >= CRYSTALLIZE_MAX_PARAMS}
                          onClick={handleAddParam}
                          data-testid="crystallize-add-param-btn"
                        >
                          {copy.paramsAdd}
                        </Button>
                      </Tooltip>
                    </div>

                    <Text
                      type="secondary"
                      style={{ fontSize: 11, display: 'block', marginBottom: 10 }}
                    >
                      {copy.paramsInsertHint}
                    </Text>

                    {params.length === 0 ? (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={
                          <Space orientation="vertical" size={2}>
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              {copy.paramsEmptyTitle}
                            </Text>
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {copy.paramsEmptyHint}
                            </Text>
                          </Space>
                        }
                        style={{ marginBlock: 8 }}
                      />
                    ) : (
                      <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                        {params.map((row) => {
                          const trimmedName = row.name.trim();
                          const nameInvalid = !isValidCrystallizeParamName(trimmedName);
                          const nameDup = !nameInvalid && duplicateParamNames.has(trimmedName);
                          return (
                            <div
                              key={row._rowId}
                              style={{
                                background: token.colorFillAlter,
                                border: `1px solid ${
                                  nameInvalid || nameDup
                                    ? token.colorErrorBorder
                                    : token.colorBorderSecondary
                                }`,
                                borderRadius: token.borderRadius,
                                padding: 10,
                              }}
                              data-testid={`crystallize-param-row-${row.name}`}
                            >
                              {/* 标识名 + 快速插入 + 删除 */}
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  marginBottom: 6,
                                }}
                              >
                                <Input
                                  size="small"
                                  value={row.name}
                                  maxLength={64}
                                  status={nameInvalid || nameDup ? 'error' : undefined}
                                  placeholder={copy.paramNamePlaceholder}
                                  style={{ fontFamily: FONT_STACKS.mono, flex: 1 }}
                                  onChange={(e) =>
                                    handleUpdateParam(row._rowId, 'name', e.target.value)
                                  }
                                  onBlur={(e) => {
                                    const val = e.target.value.trim();
                                    if (val && !isValidCrystallizeParamName(val)) {
                                      const normalized = sanitizeParamNameDraft(val);
                                      if (normalized) {
                                        handleUpdateParam(row._rowId, 'name', normalized);
                                      }
                                    }
                                  }}
                                  aria-label={copy.paramNamePlaceholder}
                                />
                                {!nameInvalid ? (
                                  <Tooltip title={copy.paramInsertTooltip(trimmedName)}>
                                    <Button
                                      size="small"
                                      type="link"
                                      style={{
                                        paddingInline: 4,
                                        fontFamily: FONT_STACKS.mono,
                                        fontSize: 11,
                                      }}
                                      onClick={() => handleInsertPlaceholder(trimmedName)}
                                    >
                                      {`{{${trimmedName}}}`}
                                    </Button>
                                  </Tooltip>
                                ) : null}
                                <Tooltip title={copy.paramDeleteTooltip}>
                                  <Button
                                    size="small"
                                    type="text"
                                    danger
                                    icon={<DeleteOutlined />}
                                    aria-label={copy.paramDeleteTooltip}
                                    onClick={() => handleRemoveParam(row._rowId)}
                                  />
                                </Tooltip>
                              </div>

                              {nameInvalid ? (
                                <Text
                                  type="danger"
                                  style={{ fontSize: 11, display: 'block', marginBottom: 6 }}
                                >
                                  {copy.paramNameInvalid}
                                </Text>
                              ) : nameDup ? (
                                <Text
                                  type="danger"
                                  style={{ fontSize: 11, display: 'block', marginBottom: 6 }}
                                >
                                  {copy.paramNameDuplicate}
                                </Text>
                              ) : null}

                              {/* 展示标签 + 类型 */}
                              <Row gutter={8} style={{ marginBottom: 6 }}>
                                <Col span={14}>
                                  <Input
                                    size="small"
                                    value={row.label}
                                    maxLength={CRYSTALLIZE_PARAM_LABEL_MAX}
                                    placeholder={copy.paramLabelPlaceholder}
                                    onChange={(e) =>
                                      handleUpdateParam(row._rowId, 'label', e.target.value)
                                    }
                                    aria-label={copy.paramLabelPlaceholder}
                                  />
                                </Col>
                                <Col span={10}>
                                  <Select<CrystallizeParamType>
                                    size="small"
                                    value={row.type}
                                    style={{ width: '100%' }}
                                    onChange={(val) => handleUpdateParam(row._rowId, 'type', val)}
                                    options={CRYSTALLIZE_PARAM_TYPES.map((pt) => ({
                                      value: pt,
                                      label: copy.paramTypeLabels[pt],
                                    }))}
                                    aria-label="Parameter type"
                                  />
                                </Col>
                              </Row>

                              {/* 默认值 + 必填开关 */}
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                }}
                              >
                                <Input
                                  size="small"
                                  value={row.defaultValue ?? ''}
                                  maxLength={CRYSTALLIZE_PARAM_VALUE_MAX}
                                  placeholder={copy.paramDefaultPlaceholder}
                                  style={{ flex: 1 }}
                                  onChange={(e) =>
                                    handleUpdateParam(
                                      row._rowId,
                                      'defaultValue',
                                      e.target.value || null,
                                    )
                                  }
                                  aria-label={copy.paramDefaultPlaceholder}
                                />
                                <Space size={4} style={{ flexShrink: 0 }}>
                                  <Text type="secondary" style={{ fontSize: 11 }}>
                                    {copy.paramRequired}
                                  </Text>
                                  <Switch
                                    size="small"
                                    checked={row.required}
                                    onChange={(checked) =>
                                      handleUpdateParam(row._rowId, 'required', checked)
                                    }
                                    aria-label={copy.paramRequired}
                                  />
                                </Space>
                              </div>

                              {row.example ? (
                                <Text
                                  type="secondary"
                                  style={{
                                    fontSize: 11,
                                    display: 'block',
                                    marginTop: 4,
                                    fontFamily: FONT_STACKS.mono,
                                  }}
                                  ellipsis
                                >
                                  {copy.paramExamplePrefix} {row.example}
                                </Text>
                              ) : null}
                            </div>
                          );
                        })}
                      </Space>
                    )}
                  </div>
                </Space>
              </Col>

              {/* 右栏：标题、Slug / Cron 定时与预设、模板 / SOP Markdown 编辑与预览 */}
              <Col xs={24} lg={14}>
                <div style={panelSurfaceStyle}>
                  <Space orientation="vertical" size={14} style={{ width: '100%' }}>
                    {/* 资产标题 */}
                    <div>
                      <Text strong style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>
                        {copy.titleLabel} <Text type="danger">*</Text>
                      </Text>
                      <Input
                        value={title}
                        maxLength={CRYSTALLIZE_TITLE_MAX}
                        showCount
                        status={!title.trim() && validationErrors.length > 0 ? 'error' : undefined}
                        placeholder={copy.titlePlaceholder}
                        onChange={(e) => {
                          setTitle(e.target.value);
                          setValidationErrors([]);
                        }}
                        data-testid="crystallize-title-input"
                      />
                    </div>

                    {target === 'sop_draft' ? (
                      /* ── SOP 草稿配置面 ── */
                      <>
                        {/* SOP Slug */}
                        <div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              marginBottom: 6,
                            }}
                          >
                            <Text strong style={{ fontSize: 13 }}>
                              {copy.slugLabel}
                            </Text>
                            <Button
                              size="small"
                              type="link"
                              style={{ paddingInline: 0, height: 'auto', fontSize: 12 }}
                              onClick={() =>
                                setSlug(sanitizeSopSlugDraft(title, trimmedSessionId))
                              }
                            >
                              {copy.slugAutoGenerate}
                            </Button>
                          </div>
                          <Input
                            value={slug}
                            maxLength={128}
                            status={!slugValid ? 'error' : undefined}
                            placeholder={copy.slugPlaceholder}
                            prefix={
                              <Text
                                type="secondary"
                                style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}
                              >
                                /sops/
                              </Text>
                            }
                            style={{ fontFamily: FONT_STACKS.mono }}
                            onChange={(e) => {
                              setSlug(e.target.value.toLowerCase());
                              setValidationErrors([]);
                            }}
                            data-testid="crystallize-slug-input"
                          />
                          <Text
                            type={slugValid ? 'secondary' : 'danger'}
                            style={{ fontSize: 11, display: 'block', marginTop: 4 }}
                          >
                            {slugValid ? copy.slugHint : copy.slugInvalidError}
                          </Text>
                        </div>

                        {/* SOP Markdown 正文（支持源码编辑 & 实时渲染预览） */}
                        <div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              marginBottom: 6,
                              flexWrap: 'wrap',
                            }}
                          >
                            <Text strong style={{ fontSize: 13 }}>
                              {copy.bodyMarkdownLabel}
                            </Text>
                            <Space size={8}>
                              <Button
                                size="small"
                                type="text"
                                icon={<CopyOutlined />}
                                onClick={() => void handleCopyText(bodyMarkdown)}
                              >
                                {copy.copyContent}
                              </Button>
                              <Segmented<MarkdownViewMode>
                                size="small"
                                value={markdownViewMode}
                                onChange={setMarkdownViewMode}
                                options={[
                                  {
                                    value: 'edit',
                                    label: (
                                      <Space size={4}>
                                        <EditOutlined />
                                        <span>{copy.viewModeEdit}</span>
                                      </Space>
                                    ),
                                  },
                                  {
                                    value: 'preview',
                                    label: (
                                      <Space size={4}>
                                        <EyeOutlined />
                                        <span>{copy.viewModePreview}</span>
                                      </Space>
                                    ),
                                  },
                                ]}
                              />
                            </Space>
                          </div>

                          {/* 快速插入参数占位符条 */}
                          {params.some((p) => isValidCrystallizeParamName(p.name)) ? (
                            <Space size={[6, 6]} wrap style={{ marginBottom: 8 }}>
                              <Text type="secondary" style={{ fontSize: 11 }}>
                                {copy.insertParamPrefix}
                              </Text>
                              {params
                                .filter((p) => isValidCrystallizeParamName(p.name))
                                .map((p) => (
                                  <Tag
                                    key={p._rowId}
                                    color="blue"
                                    style={{
                                      cursor: 'pointer',
                                      fontFamily: FONT_STACKS.mono,
                                      fontSize: 11,
                                      marginInlineEnd: 0,
                                    }}
                                    onClick={() => handleInsertPlaceholder(p.name)}
                                  >
                                    {`{{${p.name.trim()}}}`}
                                  </Tag>
                                ))}
                            </Space>
                          ) : null}

                          {markdownViewMode === 'edit' ? (
                            <Input.TextArea
                              value={bodyMarkdown}
                              onChange={(e) => setBodyMarkdown(e.target.value)}
                              rows={13}
                              maxLength={CRYSTALLIZE_BODY_MARKDOWN_MAX}
                              placeholder={copy.bodyMarkdownPlaceholder}
                              style={{
                                fontFamily: FONT_STACKS.mono,
                                fontSize: 12,
                                lineHeight: 1.6,
                              }}
                              data-testid="crystallize-sop-markdown-input"
                            />
                          ) : (
                            <div
                              style={{
                                border: `1px solid ${token.colorBorderSecondary}`,
                                borderRadius: token.borderRadius,
                                background: token.colorFillAlter,
                                padding: '12px 14px',
                                minHeight: 260,
                                maxHeight: 380,
                                overflowY: 'auto',
                              }}
                              data-testid="crystallize-sop-markdown-preview"
                            >
                              <MarkdownView source={bodyMarkdown} disableCollapse />
                            </div>
                          )}
                        </div>

                        {/* 折叠展示声明式 Front-Matter YAML */}
                        {preview.sopDraftPreview.frontMatterYaml ? (
                          <Collapse
                            size="small"
                            items={[
                              {
                                key: 'front-matter',
                                label: (
                                  <Space size={6}>
                                    <CodeOutlined />
                                    <Text style={{ fontSize: 12 }}>{copy.frontMatterLabel}</Text>
                                  </Space>
                                ),
                                children: (
                                  <pre
                                    style={{
                                      margin: 0,
                                      padding: 10,
                                      borderRadius: token.borderRadius,
                                      background: token.colorFillAlter,
                                      fontFamily: FONT_STACKS.mono,
                                      fontSize: 11,
                                      overflowX: 'auto',
                                      lineHeight: 1.5,
                                    }}
                                  >
                                    {preview.sopDraftPreview.frontMatterYaml}
                                  </pre>
                                ),
                              },
                            ]}
                          />
                        ) : null}
                      </>
                    ) : (
                      /* ── 个人定时 / Webhook 自动化规则配置面 ── */
                      <>
                        {/* 触发方式选择 */}
                        <div>
                          <Text strong style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>
                            {copy.triggerTypeLabel}
                          </Text>
                          <Segmented<CrystallizeTriggerType>
                            block
                            value={triggerType}
                            onChange={(next) => {
                              setTriggerType(next);
                              setValidationErrors([]);
                            }}
                            options={triggerOptions}
                            data-testid="crystallize-trigger-segmented"
                          />
                        </div>

                        {/* Schedule 模式：快捷 Cron 预设 + 5 字段输入框 */}
                        {triggerType === 'schedule' ? (
                          <div style={subtleSurfaceStyle}>
                            <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                              <div>
                                <Text
                                  type="secondary"
                                  style={{ fontSize: 12, display: 'block', marginBottom: 6 }}
                                >
                                  {copy.cronPresetsLabel}
                                </Text>
                                <Space size={[8, 8]} wrap>
                                  {CRYSTALLIZE_CRON_PRESETS.map((preset) => {
                                    const active =
                                      cron.trim().replace(/\s+/g, ' ') === preset.cron;
                                    return (
                                      <Button
                                        key={preset.key}
                                        size="small"
                                        type={active ? 'primary' : 'default'}
                                        ghost={active}
                                        onClick={() => {
                                          setCron(preset.cron);
                                          setValidationErrors([]);
                                        }}
                                        data-testid={`crystallize-cron-preset-${preset.key}`}
                                      >
                                        <span>{isEn ? preset.labelEn : preset.labelZh}</span>
                                      </Button>
                                    );
                                  })}
                                </Space>
                              </div>

                              <div>
                                <Text
                                  strong
                                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                                >
                                  {copy.cronInputLabel}
                                </Text>
                                <Input
                                  value={cron}
                                  maxLength={120}
                                  status={!cronValid ? 'error' : undefined}
                                  placeholder={copy.cronPlaceholder}
                                  prefix={<ClockCircleOutlined />}
                                  style={{ fontFamily: FONT_STACKS.mono }}
                                  onChange={(e) => {
                                    setCron(e.target.value);
                                    setValidationErrors([]);
                                  }}
                                  data-testid="crystallize-cron-input"
                                />
                                {cronValid && cronDescription ? (
                                  <Space size={6} style={{ marginTop: 6 }}>
                                    <CheckCircleOutlined style={{ color: token.colorSuccess }} />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {cronDescription}
                                    </Text>
                                  </Space>
                                ) : !cronValid ? (
                                  <Space size={6} style={{ marginTop: 6 }}>
                                    <WarningOutlined style={{ color: token.colorError }} />
                                    <Text type="danger" style={{ fontSize: 12 }}>
                                      {copy.cronInvalidError}
                                    </Text>
                                  </Space>
                                ) : null}
                              </div>
                            </Space>
                          </div>
                        ) : triggerType === 'webhook' ? (
                          <Alert
                            type="info"
                            showIcon
                            icon={<ApiOutlined />}
                            title={copy.webhookHintTitle}
                            description={copy.webhookHintDesc}
                          />
                        ) : triggerType === 'manual' ? (
                          <Alert
                            type="info"
                            showIcon
                            title={copy.manualHintTitle}
                            description={copy.manualHintDesc}
                          />
                        ) : (
                          <Alert
                            type="info"
                            showIcon
                            title={copy.eventTriggerHint(copy.triggerLabels[triggerType])}
                          />
                        )}

                        {/* 动作配置摘要 */}
                        <div style={subtleSurfaceStyle}>
                          <Row gutter={[10, 10]} align="middle">
                            <Col xs={24} sm={12}>
                              <Text
                                strong
                                style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                              >
                                {copy.actionSectionLabel}
                              </Text>
                              <Select<CrystallizeActionType>
                                value={actionType}
                                style={{ width: '100%' }}
                                onChange={(val) => {
                                  setActionType(val);
                                  setValidationErrors([]);
                                }}
                                options={CRYSTALLIZE_ACTION_TYPES.map((at) => ({
                                  value: at,
                                  label: copy.actionLabels[at],
                                }))}
                                data-testid="crystallize-action-select"
                              />
                            </Col>

                            {actionType === 'run_employee' ? (
                              <Col xs={24} sm={12}>
                                <Text
                                  strong
                                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                                >
                                  {copy.employeeIdLabel} <Text type="danger">*</Text>
                                </Text>
                                <Input
                                  value={employeeId}
                                  maxLength={64}
                                  prefix={<RobotOutlined />}
                                  placeholder={copy.employeeIdPlaceholder}
                                  style={{ fontFamily: FONT_STACKS.mono }}
                                  status={
                                    !employeeId.trim() && validationErrors.length > 0
                                      ? 'error'
                                      : undefined
                                  }
                                  onChange={(e) => {
                                    setEmployeeId(e.target.value);
                                    setValidationErrors([]);
                                  }}
                                />
                              </Col>
                            ) : actionType === 'run_task' ? (
                              <Col xs={24} sm={12}>
                                <Text
                                  strong
                                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                                >
                                  {copy.taskIdLabel} <Text type="danger">*</Text>
                                </Text>
                                <Input
                                  value={taskId}
                                  maxLength={64}
                                  placeholder={copy.taskIdPlaceholder}
                                  style={{ fontFamily: FONT_STACKS.mono }}
                                  status={
                                    !taskId.trim() && validationErrors.length > 0
                                      ? 'error'
                                      : undefined
                                  }
                                  onChange={(e) => {
                                    setTaskId(e.target.value);
                                    setValidationErrors([]);
                                  }}
                                />
                              </Col>
                            ) : (
                              <Col xs={24} sm={12}>
                                <Text type="secondary" style={{ fontSize: 12 }}>
                                  {actionType === 'notify'
                                    ? copy.actionNotifyNote
                                    : copy.actionRecordNote}
                                </Text>
                              </Col>
                            )}
                          </Row>

                          {actionType === 'run_employee' ? (
                            <div style={{ marginTop: 10 }}>
                              <Space size={8}>
                                <Switch
                                  size="small"
                                  checked={notifySummary}
                                  onChange={setNotifySummary}
                                />
                                <Text style={{ fontSize: 12 }}>{copy.notifySummaryLabel}</Text>
                              </Space>
                            </div>
                          ) : null}
                        </div>

                        {/* 规则说明 */}
                        <div>
                          <Text strong style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>
                            {copy.descriptionLabel}
                          </Text>
                          <Input.TextArea
                            value={description}
                            rows={2}
                            maxLength={CRYSTALLIZE_DESCRIPTION_MAX}
                            placeholder={copy.descriptionPlaceholder}
                            onChange={(e) => setDescription(e.target.value)}
                            data-testid="crystallize-description-input"
                          />
                        </div>

                        {/* 提炼后的提示词模板 */}
                        <div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              marginBottom: 6,
                            }}
                          >
                            <Text strong style={{ fontSize: 13 }}>
                              {copy.promptTemplateLabel}
                              {actionType === 'run_employee' ? (
                                <Text type="danger"> *</Text>
                              ) : null}
                            </Text>
                            <Button
                              size="small"
                              type="text"
                              icon={<CopyOutlined />}
                              onClick={() => void handleCopyText(promptTemplate)}
                            >
                              {copy.copyContent}
                            </Button>
                          </div>

                          {params.some((p) => isValidCrystallizeParamName(p.name)) ? (
                            <Space size={[6, 6]} wrap style={{ marginBottom: 8 }}>
                              <Text type="secondary" style={{ fontSize: 11 }}>
                                {copy.insertParamPrefix}
                              </Text>
                              {params
                                .filter((p) => isValidCrystallizeParamName(p.name))
                                .map((p) => (
                                  <Tag
                                    key={p._rowId}
                                    color="blue"
                                    style={{
                                      cursor: 'pointer',
                                      fontFamily: FONT_STACKS.mono,
                                      fontSize: 11,
                                      marginInlineEnd: 0,
                                    }}
                                    onClick={() => handleInsertPlaceholder(p.name)}
                                  >
                                    {`{{${p.name.trim()}}}`}
                                  </Tag>
                                ))}
                            </Space>
                          ) : null}

                          <Input.TextArea
                            value={promptTemplate}
                            onChange={(e) => {
                              setPromptTemplate(e.target.value);
                              setValidationErrors([]);
                            }}
                            rows={7}
                            maxLength={CRYSTALLIZE_PROMPT_TEMPLATE_MAX}
                            showCount
                            status={
                              actionType === 'run_employee' &&
                              !promptTemplate.trim() &&
                              validationErrors.length > 0
                                ? 'error'
                                : undefined
                            }
                            placeholder={copy.promptTemplatePlaceholder}
                            style={{
                              fontFamily: FONT_STACKS.mono,
                              fontSize: 12,
                              lineHeight: 1.6,
                            }}
                            data-testid="crystallize-prompt-template-input"
                          />
                        </div>
                      </>
                    )}
                  </Space>
                </div>
              </Col>
            </Row>
          </>
        ) : null}
      </Space>
    </Modal>
  );
}

/**
 * 便捷触发按钮：点击即打开「一键沉淀为自动化资产」双步向导弹窗。
 * 适合直接挂载在工作台顶栏（`WorkbenchCenter` 工具条）或会话操作菜单中。
 */
export function CrystallizeAssetButton({
  sessionId,
  sessionTitle,
  defaultTarget = 'sop_draft',
  size = 'small',
  type = 'default',
  className,
  disabled = false,
  label,
  iconOnly = false,
  testId = 'crystallize-asset-button',
  onCreated,
  onNavigate,
}: CrystallizeAssetButtonProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = useMemo(() => getCopy(isEn), [isEn]);
  const [open, setOpen] = useState(false);

  const hasSession = Boolean(sessionId && sessionId.trim());
  const isDisabled = disabled || !hasSession;
  const buttonText = label ?? copy.buttonLabel;

  return (
    <>
      <Tooltip title={hasSession ? copy.buttonTooltip : copy.noSessionTooltip}>
        <Button
          size={size}
          type={type}
          className={className}
          disabled={isDisabled}
          icon={<ExperimentOutlined aria-hidden />}
          aria-label={buttonText}
          data-testid={testId}
          onClick={() => setOpen(true)}
        >
          {iconOnly ? null : buttonText}
        </Button>
      </Tooltip>
      <CrystallizeAssetModal
        open={open}
        sessionId={sessionId}
        sessionTitle={sessionTitle}
        defaultTarget={defaultTarget}
        onClose={() => setOpen(false)}
        onCreated={onCreated}
        onNavigate={onNavigate}
      />
    </>
  );
}

export default CrystallizeAssetModal;
