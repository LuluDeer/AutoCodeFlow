// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 3117 > 900、AgentHooksAndInstructionsPanel@L783 函数体 2487 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  AutoComplete,
  Badge,
  Button,
  Card,
  Col,
  Divider,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Radio,
  Row,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import { dangerPopconfirm } from '../../../utils/dangerPopconfirm';
import type { ColumnsType } from 'antd/es/table';
import {
  ApiOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  EyeOutlined,
  FileMarkdownOutlined,
  FileTextOutlined,
  FolderOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import {
  HOOK_COMMAND_FORBIDDEN_CHARS_RE,
  HOOK_EVENTS,
  HOOK_HANDLER_MAX_LENGTH,
  HOOK_MATCHER_MAX_LENGTH,
  HOOK_NAME_MAX_LENGTH,
  HOOK_PRIORITY_MAX,
  HOOK_PRIORITY_MIN,
  HOOK_RUNS_LIMIT_DEFAULT,
  HOOK_RUNS_LIMIT_MAX,
  HOOK_TIMEOUT_MS_DEFAULT,
  HOOK_TIMEOUT_MS_MAX,
  HOOK_TIMEOUT_MS_MIN,
  WORKSPACE_INSTRUCTION_BUDGET_BYTES,
  WORKSPACE_INSTRUCTION_PATH_MAX_LENGTH,
  WORKSPACE_INSTRUCTION_SCOPE_ID_MAX_LENGTH,
  agentHooksApi,
  formatUtf8Bytes,
  isValidHookWebhookUrl,
  utf8ByteLength,
  validateHookMatcherRegex,
  workspaceInstructionsApi,
  type AgentHookRunRecord,
  type AgentLifecycleHook,
  type CreateAgentHookPayload,
  type HookDecision,
  type HookEvent,
  type HookHandlerType,
  type HookOnError,
  type HookRunResultItem,
  type HookRunStatus,
  type TestAgentHooksResponse,
  type WorkspaceInstructionDoc,
  type WorkspaceInstructionScopeType,
} from '../../../api/agentHooks';
import { projectsApi, type ProjectViewRow } from '../../../api/projects';
import MarkdownView from '../../../components/MarkdownView';
import StateError from '../../../components/StateError';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { copyText } from '../../../utils/clipboard';
import { isFormValidationError, showApiError } from '../../../utils/error';
import { formatDateTime, formatDurationShort } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';

const { Text, Paragraph } = Typography;

export interface AgentHooksAndInstructionsPanelProps {
  /** 初始激活页签，默认展示生命周期 Hooks。 */
  defaultTab?: 'hooks' | 'instructions';
}

type InstructionScopeFilter = 'all' | WorkspaceInstructionScopeType;
type MarkdownEditorMode = 'edit' | 'split' | 'preview';

const EVENT_TAG_COLORS: Record<HookEvent, string> = {
  PreToolUse: 'volcano',
  PostToolUse: 'cyan',
  PostToolUseFailure: 'orange',
  PermissionRequest: 'gold',
  UserPromptSubmit: 'geekblue',
  SessionStart: 'green',
  Stop: 'default',
};

const DECISION_TAG_COLORS: Record<HookDecision, string> = {
  allow: 'green',
  ask: 'gold',
  deny: 'red',
};

const RUN_STATUS_TAG_COLORS: Record<HookRunStatus, string> = {
  ok: 'green',
  timeout: 'orange',
  error: 'red',
};

interface InstructionTemplate {
  key: string;
  label: string;
  path: string;
  content: string;
}

const COPY = {
  zh: {
    panelTitle: 'Agent 生命周期钩子与工作区指令治理',
    panelSubtitle:
      '通过生命周期钩子在工具调用与会话关键节点执行企业合规拦截，并通过工作区指令按作用域确定性注入数字员工系统提示词。',
    tabHooks: '生命周期 Hooks',
    tabInstructions: '项目工作区指令',
    refresh: '刷新',
    cancel: '取消',
    save: '保存',
    create: '创建',
    close: '关闭',
    copySuccess: '已复制到剪贴板',
    copyFailed: '复制失败',
    adminOnlyWriteHint: '仅管理员可新增、编辑、启停或删除此治理配置',
    adminOnlyHooksBannerTitle: '当前账号无管理员权限',
    adminOnlyHooksBannerDesc:
      '生命周期钩子管理接口仅向管理员开放（ADMIN）。如需查看或调整策略，请使用管理员账号登录。',
    // ── Security Alert ────────────────────────────────────────────────────
    securityAlertTitle: '企业安全边界与执行器加固声明',
    securityBulletWebhook:
      'Webhook 强制 SSRF 校验与 DNS 钉住（阻断云元数据段、loopback、link-local 及未授权私网），禁止 3xx 重定向，响应体硬上限 32KB；服务端配置 AGENT_HOOKS_WEBHOOK_SECRET 后将自动附加 X-ACF-Hook-Signature (HMAC-SHA256) 出站签名。',
    securityBulletPreTool:
      'PreToolUse 钩子遵循 deny > ask > allow 聚合且严格单向只收紧不放宽系统安全边界：只能将 ALLOW 收紧为人工审批或拒绝，无法降级既有审批单，也绝不会直接覆写已审工具参数。',
    securityBulletCommand:
      'Command 本地命令默认关闭，需服务端显式开启 AGENT_HOOKS_ALLOW_COMMAND=true 并限定 AGENT_HOOKS_COMMAND_DIR 白名单目录（shell: false、禁止 shell 元字符、仅继承最小安全 PATH）。',
    // ── Hook Event Descriptions ───────────────────────────────────────────
    eventDesc: {
      PreToolUse: '工具执行前拦截（单向收紧，支持 allow / ask / deny）',
      PostToolUse: '工具执行成功后旁路审计（不阻断主流程）',
      PostToolUseFailure: '工具执行失败后旁路告警（不阻断主流程）',
      PermissionRequest: '权限审批请求触发前策略评估',
      UserPromptSubmit: '用户提交提示词时触发校验或附加上下文',
      SessionStart: '数字员工会话启动时触发初始化钩子',
      Stop: '数字员工会话结束/停止时触发收尾钩子',
    } as Record<HookEvent, string>,
    // ── Hooks Toolbar & KPIs ──────────────────────────────────────────────
    kpiTotalHooks: '钩子总数',
    kpiEnabledHooks: '已启用',
    kpiPreToolGuards: 'PreToolUse 守卫',
    kpiWebhookCount: 'Webhook',
    kpiCommandCount: 'Command',
    filterAllEvents: '全部事件',
    filterAllTypes: '全部类型',
    searchHooksPlaceholder: '按名称、matcher 或 handler 过滤...',
    openTestDrawerBtn: '在线试跑',
    openRunsDrawerBtn: '运行记录',
    newHookBtn: '新建钩子',
    clearFiltersBtn: '重置筛选',
    hooksEmpty: '尚未配置任何 Agent 生命周期钩子',
    hooksFilterEmpty: '当前筛选条件下无匹配钩子',
    // ── Hooks Table Columns ───────────────────────────────────────────────
    colHookName: '钩子名称 / 目标',
    colHookEvent: '生命周期事件',
    colHookType: '类型',
    colHookMatcher: 'Matcher（正则）',
    colHookPriority: '优先级',
    colHookFaultPolicy: '超时 / 失败兜底',
    colHookEnabled: '启停',
    colActions: '操作',
    matcherAllTag: '* 全部匹配',
    priorityTooltip: '数值越大越先执行；同优先级按创建时间先后执行',
    onErrorAllowLabel: 'allow（放行）',
    onErrorDenyLabel: 'deny（阻断）',
    onErrorAllowShort: 'allow · 放行',
    onErrorDenyShort: 'deny · 阻断',
    actionTestOne: '试跑此钩子',
    actionViewRuns: '查看运行记录',
    actionEdit: '编辑',
    actionDelete: '删除',
    deleteHookConfirm: '确认删除该生命周期钩子？',
    deleteHookConfirmDesc: '删除后立即停止对新事件生效，既有运行账本保留供审计。',
    hookDeletedToast: '钩子已删除',
    hookCreatedToast: '钩子已创建',
    hookUpdatedToast: '钩子已更新',
    hookToggledOnToast: '已启用钩子',
    hookToggledOffToast: '已停用钩子',
    createdByPrefix: '创建人：',
    updatedAtPrefix: '更新于 ',
    // ── Hook Create / Edit Modal ──────────────────────────────────────────
    modalCreateTitle: '新建生命周期钩子',
    modalEditTitle: '编辑生命周期钩子',
    fieldHookName: '钩子名称',
    fieldHookNamePlaceholder: '例如：生产环境高危命令审批拦截',
    fieldHookNameRequired: '请输入钩子名称',
    fieldHookEvent: '生命周期事件',
    fieldHookEventRequired: '请选择生命周期事件',
    fieldHookMatcher: 'Matcher 正则（可选）',
    fieldHookMatcherPlaceholder: '留空匹配全部；例如 ^(shell|exec|fs\\.write) 匹配工具名',
    fieldHookMatcherHelp: '优先匹配 toolName，无 toolName 的事件回退匹配事件名；留空表示匹配全部。',
    fieldHookMatcherInvalid: '正则语法无效：',
    fieldHookHandlerType: '执行类型',
    handlerTypeWebhookLabel: 'Webhook（HTTPS 回调，推荐）',
    handlerTypeCommandLabel: 'Command（服务端白名单命令）',
    fieldHookHandlerWebhook: 'Webhook URL',
    fieldHookHandlerCommand: 'Command 可执行路径与参数',
    fieldHookHandlerWebhookPlaceholder: 'https://policy.corp.example/api/acf-hooks/pre-tool',
    fieldHookHandlerCommandPlaceholder: '/opt/acf-hooks/check-tool.sh --strict',
    fieldHookHandlerRequired: '请填写 Webhook URL 或命令路径',
    fieldHookHandlerInvalidUrl: '请输入合法的 http(s):// Webhook URL（不含空白字符）',
    fieldHookHandlerUnsafeCmd:
      'Command 不允许包含 shell 元字符或控制字符（;|&$`><\\\'"(){}[\\]*?!~#%^）',
    webhookModalHint:
      '出站 POST JSON 请求携带 X-ACF-Hook-Event、X-ACF-Hook-Id 及可选 X-ACF-Hook-Signature (sha256 HMAC)；禁止 3xx 重定向与未授权内网地址，响应须 ≤32KB。',
    commandModalHint:
      '仅在服务端开启 AGENT_HOOKS_ALLOW_COMMAND=true 且可执行文件经 realpath 位于 AGENT_HOOKS_COMMAND_DIR 内时允许运行；通过 stdin 接收 JSON，stdout 输出 JSON 裁决。',
    preToolTighteningNote:
      'PreToolUse 提醒：钩子返回 {"decision":"deny"|"ask"|"allow","additionalContext":"..."}；系统严格单向收紧，allow 不会放宽既有的审批或拒绝策略。',
    fieldHookPriority: '优先级',
    fieldHookPriorityHelp: '数值越大越先执行',
    fieldHookTimeout: '超时 (ms)',
    fieldHookTimeoutHelp: '1 – 600,000 ms（默认 5000）',
    fieldHookOnError: '异常 / 超时兜底 (onError)',
    fieldHookEnabled: '立即启用',
    // ── Test Drawer ───────────────────────────────────────────────────────
    testDrawerTitle: '生命周期钩子在线试跑（Dry-Run）',
    testDrawerNoticeTitle: '试跑不会写入运行账本，也不会触发真实工具执行',
    testDrawerNoticeDesc:
      '支持按事件试跑全部已启用的匹配钩子，或指定单条钩子（含未启用的草稿钩子）独立验证 matcher、连通性、耗时与聚合裁决（deny > ask > allow）。',
    testScopeLabel: '试跑范围',
    testScopeAll: '按事件匹配全部已启用钩子',
    testScopeSingle: '指定单条钩子（支持草稿）',
    testSelectHookLabel: '目标钩子',
    testSelectHookPlaceholder: '选择要单独试跑的钩子',
    testHookRequired: '请选择要试跑的单条钩子',
    testEventLabel: '生命周期事件',
    testEventLockedHint: '指定单条钩子时自动锁定为该钩子所属事件',
    testToolNameLabel: '模拟工具名（toolName）',
    testToolNamePlaceholder: '例如 shell.exec / fs.write / http.request（用于验证 matcher）',
    testSessionIdLabel: '模拟会话 ID（sessionId，可选）',
    testSessionIdPlaceholder: '例如 sess-dryrun-001',
    testInputJsonLabel: '模拟工具入参 JSON（input，可选）',
    testExtraCtxLabel: '附加 ctx JSON（可选）',
    testPresetLabel: '快捷样例：',
    testPresetShell: '高危 Shell',
    testPresetWrite: '写文件',
    testPresetClear: '清空',
    testInvalidInputJson: 'input 必须是合法的 JSON 对象',
    testInvalidCtxJson: 'ctx 必须是合法的 JSON 对象',
    testRunBtn: '执行在线试跑',
    testRunningBtn: '试跑中...',
    testResultSectionTitle: '聚合裁决与逐条明细',
    testAggregatedDecision: '最终聚合裁决',
    testDecisionAllow: 'ALLOW · 放行（不放宽系统边界）',
    testDecisionAsk: 'ASK · 升级为人工审批',
    testDecisionDeny: 'DENY · 阻断执行',
    testMatchedHooks: '命中钩子数',
    testTotalDuration: '总耗时',
    testErrorCount: '异常 / 超时',
    testAdditionalContextLabel: '聚合附加说明（additionalContext）',
    testUpdatedInputLabel: '建议修订参数（updatedInput · 仅预览，运行时不覆写已审参数）',
    testZeroMatchedTitle: '本次试跑命中 0 条钩子（默认回落 ALLOW）',
    testZeroMatchedDesc:
      '请检查目标事件下是否存在已启用钩子，以及模拟的 toolName 是否命中其 matcher 正则。',
    testEmptyPrompt: '配置上方模拟上下文后点击「执行在线试跑」，实时查看聚合裁决、单条耗时与错误诊断。',
    // ── Runs Ledger Drawer ────────────────────────────────────────────────
    runsDrawerTitle: '生命周期钩子运行记录（执行账本）',
    runsFilterHookAll: '全部钩子',
    runsFilterEventAll: '全部事件',
    runsFilterSessionPlaceholder: '按 sessionId 过滤',
    runsFilterLimitPrefix: '最多 ',
    runsFilterLimitSuffix: ' 条',
    runsSearchBtn: '查询',
    runsStatTotal: '返回记录',
    runsStatOk: '正常 (ok)',
    runsStatFailed: '异常/超时',
    runsStatDenyAsk: '拦截/审批',
    runsStatAvgDuration: '平均耗时',
    runsColTime: '触发时间',
    runsColHook: '钩子',
    runsColEvent: '事件',
    runsColStatus: '执行状态',
    runsColDecision: '裁决',
    runsColDuration: '耗时',
    runsColSession: '会话 ID',
    runsColError: '错误 / 诊断',
    runsEmpty: '当前过滤条件下暂无钩子执行记录',
    runsStatusLabel: {
      ok: '正常',
      timeout: '超时',
      error: '异常',
    } as Record<HookRunStatus, string>,
    runsErrorDetailTitle: '完整错误详情',
    // ── Workspace Instructions Tab ────────────────────────────────────────
    instAlertTitle: '数字员工系统提示词自动注入机制',
    instAlertDesc:
      '会话重建消息上下文时自动拉取已启用的工作区指令并注入系统提示词（## 工作区指令）。合并顺序固定为「用户级 user → 项目级 project」、同级路径由浅入深并按字典序拼接；总预算 64KB UTF-8 字节（超限安全截断并附截断标记），底层异常严格 fail-open 不打断会话。',
    scopeFilterAll: '全部范围（全局视图）',
    scopeFilterProject: '项目级 (project)',
    scopeFilterUser: '用户级 (user)',
    scopeTypeProjectTag: '项目级',
    scopeTypeUserTag: '用户级',
    instFilterScopeIdPlaceholder: '按项目 ID 或用户名精准筛选（留空查全部）',
    instSearchPlaceholder: '搜索路径、作用域或正文关键字...',
    instNewBtn: '新建指令文档',
    instBudgetLabel: '当前视图已启用体积 / 64KB 预算',
    instBudgetOverWarning: '已超过单会话 64KB 预算上限，超出部分将被截断或跳过',
    instEmpty: '尚未配置任何工作区指令文档',
    instFilterEmpty: '当前过滤条件下无匹配指令文档',
    instColScope: '作用域',
    instColPath: '指令路径',
    instColSummary: '体积 / SHA-256 / 摘要',
    instColUpdated: '最近更新',
    instColEnabled: '启用注入',
    instPathDepthPrefix: '深度 ',
    instPreviewBtn: '预览',
    instDeleteConfirm: '确认删除该工作区指令？',
    instDeleteConfirmDesc: '删除后数字员工新会话将不再注入此工程规范或禁忌清单。',
    instDeletedToast: '工作区指令已删除',
    instSavedToast: '工作区指令已保存',
    instToggledOnToast: '已启用指令注入',
    instToggledOffToast: '已停用指令注入',
    // ── Instruction Preview & Editor Drawer ───────────────────────────────
    instPreviewDrawerTitle: '工作区指令内容预览',
    instEditorCreateTitle: '新建工作区指令文档',
    instEditorEditTitle: '编辑工作区指令文档',
    instNaturalKeyHint:
      '同一 (scopeType, scopeId, path) 为唯一自然键；保存相同键将覆盖更新内容与 SHA-256 摘要。',
    instFieldScopeType: '作用域类型',
    instFieldScopeTypeProjectDesc: '项目级（匹配会话 projectId / contextJson.projectId）',
    instFieldScopeTypeUserDesc: '用户级（匹配会话 createdBy 用户名或 contextJson.userId）',
    instFieldScopeId: '作用域标识 (scopeId)',
    instFieldScopeIdProjectPlaceholder: '选择已有项目或直接输入项目 ID',
    instFieldScopeIdUserPlaceholder: '输入用户名或用户 ID',
    instUseCurrentUserBtn: '填入当前用户',
    instFieldScopeIdRequired: '请输入作用域标识（项目 ID 或用户名）',
    instFieldPath: '指令文件路径 (path)',
    instFieldPathPlaceholder: '例如 rules/engineering-standards.md 或 security/taboos.md',
    instFieldPathRequired: '请输入指令文件路径',
    instFieldEnabled: '启用注入（停用后不参与系统提示词拼接）',
    instFieldContent: '指令正文（Markdown）',
    instFieldContentPlaceholder: '在此编写工程规范、代码审查标准、安全禁忌清单等 Markdown 指令...',
    instEditorModeEdit: '仅编辑',
    instEditorModeSplit: '分栏预览',
    instEditorModePreview: '仅预览',
    instTemplatesLabel: '快速填充模板：',
    instLinesUnit: '行',
    instPreviewEmpty: '暂无正文内容',
    instTemplates: [
      {
        key: 'engineering',
        label: '工程规范',
        path: 'rules/engineering-standards.md',
        content: [
          '# 工程开发与交付规范',
          '',
          '## 代码质量',
          '- 修改前先定位受影响的调用方与测试，避免盲改公共契约。',
          '- 新增或修改接口必须保持严格类型定义，禁止使用隐式 `any`。',
          '- 所有异步请求必须处理取消、超时与错误降级。',
          '',
          '## 变更验证',
          '- 交付前必须运行类型检查与对应模块的自动化测试。',
          '- 对外汇报时明确区分「已实测验证」与「仅静态检查」。',
        ].join('\n'),
      },
      {
        key: 'taboos',
        label: '安全禁忌清单',
        path: 'rules/security-taboos.md',
        content: [
          '# 安全红线与操作禁忌清单',
          '',
          '## 严禁操作',
          '- 禁止在代码、日志或提示词中硬编码明文密钥、Token 或生产凭据。',
          '- 禁止绕过权限校验、审批单或 SSRF 网络白名单。',
          '- 禁止未经确认直接执行不可逆的数据删除（如 `DROP TABLE`、`rm -rf`）。',
          '',
          '## 升级策略',
          '- 涉及生产环境变更、外发公网请求或高权限写入时，必须先发起人工审批。',
        ].join('\n'),
      },
      {
        key: 'release',
        label: '发布守则',
        path: 'workspace/release-guardrails.md',
        content: [
          '# 发布与运维变更守则',
          '',
          '- 任何数据库结构变更必须附带幂等迁移脚本与回滚预案。',
          '- 涉及核心调度链路变更时，先在预发环境试跑并核对关键指标。',
          '- 异常回滚优先恢复服务可用性，再保留现场日志进行根因分析。',
        ].join('\n'),
      },
    ] as InstructionTemplate[],
  },
  en: {
    panelTitle: 'Agent Lifecycle Hooks & Workspace Instructions Governance',
    panelSubtitle:
      'Enforce enterprise guardrails at tool and session lifecycle points with hooks, and deterministically inject scoped Markdown engineering standards into digital employee system prompts.',
    tabHooks: 'Lifecycle Hooks',
    tabInstructions: 'Workspace Instructions',
    refresh: 'Refresh',
    cancel: 'Cancel',
    save: 'Save',
    create: 'Create',
    close: 'Close',
    copySuccess: 'Copied to clipboard',
    copyFailed: 'Copy failed',
    adminOnlyWriteHint: 'Administrator privileges are required to modify governance entries',
    adminOnlyHooksBannerTitle: 'Administrator Privileges Required',
    adminOnlyHooksBannerDesc:
      'Lifecycle hooks endpoints require the ADMIN role. Sign in with an administrator account to view or manage hooks.',
    // ── Security Alert ────────────────────────────────────────────────────
    securityAlertTitle: 'Enterprise Security Boundary & Hardened Executor Notice',
    securityBulletWebhook:
      'Webhooks enforce SSRF validation and DNS pinning (blocking metadata ranges, loopback, link-local, and unauthorized private networks), forbid 3xx redirects, cap response bodies at 32KB, and sign outbound payloads with X-ACF-Hook-Signature (HMAC-SHA256) when AGENT_HOOKS_WEBHOOK_SECRET is set.',
    securityBulletPreTool:
      'PreToolUse hooks aggregate via deny > ask > allow and strictly tighten security boundaries one-way only: hooks can escalate ALLOW to approval/deny, but can never weaken existing approval gates or overwrite approved tool parameters.',
    securityBulletCommand:
      'Command hooks are disabled by default and require AGENT_HOOKS_ALLOW_COMMAND=true plus an allowlisted AGENT_HOOKS_COMMAND_DIR (shell: false, no shell metacharacters, minimal safe PATH only).',
    // ── Hook Event Descriptions ───────────────────────────────────────────
    eventDesc: {
      PreToolUse: 'Pre-execution gate (one-way tightening: allow / ask / deny)',
      PostToolUse: 'Non-blocking audit hook after tool succeeds',
      PostToolUseFailure: 'Non-blocking alert hook after tool fails',
      PermissionRequest: 'Policy check when a permission request is raised',
      UserPromptSubmit: 'Triggered on user prompt submission for validation or context',
      SessionStart: 'Triggered when an Agent session initializes',
      Stop: 'Triggered when an Agent session finishes or stops',
    } as Record<HookEvent, string>,
    // ── Hooks Toolbar & KPIs ──────────────────────────────────────────────
    kpiTotalHooks: 'Total Hooks',
    kpiEnabledHooks: 'Enabled',
    kpiPreToolGuards: 'PreToolUse Guards',
    kpiWebhookCount: 'Webhook',
    kpiCommandCount: 'Command',
    filterAllEvents: 'All Events',
    filterAllTypes: 'All Types',
    searchHooksPlaceholder: 'Filter by name, matcher, or handler...',
    openTestDrawerBtn: 'Live Test',
    openRunsDrawerBtn: 'Run Ledger',
    newHookBtn: 'New Hook',
    clearFiltersBtn: 'Reset Filters',
    hooksEmpty: 'No Agent lifecycle hooks configured yet',
    hooksFilterEmpty: 'No hooks match the current filter criteria',
    // ── Hooks Table Columns ───────────────────────────────────────────────
    colHookName: 'Hook Name / Handler',
    colHookEvent: 'Lifecycle Event',
    colHookType: 'Type',
    colHookMatcher: 'Matcher (Regex)',
    colHookPriority: 'Priority',
    colHookFaultPolicy: 'Timeout / On Error',
    colHookEnabled: 'Enabled',
    colActions: 'Actions',
    matcherAllTag: '* Match All',
    priorityTooltip: 'Higher numbers execute first; ties break by creation order',
    onErrorAllowLabel: 'allow (Fail-Open)',
    onErrorDenyLabel: 'deny (Fail-Closed)',
    onErrorAllowShort: 'allow · Open',
    onErrorDenyShort: 'deny · Closed',
    actionTestOne: 'Test Hook',
    actionViewRuns: 'View Runs',
    actionEdit: 'Edit',
    actionDelete: 'Delete',
    deleteHookConfirm: 'Delete this lifecycle hook?',
    deleteHookConfirmDesc:
      'It immediately stops evaluating new events; historical run records remain in the ledger.',
    hookDeletedToast: 'Hook deleted',
    hookCreatedToast: 'Hook created',
    hookUpdatedToast: 'Hook updated',
    hookToggledOnToast: 'Hook enabled',
    hookToggledOffToast: 'Hook disabled',
    createdByPrefix: 'By: ',
    updatedAtPrefix: 'Updated ',
    // ── Hook Create / Edit Modal ──────────────────────────────────────────
    modalCreateTitle: 'Create Lifecycle Hook',
    modalEditTitle: 'Edit Lifecycle Hook',
    fieldHookName: 'Hook Name',
    fieldHookNamePlaceholder: 'e.g. Production High-Risk Command Approval Gate',
    fieldHookNameRequired: 'Please enter a hook name',
    fieldHookEvent: 'Lifecycle Event',
    fieldHookEventRequired: 'Please select a lifecycle event',
    fieldHookMatcher: 'Matcher Regex (Optional)',
    fieldHookMatcherPlaceholder: 'Leave empty to match all; e.g. ^(shell|exec|fs\\.write)',
    fieldHookMatcherHelp:
      'Matches toolName first, falling back to event name when toolName is absent. Empty matches all.',
    fieldHookMatcherInvalid: 'Invalid regular expression: ',
    fieldHookHandlerType: 'Handler Type',
    handlerTypeWebhookLabel: 'Webhook (HTTPS Callback, Recommended)',
    handlerTypeCommandLabel: 'Command (Allowlisted Local Executable)',
    fieldHookHandlerWebhook: 'Webhook URL',
    fieldHookHandlerCommand: 'Command Path & Arguments',
    fieldHookHandlerWebhookPlaceholder: 'https://policy.corp.example/api/acf-hooks/pre-tool',
    fieldHookHandlerCommandPlaceholder: '/opt/acf-hooks/check-tool.sh --strict',
    fieldHookHandlerRequired: 'Please provide a Webhook URL or command path',
    fieldHookHandlerInvalidUrl: 'Please enter a valid http(s):// URL without whitespace',
    fieldHookHandlerUnsafeCmd:
      'Command must not contain shell metacharacters or control chars (;|&$`><\\\'"(){}[\\]*?!~#%^)',
    webhookModalHint:
      'Sends POST JSON with X-ACF-Hook-Event, X-ACF-Hook-Id, and optional X-ACF-Hook-Signature (sha256 HMAC). 3xx redirects and unapproved private networks are blocked; response max 32KB.',
    commandModalHint:
      'Requires AGENT_HOOKS_ALLOW_COMMAND=true and executable realpath inside AGENT_HOOKS_COMMAND_DIR. Receives JSON via stdin and returns JSON decision on stdout.',
    preToolTighteningNote:
      'PreToolUse Note: Return {"decision":"deny"|"ask"|"allow","additionalContext":"..."}. Tightening is strictly one-way—allow never bypasses existing approval or deny boundaries.',
    fieldHookPriority: 'Priority',
    fieldHookPriorityHelp: 'Higher runs first',
    fieldHookTimeout: 'Timeout (ms)',
    fieldHookTimeoutHelp: '1 – 600,000 ms (default 5000)',
    fieldHookOnError: 'Failure Fallback (onError)',
    fieldHookEnabled: 'Enable Immediately',
    // ── Test Drawer ───────────────────────────────────────────────────────
    testDrawerTitle: 'Live Lifecycle Hook Test (Dry-Run)',
    testDrawerNoticeTitle: 'Dry-run does not write to the run ledger or invoke real tools',
    testDrawerNoticeDesc:
      'Simulate an event against all enabled matching hooks or target a single hook (including disabled drafts) to inspect matcher hits, latency, errors, and aggregated decision (deny > ask > allow).',
    testScopeLabel: 'Test Scope',
    testScopeAll: 'All Enabled Matching Hooks for Event',
    testScopeSingle: 'Single Specific Hook (Supports Drafts)',
    testSelectHookLabel: 'Target Hook',
    testSelectHookPlaceholder: 'Select a hook to test individually',
    testHookRequired: 'Please select a target hook',
    testEventLabel: 'Lifecycle Event',
    testEventLockedHint: 'Automatically locked to the selected hook event',
    testToolNameLabel: 'Simulated Tool Name (toolName)',
    testToolNamePlaceholder: 'e.g. shell.exec / fs.write / http.request (tests matcher)',
    testSessionIdLabel: 'Simulated Session ID (sessionId, optional)',
    testSessionIdPlaceholder: 'e.g. sess-dryrun-001',
    testInputJsonLabel: 'Simulated Tool Input JSON (input, optional)',
    testExtraCtxLabel: 'Additional ctx JSON (optional)',
    testPresetLabel: 'Presets:',
    testPresetShell: 'Risky Shell',
    testPresetWrite: 'File Write',
    testPresetClear: 'Clear',
    testInvalidInputJson: 'input must be a valid JSON object',
    testInvalidCtxJson: 'ctx must be a valid JSON object',
    testRunBtn: 'Run Dry-Run Test',
    testRunningBtn: 'Running...',
    testResultSectionTitle: 'Aggregated Decision & Per-Hook Breakdown',
    testAggregatedDecision: 'Aggregated Decision',
    testDecisionAllow: 'ALLOW · Permitted (Boundary Preserved)',
    testDecisionAsk: 'ASK · Escalated to Human Approval',
    testDecisionDeny: 'DENY · Execution Blocked',
    testMatchedHooks: 'Matched Hooks',
    testTotalDuration: 'Total Duration',
    testErrorCount: 'Errors / Timeouts',
    testAdditionalContextLabel: 'Aggregated Additional Context',
    testUpdatedInputLabel: 'Suggested Input Patch (updatedInput · Preview Only)',
    testZeroMatchedTitle: '0 hooks matched this dry-run (defaulted to ALLOW)',
    testZeroMatchedDesc:
      'Verify enabled hooks exist for this event and that toolName matches their regex matcher.',
    testEmptyPrompt:
      'Configure the simulated payload above and click "Run Dry-Run Test" to inspect live verdicts, latency, and diagnostics.',
    // ── Runs Ledger Drawer ────────────────────────────────────────────────
    runsDrawerTitle: 'Lifecycle Hook Run Ledger',
    runsFilterHookAll: 'All Hooks',
    runsFilterEventAll: 'All Events',
    runsFilterSessionPlaceholder: 'Filter by sessionId',
    runsFilterLimitPrefix: 'Limit ',
    runsFilterLimitSuffix: '',
    runsSearchBtn: 'Query',
    runsStatTotal: 'Records',
    runsStatOk: 'OK',
    runsStatFailed: 'Error / Timeout',
    runsStatDenyAsk: 'Deny / Ask',
    runsStatAvgDuration: 'Avg Latency',
    runsColTime: 'Timestamp',
    runsColHook: 'Hook',
    runsColEvent: 'Event',
    runsColStatus: 'Status',
    runsColDecision: 'Decision',
    runsColDuration: 'Duration',
    runsColSession: 'Session ID',
    runsColError: 'Error / Diagnostics',
    runsEmpty: 'No hook execution records match the current filters',
    runsStatusLabel: {
      ok: 'OK',
      timeout: 'Timeout',
      error: 'Error',
    } as Record<HookRunStatus, string>,
    runsErrorDetailTitle: 'Full Error Detail',
    // ── Workspace Instructions Tab ────────────────────────────────────────
    instAlertTitle: 'Deterministic System Prompt Injection for Digital Employees',
    instAlertDesc:
      'Enabled workspace instruction documents are automatically assembled into the system prompt (## 工作区指令) during session rebuild. Merge order is deterministic: user scope → project scope, shallow-to-deep path depth then lexicographical order, within a 64KB UTF-8 byte budget (safe UTF-8 truncation marker on overflow) and strictly fail-open on storage errors.',
    scopeFilterAll: 'All Scopes (Global View)',
    scopeFilterProject: 'Project Scope (project)',
    scopeFilterUser: 'User Scope (user)',
    scopeTypeProjectTag: 'Project',
    scopeTypeUserTag: 'User',
    instFilterScopeIdPlaceholder: 'Filter by exact projectId or username (optional)',
    instSearchPlaceholder: 'Search path, scopeId, or content...',
    instNewBtn: 'New Instruction',
    instBudgetLabel: 'Enabled Size in View / 64KB Budget',
    instBudgetOverWarning:
      'Exceeds the 64KB single-session budget; overflow content will be truncated or skipped',
    instEmpty: 'No workspace instruction documents configured yet',
    instFilterEmpty: 'No workspace instructions match the current filters',
    instColScope: 'Scope',
    instColPath: 'Instruction Path',
    instColSummary: 'Size / SHA-256 / Excerpt',
    instColUpdated: 'Last Updated',
    instColEnabled: 'Inject',
    instPathDepthPrefix: 'Depth ',
    instPreviewBtn: 'Preview',
    instDeleteConfirm: 'Delete this workspace instruction?',
    instDeleteConfirmDesc:
      'New Agent sessions will immediately stop injecting this instruction document.',
    instDeletedToast: 'Workspace instruction deleted',
    instSavedToast: 'Workspace instruction saved',
    instToggledOnToast: 'Instruction injection enabled',
    instToggledOffToast: 'Instruction injection disabled',
    // ── Instruction Preview & Editor Drawer ───────────────────────────────
    instPreviewDrawerTitle: 'Workspace Instruction Preview',
    instEditorCreateTitle: 'New Workspace Instruction',
    instEditorEditTitle: 'Edit Workspace Instruction',
    instNaturalKeyHint:
      '(scopeType, scopeId, path) is the unique natural key; saving the same key updates content and recomputes its SHA-256 hash.',
    instFieldScopeType: 'Scope Type',
    instFieldScopeTypeProjectDesc: 'Project (matches session.projectId / contextJson.projectId)',
    instFieldScopeTypeUserDesc: 'User (matches session.createdBy username or contextJson.userId)',
    instFieldScopeId: 'Scope Identifier (scopeId)',
    instFieldScopeIdProjectPlaceholder: 'Pick a project or type a project ID',
    instFieldScopeIdUserPlaceholder: 'Enter username or user ID',
    instUseCurrentUserBtn: 'Use My Username',
    instFieldScopeIdRequired: 'Please enter a scope identifier (project ID or username)',
    instFieldPath: 'Instruction Path (path)',
    instFieldPathPlaceholder: 'e.g. rules/engineering-standards.md or security/taboos.md',
    instFieldPathRequired: 'Please enter an instruction path',
    instFieldEnabled: 'Enable injection (disabled docs are skipped at runtime)',
    instFieldContent: 'Instruction Content (Markdown)',
    instFieldContentPlaceholder:
      'Write engineering conventions, review standards, and security taboo checklists in Markdown...',
    instEditorModeEdit: 'Edit',
    instEditorModeSplit: 'Split',
    instEditorModePreview: 'Preview',
    instTemplatesLabel: 'Starter Templates:',
    instLinesUnit: 'lines',
    instPreviewEmpty: 'No content yet',
    instTemplates: [
      {
        key: 'engineering',
        label: 'Engineering Standards',
        path: 'rules/engineering-standards.md',
        content: [
          '# Engineering Delivery Standards',
          '',
          '## Code Quality',
          '- Inspect callers and test coverage before changing shared contracts.',
          '- Maintain strict TypeScript definitions; avoid implicit `any`.',
          '- Handle cancellation, timeouts, and error fallbacks for all async I/O.',
          '',
          '## Verification',
          '- Run type-checking and targeted automated tests before delivery.',
          '- Clearly separate runtime-verified results from static checks.',
        ].join('\n'),
      },
      {
        key: 'taboos',
        label: 'Security Taboos',
        path: 'rules/security-taboos.md',
        content: [
          '# Security Red Lines & Taboo Checklist',
          '',
          '## Strictly Prohibited',
          '- Never hardcode plaintext secrets, API tokens, or production credentials.',
          '- Never bypass RBAC checks, approval workflows, or SSRF allowlists.',
          '- Never execute destructive storage mutations (`DROP TABLE`, `rm -rf`) without explicit approval.',
          '',
          '## Escalation Policy',
          '- Require human approval before production writes or external outbound mutations.',
        ].join('\n'),
      },
      {
        key: 'release',
        label: 'Release Guardrails',
        path: 'workspace/release-guardrails.md',
        content: [
          '# Release & Operations Guardrails',
          '',
          '- Schema changes must ship with idempotent migrations and rollback notes.',
          '- Dry-run changes on staging and verify latency/error metrics first.',
          '- During incidents, prioritize rollback and service stability while preserving audit traces.',
        ].join('\n'),
      },
    ] as InstructionTemplate[],
  },
} as const;

type CopyPack = (typeof COPY)['zh'] | (typeof COPY)['en'];

interface HookFormValues {
  name: string;
  event: HookEvent;
  matcher?: string;
  handlerType: HookHandlerType;
  handler: string;
  priority: number;
  timeoutMs: number;
  onError: HookOnError;
  enabled: boolean;
}

interface InstructionFormValues {
  scopeType: WorkspaceInstructionScopeType;
  scopeId: string;
  path: string;
  enabled: boolean;
  content: string;
}

function parseOptionalJsonObject(
  raw: string,
): { ok: true; value: Record<string, unknown> | undefined } | { ok: false } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

function summarizeContentExcerpt(content: string): string {
  const firstNonEmpty = content
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find((line) => line.length > 0);
  if (!firstNonEmpty) return '—';
  return firstNonEmpty.length > 72 ? `${firstNonEmpty.slice(0, 72)}…` : firstNonEmpty;
}

function pathDepthOf(path: string): number {
  return path.split('/').filter(Boolean).length;
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

/**
 * Wave 45（W45-4 / UI-33）：Agent 生命周期 Hooks 与项目工作区指令双 Tab 企业治理面板。
 *
 * 自包含组件，不修改全局设置页或全局 locales；内置中英双语自适应与暗色主题令牌支持。
 */
export function AgentHooksAndInstructionsPanel({
  defaultTab = 'hooks',
}: AgentHooksAndInstructionsPanelProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '')
    .toLowerCase()
    .startsWith('zh');
  const copy: CopyPack = isZh ? COPY.zh : COPY.en;
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [activeTab, setActiveTab] = useState<'hooks' | 'instructions'>(defaultTab);

  // ── Shared Optional Projects Reference (for Project Scope Selector) ────
  const [projects, setProjects] = useState<ProjectViewRow[]>([]);

  useEffect(() => {
    const ac = new AbortController();
    projectsApi
      .list(ac.signal)
      .then((rows) => {
        if (!ac.signal.aborted && Array.isArray(rows)) {
          setProjects(rows);
        }
      })
      .catch(() => {
        // 项目列表仅用于辅助选择与名称补全，失败时静默降级为纯文本输入。
      });
    return () => ac.abort();
  }, []);

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) {
      map.set(p.id, p.name);
    }
    return map;
  }, [projects]);

  // ════════════════════════════════════════════════════════════════════════
  // TAB 1: LIFECYCLE HOOKS STATE & OPERATIONS
  // ════════════════════════════════════════════════════════════════════════
  const [hooks, setHooks] = useState<AgentLifecycleHook[]>([]);
  const [hooksLoading, setHooksLoading] = useState(true);
  const [hooksError, setHooksError] = useState<unknown>(null);
  const [hookEventFilter, setHookEventFilter] = useState<HookEvent | 'all'>('all');
  const [hookTypeFilter, setHookTypeFilter] = useState<HookHandlerType | 'all'>('all');
  const [hookKeyword, setHookKeyword] = useState('');
  const [togglingHookIds, setTogglingHookIds] = useState<Record<string, boolean>>({});

  // Create / Edit Hook Modal
  const [hookModalOpen, setHookModalOpen] = useState(false);
  const [editingHook, setEditingHook] = useState<AgentLifecycleHook | null>(null);
  const [hookSaving, setHookSaving] = useState(false);
  const [hookForm] = Form.useForm<HookFormValues>();
  const watchedHandlerType = Form.useWatch('handlerType', hookForm) ?? 'webhook';
  const watchedHookEvent = Form.useWatch('event', hookForm) ?? 'PreToolUse';

  // Online Dry-Run Test Drawer
  const [testDrawerOpen, setTestDrawerOpen] = useState(false);
  const [testScopeMode, setTestScopeMode] = useState<'all' | 'single'>('all');
  const [testTargetHookId, setTestTargetHookId] = useState<string | undefined>(undefined);
  const [testEvent, setTestEvent] = useState<HookEvent>('PreToolUse');
  const [testToolName, setTestToolName] = useState('shell.exec');
  const [testSessionId, setTestSessionId] = useState('');
  const [testInputJson, setTestInputJson] = useState('{\n  "command": "git status"\n}');
  const [testCtxJson, setTestCtxJson] = useState('');
  const [testRunning, setTestRunning] = useState(false);
  const [testError, setTestError] = useState<unknown>(null);
  const [testResult, setTestResult] = useState<TestAgentHooksResponse | null>(null);

  // Run Audit Ledger Drawer
  const [runsDrawerOpen, setRunsDrawerOpen] = useState(false);
  const [runs, setRuns] = useState<AgentHookRunRecord[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState<unknown>(null);
  const [runsFilterHookId, setRunsFilterHookId] = useState<string | undefined>(undefined);
  const [runsFilterEvent, setRunsFilterEvent] = useState<HookEvent | undefined>(undefined);
  const [runsFilterSession, setRunsFilterSession] = useState('');
  const [runsLimit, setRunsLimit] = useState<number>(HOOK_RUNS_LIMIT_DEFAULT);

  const loadHooks = useCallback(async (signal?: AbortSignal) => {
    setHooksLoading(true);
    setHooksError(null);
    try {
      const list = await agentHooksApi.list(signal);
      if (signal?.aborted) return;
      setHooks(Array.isArray(list) ? list : []);
    } catch (err) {
      if (isCancel(err) || signal?.aborted) return;
      setHooksError(err);
    } finally {
      if (!signal?.aborted) {
        setHooksLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void loadHooks(ac.signal);
    return () => ac.abort();
  }, [loadHooks]);

  const hookById = useMemo(() => {
    const map = new Map<string, AgentLifecycleHook>();
    for (const item of hooks) map.set(item.id, item);
    return map;
  }, [hooks]);

  const hookStats = useMemo(() => {
    let enabled = 0;
    let preTool = 0;
    let webhook = 0;
    let command = 0;
    for (const h of hooks) {
      if (h.enabled) enabled += 1;
      if (h.event === 'PreToolUse') preTool += 1;
      if (h.handlerType === 'webhook') webhook += 1;
      if (h.handlerType === 'command') command += 1;
    }
    return { total: hooks.length, enabled, preTool, webhook, command };
  }, [hooks]);

  const filteredHooks = useMemo(() => {
    const kw = hookKeyword.trim().toLowerCase();
    return hooks.filter((h) => {
      if (hookEventFilter !== 'all' && h.event !== hookEventFilter) return false;
      if (hookTypeFilter !== 'all' && h.handlerType !== hookTypeFilter) return false;
      if (kw) {
        const hay = `${h.name} ${h.matcher ?? ''} ${h.handler} ${h.event}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [hooks, hookEventFilter, hookTypeFilter, hookKeyword]);

  const handleCopy = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (ok) message.success(copy.copySuccess);
      else message.error(copy.copyFailed);
    },
    [copy.copyFailed, copy.copySuccess],
  );

  const openCreateHookModal = () => {
    setEditingHook(null);
    hookForm.resetFields();
    hookForm.setFieldsValue({
      name: '',
      event: 'PreToolUse',
      matcher: '',
      handlerType: 'webhook',
      handler: '',
      priority: 100,
      timeoutMs: HOOK_TIMEOUT_MS_DEFAULT,
      onError: 'allow',
      enabled: true,
    });
    setHookModalOpen(true);
  };

  const openEditHookModal = (hook: AgentLifecycleHook) => {
    setEditingHook(hook);
    hookForm.setFieldsValue({
      name: hook.name,
      event: hook.event,
      matcher: hook.matcher ?? '',
      handlerType: hook.handlerType,
      handler: hook.handler,
      priority: hook.priority,
      timeoutMs: hook.timeoutMs,
      onError: hook.onError,
      enabled: hook.enabled,
    });
    setHookModalOpen(true);
  };

  const handleHookSubmit = async () => {
    try {
      const values = await hookForm.validateFields();
      const payload: CreateAgentHookPayload = {
        name: values.name.trim(),
        event: values.event,
        matcher: values.matcher?.trim() ? values.matcher.trim() : null,
        handlerType: values.handlerType,
        handler: values.handler.trim(),
        priority: values.priority,
        timeoutMs: values.timeoutMs,
        onError: values.onError,
        enabled: values.enabled,
      };
      setHookSaving(true);
      if (editingHook) {
        await agentHooksApi.update(editingHook.id, payload);
        message.success(copy.hookUpdatedToast);
      } else {
        await agentHooksApi.create(payload);
        message.success(copy.hookCreatedToast);
      }
      setHookModalOpen(false);
      await loadHooks();
    } catch (err) {
      if (isFormValidationError(err)) return;
      showApiError(err);
    } finally {
      setHookSaving(false);
    }
  };

  const handleToggleHook = async (hook: AgentLifecycleHook, nextEnabled: boolean) => {
    setTogglingHookIds((prev) => ({ ...prev, [hook.id]: true }));
    try {
      const updated = await agentHooksApi.update(hook.id, { enabled: nextEnabled });
      setHooks((prev) => prev.map((item) => (item.id === hook.id ? updated : item)));
      message.success(nextEnabled ? copy.hookToggledOnToast : copy.hookToggledOffToast);
    } catch (err) {
      showApiError(err);
    } finally {
      setTogglingHookIds((prev) => ({ ...prev, [hook.id]: false }));
    }
  };

  const handleDeleteHook = async (hook: AgentLifecycleHook) => {
    try {
      await agentHooksApi.remove(hook.id);
      setHooks((prev) => prev.filter((item) => item.id !== hook.id));
      message.success(copy.hookDeletedToast);
    } catch (err) {
      showApiError(err);
    }
  };

  // ── Live Dry-Run Test Drawer Handlers ──────────────────────────────────
  const openTestDrawer = (hook?: AgentLifecycleHook) => {
    setTestError(null);
    setTestResult(null);
    if (hook) {
      setTestScopeMode('single');
      setTestTargetHookId(hook.id);
      setTestEvent(hook.event);
    } else {
      setTestScopeMode('all');
      setTestTargetHookId(undefined);
      if (hookEventFilter !== 'all') {
        setTestEvent(hookEventFilter);
      }
    }
    setTestDrawerOpen(true);
  };

  const handleRunTest = async () => {
    if (testScopeMode === 'single' && !testTargetHookId) {
      message.warning(copy.testHookRequired);
      return;
    }
    const parsedInput = parseOptionalJsonObject(testInputJson);
    if (!parsedInput.ok) {
      message.warning(copy.testInvalidInputJson);
      return;
    }
    const parsedCtx = parseOptionalJsonObject(testCtxJson);
    if (!parsedCtx.ok) {
      message.warning(copy.testInvalidCtxJson);
      return;
    }

    setTestRunning(true);
    setTestError(null);
    try {
      const result = await agentHooksApi.test({
        event: testEvent,
        ...(testToolName.trim() ? { toolName: testToolName.trim() } : {}),
        ...(testSessionId.trim() ? { sessionId: testSessionId.trim() } : {}),
        ...(parsedInput.value ? { input: parsedInput.value } : {}),
        ...(parsedCtx.value ? { ctx: parsedCtx.value } : {}),
        ...(testScopeMode === 'single' && testTargetHookId
          ? { hookId: testTargetHookId }
          : {}),
      });
      setTestResult(result);
    } catch (err) {
      setTestError(err);
      showApiError(err);
    } finally {
      setTestRunning(false);
    }
  };

  // ── Run Audit Ledger Drawer Handlers ───────────────────────────────────
  const loadRuns = useCallback(
    async (
      overrides?: {
        hookId?: string;
        event?: HookEvent;
        session?: string;
        limit?: number;
      },
      signal?: AbortSignal,
    ) => {
      const qHookId = overrides ? overrides.hookId : runsFilterHookId;
      const qEvent = overrides ? overrides.event : runsFilterEvent;
      const qSession = overrides ? overrides.session : runsFilterSession;
      const qLimit = overrides?.limit ?? runsLimit;
      setRunsLoading(true);
      setRunsError(null);
      try {
        const list = await agentHooksApi.listRuns(
          {
            limit: qLimit,
            ...(qHookId ? { hookId: qHookId } : {}),
            ...(qEvent ? { event: qEvent } : {}),
            ...(qSession?.trim() ? { session: qSession.trim() } : {}),
          },
          signal,
        );
        if (signal?.aborted) return;
        setRuns(Array.isArray(list) ? list : []);
      } catch (err) {
        if (isCancel(err) || signal?.aborted) return;
        setRunsError(err);
      } finally {
        if (!signal?.aborted) {
          setRunsLoading(false);
        }
      }
    },
    [runsFilterEvent, runsFilterHookId, runsFilterSession, runsLimit],
  );

  const openRunsDrawer = (hook?: AgentLifecycleHook) => {
    const nextHookId = hook?.id;
    const nextEvent = hook?.event;
    setRunsFilterHookId(nextHookId);
    setRunsFilterEvent(nextEvent);
    setRunsFilterSession('');
    setRunsDrawerOpen(true);
    void loadRuns({
      hookId: nextHookId,
      event: nextEvent,
      session: '',
      limit: runsLimit,
    });
  };

  const runsSummary = useMemo(() => {
    let okCount = 0;
    let failedCount = 0;
    let denyOrAskCount = 0;
    let totalDurationMs = 0;
    for (const r of runs) {
      if (r.status === 'ok') okCount += 1;
      else failedCount += 1;
      if (r.decision === 'deny' || r.decision === 'ask') denyOrAskCount += 1;
      totalDurationMs += Number.isFinite(r.durationMs) ? r.durationMs : 0;
    }
    const avgDurationMs = runs.length > 0 ? Math.round(totalDurationMs / runs.length) : 0;
    return {
      total: runs.length,
      okCount,
      failedCount,
      denyOrAskCount,
      avgDurationMs,
    };
  }, [runs]);

  // ════════════════════════════════════════════════════════════════════════
  // TAB 2: WORKSPACE INSTRUCTIONS STATE & OPERATIONS
  // ════════════════════════════════════════════════════════════════════════
  const [instructions, setInstructions] = useState<WorkspaceInstructionDoc[]>([]);
  const [instLoading, setInstLoading] = useState(true);
  const [instError, setInstError] = useState<unknown>(null);
  const [instScopeFilter, setInstScopeFilter] = useState<InstructionScopeFilter>('all');
  const [instScopeIdFilter, setInstScopeIdFilter] = useState('');
  const [instKeyword, setInstKeyword] = useState('');
  const [togglingInstIds, setTogglingInstIds] = useState<Record<string, boolean>>({});

  // Preview Drawer
  const [previewDoc, setPreviewDoc] = useState<WorkspaceInstructionDoc | null>(null);

  // Markdown Editor Drawer
  const [instDrawerOpen, setInstDrawerOpen] = useState(false);
  const [editingInst, setEditingInst] = useState<WorkspaceInstructionDoc | null>(null);
  const [instSaving, setInstSaving] = useState(false);
  const [instEditorMode, setInstEditorMode] = useState<MarkdownEditorMode>('split');
  const [instForm] = Form.useForm<InstructionFormValues>();
  const watchedInstScopeType = Form.useWatch('scopeType', instForm) ?? 'project';
  const watchedInstContent = Form.useWatch('content', instForm) ?? '';

  const loadInstructions = useCallback(
    async (signal?: AbortSignal) => {
      setInstLoading(true);
      setInstError(null);
      try {
        const list = await workspaceInstructionsApi.list(
          {
            ...(instScopeFilter !== 'all' ? { scopeType: instScopeFilter } : {}),
            ...(instScopeIdFilter.trim() ? { scopeId: instScopeIdFilter.trim() } : {}),
          },
          signal,
        );
        if (signal?.aborted) return;
        setInstructions(Array.isArray(list) ? list : []);
      } catch (err) {
        if (isCancel(err) || signal?.aborted) return;
        setInstError(err);
      } finally {
        if (!signal?.aborted) {
          setInstLoading(false);
        }
      }
    },
    [instScopeFilter, instScopeIdFilter],
  );

  useEffect(() => {
    const ac = new AbortController();
    void loadInstructions(ac.signal);
    return () => ac.abort();
  }, [loadInstructions]);

  const filteredInstructions = useMemo(() => {
    const kw = instKeyword.trim().toLowerCase();
    if (!kw) return instructions;
    return instructions.filter((doc) => {
      const projName =
        doc.scopeType === 'project' ? (projectNameById.get(doc.scopeId) ?? '') : '';
      const hay = `${doc.scopeType} ${doc.scopeId} ${projName} ${doc.path} ${doc.content}`.toLowerCase();
      return hay.includes(kw);
    });
  }, [instructions, instKeyword, projectNameById]);

  const enabledInstBytes = useMemo(() => {
    let bytes = 0;
    for (const doc of filteredInstructions) {
      if (doc.enabled) {
        bytes += utf8ByteLength(`### ${doc.path}\n${doc.content}\n\n`);
      }
    }
    return bytes;
  }, [filteredInstructions]);

  const openCreateInstDrawer = () => {
    setEditingInst(null);
    instForm.resetFields();
    const defaultScopeType: WorkspaceInstructionScopeType =
      instScopeFilter === 'user' ? 'user' : 'project';
    const defaultScopeId =
      instScopeIdFilter.trim() ||
      (defaultScopeType === 'user'
        ? (user?.username ?? '')
        : (projects[0]?.id ?? ''));
    instForm.setFieldsValue({
      scopeType: defaultScopeType,
      scopeId: defaultScopeId,
      path: '',
      enabled: true,
      content: '',
    });
    setInstEditorMode(isMobile ? 'edit' : 'split');
    setInstDrawerOpen(true);
  };

  const openEditInstDrawer = (doc: WorkspaceInstructionDoc) => {
    setEditingInst(doc);
    instForm.setFieldsValue({
      scopeType: doc.scopeType,
      scopeId: doc.scopeId,
      path: doc.path,
      enabled: doc.enabled,
      content: doc.content,
    });
    setInstEditorMode(isMobile ? 'edit' : 'split');
    setInstDrawerOpen(true);
  };

  const handleSaveInstruction = async () => {
    try {
      const values = await instForm.validateFields();
      setInstSaving(true);
      await workspaceInstructionsApi.upsert({
        scopeType: values.scopeType,
        scopeId: values.scopeId.trim(),
        path: values.path.trim(),
        content: values.content ?? '',
        enabled: values.enabled,
      });
      message.success(copy.instSavedToast);
      setInstDrawerOpen(false);
      await loadInstructions();
    } catch (err) {
      if (isFormValidationError(err)) return;
      showApiError(err);
    } finally {
      setInstSaving(false);
    }
  };

  const handleToggleInstruction = async (
    doc: WorkspaceInstructionDoc,
    nextEnabled: boolean,
  ) => {
    setTogglingInstIds((prev) => ({ ...prev, [doc.id]: true }));
    try {
      const updated = await workspaceInstructionsApi.upsert({
        scopeType: doc.scopeType,
        scopeId: doc.scopeId,
        path: doc.path,
        content: doc.content,
        enabled: nextEnabled,
      });
      setInstructions((prev) => prev.map((item) => (item.id === doc.id ? updated : item)));
      message.success(nextEnabled ? copy.instToggledOnToast : copy.instToggledOffToast);
    } catch (err) {
      showApiError(err);
    } finally {
      setTogglingInstIds((prev) => ({ ...prev, [doc.id]: false }));
    }
  };

  const handleDeleteInstruction = async (doc: WorkspaceInstructionDoc) => {
    try {
      await workspaceInstructionsApi.remove(doc.id);
      setInstructions((prev) => prev.filter((item) => item.id !== doc.id));
      message.success(copy.instDeletedToast);
    } catch (err) {
      showApiError(err);
    }
  };

  const applyTemplate = (tpl: InstructionTemplate) => {
    const currentPath = (instForm.getFieldValue('path') as string | undefined)?.trim();
    instForm.setFieldsValue({
      ...(currentPath ? {} : { path: tpl.path }),
      content: tpl.content,
    });
  };

  const projectAutoCompleteOptions = useMemo(
    () =>
      projects.map((p) => ({
        value: p.id,
        label: `${p.name} (${p.id})`,
      })),
    [projects],
  );

  // ── Table Column Definitions ───────────────────────────────────────────
  const hookColumns: ColumnsType<AgentLifecycleHook> = [
    {
      title: copy.colHookName,
      key: 'name',
      width: 280,
      render: (_, record) => (
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Text strong>{record.name}</Text>
          </div>
          <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
            <Tooltip title={record.handler}>
              <Text
                code
                ellipsis
                style={{ maxWidth: 230, fontSize: 12 }}
              >
                {record.handler}
              </Text>
            </Tooltip>
            <Tooltip title={record.handler}>
              <Button
                type="text"
                size="small"
                icon={<CopyOutlined />}
                onClick={() => void handleCopy(record.handler)}
                style={{ paddingInline: 4 }}
              />
            </Tooltip>
          </div>
          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
            {record.createdBy ? `${copy.createdByPrefix}${record.createdBy} · ` : ''}
            {copy.updatedAtPrefix}
            {formatDateTime(record.updatedAt)}
          </Text>
        </div>
      ),
    },
    {
      title: copy.colHookEvent,
      dataIndex: 'event',
      key: 'event',
      width: 170,
      render: (event: HookEvent) => (
        <Tooltip title={copy.eventDesc[event]}>
          <Tag color={EVENT_TAG_COLORS[event]} style={{ marginInlineEnd: 0 }}>
            {event}
          </Tag>
        </Tooltip>
      ),
    },
    {
      title: copy.colHookType,
      dataIndex: 'handlerType',
      key: 'handlerType',
      width: 115,
      render: (handlerType: HookHandlerType) =>
        handlerType === 'webhook' ? (
          <Tag color="blue" icon={<ApiOutlined />}>
            Webhook
          </Tag>
        ) : (
          <Tag color="purple" icon={<CodeOutlined />}>
            Command
          </Tag>
        ),
    },
    {
      title: copy.colHookMatcher,
      dataIndex: 'matcher',
      key: 'matcher',
      width: 170,
      render: (matcher: string | null) =>
        matcher ? (
          <Tooltip title={matcher}>
            <Text code ellipsis style={{ maxWidth: 150, fontSize: 12 }}>
              {matcher}
            </Text>
          </Tooltip>
        ) : (
          <Tag>{copy.matcherAllTag}</Tag>
        ),
    },
    {
      title: (
        <Tooltip title={copy.priorityTooltip}>
          <span>{copy.colHookPriority}</span>
        </Tooltip>
      ),
      dataIndex: 'priority',
      key: 'priority',
      width: 90,
      align: 'right',
      render: (priority: number) => (
        <Tag color={priority > 0 ? 'geekblue' : 'default'} style={{ marginInlineEnd: 0 }}>
          {priority}
        </Tag>
      ),
    },
    {
      title: copy.colHookFaultPolicy,
      key: 'faultPolicy',
      width: 170,
      render: (_, record) => (
        <Space size={4} wrap>
          <Tag icon={<ClockCircleOutlined />} style={{ marginInlineEnd: 0 }}>
            {formatDurationShort(record.timeoutMs)}
          </Tag>
          <Tag
            color={record.onError === 'deny' ? 'red' : 'green'}
            style={{ marginInlineEnd: 0 }}
          >
            {record.onError === 'deny' ? copy.onErrorDenyShort : copy.onErrorAllowShort}
          </Tag>
        </Space>
      ),
    },
    {
      title: copy.colHookEnabled,
      dataIndex: 'enabled',
      key: 'enabled',
      width: 82,
      align: 'center',
      render: (enabled: boolean, record) => (
        <Switch
          size="small"
          checked={enabled}
          loading={Boolean(togglingHookIds[record.id])}
          disabled={!isAdmin}
          onChange={(checked) => void handleToggleHook(record, checked)}
        />
      ),
    },
    {
      title: copy.colActions,
      key: 'actions',
      width: 168,
      fixed: isMobile ? undefined : 'right',
      render: (_, record) => (
        <Space size={4}>
          <Tooltip title={copy.actionTestOne}>
            <Button
              size="small"
              type="text"
              icon={<PlayCircleOutlined />}
              onClick={() => openTestDrawer(record)}
              disabled={!isAdmin}
            />
          </Tooltip>
          <Tooltip title={copy.actionViewRuns}>
            <Button
              size="small"
              type="text"
              icon={<HistoryOutlined />}
              onClick={() => openRunsDrawer(record)}
              disabled={!isAdmin}
            />
          </Tooltip>
          <Tooltip title={copy.actionEdit}>
            <Button
              size="small"
              type="text"
              icon={<EditOutlined />}
              onClick={() => openEditHookModal(record)}
              disabled={!isAdmin}
            />
          </Tooltip>
          <Tooltip title={copy.actionDelete}>
            <Button
              size="small"
              type="text"
              danger
              icon={<DeleteOutlined />}
              disabled={!isAdmin}
              onClick={(event) => {
                void dangerPopconfirm({
                  title: copy.deleteHookConfirm,
                  description: copy.deleteHookConfirmDesc,
                  okText: copy.actionDelete,
                  cancelText: copy.cancel,
                  event,
                }).then((ok) => {
                  if (ok) void handleDeleteHook(record);
                });
              }}
            />
          </Tooltip>
        </Space>
      ),
    },
  ];

  const testResultColumns: ColumnsType<HookRunResultItem> = [
    {
      title: copy.runsColHook,
      key: 'hook',
      width: 180,
      render: (_, row) => (
        <div>
          <Text strong>{row.hookName}</Text>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {shortId(row.hookId)}
            </Text>
          </div>
        </div>
      ),
    },
    {
      title: copy.runsColStatus,
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (status: HookRunStatus) => (
        <Tag color={RUN_STATUS_TAG_COLORS[status]}>{copy.runsStatusLabel[status]}</Tag>
      ),
    },
    {
      title: copy.runsColDecision,
      dataIndex: 'decision',
      key: 'decision',
      width: 90,
      render: (decision: HookDecision) => (
        <Tag color={DECISION_TAG_COLORS[decision]}>{decision.toUpperCase()}</Tag>
      ),
    },
    {
      title: copy.runsColDuration,
      dataIndex: 'durationMs',
      key: 'durationMs',
      width: 88,
      align: 'right',
      render: (ms: number) => <Text code>{formatDurationShort(ms)}</Text>,
    },
    {
      title: copy.runsColError,
      key: 'detail',
      render: (_, row) => (
        <Space orientation="vertical" size={2} style={{ width: '100%' }}>
          {row.error ? (
            <Text type="danger" style={{ fontSize: 12, wordBreak: 'break-word' }}>
              {row.error}
            </Text>
          ) : null}
          {row.additionalContext ? (
            <Text type="secondary" style={{ fontSize: 12, wordBreak: 'break-word' }}>
              {row.additionalContext}
            </Text>
          ) : null}
          {!row.error && !row.additionalContext ? <Text type="secondary">—</Text> : null}
        </Space>
      ),
    },
  ];

  const runsColumns: ColumnsType<AgentHookRunRecord> = [
    {
      title: copy.runsColTime,
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 165,
      render: (val: string) => (
        <Text style={{ fontSize: 12 }}>{formatDateTime(val)}</Text>
      ),
    },
    {
      title: copy.runsColHook,
      dataIndex: 'hookId',
      key: 'hookId',
      width: 160,
      render: (hookId: string) => {
        const found = hookById.get(hookId);
        return (
          <div>
            {found ? (
              <Text strong style={{ fontSize: 12 }}>
                {found.name}
              </Text>
            ) : null}
            <div>
              <Tooltip title={hookId}>
                <Text
                  type="secondary"
                  code
                  style={{ fontSize: 11, cursor: 'pointer' }}
                  onClick={() => void handleCopy(hookId)}
                >
                  {shortId(hookId)}
                </Text>
              </Tooltip>
            </div>
          </div>
        );
      },
    },
    {
      title: copy.runsColEvent,
      dataIndex: 'event',
      key: 'event',
      width: 145,
      render: (event: HookEvent) => (
        <Tag color={EVENT_TAG_COLORS[event]} style={{ marginInlineEnd: 0 }}>
          {event}
        </Tag>
      ),
    },
    {
      title: copy.runsColStatus,
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (status: HookRunStatus) => (
        <Tag color={RUN_STATUS_TAG_COLORS[status]} style={{ marginInlineEnd: 0 }}>
          {copy.runsStatusLabel[status]}
        </Tag>
      ),
    },
    {
      title: copy.runsColDecision,
      dataIndex: 'decision',
      key: 'decision',
      width: 88,
      render: (decision: HookDecision | null) =>
        decision ? (
          <Tag color={DECISION_TAG_COLORS[decision]} style={{ marginInlineEnd: 0 }}>
            {decision.toUpperCase()}
          </Tag>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: copy.runsColDuration,
      dataIndex: 'durationMs',
      key: 'durationMs',
      width: 86,
      align: 'right',
      render: (ms: number) => <Text code>{formatDurationShort(ms)}</Text>,
    },
    {
      title: copy.runsColSession,
      dataIndex: 'sessionId',
      key: 'sessionId',
      width: 130,
      render: (sid: string | null) =>
        sid ? (
          <Tooltip title={sid}>
            <Text
              code
              style={{ fontSize: 11, cursor: 'pointer' }}
              onClick={() => void handleCopy(sid)}
            >
              {shortId(sid)}
            </Text>
          </Tooltip>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: copy.runsColError,
      dataIndex: 'error',
      key: 'error',
      render: (error: string | null) =>
        error ? (
          <Tooltip title={error}>
            <Text type="danger" ellipsis style={{ maxWidth: 200, fontSize: 12 }}>
              {error}
            </Text>
          </Tooltip>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
  ];

  const instructionColumns: ColumnsType<WorkspaceInstructionDoc> = [
    {
      title: copy.instColScope,
      key: 'scope',
      width: 210,
      render: (_, doc) => {
        const projectName =
          doc.scopeType === 'project' ? projectNameById.get(doc.scopeId) : undefined;
        return (
          <Space orientation="vertical" size={2}>
            <Tag
              color={doc.scopeType === 'project' ? 'blue' : 'cyan'}
              icon={doc.scopeType === 'project' ? <FolderOutlined /> : <UserOutlined />}
              style={{ marginInlineEnd: 0 }}
            >
              {doc.scopeType === 'project'
                ? copy.scopeTypeProjectTag
                : copy.scopeTypeUserTag}
            </Tag>
            <div>
              {projectName ? (
                <Text strong style={{ fontSize: 12, display: 'block' }}>
                  {projectName}
                </Text>
              ) : null}
              <Text code style={{ fontSize: 11 }}>
                {doc.scopeId}
              </Text>
            </div>
          </Space>
        );
      },
    },
    {
      title: copy.instColPath,
      dataIndex: 'path',
      key: 'path',
      width: 240,
      render: (path: string) => (
        <Space orientation="vertical" size={2}>
          <Space size={6} wrap>
            <FileMarkdownOutlined style={{ color: token.colorPrimary }} />
            <Text code style={{ fontSize: 12 }}>
              {path}
            </Text>
          </Space>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {copy.instPathDepthPrefix}
            {pathDepthOf(path)}
          </Text>
        </Space>
      ),
    },
    {
      title: copy.instColSummary,
      key: 'summary',
      render: (_, doc) => {
        const bytes = utf8ByteLength(doc.content);
        const shortHash = doc.contentHash ? doc.contentHash.slice(0, 8) : '—';
        return (
          <Space orientation="vertical" size={2} style={{ width: '100%' }}>
            <Space size={6} wrap>
              <Tag style={{ marginInlineEnd: 0 }}>{formatUtf8Bytes(bytes)}</Tag>
              <Tooltip title={`SHA-256: ${doc.contentHash}`}>
                <Tag
                  icon={<CopyOutlined />}
                  style={{ cursor: 'pointer', marginInlineEnd: 0, fontFamily: 'monospace' }}
                  onClick={() => void handleCopy(doc.contentHash)}
                >
                  {shortHash}
                </Tag>
              </Tooltip>
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {summarizeContentExcerpt(doc.content)}
            </Text>
          </Space>
        );
      },
    },
    {
      title: copy.instColUpdated,
      key: 'updated',
      width: 175,
      render: (_, doc) => (
        <Space orientation="vertical" size={0}>
          <Text style={{ fontSize: 12 }}>{formatDateTime(doc.updatedAt)}</Text>
          {doc.updatedBy ? (
            <Text type="secondary" style={{ fontSize: 11 }}>
              {doc.updatedBy}
            </Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: copy.instColEnabled,
      dataIndex: 'enabled',
      key: 'enabled',
      width: 92,
      align: 'center',
      render: (enabled: boolean, doc) => (
        <Tooltip title={!isAdmin ? copy.adminOnlyWriteHint : undefined}>
          <Switch
            size="small"
            checked={enabled}
            loading={Boolean(togglingInstIds[doc.id])}
            disabled={!isAdmin}
            onChange={(checked) => void handleToggleInstruction(doc, checked)}
          />
        </Tooltip>
      ),
    },
    {
      title: copy.colActions,
      key: 'actions',
      width: 136,
      fixed: isMobile ? undefined : 'right',
      render: (_, doc) => (
        <Space size={4}>
          <Tooltip title={copy.instPreviewBtn}>
            <Button
              size="small"
              type="text"
              icon={<EyeOutlined />}
              onClick={() => setPreviewDoc(doc)}
            />
          </Tooltip>
          <Tooltip title={isAdmin ? copy.actionEdit : copy.adminOnlyWriteHint}>
            <Button
              size="small"
              type="text"
              icon={<EditOutlined />}
              disabled={!isAdmin}
              onClick={() => openEditInstDrawer(doc)}
            />
          </Tooltip>
          <Popconfirm
            title={copy.instDeleteConfirm}
            description={copy.instDeleteConfirmDesc}
            okText={copy.actionDelete}
            cancelText={copy.cancel}
            okButtonProps={{ danger: true }}
            onConfirm={() => void handleDeleteInstruction(doc)}
            disabled={!isAdmin}
          >
            <Tooltip title={isAdmin ? copy.actionDelete : copy.adminOnlyWriteHint}>
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined />}
                disabled={!isAdmin}
              />
            </Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  // ── Budget calculations for Instructions ───────────────────────────────
  const budgetPercent = Math.min(
    100,
    Math.round((enabledInstBytes / WORKSPACE_INSTRUCTION_BUDGET_BYTES) * 100),
  );
  const budgetOver = enabledInstBytes > WORKSPACE_INSTRUCTION_BUDGET_BYTES;
  const draftContentBytes = utf8ByteLength(watchedInstContent);
  const draftContentLines = watchedInstContent ? watchedInstContent.split(/\r?\n/).length : 0;

  // ── Render Tab 1: Lifecycle Hooks ──────────────────────────────────────
  const renderHooksTab = () => (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Alert
        type="warning"
        showIcon
        icon={<SafetyCertificateOutlined />}
        title={copy.securityAlertTitle}
        description={
          <ul style={{ margin: '4px 0 0', paddingInlineStart: 18 }}>
            <li>{copy.securityBulletWebhook}</li>
            <li>{copy.securityBulletPreTool}</li>
            <li>{copy.securityBulletCommand}</li>
          </ul>
        }
      />

      {!isAdmin && (
        <Alert
          type="info"
          showIcon
          title={copy.adminOnlyHooksBannerTitle}
          description={copy.adminOnlyHooksBannerDesc}
        />
      )}

      {/* Compact KPI Strip */}
      <Row gutter={[12, 12]}>
        {[
          { label: copy.kpiTotalHooks, value: hookStats.total, color: token.colorText },
          { label: copy.kpiEnabledHooks, value: hookStats.enabled, color: token.colorSuccess },
          { label: copy.kpiPreToolGuards, value: hookStats.preTool, color: token.colorWarning },
          { label: copy.kpiWebhookCount, value: hookStats.webhook, color: token.colorPrimary },
          { label: copy.kpiCommandCount, value: hookStats.command, color: token.colorTextSecondary },
        ].map((metric) => (
          <Col key={metric.label} xs={12} sm={8} md={4} flex="1 1 130px">
            <div
              style={{
                padding: '10px 14px',
                borderRadius: token.borderRadiusLG,
                border: `1px solid ${token.colorBorderSecondary}`,
                background: token.colorFillAlter,
              }}
            >
              <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                {metric.label}
              </Text>
              <Text strong style={{ fontSize: 20, color: metric.color }}>
                {metric.value}
              </Text>
            </div>
          </Col>
        ))}
      </Row>

      {/* Filter & Actions Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <Space wrap size={8}>
          <Select<HookEvent | 'all'>
            style={{ width: 195 }}
            value={hookEventFilter}
            onChange={(val) => setHookEventFilter(val)}
            options={[
              { value: 'all', label: copy.filterAllEvents },
              ...HOOK_EVENTS.map((ev) => ({ value: ev, label: ev })),
            ]}
          />
          <Select<HookHandlerType | 'all'>
            style={{ width: 140 }}
            value={hookTypeFilter}
            onChange={(val) => setHookTypeFilter(val)}
            options={[
              { value: 'all', label: copy.filterAllTypes },
              { value: 'webhook', label: 'Webhook' },
              { value: 'command', label: 'Command' },
            ]}
          />
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
            placeholder={copy.searchHooksPlaceholder}
            value={hookKeyword}
            onChange={(e) => setHookKeyword(e.target.value)}
            style={{ width: isMobile ? '100%' : 240 }}
          />
        </Space>

        <Space wrap size={8}>
          <Button
            icon={<PlayCircleOutlined />}
            onClick={() => openTestDrawer()}
            disabled={!isAdmin}
          >
            {copy.openTestDrawerBtn}
          </Button>
          <Button
            icon={<HistoryOutlined />}
            onClick={() => openRunsDrawer()}
            disabled={!isAdmin}
          >
            {copy.openRunsDrawerBtn}
          </Button>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void loadHooks()}
            loading={hooksLoading}
          >
            {copy.refresh}
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={openCreateHookModal}
            disabled={!isAdmin}
          >
            {copy.newHookBtn}
          </Button>
        </Space>
      </div>

      {/* Table / Loading / Error / Empty */}
      {hooksLoading && hooks.length === 0 ? (
        <Skeleton active paragraph={{ rows: 5 }} />
      ) : hooksError ? (
        <StateError error={hooksError} onRetry={() => void loadHooks()} />
      ) : filteredHooks.length === 0 ? (
        <Empty
          description={hooks.length === 0 ? copy.hooksEmpty : copy.hooksFilterEmpty}
          style={{ padding: '32px 0' }}
        >
          {hooks.length === 0 ? (
            isAdmin ? (
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreateHookModal}>
                {copy.newHookBtn}
              </Button>
            ) : null
          ) : (
            <Button
              onClick={() => {
                setHookEventFilter('all');
                setHookTypeFilter('all');
                setHookKeyword('');
              }}
            >
              {copy.clearFiltersBtn}
            </Button>
          )}
        </Empty>
      ) : (
        <Table<AgentLifecycleHook>
          rowKey="id"
          size="middle"
          columns={hookColumns}
          dataSource={filteredHooks}
          loading={hooksLoading}
          scroll={{ x: 1120 }}
          pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
        />
      )}
    </Space>
  );

  // ── Render Tab 2: Workspace Instructions ───────────────────────────────
  const renderInstructionsTab = () => (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        icon={<FileTextOutlined />}
        title={copy.instAlertTitle}
        description={copy.instAlertDesc}
      />

      {/* Scope Filter & Budget Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 12,
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <Space wrap size={8}>
          <Segmented<InstructionScopeFilter>
            value={instScopeFilter}
            onChange={(val) => {
              setInstScopeFilter(val);
              setInstScopeIdFilter('');
            }}
            options={[
              { value: 'all', label: copy.scopeFilterAll },
              { value: 'project', label: copy.scopeFilterProject },
              { value: 'user', label: copy.scopeFilterUser },
            ]}
          />
          {instScopeFilter === 'project' && projects.length > 0 ? (
            <AutoComplete
              allowClear
              style={{ width: isMobile ? '100%' : 240 }}
              value={instScopeIdFilter}
              onChange={(val) => setInstScopeIdFilter(val ?? '')}
              options={projectAutoCompleteOptions}
              placeholder={copy.instFilterScopeIdPlaceholder}
              filterOption={(inputValue, option) =>
                String(option?.label ?? '')
                  .toLowerCase()
                  .includes(inputValue.toLowerCase())
              }
            />
          ) : (
            <Input
              allowClear
              value={instScopeIdFilter}
              onChange={(e) => setInstScopeIdFilter(e.target.value)}
              placeholder={copy.instFilterScopeIdPlaceholder}
              style={{ width: isMobile ? '100%' : 240 }}
            />
          )}
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
            value={instKeyword}
            onChange={(e) => setInstKeyword(e.target.value)}
            placeholder={copy.instSearchPlaceholder}
            style={{ width: isMobile ? '100%' : 220 }}
          />
        </Space>

        <Space wrap size={8}>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void loadInstructions()}
            loading={instLoading}
          >
            {copy.refresh}
          </Button>
          <Tooltip title={!isAdmin ? copy.adminOnlyWriteHint : undefined}>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={openCreateInstDrawer}
              disabled={!isAdmin}
            >
              {copy.instNewBtn}
            </Button>
          </Tooltip>
        </Space>
      </div>

      {/* Prompt Injection Budget Bar */}
      <div
        style={{
          padding: '10px 14px',
          borderRadius: token.borderRadiusLG,
          border: `1px solid ${budgetOver ? token.colorWarningBorder : token.colorBorderSecondary}`,
          background: budgetOver ? token.colorWarningBg : token.colorFillAlter,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 4,
          }}
        >
          <Text style={{ fontSize: 12 }} strong>
            {copy.instBudgetLabel}
          </Text>
          <Text type={budgetOver ? 'danger' : 'secondary'} style={{ fontSize: 12 }}>
            {formatUtf8Bytes(enabledInstBytes)} / {formatUtf8Bytes(WORKSPACE_INSTRUCTION_BUDGET_BYTES)}
          </Text>
        </div>
        <Progress
          percent={budgetPercent}
          size="small"
          showInfo={false}
          status={budgetOver ? 'exception' : budgetPercent >= 80 ? 'active' : 'normal'}
        />
        {budgetOver ? (
          <Text type="danger" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>
            {copy.instBudgetOverWarning}
          </Text>
        ) : null}
      </div>

      {/* Table / Loading / Error / Empty */}
      {instLoading && instructions.length === 0 ? (
        <Skeleton active paragraph={{ rows: 5 }} />
      ) : instError ? (
        <StateError error={instError} onRetry={() => void loadInstructions()} />
      ) : filteredInstructions.length === 0 ? (
        <Empty
          description={
            instructions.length === 0 && !instScopeIdFilter && instScopeFilter === 'all'
              ? copy.instEmpty
              : copy.instFilterEmpty
          }
          style={{ padding: '32px 0' }}
        >
          {instructions.length === 0 && isAdmin ? (
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreateInstDrawer}>
              {copy.instNewBtn}
            </Button>
          ) : (
            <Button
              onClick={() => {
                setInstScopeFilter('all');
                setInstScopeIdFilter('');
                setInstKeyword('');
              }}
            >
              {copy.clearFiltersBtn}
            </Button>
          )}
        </Empty>
      ) : (
        <Table<WorkspaceInstructionDoc>
          rowKey="id"
          size="middle"
          columns={instructionColumns}
          dataSource={filteredInstructions}
          loading={instLoading}
          scroll={{ x: 1020 }}
          pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
        />
      )}
    </Space>
  );

  const decisionAlertType =
    testResult?.decision === 'deny'
      ? 'error'
      : testResult?.decision === 'ask'
        ? 'warning'
        : 'success';

  const decisionAlertTitle =
    testResult?.decision === 'deny'
      ? copy.testDecisionDeny
      : testResult?.decision === 'ask'
        ? copy.testDecisionAsk
        : copy.testDecisionAllow;

  const testTotalDurationMs = useMemo(
    () => (testResult?.results ?? []).reduce((sum, item) => sum + item.durationMs, 0),
    [testResult],
  );
  const testFailedCount = useMemo(
    () => (testResult?.results ?? []).filter((item) => item.status !== 'ok').length,
    [testResult],
  );

  return (
    <Card
      variant="outlined"
      styles={{ body: { padding: isMobile ? 16 : 24 } }}
    >
      <div style={{ marginBottom: 16 }}>
        <Space align="center" size={8} wrap>
          <ThunderboltOutlined style={{ fontSize: 18, color: token.colorPrimary }} />
          <Typography.Title level={4} style={{ margin: 0 }}>
            {copy.panelTitle}
          </Typography.Title>
        </Space>
        <Paragraph type="secondary" style={{ margin: '6px 0 0', fontSize: 13 }}>
          {copy.panelSubtitle}
        </Paragraph>
      </div>

      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'hooks' | 'instructions')}
        items={[
          {
            key: 'hooks',
            label: (
              <Space size={6}>
                <SafetyCertificateOutlined />
                <span>{copy.tabHooks}</span>
                <Badge
                  count={hooks.length}
                  showZero
                  color={token.colorPrimary}
                  size="small"
                />
              </Space>
            ),
            children: renderHooksTab(),
          },
          {
            key: 'instructions',
            label: (
              <Space size={6}>
                <FileMarkdownOutlined />
                <span>{copy.tabInstructions}</span>
                <Badge
                  count={instructions.length}
                  showZero
                  color={token.colorInfo}
                  size="small"
                />
              </Space>
            ),
            children: renderInstructionsTab(),
          },
        ]}
      />

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* MODAL: CREATE / EDIT LIFECYCLE HOOK                               */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      <Modal
        open={hookModalOpen}
        title={editingHook ? copy.modalEditTitle : copy.modalCreateTitle}
        okText={editingHook ? copy.save : copy.create}
        cancelText={copy.cancel}
        confirmLoading={hookSaving}
        destroyOnHidden
        width={680}
        onCancel={() => setHookModalOpen(false)}
        onOk={() => void handleHookSubmit()}
      >
        <Form<HookFormValues>
          form={hookForm}
          layout="vertical"
          style={{ marginTop: 12 }}
        >
          <Row gutter={12}>
            <Col xs={24} sm={13}>
              <Form.Item
                name="name"
                label={copy.fieldHookName}
                rules={[
                  { required: true, whitespace: true, message: copy.fieldHookNameRequired },
                  { max: HOOK_NAME_MAX_LENGTH },
                ]}
              >
                <Input
                  maxLength={HOOK_NAME_MAX_LENGTH}
                  placeholder={copy.fieldHookNamePlaceholder}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={11}>
              <Form.Item
                name="event"
                label={copy.fieldHookEvent}
                rules={[{ required: true, message: copy.fieldHookEventRequired }]}
              >
                <Select
                  options={HOOK_EVENTS.map((ev) => ({
                    value: ev,
                    label: ev,
                    desc: copy.eventDesc[ev],
                  }))}
                  optionRender={(opt) => (
                    <div>
                      <Text strong>{opt.data.label}</Text>
                      <div>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {opt.data.desc}
                        </Text>
                      </div>
                    </div>
                  )}
                />
              </Form.Item>
            </Col>
          </Row>

          {watchedHookEvent === 'PreToolUse' ? (
            <Alert
              type="info"
              showIcon
              title={copy.preToolTighteningNote}
              style={{ marginBottom: 16 }}
            />
          ) : null}

          <Form.Item
            name="matcher"
            label={copy.fieldHookMatcher}
            extra={copy.fieldHookMatcherHelp}
            rules={[
              { max: HOOK_MATCHER_MAX_LENGTH },
              {
                validator: async (_, val: string | undefined) => {
                  const errMsg = validateHookMatcherRegex(val);
                  if (errMsg) {
                    throw new Error(`${copy.fieldHookMatcherInvalid}${errMsg}`);
                  }
                },
              },
            ]}
          >
            <Input
              maxLength={HOOK_MATCHER_MAX_LENGTH}
              placeholder={copy.fieldHookMatcherPlaceholder}
              style={{ fontFamily: 'monospace' }}
            />
          </Form.Item>

          <Form.Item
            name="handlerType"
            label={copy.fieldHookHandlerType}
            rules={[{ required: true }]}
          >
            <Radio.Group
              optionType="button"
              buttonStyle="solid"
              options={[
                { value: 'webhook', label: copy.handlerTypeWebhookLabel },
                { value: 'command', label: copy.handlerTypeCommandLabel },
              ]}
            />
          </Form.Item>

          <Form.Item
            name="handler"
            label={
              watchedHandlerType === 'webhook'
                ? copy.fieldHookHandlerWebhook
                : copy.fieldHookHandlerCommand
            }
            extra={
              watchedHandlerType === 'webhook'
                ? copy.webhookModalHint
                : copy.commandModalHint
            }
            rules={[
              { required: true, whitespace: true, message: copy.fieldHookHandlerRequired },
              { max: HOOK_HANDLER_MAX_LENGTH },
              {
                validator: async (_, val: string | undefined) => {
                  const trimmed = (val ?? '').trim();
                  if (!trimmed) return;
                  if (watchedHandlerType === 'webhook') {
                    if (!isValidHookWebhookUrl(trimmed)) {
                      throw new Error(copy.fieldHookHandlerInvalidUrl);
                    }
                  } else if (HOOK_COMMAND_FORBIDDEN_CHARS_RE.test(trimmed)) {
                    throw new Error(copy.fieldHookHandlerUnsafeCmd);
                  }
                },
              },
            ]}
          >
            <Input.TextArea
              autoSize={{ minRows: 2, maxRows: 4 }}
              maxLength={HOOK_HANDLER_MAX_LENGTH}
              style={{ fontFamily: 'monospace' }}
              placeholder={
                watchedHandlerType === 'webhook'
                  ? copy.fieldHookHandlerWebhookPlaceholder
                  : copy.fieldHookHandlerCommandPlaceholder
              }
            />
          </Form.Item>

          <Row gutter={12}>
            <Col xs={24} sm={8}>
              <Form.Item
                name="priority"
                label={copy.fieldHookPriority}
                extra={copy.fieldHookPriorityHelp}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  min={HOOK_PRIORITY_MIN}
                  max={HOOK_PRIORITY_MAX}
                  precision={0}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item
                name="timeoutMs"
                label={copy.fieldHookTimeout}
                extra={copy.fieldHookTimeoutHelp}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  min={HOOK_TIMEOUT_MS_MIN}
                  max={HOOK_TIMEOUT_MS_MAX}
                  step={500}
                  precision={0}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="onError" label={copy.fieldHookOnError}>
                <Select
                  options={[
                    { value: 'allow', label: copy.onErrorAllowLabel },
                    { value: 'deny', label: copy.onErrorDenyLabel },
                  ]}
                />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item name="enabled" label={copy.fieldHookEnabled} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* DRAWER: ONLINE DRY-RUN TEST (POST /api/agent/hooks/test)          */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      <Drawer
        open={testDrawerOpen}
        title={
          <Space size={8}>
            <PlayCircleOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.testDrawerTitle}</span>
          </Space>
        }
        size={isMobile ? '100%' : 700}
        destroyOnHidden
        onClose={() => setTestDrawerOpen(false)}
      >
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            title={copy.testDrawerNoticeTitle}
            description={copy.testDrawerNoticeDesc}
          />

          <div>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              {copy.testScopeLabel}
            </Text>
            <Segmented<'all' | 'single'>
              block
              value={testScopeMode}
              onChange={(val) => {
                setTestScopeMode(val);
                if (val === 'all') {
                  setTestTargetHookId(undefined);
                } else if (hooks.length > 0 && !testTargetHookId) {
                  setTestTargetHookId(hooks[0].id);
                  setTestEvent(hooks[0].event);
                }
              }}
              options={[
                { value: 'all', label: copy.testScopeAll },
                { value: 'single', label: copy.testScopeSingle },
              ]}
            />
          </div>

          {testScopeMode === 'single' ? (
            <div>
              <Text strong style={{ display: 'block', marginBottom: 6 }}>
                {copy.testSelectHookLabel}
              </Text>
              <Select
                style={{ width: '100%' }}
                placeholder={copy.testSelectHookPlaceholder}
                value={testTargetHookId}
                onChange={(id) => {
                  setTestTargetHookId(id);
                  const target = hookById.get(id);
                  if (target) setTestEvent(target.event);
                }}
                options={hooks.map((h) => ({
                  value: h.id,
                  label: `${h.name} (${h.event}${h.enabled ? '' : ' · disabled'})`,
                }))}
              />
            </div>
          ) : null}

          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Text strong style={{ display: 'block', marginBottom: 6 }}>
                {copy.testEventLabel}
              </Text>
              <Select<HookEvent>
                style={{ width: '100%' }}
                value={testEvent}
                disabled={testScopeMode === 'single' && Boolean(testTargetHookId)}
                onChange={(val) => setTestEvent(val)}
                options={HOOK_EVENTS.map((ev) => ({ value: ev, label: ev }))}
              />
              {testScopeMode === 'single' && testTargetHookId ? (
                <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 4 }}>
                  {copy.testEventLockedHint}
                </Text>
              ) : null}
            </Col>
            <Col xs={24} sm={12}>
              <Text strong style={{ display: 'block', marginBottom: 6 }}>
                {copy.testToolNameLabel}
              </Text>
              <Input
                value={testToolName}
                onChange={(e) => setTestToolName(e.target.value)}
                placeholder={copy.testToolNamePlaceholder}
                style={{ fontFamily: 'monospace' }}
              />
            </Col>
          </Row>

          <div>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              {copy.testSessionIdLabel}
            </Text>
            <Input
              value={testSessionId}
              onChange={(e) => setTestSessionId(e.target.value)}
              placeholder={copy.testSessionIdPlaceholder}
              style={{ fontFamily: 'monospace' }}
            />
          </div>

          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
                marginBottom: 6,
              }}
            >
              <Text strong>{copy.testInputJsonLabel}</Text>
              <Space size={4}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.testPresetLabel}
                </Text>
                <Button
                  size="small"
                  onClick={() => {
                    setTestToolName('shell.exec');
                    setTestInputJson(
                      JSON.stringify(
                        { command: 'rm -rf /tmp/demo', cwd: '/workspace' },
                        null,
                        2,
                      ),
                    );
                  }}
                >
                  {copy.testPresetShell}
                </Button>
                <Button
                  size="small"
                  onClick={() => {
                    setTestToolName('fs.write');
                    setTestInputJson(
                      JSON.stringify(
                        { path: 'config/production.env', bytes: 256 },
                        null,
                        2,
                      ),
                    );
                  }}
                >
                  {copy.testPresetWrite}
                </Button>
                <Button
                  size="small"
                  onClick={() => {
                    setTestInputJson('');
                    setTestCtxJson('');
                  }}
                >
                  {copy.testPresetClear}
                </Button>
              </Space>
            </div>
            <Input.TextArea
              rows={4}
              value={testInputJson}
              onChange={(e) => setTestInputJson(e.target.value)}
              placeholder='{"command": "git status"}'
              style={{ fontFamily: 'monospace', fontSize: 12 }}
            />
          </div>

          <div>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              {copy.testExtraCtxLabel}
            </Text>
            <Input.TextArea
              rows={2}
              value={testCtxJson}
              onChange={(e) => setTestCtxJson(e.target.value)}
              placeholder='{"projectId": "proj-001", "actor": "operator"}'
              style={{ fontFamily: 'monospace', fontSize: 12 }}
            />
          </div>

          <Button
            type="primary"
            block
            size="large"
            icon={<PlayCircleOutlined />}
            loading={testRunning}
            onClick={() => void handleRunTest()}
          >
            {testRunning ? copy.testRunningBtn : copy.testRunBtn}
          </Button>

          <Divider style={{ margin: '4px 0' }} />

          <Text strong>{copy.testResultSectionTitle}</Text>

          {testError ? (
            <StateError error={testError} onRetry={() => void handleRunTest()} />
          ) : testResult ? (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <Alert
                type={decisionAlertType}
                showIcon
                icon={
                  testResult.decision === 'deny' ? (
                    <CloseCircleOutlined />
                  ) : testResult.decision === 'ask' ? (
                    <ExclamationCircleOutlined />
                  ) : (
                    <CheckCircleOutlined />
                  )
                }
                title={`${copy.testAggregatedDecision}: ${decisionAlertTitle}`}
                description={
                  <Space wrap size={12} style={{ marginTop: 4 }}>
                    <span>
                      {copy.testMatchedHooks}: <Text strong>{testResult.results.length}</Text>
                    </span>
                    <span>
                      {copy.testTotalDuration}:{' '}
                      <Text strong>{formatDurationShort(testTotalDurationMs)}</Text>
                    </span>
                    <span>
                      {copy.testErrorCount}:{' '}
                      <Text strong type={testFailedCount > 0 ? 'danger' : undefined}>
                        {testFailedCount}
                      </Text>
                    </span>
                  </Space>
                }
              />

              {testResult.additionalContext ? (
                <div
                  style={{
                    padding: 12,
                    borderRadius: token.borderRadius,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillAlter,
                  }}
                >
                  <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                    {copy.testAdditionalContextLabel}
                  </Text>
                  <pre
                    style={{
                      margin: 0,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      fontSize: 12,
                      fontFamily: 'monospace',
                    }}
                  >
                    {testResult.additionalContext}
                  </pre>
                </div>
              ) : null}

              {testResult.updatedInput ? (
                <div
                  style={{
                    padding: 12,
                    borderRadius: token.borderRadius,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillAlter,
                  }}
                >
                  <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                    {copy.testUpdatedInputLabel}
                  </Text>
                  <pre
                    style={{
                      margin: 0,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      fontSize: 12,
                      fontFamily: 'monospace',
                    }}
                  >
                    {JSON.stringify(testResult.updatedInput, null, 2)}
                  </pre>
                </div>
              ) : null}

              {testResult.results.length === 0 ? (
                <Alert
                  type="warning"
                  showIcon
                  title={copy.testZeroMatchedTitle}
                  description={copy.testZeroMatchedDesc}
                />
              ) : (
                <Table<HookRunResultItem>
                  rowKey={(r, idx) => `${r.hookId}-${idx ?? 0}`}
                  size="small"
                  columns={testResultColumns}
                  dataSource={testResult.results}
                  pagination={false}
                  scroll={{ x: 560 }}
                />
              )}
            </Space>
          ) : (
            <Empty description={copy.testEmptyPrompt} />
          )}
        </Space>
      </Drawer>

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* DRAWER: HOOK RUNS LEDGER (GET /api/agent/hooks/runs)              */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      <Drawer
        open={runsDrawerOpen}
        title={
          <Space size={8}>
            <HistoryOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.runsDrawerTitle}</span>
          </Space>
        }
        size={isMobile ? '100%' : 860}
        destroyOnHidden
        onClose={() => setRunsDrawerOpen(false)}
      >
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          {/* Filter Controls */}
          <Space wrap size={8} style={{ width: '100%' }}>
            <Select
              allowClear
              style={{ width: 200 }}
              placeholder={copy.runsFilterHookAll}
              value={runsFilterHookId}
              onChange={(val) => setRunsFilterHookId(val)}
              options={hooks.map((h) => ({ value: h.id, label: h.name }))}
            />
            <Select<HookEvent>
              allowClear
              style={{ width: 170 }}
              placeholder={copy.runsFilterEventAll}
              value={runsFilterEvent}
              onChange={(val) => setRunsFilterEvent(val)}
              options={HOOK_EVENTS.map((ev) => ({ value: ev, label: ev }))}
            />
            <Input
              allowClear
              style={{ width: 175, fontFamily: 'monospace' }}
              placeholder={copy.runsFilterSessionPlaceholder}
              value={runsFilterSession}
              onChange={(e) => setRunsFilterSession(e.target.value)}
              onPressEnter={() => void loadRuns()}
            />
            <Select<number>
              style={{ width: 120 }}
              value={runsLimit}
              onChange={(val) => setRunsLimit(val)}
              options={[20, 50, 100, HOOK_RUNS_LIMIT_MAX].map((n) => ({
                value: n,
                label: `${copy.runsFilterLimitPrefix}${n}${copy.runsFilterLimitSuffix}`,
              }))}
            />
            <Button
              type="primary"
              icon={<SearchOutlined />}
              loading={runsLoading}
              onClick={() => void loadRuns()}
            >
              {copy.runsSearchBtn}
            </Button>
          </Space>

          {/* Compact Run Stats */}
          <Space wrap size={8}>
            <Tag>
              {copy.runsStatTotal}: {runsSummary.total}
            </Tag>
            <Tag color="green">
              {copy.runsStatOk}: {runsSummary.okCount}
            </Tag>
            <Tag color={runsSummary.failedCount > 0 ? 'red' : 'default'}>
              {copy.runsStatFailed}: {runsSummary.failedCount}
            </Tag>
            <Tag color={runsSummary.denyOrAskCount > 0 ? 'orange' : 'default'}>
              {copy.runsStatDenyAsk}: {runsSummary.denyOrAskCount}
            </Tag>
            <Tag icon={<ClockCircleOutlined />}>
              {copy.runsStatAvgDuration}: {formatDurationShort(runsSummary.avgDurationMs)}
            </Tag>
          </Space>

          {runsLoading && runs.length === 0 ? (
            <Skeleton active paragraph={{ rows: 5 }} />
          ) : runsError ? (
            <StateError error={runsError} onRetry={() => void loadRuns()} />
          ) : runs.length === 0 ? (
            <Empty description={copy.runsEmpty} style={{ padding: '32px 0' }} />
          ) : (
            <Table<AgentHookRunRecord>
              rowKey="id"
              size="small"
              columns={runsColumns}
              dataSource={runs}
              loading={runsLoading}
              scroll={{ x: 960 }}
              pagination={{ pageSize: 15, hideOnSinglePage: true, showSizeChanger: false }}
              expandable={{
                rowExpandable: (record) => Boolean(record.error),
                expandedRowRender: (record) => (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: token.borderRadius,
                      background: token.colorErrorBg,
                      border: `1px solid ${token.colorErrorBorder}`,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 4,
                      }}
                    >
                      <Text strong type="danger" style={{ fontSize: 12 }}>
                        {copy.runsErrorDetailTitle}
                      </Text>
                      <Button
                        size="small"
                        type="text"
                        icon={<CopyOutlined />}
                        onClick={() => void handleCopy(record.error ?? '')}
                      />
                    </div>
                    <pre
                      style={{
                        margin: 0,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        fontSize: 12,
                        fontFamily: 'monospace',
                      }}
                    >
                      {record.error}
                    </pre>
                  </div>
                ),
              }}
            />
          )}
        </Space>
      </Drawer>

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* DRAWER: WORKSPACE INSTRUCTION PREVIEW                             */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      <Drawer
        open={Boolean(previewDoc)}
        title={
          <Space size={8}>
            <FileMarkdownOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.instPreviewDrawerTitle}</span>
          </Space>
        }
        size={isMobile ? '100%' : 720}
        destroyOnHidden
        onClose={() => setPreviewDoc(null)}
        extra={
          previewDoc && isAdmin ? (
            <Button
              size="small"
              type="primary"
              icon={<EditOutlined />}
              onClick={() => {
                const target = previewDoc;
                setPreviewDoc(null);
                openEditInstDrawer(target);
              }}
            >
              {copy.actionEdit}
            </Button>
          ) : null
        }
      >
        {previewDoc ? (
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <Space wrap size={8}>
              <Tag color={previewDoc.scopeType === 'project' ? 'blue' : 'cyan'}>
                {previewDoc.scopeType}: {previewDoc.scopeId}
              </Tag>
              <Text code>{previewDoc.path}</Text>
              <Tag color={previewDoc.enabled ? 'green' : 'default'}>
                {previewDoc.enabled ? copy.kpiEnabledHooks : 'OFF'}
              </Tag>
              <Tag>{formatUtf8Bytes(utf8ByteLength(previewDoc.content))}</Tag>
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              SHA-256: <Text code>{previewDoc.contentHash}</Text> ·{' '}
              {formatDateTime(previewDoc.updatedAt)}
              {previewDoc.updatedBy ? ` (${previewDoc.updatedBy})` : ''}
            </Text>
            <Divider style={{ margin: '4px 0' }} />
            <div
              style={{
                padding: 16,
                borderRadius: token.borderRadiusLG,
                border: `1px solid ${token.colorBorderSecondary}`,
                background: token.colorBgContainer,
              }}
            >
              <MarkdownView source={previewDoc.content} disableCollapse />
            </div>
          </Space>
        ) : null}
      </Drawer>

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* DRAWER: WORKSPACE INSTRUCTION MARKDOWN EDITOR                     */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      <Drawer
        open={instDrawerOpen}
        title={
          <Space size={8}>
            <FileMarkdownOutlined style={{ color: token.colorPrimary }} />
            <span>
              {editingInst ? copy.instEditorEditTitle : copy.instEditorCreateTitle}
            </span>
          </Space>
        }
        size={isMobile ? '100%' : 900}
        destroyOnHidden
        onClose={() => setInstDrawerOpen(false)}
        extra={
          <Space size={8}>
            <Button onClick={() => setInstDrawerOpen(false)}>{copy.cancel}</Button>
            <Button
              type="primary"
              loading={instSaving}
              onClick={() => void handleSaveInstruction()}
            >
              {copy.save}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          <Alert type="info" showIcon title={copy.instNaturalKeyHint} />

          <Form<InstructionFormValues> form={instForm} layout="vertical">
            <Row gutter={12}>
              <Col xs={24} sm={9}>
                <Form.Item
                  name="scopeType"
                  label={copy.instFieldScopeType}
                  rules={[{ required: true }]}
                >
                  <Radio.Group
                    disabled={Boolean(editingInst)}
                    optionType="button"
                    buttonStyle="solid"
                    options={[
                      { value: 'project', label: copy.scopeTypeProjectTag },
                      { value: 'user', label: copy.scopeTypeUserTag },
                    ]}
                    onChange={(e) => {
                      const nextType = e.target.value as WorkspaceInstructionScopeType;
                      if (nextType === 'user' && user?.username) {
                        instForm.setFieldValue('scopeId', user.username);
                      } else if (nextType === 'project' && projects[0]?.id) {
                        instForm.setFieldValue('scopeId', projects[0].id);
                      }
                    }}
                  />
                </Form.Item>
                <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: -14, marginBottom: 12 }}>
                  {watchedInstScopeType === 'project'
                    ? copy.instFieldScopeTypeProjectDesc
                    : copy.instFieldScopeTypeUserDesc}
                </Text>
              </Col>

              <Col xs={24} sm={15}>
                <Form.Item
                  name="scopeId"
                  label={
                    <Space size={8}>
                      <span>{copy.instFieldScopeId}</span>
                      {!editingInst && watchedInstScopeType === 'user' && user?.username ? (
                        <Button
                          size="small"
                          type="link"
                          style={{ padding: 0, height: 'auto' }}
                          onClick={() => instForm.setFieldValue('scopeId', user.username)}
                        >
                          {copy.instUseCurrentUserBtn} ({user.username})
                        </Button>
                      ) : null}
                    </Space>
                  }
                  rules={[
                    { required: true, whitespace: true, message: copy.instFieldScopeIdRequired },
                    { max: WORKSPACE_INSTRUCTION_SCOPE_ID_MAX_LENGTH },
                  ]}
                >
                  {watchedInstScopeType === 'project' && !editingInst && projects.length > 0 ? (
                    <AutoComplete
                      options={projectAutoCompleteOptions}
                      placeholder={copy.instFieldScopeIdProjectPlaceholder}
                      filterOption={(inputValue, option) =>
                        String(option?.label ?? '')
                          .toLowerCase()
                          .includes(inputValue.toLowerCase())
                      }
                    />
                  ) : (
                    <Input
                      disabled={Boolean(editingInst)}
                      maxLength={WORKSPACE_INSTRUCTION_SCOPE_ID_MAX_LENGTH}
                      placeholder={
                        watchedInstScopeType === 'project'
                          ? copy.instFieldScopeIdProjectPlaceholder
                          : copy.instFieldScopeIdUserPlaceholder
                      }
                      style={{ fontFamily: 'monospace' }}
                    />
                  )}
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={12} align="middle">
              <Col xs={24} sm={16}>
                <Form.Item
                  name="path"
                  label={copy.instFieldPath}
                  rules={[
                    { required: true, whitespace: true, message: copy.instFieldPathRequired },
                    { max: WORKSPACE_INSTRUCTION_PATH_MAX_LENGTH },
                  ]}
                >
                  <Input
                    disabled={Boolean(editingInst)}
                    maxLength={WORKSPACE_INSTRUCTION_PATH_MAX_LENGTH}
                    placeholder={copy.instFieldPathPlaceholder}
                    style={{ fontFamily: 'monospace' }}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} sm={8}>
                <Form.Item
                  name="enabled"
                  label={copy.instFieldEnabled}
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
              </Col>
            </Row>

            {/* Starter Templates & Mode Switch */}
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
              <Space wrap size={6}>
                <Text strong>{copy.instFieldContent}</Text>
                {!editingInst ? (
                  <>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.instTemplatesLabel}
                    </Text>
                    {copy.instTemplates.map((tpl) => (
                      <Button
                        key={tpl.key}
                        size="small"
                        onClick={() => applyTemplate(tpl)}
                      >
                        {tpl.label}
                      </Button>
                    ))}
                  </>
                ) : null}
              </Space>

              <Segmented<MarkdownEditorMode>
                size="small"
                value={instEditorMode}
                onChange={(val) => setInstEditorMode(val)}
                options={[
                  { value: 'edit', label: copy.instEditorModeEdit },
                  { value: 'split', label: copy.instEditorModeSplit },
                  { value: 'preview', label: copy.instEditorModePreview },
                ]}
              />
            </div>

            <Row gutter={12}>
              {instEditorMode !== 'preview' ? (
                <Col xs={24} md={instEditorMode === 'split' ? 12 : 24}>
                  <Form.Item name="content" style={{ marginBottom: 6 }}>
                    <Input.TextArea
                      rows={16}
                      placeholder={copy.instFieldContentPlaceholder}
                      style={{
                        fontFamily: 'monospace',
                        fontSize: 13,
                        lineHeight: 1.6,
                      }}
                    />
                  </Form.Item>
                </Col>
              ) : null}

              {instEditorMode !== 'edit' ? (
                <Col xs={24} md={instEditorMode === 'split' ? 12 : 24}>
                  <div
                    style={{
                      minHeight: 348,
                      maxHeight: 460,
                      overflowY: 'auto',
                      padding: 14,
                      borderRadius: token.borderRadius,
                      border: `1px solid ${token.colorBorder}`,
                      background: token.colorFillAlter,
                    }}
                  >
                    {watchedInstContent.trim() ? (
                      <MarkdownView source={watchedInstContent} disableCollapse />
                    ) : (
                      <Text type="secondary">{copy.instPreviewEmpty}</Text>
                    )}
                  </div>
                </Col>
              ) : null}
            </Row>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginTop: 4,
              }}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                {draftContentLines} {copy.instLinesUnit}
              </Text>
              <Text
                type={draftContentBytes > WORKSPACE_INSTRUCTION_BUDGET_BYTES ? 'danger' : 'secondary'}
                style={{ fontSize: 12 }}
              >
                {formatUtf8Bytes(draftContentBytes)} /{' '}
                {formatUtf8Bytes(WORKSPACE_INSTRUCTION_BUDGET_BYTES)}
              </Text>
            </div>
          </Form>
        </Space>
      </Drawer>
    </Card>
  );
}

export default AgentHooksAndInstructionsPanel;
