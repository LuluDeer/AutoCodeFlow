// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2846 > 900、ToolPermissionPolicyPanel@L700 函数体 2257 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  AutoComplete,
  Badge,
  Button,
  Card,
  Col,
  Collapse,
  Descriptions,
  Divider,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import { dangerPopconfirm } from '../../../utils/dangerPopconfirm';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleFilled,
  CheckCircleOutlined,
  CloseCircleFilled,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleFilled,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FormatPainterOutlined,
  InfoCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SlidersOutlined,
  StopOutlined,
  ThunderboltOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import '../../../i18n';
import {
  TOOL_PERMISSION_BEHAVIORS,
  TOOL_PERMISSION_PRIORITY_MAX,
  TOOL_PERMISSION_PRIORITY_MIN,
  TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH,
  TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  TOOL_PERMISSION_SCOPE_TYPES,
  TOOL_PERMISSION_SESSION_KINDS,
  TOOL_PERMISSION_TIERS,
  TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH,
  toolPermissionsApi,
  type CreateToolPermissionRulePayload,
  type EffectiveRuleCandidate,
  type EffectiveToolPolicyDecidedBy,
  type EvaluateEffectiveToolPermissionPayload,
  type EvaluateEffectiveToolPermissionResult,
  type ToolPermissionBehavior,
  type ToolPermissionEvalScopeType,
  type ToolPermissionRuleView,
  type ToolPermissionScopeType,
  type ToolPermissionTier,
  type UpdateToolPermissionRulePayload,
} from '../../../api/toolPermissions';
import { projectsApi, type ProjectViewRow } from '../../../api/projects';
import { employeesApi, type Employee } from '../../../api/employees';
import StateError from '../../../components/StateError';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { isFormValidationError, showApiError } from '../../../utils/error';
import { formatDateTime } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';

const COMMON_TOOL_SUGGESTIONS = [
  'trigger_task',
  'create_task',
  'update_task',
  'delete_task',
  'deploy_app',
  'list_tasks',
  'retry_execution',
  'kill_execution',
  'pause_task',
  'resume_task',
  'approve_deployment',
  'reject_deployment',
];

const QUICK_TOOL_PATTERNS = [
  'task_*',
  'deploy_*',
  'delete_*',
  'trigger_task',
  'create_task',
  '*',
];

const QUICK_RULE_CONTENTS = [
  '{"env":"prod"}',
  '{"env":"prod","region":"cn-*"}',
  'env=staging',
];

const KEY_VALUE_CONDITION_RE = /^[A-Za-z_][A-Za-z0-9_.-]*=[^=\r\n]+$/;

type ScopeFilterValue = 'all' | ToolPermissionScopeType;
type EnabledFilterValue = 'all' | 'enabled' | 'disabled';

interface RuleFormValues {
  scopeType: ToolPermissionScopeType;
  scopeId?: string;
  toolPattern: string;
  ruleContent?: string;
  behavior: ToolPermissionBehavior;
  priority: number;
  enabled: boolean;
}

const COPY = {
  zh: {
    panelTitle: '工具权限规则与综合策略裁决',
    panelDesc:
      '按工具通配模式、作用域（全局 / 项目 / 数字员工）及参数条件编排 allow / ask / deny 规则，并可组合员工版本 approvalPolicy 与边界硬约束进行零副作用综合裁决预演。',
    precedenceHint:
      '裁决优先级：硬边界保护 > 工具权限规则（会话 > 数字员工 > 项目 > 全局，同层按 priority 降序，同优先级 deny > ask > allow）+ 员工版本 approvalPolicy > 默认边界策略。',
    readonlyNoticeTitle: '当前账号为只读查看模式',
    readonlyNoticeDesc:
      '仅管理员可新增、编辑、启停或删除工具权限规则；您仍可查阅规则清单并使用下方「综合有效策略模拟器」进行裁决预演。',
    adminOnlyTip: '仅管理员可执行此操作',
    refresh: '刷新',
    createRule: '新建规则',
    statTotal: '当前规则数',
    statEnabled: '已启用',
    statAllow: '放行 (allow)',
    statAsk: '需审批 (ask)',
    statDeny: '拒绝 (deny)',
    rulesCardTitle: '工具权限规则清单',
    filterScopeAll: '全部作用域',
    filterScopeIdPlaceholder: '按项目或员工 ID 筛选（可选）',
    filterEnabledAll: '全部状态',
    filterEnabledOnly: '仅已启用',
    filterDisabledOnly: '仅已停用',
    filterKeywordPlaceholder: '搜索工具模式、参数条件、作用域名称或 ID…',
    resetFilters: '重置筛选',
    loadFailTitle: '加载工具权限规则失败',
    emptyNoRules: '尚未配置任何工具权限规则，当前工具调用均遵循系统默认安全边界。',
    emptyFiltered: '当前筛选条件下没有匹配的规则。',
    createFirstRule: '创建首条规则',
    scopes: {
      global: '全局',
      project: '项目',
      employee: '数字员工',
      session: '会话',
    } as Record<ToolPermissionEvalScopeType, string>,
    behaviors: {
      allow: { label: '允许放行', short: 'allow' },
      ask: { label: '需人工审批', short: 'ask' },
      deny: { label: '拒绝执行', short: 'deny' },
    } as Record<ToolPermissionBehavior, { label: string; short: string }>,
    behaviorDefault: '默认回落 (default)',
    colScope: '作用域',
    colToolPattern: '工具模式',
    colRuleContent: '参数 / 内容条件',
    colBehavior: '裁决效果',
    colPriority: '优先级',
    colEnabled: '启用',
    colMeta: '更新信息',
    colActions: '操作',
    anyArgs: '不限参数',
    condKindJson: 'JSON 条件',
    condKindInvalidJson: 'JSON 语法异常（将按文本匹配）',
    condKindKv: 'KV 条件',
    condKindPattern: '文本 / 通配',
    actionSimulate: '带入模拟',
    actionEdit: '编辑',
    actionDelete: '删除',
    deleteConfirmTitle: '确认删除该工具权限规则？',
    deleteConfirmDesc: (pattern: string, behavior: string) =>
      `删除后工具模式「${pattern}」（${behavior}）将立即停止参与运行时策略裁决，此操作不可撤销。`,
    deleteOk: '确认删除',
    cancel: '取消',
    createdToast: '工具权限规则已创建',
    updatedToast: '工具权限规则已更新',
    deletedToast: '工具权限规则已删除',
    toggledOnToast: '规则已启用',
    toggledOffToast: '规则已停用',
    modalCreateTitle: '新建工具权限规则',
    modalEditTitle: '编辑工具权限规则',
    modalSave: '保存规则',
    fieldScopeType: '作用域层级',
    fieldScopeId: '目标作用域编号',
    fieldScopeIdProjectPh: '选择项目或直接输入项目 ID',
    fieldScopeIdEmployeePh: '选择数字员工或直接输入员工 ID',
    fieldScopeIdRequired: '项目级 / 员工级规则必须填写目标编号',
    fieldScopeIdMax: `作用域编号不超过 ${TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH} 个字符`,
    fieldToolPattern: '工具名通配模式',
    fieldToolPatternPh: '支持 * 通配符，如 task_*、deploy_*、trigger_task',
    fieldToolPatternRequired: '请填写工具名通配模式',
    fieldToolPatternMax: `工具模式不超过 ${TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH} 个字符`,
    fieldRuleContent: '参数条件 / 内容约束（可选）',
    fieldRuleContentPh:
      '留空表示不限参数；支持 JSON 对象如 {"env":"prod"}、key=value 如 env=prod* 或子串/* 通配',
    fieldRuleContentMax: `规则内容不超过 ${TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH} 个字符`,
    fieldBehavior: '命中效果',
    fieldPriority: '优先级（整数）',
    fieldPriorityTip:
      '同作用域内数字越大越先命中；同层同优先级冲突时按 deny > ask > allow 聚合。',
    fieldEnabled: '立即启用',
    quickInsert: '快捷填入：',
    // Simulator
    simCardTitle: '综合有效策略模拟器',
    simCardDesc:
      '调用后端真实裁决链（工具权限规则表 + 员工版本 approvalPolicy + 边界硬约束），不落库、不执行任何工具。',
    simPresetsLabel: '典型场景一键填充：',
    simPresetWriteOverride: '写工具 allow 覆写审批闸',
    simPresetProdDeny: '生产参数触发员工策略拒绝',
    simPresetHardBoundary: '硬禁用工具不可被 allow 绕过',
    simLoadedFromRule: (pattern: string) =>
      `已将规则「${pattern}」带入模拟器，可按需微调后点击「模拟最终裁决」`,
    simToolNameLabel: '工具名称',
    simToolNamePh: '选择常用工具或输入任意工具名，如 trigger_task、deploy_app',
    simToolNameRequired: '请输入待模拟的工具名称',
    simToolTierLabel: '工具分级（可选）',
    simToolTierAuto: '自动识别（已注册工具按注册表，未注册默认 write）',
    tiers: {
      read: '只读 (read)',
      write: '写入 (write)',
      dangerous: '危险 (dangerous)',
    } as Record<ToolPermissionTier, string>,
    simProjectIdLabel: '项目 ID（可选）',
    simProjectIdPh: '留空仅匹配全局规则；选择或输入项目 ID 以纳入项目级规则',
    simEmployeeIdLabel: '数字员工 ID（可选）',
    simEmployeeIdPh:
      '选择或输入员工 ID；若下方未手填 approvalPolicy，将自动加载该员工当前发布版本策略',
    simArgsLabel: '工具调用参数 JSON（可选）',
    simArgsPh: '例如：{"env": "prod", "region": "cn-east"}',
    simApprovalPolicyLabel: '员工版本 approvalPolicy JSON（可选）',
    simApprovalPolicyPh:
      '留空则按上方员工 ID 回查库中发布版本；填入 JSON 草稿可优先覆写用于调试，例如：\n{"tools": {"trigger_task": "allow"}, "defaultMode": "ask"}',
    simPolicyTemplateAllow: '放行当前工具',
    simPolicyTemplateAskWrite: '写工具默认审批',
    simPolicyTemplateDenyProd: '生产参数拒绝规则',
    simPolicyTemplateClear: '清空',
    formatJson: '格式化 JSON',
    jsonErrSyntax: 'JSON 语法无效，请检查引号、逗号与括号',
    jsonErrNotObject: '必须为 JSON 对象（以 { ... } 包裹），不支持数组或原始值',
    simAdvancedTitle: '边界开关与会话上下文（高级模拟项）',
    simEmployeeVersionIdLabel: '员工版本 ID（可选）',
    simEmployeeVersionIdPh: '显式指定 employeeVersionId 以加载特定版本策略',
    simSessionIdLabel: '会话 ID（可选）',
    simSessionIdPh: '用于匹配 session 级规则',
    simSessionKindLabel: '模拟会话类型（可选）',
    simSessionKindPh: '默认 chat（不限制工具白名单）',
    simRuleContentOverrideLabel: '显式调用内容 ruleContent（可选）',
    simRuleContentOverridePh: '留空时由上方工具参数 JSON 自动序列化推导',
    simWriteRequiresApproval: '模拟开启默认写审批闸 (writeRequiresApproval)',
    simAllowDangerous: '模拟放开危险工具开关 (allowDangerous)',
    simDangerousRequiresApproval: '危险工具需人工审批 (dangerousRequiresApproval)',
    simRunBtn: '模拟最终裁决',
    simResetBtn: '重置输入',
    simEmptyTitle: '填写工具名、参数与策略后点击「模拟最终裁决」',
    simEmptyDesc:
      '将实时计算最终生效动作（放行 / 需人工审批 / 拒绝）、裁决来源层级、是否覆写默认写审批闸及命中规则明细。',
    simFailTitle: '策略模拟请求失败',
    verdictTitle: '最终综合裁决',
    verdictActions: {
      allow: '放行执行 (ALLOW)',
      ask: '需人工审批 (ASK)',
      deny: '拒绝执行 (DENY)',
    } as Record<ToolPermissionBehavior, string>,
    decidedByLabel: '裁决来源',
    decidedByMap: {
      hard_boundary: '硬边界保护',
      tool_permission_rule: '工具权限规则',
      employee_approval_policy: '员工审批策略',
      boundary_default: '默认边界策略',
    } as Record<EffectiveToolPolicyDecidedBy, string>,
    overrideGateYes: '已覆写默认写审批闸',
    overrideGateNo: '未覆写默认写审批闸',
    hardConstraintLabel: '硬安全约束',
    hardConstraints: {
      not_in_toolset: '会话工具白名单限制',
      hard_disabled: '硬禁用保护',
      invalid_params: '参数安全校验拒绝',
      out_of_scope: '会话资源作用域越界',
      rate_limited: '工具调用频次限制',
      circuit_open: '连续失败熔断保护',
      executable_source_in_automation: '自动化会话可执行代码源禁止',
      dangerous_disabled: '危险工具未启用',
      executable_source: '可执行代码源审批闸门',
      dangerous: '危险类工具审批闸门',
      approval_required: '逐工具强制审批闸门',
    } as Record<string, string>,
    verdictReasonLabel: '裁决理由',
    layerToolPermTitle: '工具权限规则层',
    layerEmpPolicyTitle: '员工版本 approvalPolicy 层',
    layerHit: '已命中',
    layerMiss: '未命中',
    layerEffect: '该层裁决',
    layerWinningRule: '优胜规则',
    layerRuleId: '规则编号',
    layerMatchedScope: '命中作用域',
    layerMatchedPriority: '命中优先级',
    layerCandidateCount: '生效候选数',
    layerPolicySource: '策略结构来源',
    layerMatchedKey: '命中键 / 模式',
    layerEmpVersion: '评估员工版本',
    layerReason: '该层说明',
    effectiveRulesTitle: '命中生效候选规则明细（按裁决优先级排序）',
    effectiveRulesEmpty: '本次调用未命中任何已启用的工具权限规则。',
    effectiveRuleWinner: '优胜生效',
    colOrder: '序位',
    colRuleName: '规则 / 模式',
    policySources: {
      rules: '显式规则数组 (rules)',
      tools: '工具映射表 (tools)',
      list: '动作清单 (allow/ask/deny)',
      groups: '分级/资源组 (groups)',
      shorthand: '顶层简写 (shorthand)',
      defaultMode: '默认模式 (defaultMode)',
    } as Record<string, string>,
    none: '无',
  },
  en: {
    panelTitle: 'Tool Permission Rules & Effective Policy Simulator',
    panelDesc:
      'Configure allow / ask / deny rules by tool wildcard pattern, scope (Global / Project / Digital Employee), and argument conditions, then dry-run effective decisions combined with employee version approvalPolicy and hard security boundaries.',
    precedenceHint:
      'Precedence: Hard Boundary > Tool Permission Rules (session > employee > project > global, priority DESC, deny > ask > allow) + Employee approvalPolicy > Boundary Default.',
    readonlyNoticeTitle: 'Read-only access',
    readonlyNoticeDesc:
      'Only administrators can create, edit, toggle, or delete tool permission rules. You can still inspect active rules and run simulations below.',
    adminOnlyTip: 'Administrator role required',
    refresh: 'Refresh',
    createRule: 'New Rule',
    statTotal: 'Rules',
    statEnabled: 'Enabled',
    statAllow: 'Allow',
    statAsk: 'Ask Approval',
    statDeny: 'Deny',
    rulesCardTitle: 'Tool Permission Rules',
    filterScopeAll: 'All Scopes',
    filterScopeIdPlaceholder: 'Filter by Project or Employee ID (optional)',
    filterEnabledAll: 'All Status',
    filterEnabledOnly: 'Enabled Only',
    filterDisabledOnly: 'Disabled Only',
    filterKeywordPlaceholder: 'Search tool pattern, arg condition, scope name or ID…',
    resetFilters: 'Reset',
    loadFailTitle: 'Failed to load tool permission rules',
    emptyNoRules:
      'No tool permission rules configured yet. All tool calls currently follow default security boundaries.',
    emptyFiltered: 'No rules match the current filters.',
    createFirstRule: 'Create First Rule',
    scopes: {
      global: 'Global',
      project: 'Project',
      employee: 'Employee',
      session: 'Session',
    } as Record<ToolPermissionEvalScopeType, string>,
    behaviors: {
      allow: { label: 'Allow', short: 'allow' },
      ask: { label: 'Ask Approval', short: 'ask' },
      deny: { label: 'Deny', short: 'deny' },
    } as Record<ToolPermissionBehavior, { label: string; short: string }>,
    behaviorDefault: 'Fallback (default)',
    colScope: 'Scope',
    colToolPattern: 'Tool Pattern',
    colRuleContent: 'Arg / Content Condition',
    colBehavior: 'Effect',
    colPriority: 'Priority',
    colEnabled: 'Enabled',
    colMeta: 'Updated',
    colActions: 'Actions',
    anyArgs: 'Any args',
    condKindJson: 'JSON Args',
    condKindInvalidJson: 'Invalid JSON (falls back to text match)',
    condKindKv: 'Key=Value',
    condKindPattern: 'Text / Glob',
    actionSimulate: 'Simulate',
    actionEdit: 'Edit',
    actionDelete: 'Delete',
    deleteConfirmTitle: 'Delete this tool permission rule?',
    deleteConfirmDesc: (pattern: string, behavior: string) =>
      `Rule for pattern "${pattern}" (${behavior}) will immediately stop participating in runtime policy evaluation. This cannot be undone.`,
    deleteOk: 'Delete',
    cancel: 'Cancel',
    createdToast: 'Tool permission rule created',
    updatedToast: 'Tool permission rule updated',
    deletedToast: 'Tool permission rule deleted',
    toggledOnToast: 'Rule enabled',
    toggledOffToast: 'Rule disabled',
    modalCreateTitle: 'Create Tool Permission Rule',
    modalEditTitle: 'Edit Tool Permission Rule',
    modalSave: 'Save Rule',
    fieldScopeType: 'Scope Level',
    fieldScopeId: 'Target Scope ID',
    fieldScopeIdProjectPh: 'Select a project or type a project ID',
    fieldScopeIdEmployeePh: 'Select a digital employee or type an employee ID',
    fieldScopeIdRequired: 'Scope ID is required for project/employee rules',
    fieldScopeIdMax: `Scope ID must be at most ${TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH} characters`,
    fieldToolPattern: 'Tool Wildcard Pattern',
    fieldToolPatternPh: 'Supports * wildcard, e.g. task_*, deploy_*, trigger_task',
    fieldToolPatternRequired: 'Tool pattern is required',
    fieldToolPatternMax: `Tool pattern must be at most ${TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH} characters`,
    fieldRuleContent: 'Argument / Content Condition (Optional)',
    fieldRuleContentPh:
      'Leave blank for unrestricted; supports JSON object e.g. {"env":"prod"}, key=value e.g. env=prod*, or substring/* glob',
    fieldRuleContentMax: `Condition must be at most ${TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH} characters`,
    fieldBehavior: 'Effect',
    fieldPriority: 'Priority (Integer)',
    fieldPriorityTip:
      'Higher priority wins within the same scope; equal-priority conflicts resolve as deny > ask > allow.',
    fieldEnabled: 'Enable Immediately',
    quickInsert: 'Quick insert:',
    // Simulator
    simCardTitle: 'Effective Policy Simulator',
    simCardDesc:
      'Runs the live backend policy chain (Tool Permission Rules + Employee approvalPolicy + Hard Boundaries) with zero side effects.',
    simPresetsLabel: 'Try preset scenarios:',
    simPresetWriteOverride: 'Allow Override Write Gate',
    simPresetProdDeny: 'Prod Args Denied by Employee Policy',
    simPresetHardBoundary: 'Hard Boundary Cannot Be Bypassed',
    simLoadedFromRule: (pattern: string) =>
      `Loaded rule "${pattern}" into the simulator. Adjust inputs if needed and click Simulate.`,
    simToolNameLabel: 'Tool Name',
    simToolNamePh: 'Pick a common tool or enter any tool name, e.g. trigger_task',
    simToolNameRequired: 'Please enter a tool name to evaluate',
    simToolTierLabel: 'Tool Tier (Optional)',
    simToolTierAuto: 'Auto-detect (registry tier, or write if unregistered)',
    tiers: {
      read: 'Read (read)',
      write: 'Write (write)',
      dangerous: 'Dangerous (dangerous)',
    } as Record<ToolPermissionTier, string>,
    simProjectIdLabel: 'Project ID (Optional)',
    simProjectIdPh: 'Leave empty for global only, or select/type a Project ID',
    simEmployeeIdLabel: 'Digital Employee ID (Optional)',
    simEmployeeIdPh:
      'Select/type Employee ID; auto-loads its published approvalPolicy if JSON below is empty',
    simArgsLabel: 'Tool Arguments JSON (Optional)',
    simArgsPh: 'e.g. {"env": "prod", "region": "cn-east"}',
    simApprovalPolicyLabel: 'Employee Version approvalPolicy JSON (Optional)',
    simApprovalPolicyPh:
      'Leave blank to load the employee published version from DB, or enter an inline JSON draft, e.g.:\n{"tools": {"trigger_task": "allow"}, "defaultMode": "ask"}',
    simPolicyTemplateAllow: 'Allow tool',
    simPolicyTemplateAskWrite: 'Ask on writes',
    simPolicyTemplateDenyProd: 'Deny prod rule',
    simPolicyTemplateClear: 'Clear',
    formatJson: 'Format JSON',
    jsonErrSyntax: 'Invalid JSON syntax — please check quotes, commas, and braces',
    jsonErrNotObject: 'Must be a JSON object ({ ... }), not an array or primitive',
    simAdvancedTitle: 'Boundary Switches & Session Context (Advanced)',
    simEmployeeVersionIdLabel: 'Employee Version ID (Optional)',
    simEmployeeVersionIdPh: 'Explicit employeeVersionId to load from DB',
    simSessionIdLabel: 'Session ID (Optional)',
    simSessionIdPh: 'Used to match session-scoped rules',
    simSessionKindLabel: 'Session Kind (Optional)',
    simSessionKindPh: 'Default chat (unrestricted toolset)',
    simRuleContentOverrideLabel: 'Explicit ruleContent Override (Optional)',
    simRuleContentOverridePh: 'Derived automatically from Tool Arguments JSON when blank',
    simWriteRequiresApproval: 'Simulate default write approval gate (writeRequiresApproval)',
    simAllowDangerous: 'Simulate dangerous tools enabled (allowDangerous)',
    simDangerousRequiresApproval:
      'Dangerous tools require approval (dangerousRequiresApproval)',
    simRunBtn: 'Simulate Effective Decision',
    simResetBtn: 'Reset',
    simEmptyTitle: 'Enter tool name, arguments & policy, then click Simulate',
    simEmptyDesc:
      'Computes the final effective action (Allow / Ask Approval / Deny), deciding layer, write-gate override flag, and matched rule trace.',
    simFailTitle: 'Policy simulation failed',
    verdictTitle: 'Final Effective Verdict',
    verdictActions: {
      allow: 'ALLOW',
      ask: 'ASK APPROVAL',
      deny: 'DENY',
    } as Record<ToolPermissionBehavior, string>,
    decidedByLabel: 'Decided By',
    decidedByMap: {
      hard_boundary: 'Hard Boundary',
      tool_permission_rule: 'Tool Permission Rule',
      employee_approval_policy: 'Employee Approval Policy',
      boundary_default: 'Boundary Default',
    } as Record<EffectiveToolPolicyDecidedBy, string>,
    overrideGateYes: 'Overrode Default Write Approval Gate',
    overrideGateNo: 'Did Not Override Write Approval Gate',
    hardConstraintLabel: 'Hard Constraint',
    hardConstraints: {
      not_in_toolset: 'Session Tool Allowlist',
      hard_disabled: 'Hard Disabled Tool',
      invalid_params: 'Invalid / Unsafe Parameters',
      out_of_scope: 'Out of Session Scope',
      rate_limited: 'Tool Rate Limited',
      circuit_open: 'Circuit Breaker Open',
      executable_source_in_automation: 'Executable Source Forbidden in Automation',
      dangerous_disabled: 'Dangerous Tools Disabled',
      executable_source: 'Executable Source Approval Gate',
      dangerous: 'Dangerous Tool Approval Gate',
      approval_required: 'Per-Tool Mandatory Approval Gate',
    } as Record<string, string>,
    verdictReasonLabel: 'Verdict Reason',
    layerToolPermTitle: 'Tool Permission Rule Layer',
    layerEmpPolicyTitle: 'Employee approvalPolicy Layer',
    layerHit: 'Matched',
    layerMiss: 'Not Matched',
    layerEffect: 'Layer Effect',
    layerWinningRule: 'Winning Rule',
    layerRuleId: 'Rule ID',
    layerMatchedScope: 'Matched Scope',
    layerMatchedPriority: 'Priority',
    layerCandidateCount: 'Effective Candidates',
    layerPolicySource: 'Policy Source',
    layerMatchedKey: 'Matched Key',
    layerEmpVersion: 'Employee Version',
    layerReason: 'Layer Reason',
    effectiveRulesTitle: 'Matched Candidate Rules (Sorted by Precedence)',
    effectiveRulesEmpty: 'No enabled tool permission rules matched this call.',
    effectiveRuleWinner: 'Winner',
    colOrder: 'Rank',
    colRuleName: 'Rule / Pattern',
    policySources: {
      rules: 'Explicit Rules (rules)',
      tools: 'Tool Map (tools)',
      list: 'Effect Lists (allow/ask/deny)',
      groups: 'Tier / Resource Groups (groups)',
      shorthand: 'Top-Level Shorthand',
      defaultMode: 'Default Mode (defaultMode)',
    } as Record<string, string>,
    none: 'None',
  },
} as const;

type JsonParseResult =
  | { ok: true; value: Record<string, unknown> | undefined }
  | { ok: false; error: 'syntax' | 'not_object' };

function parseJsonObject(raw: string): JsonParseResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      return { ok: false, error: 'not_object' };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: 'syntax' };
  }
}

function classifyRuleContent(
  raw: string | null | undefined,
): 'empty' | 'json' | 'invalid_json' | 'kv' | 'pattern' {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return 'empty';
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const parsed = parseJsonObject(trimmed);
    return parsed.ok ? 'json' : 'invalid_json';
  }
  if (KEY_VALUE_CONDITION_RE.test(trimmed)) return 'kv';
  return 'pattern';
}

function deriveSampleToolName(pattern: string): string {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed === '*') return 'trigger_task';
  if (!trimmed.includes('*')) return trimmed;
  if (trimmed === 'task_*') return 'task_run';
  if (trimmed === 'deploy_*') return 'deploy_app';
  if (trimmed === 'delete_*') return 'delete_task';
  return trimmed.replace(/\*+/g, 'sample');
}

function setNestedPath(
  target: Record<string, unknown>,
  pathKey: string,
  value: unknown,
): void {
  const segments = pathKey.split('.').filter(Boolean);
  if (segments.length === 0) return;
  let cursor = target;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    const existing = cursor[seg];
    if (
      existing === null ||
      typeof existing !== 'object' ||
      Array.isArray(existing)
    ) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  cursor[segments[segments.length - 1]] = value;
}

function replaceWildcardValues(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.includes('*') ? value.replace(/\*+/g, 'sample') : value;
  }
  if (Array.isArray(value)) {
    return value.map(replaceWildcardValues);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.includes('.')) {
        setNestedPath(out, k, replaceWildcardValues(v));
      } else {
        out[k] = replaceWildcardValues(v);
      }
    }
    return out;
  }
  return value;
}

function deriveSampleArgsJson(ruleContent: string | null): string {
  const kind = classifyRuleContent(ruleContent);
  const trimmed = typeof ruleContent === 'string' ? ruleContent.trim() : '';
  if (kind === 'json') {
    const parsed = parseJsonObject(trimmed);
    if (parsed.ok && parsed.value) {
      return JSON.stringify(replaceWildcardValues(parsed.value), null, 2);
    }
  }
  if (kind === 'kv') {
    const eqIdx = trimmed.indexOf('=');
    const key = trimmed.slice(0, eqIdx).trim();
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    const val = rawVal.includes('*') ? rawVal.replace(/\*+/g, 'sample') : rawVal;
    const obj: Record<string, unknown> = {};
    setNestedPath(obj, key, val);
    return JSON.stringify(obj, null, 2);
  }
  return '';
}

function scopeTagColor(scopeType: ToolPermissionEvalScopeType): string {
  switch (scopeType) {
    case 'session':
      return 'cyan';
    case 'employee':
      return 'purple';
    case 'project':
      return 'blue';
    case 'global':
    default:
      return 'geekblue';
  }
}

function behaviorTagColor(behavior: ToolPermissionBehavior | null): string {
  switch (behavior) {
    case 'allow':
      return 'success';
    case 'ask':
      return 'warning';
    case 'deny':
      return 'error';
    default:
      return 'default';
  }
}

function decidedByTagColor(decidedBy: EffectiveToolPolicyDecidedBy): string {
  switch (decidedBy) {
    case 'hard_boundary':
      return 'red';
    case 'tool_permission_rule':
      return 'blue';
    case 'employee_approval_policy':
      return 'purple';
    case 'boundary_default':
    default:
      return 'default';
  }
}

function shortId(id: string): string {
  return id.length > 18 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
}

export function ToolPermissionPolicyPanel() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const copy = isZh ? COPY.zh : COPY.en;
  const { token } = theme.useToken();

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  // ── Rules list state ────────────────────────────────────────────────
  const [rules, setRules] = useState<ToolPermissionRuleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);

  // Server & client filters
  const [scopeFilter, setScopeFilter] = useState<ScopeFilterValue>('all');
  const [scopeIdFilter, setScopeIdFilter] = useState('');
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilterValue>('all');
  const [keyword, setKeyword] = useState('');

  // Directory options for friendly Project / Employee pickers
  const [projects, setProjects] = useState<ProjectViewRow[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);

  // CRUD states
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<ToolPermissionRuleView | null>(
    null,
  );
  const [savingRule, setSavingRule] = useState(false);
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [ruleForm] = Form.useForm<RuleFormValues>();
  const watchedScopeType = Form.useWatch('scopeType', ruleForm);
  const watchedRuleContent = Form.useWatch('ruleContent', ruleForm);

  // ── Simulator state ─────────────────────────────────────────────────
  const simulatorRef = useRef<HTMLDivElement | null>(null);
  const [simToolName, setSimToolName] = useState('trigger_task');
  const [simToolTier, setSimToolTier] = useState<ToolPermissionTier | ''>('');
  const [simProjectId, setSimProjectId] = useState('');
  const [simEmployeeId, setSimEmployeeId] = useState('');
  const [simEmployeeVersionId, setSimEmployeeVersionId] = useState('');
  const [simSessionId, setSimSessionId] = useState('');
  const [simSessionKind, setSimSessionKind] = useState('');
  const [simRuleContentOverride, setSimRuleContentOverride] = useState('');
  const [simArgsJson, setSimArgsJson] = useState('{\n  "env": "prod"\n}');
  const [simApprovalPolicyJson, setSimApprovalPolicyJson] = useState('');
  const [simWriteRequiresApproval, setSimWriteRequiresApproval] =
    useState(false);
  const [simAllowDangerous, setSimAllowDangerous] = useState(false);
  const [simDangerousRequiresApproval, setSimDangerousRequiresApproval] =
    useState(true);
  const [simToolNameError, setSimToolNameError] = useState<string | null>(null);
  const [simArgsError, setSimArgsError] = useState<string | null>(null);
  const [simPolicyError, setSimPolicyError] = useState<string | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [simResult, setSimResult] =
    useState<EvaluateEffectiveToolPermissionResult | null>(null);

  // ── Directory lookups (projects + employees) ────────────────────────
  useEffect(() => {
    const ac = new AbortController();
    void Promise.allSettled([
      projectsApi.list(ac.signal),
      employeesApi.list({ page: 1, pageSize: 100 }, ac.signal),
    ]).then(([projRes, empRes]) => {
      if (ac.signal.aborted) return;
      if (projRes.status === 'fulfilled' && Array.isArray(projRes.value)) {
        setProjects(projRes.value);
      }
      if (empRes.status === 'fulfilled' && Array.isArray(empRes.value?.items)) {
        setEmployees(empRes.value.items);
      }
    });
    return () => ac.abort();
  }, []);

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  const employeeNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of employees) map.set(e.id, e.name);
    return map;
  }, [employees]);

  const projectOptions = useMemo(
    () =>
      projects.map((p) => ({
        value: p.id,
        label: `${p.name} (${shortId(p.id)})`,
      })),
    [projects],
  );

  const employeeOptions = useMemo(
    () =>
      employees.map((e) => ({
        value: e.id,
        label: `${e.name} (${shortId(e.id)})`,
      })),
    [employees],
  );

  const toolNameOptions = useMemo(
    () => COMMON_TOOL_SUGGESTIONS.map((name) => ({ value: name, label: name })),
    [],
  );

  // ── Load rules ──────────────────────────────────────────────────────
  const loadRules = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const list = await toolPermissionsApi.list(
          {
            ...(scopeFilter !== 'all' ? { scopeType: scopeFilter } : {}),
            ...(scopeFilter !== 'global' && scopeIdFilter.trim()
              ? { scopeId: scopeIdFilter.trim() }
              : {}),
            ...(enabledFilter === 'enabled'
              ? { enabled: true }
              : enabledFilter === 'disabled'
                ? { enabled: false }
                : {}),
          },
          signal,
        );
        if (!signal?.aborted) {
          setRules(Array.isArray(list) ? list : []);
        }
      } catch (err) {
        if (isCancel(err) || signal?.aborted) return;
        setLoadError(err);
        showApiError(err);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [scopeFilter, scopeIdFilter, enabledFilter],
  );

  useEffect(() => {
    const ac = new AbortController();
    void loadRules(ac.signal);
    return () => ac.abort();
  }, [loadRules]);

  const resolveScopeDisplayName = useCallback(
    (scopeType: ToolPermissionEvalScopeType, scopeId?: string | null) => {
      if (!scopeId) return null;
      if (scopeType === 'project') return projectNameById.get(scopeId) ?? null;
      if (scopeType === 'employee')
        return employeeNameById.get(scopeId) ?? null;
      return null;
    },
    [projectNameById, employeeNameById],
  );

  const filteredRules = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter((r) => {
      const resolvedName = resolveScopeDisplayName(r.scopeType, r.scopeId);
      return (
        r.toolPattern.toLowerCase().includes(q) ||
        (r.ruleContent ?? '').toLowerCase().includes(q) ||
        (r.scopeId ?? '').toLowerCase().includes(q) ||
        (resolvedName ?? '').toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q)
      );
    });
  }, [rules, keyword, resolveScopeDisplayName]);

  const stats = useMemo(() => {
    let enabledCount = 0;
    let allowCount = 0;
    let askCount = 0;
    let denyCount = 0;
    for (const r of rules) {
      if (r.enabled) enabledCount += 1;
      if (r.behavior === 'allow') allowCount += 1;
      else if (r.behavior === 'ask') askCount += 1;
      else if (r.behavior === 'deny') denyCount += 1;
    }
    return {
      total: rules.length,
      enabledCount,
      allowCount,
      askCount,
      denyCount,
    };
  }, [rules]);

  const hasActiveFilters =
    scopeFilter !== 'all' ||
    scopeIdFilter.trim() !== '' ||
    enabledFilter !== 'all' ||
    keyword.trim() !== '';

  const handleResetFilters = () => {
    setScopeFilter('all');
    setScopeIdFilter('');
    setEnabledFilter('all');
    setKeyword('');
  };

  // ── CRUD Handlers ───────────────────────────────────────────────────
  const openCreateModal = () => {
    setEditingRule(null);
    ruleForm.resetFields();
    const initialScope: ToolPermissionScopeType =
      scopeFilter !== 'all' ? scopeFilter : 'global';
    ruleForm.setFieldsValue({
      scopeType: initialScope,
      scopeId:
        initialScope !== 'global' && scopeIdFilter.trim()
          ? scopeIdFilter.trim()
          : '',
      toolPattern: '',
      ruleContent: '',
      behavior: 'ask',
      priority: 0,
      enabled: true,
    });
    setModalOpen(true);
  };

  const openEditModal = (rule: ToolPermissionRuleView) => {
    setEditingRule(rule);
    ruleForm.resetFields();
    ruleForm.setFieldsValue({
      scopeType: rule.scopeType,
      scopeId: rule.scopeId ?? '',
      toolPattern: rule.toolPattern,
      ruleContent: rule.ruleContent ?? '',
      behavior: rule.behavior,
      priority: rule.priority,
      enabled: rule.enabled,
    });
    setModalOpen(true);
  };

  const handleSaveRule = async () => {
    try {
      const values = await ruleForm.validateFields();
      setSavingRule(true);

      const trimmedPattern = values.toolPattern.trim();
      const trimmedContent = (values.ruleContent ?? '').trim();
      const trimmedScopeId = (values.scopeId ?? '').trim();

      if (editingRule) {
        const patch: UpdateToolPermissionRulePayload = {
          scopeType: values.scopeType,
          scopeId: values.scopeType === 'global' ? null : trimmedScopeId,
          toolPattern: trimmedPattern,
          ruleContent: trimmedContent || null,
          behavior: values.behavior,
          priority: Math.trunc(Number(values.priority ?? 0)),
          enabled: Boolean(values.enabled),
        };
        await toolPermissionsApi.update(editingRule.id, patch);
        message.success(copy.updatedToast);
      } else {
        const payload: CreateToolPermissionRulePayload = {
          scopeType: values.scopeType,
          ...(values.scopeType !== 'global' ? { scopeId: trimmedScopeId } : {}),
          toolPattern: trimmedPattern,
          ...(trimmedContent ? { ruleContent: trimmedContent } : {}),
          behavior: values.behavior,
          priority: Math.trunc(Number(values.priority ?? 0)),
          enabled: Boolean(values.enabled),
        };
        await toolPermissionsApi.create(payload);
        message.success(copy.createdToast);
      }
      setModalOpen(false);
      setEditingRule(null);
      await loadRules();
    } catch (err) {
      if (isFormValidationError(err)) return;
      showApiError(err);
    } finally {
      setSavingRule(false);
    }
  };

  const handleToggleEnabled = async (
    rule: ToolPermissionRuleView,
    nextEnabled: boolean,
  ) => {
    setTogglingIds((prev) => ({ ...prev, [rule.id]: true }));
    try {
      const updated = await toolPermissionsApi.update(rule.id, {
        enabled: nextEnabled,
      });
      setRules((prev) =>
        prev.map((item) => (item.id === rule.id ? updated : item)),
      );
      message.success(
        nextEnabled ? copy.toggledOnToast : copy.toggledOffToast,
      );
    } catch (err) {
      showApiError(err);
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
    }
  };

  const handleDeleteRule = async (rule: ToolPermissionRuleView) => {
    setDeletingId(rule.id);
    try {
      await toolPermissionsApi.remove(rule.id);
      message.success(copy.deletedToast);
      setRules((prev) => prev.filter((item) => item.id !== rule.id));
    } catch (err) {
      showApiError(err);
    } finally {
      setDeletingId(null);
    }
  };

  // ── Simulator helpers ───────────────────────────────────────────────
  const loadRuleIntoSimulator = (rule: ToolPermissionRuleView) => {
    setSimToolName(deriveSampleToolName(rule.toolPattern));
    setSimToolNameError(null);
    setSimProjectId(rule.scopeType === 'project' ? (rule.scopeId ?? '') : '');
    setSimEmployeeId(rule.scopeType === 'employee' ? (rule.scopeId ?? '') : '');
    const derivedArgs = deriveSampleArgsJson(rule.ruleContent);
    if (derivedArgs) {
      setSimArgsJson(derivedArgs);
      setSimRuleContentOverride('');
    } else if (rule.ruleContent) {
      setSimArgsJson('');
      setSimRuleContentOverride(rule.ruleContent.replace(/\*+/g, 'sample'));
    } else {
      setSimArgsJson('');
      setSimRuleContentOverride('');
    }
    setSimArgsError(null);
    setSimResult(null);
    setSimError(null);
    message.info(copy.simLoadedFromRule(rule.toolPattern));
    simulatorRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  };

  const applySimulatorPreset = (
    preset: 'write_override' | 'prod_deny' | 'hard_boundary',
  ) => {
    setSimToolNameError(null);
    setSimArgsError(null);
    setSimPolicyError(null);
    setSimError(null);
    setSimResult(null);
    setSimRuleContentOverride('');
    setSimEmployeeVersionId('');
    setSimSessionId('');

    if (preset === 'write_override') {
      setSimToolName('trigger_task');
      setSimToolTier('write');
      setSimArgsJson(JSON.stringify({ env: 'staging' }, null, 2));
      setSimApprovalPolicyJson(
        JSON.stringify(
          {
            tools: { trigger_task: 'allow' },
            defaultMode: 'ask',
          },
          null,
          2,
        ),
      );
      setSimSessionKind('chat');
      setSimWriteRequiresApproval(true);
      setSimAllowDangerous(false);
      setSimDangerousRequiresApproval(true);
      return;
    }

    if (preset === 'prod_deny') {
      setSimToolName('deploy_app');
      setSimToolTier('write');
      setSimArgsJson(
        JSON.stringify({ env: 'prod', region: 'cn-east' }, null, 2),
      );
      setSimApprovalPolicyJson(
        JSON.stringify(
          {
            rules: [
              {
                name: isZh ? '生产环境禁止自动部署' : 'Deny prod auto-deploy',
                toolPattern: 'deploy_*',
                ruleContent: '{"env":"prod"}',
                effect: 'deny',
                priority: 100,
              },
            ],
            defaultMode: 'ask',
          },
          null,
          2,
        ),
      );
      setSimSessionKind('chat');
      setSimWriteRequiresApproval(true);
      setSimAllowDangerous(false);
      setSimDangerousRequiresApproval(true);
      return;
    }

    // hard_boundary
    setSimToolName('approve_deployment');
    setSimToolTier('');
    setSimArgsJson(JSON.stringify({ deploymentId: 'dep-001' }, null, 2));
    setSimApprovalPolicyJson(JSON.stringify({ defaultMode: 'allow' }, null, 2));
    setSimSessionKind('chat');
    setSimWriteRequiresApproval(false);
    setSimAllowDangerous(false);
    setSimDangerousRequiresApproval(true);
  };

  const handleResetSimulator = () => {
    setSimToolName('trigger_task');
    setSimToolTier('');
    setSimProjectId('');
    setSimEmployeeId('');
    setSimEmployeeVersionId('');
    setSimSessionId('');
    setSimSessionKind('');
    setSimRuleContentOverride('');
    setSimArgsJson('{\n  "env": "prod"\n}');
    setSimApprovalPolicyJson('');
    setSimWriteRequiresApproval(false);
    setSimAllowDangerous(false);
    setSimDangerousRequiresApproval(true);
    setSimToolNameError(null);
    setSimArgsError(null);
    setSimPolicyError(null);
    setSimError(null);
    setSimResult(null);
  };

  const handleFormatArgsJson = () => {
    const parsed = parseJsonObject(simArgsJson);
    if (!parsed.ok) {
      setSimArgsError(
        parsed.error === 'syntax' ? copy.jsonErrSyntax : copy.jsonErrNotObject,
      );
      return;
    }
    setSimArgsError(null);
    if (parsed.value) {
      setSimArgsJson(JSON.stringify(parsed.value, null, 2));
    }
  };

  const handleFormatPolicyJson = () => {
    const parsed = parseJsonObject(simApprovalPolicyJson);
    if (!parsed.ok) {
      setSimPolicyError(
        parsed.error === 'syntax' ? copy.jsonErrSyntax : copy.jsonErrNotObject,
      );
      return;
    }
    setSimPolicyError(null);
    if (parsed.value) {
      setSimApprovalPolicyJson(JSON.stringify(parsed.value, null, 2));
    }
  };

  const handleSimulate = async () => {
    const trimmedTool = simToolName.trim();
    let hasError = false;

    if (!trimmedTool) {
      setSimToolNameError(copy.simToolNameRequired);
      hasError = true;
    } else {
      setSimToolNameError(null);
    }

    const parsedArgs = parseJsonObject(simArgsJson);
    if (!parsedArgs.ok) {
      setSimArgsError(
        parsedArgs.error === 'syntax'
          ? copy.jsonErrSyntax
          : copy.jsonErrNotObject,
      );
      hasError = true;
    } else {
      setSimArgsError(null);
    }

    const parsedPolicy = parseJsonObject(simApprovalPolicyJson);
    if (!parsedPolicy.ok) {
      setSimPolicyError(
        parsedPolicy.error === 'syntax'
          ? copy.jsonErrSyntax
          : copy.jsonErrNotObject,
      );
      hasError = true;
    } else {
      setSimPolicyError(null);
    }

    if (hasError) return;

    setSimulating(true);
    setSimError(null);
    try {
      const payload: EvaluateEffectiveToolPermissionPayload = {
        toolName: trimmedTool,
        ...(simToolTier ? { toolTier: simToolTier } : {}),
        ...(parsedArgs.ok && parsedArgs.value ? { args: parsedArgs.value } : {}),
        ...(simRuleContentOverride.trim()
          ? { ruleContent: simRuleContentOverride.trim() }
          : {}),
        ...(simProjectId.trim() ? { projectId: simProjectId.trim() } : {}),
        ...(simEmployeeId.trim() ? { employeeId: simEmployeeId.trim() } : {}),
        ...(simEmployeeVersionId.trim()
          ? { employeeVersionId: simEmployeeVersionId.trim() }
          : {}),
        ...(simSessionId.trim() ? { sessionId: simSessionId.trim() } : {}),
        ...(parsedPolicy.ok && parsedPolicy.value
          ? { employeeApprovalPolicy: parsedPolicy.value }
          : {}),
        ...(simSessionKind.trim()
          ? { sessionKind: simSessionKind.trim() }
          : {}),
        writeRequiresApproval: simWriteRequiresApproval,
        allowDangerous: simAllowDangerous,
        dangerousRequiresApproval: simDangerousRequiresApproval,
      };
      const result = await toolPermissionsApi.evaluateEffective(payload);
      setSimResult(result);
    } catch (err) {
      setSimError(err);
      showApiError(err);
    } finally {
      setSimulating(false);
    }
  };

  // ── Table columns ───────────────────────────────────────────────────
  const renderBehaviorTag = (behavior: ToolPermissionBehavior) => {
    const meta = copy.behaviors[behavior];
    const icon =
      behavior === 'allow' ? (
        <CheckCircleOutlined aria-hidden />
      ) : behavior === 'ask' ? (
        <ExclamationCircleOutlined aria-hidden />
      ) : (
        <StopOutlined aria-hidden />
      );
    return (
      <Tag color={behaviorTagColor(behavior)} icon={icon}>
        {meta.label}
      </Tag>
    );
  };

  const renderConditionCell = (ruleContent: string | null | undefined) => {
    const kind = classifyRuleContent(ruleContent);
    if (kind === 'empty') {
      return (
        <Typography.Text type="secondary" italic>
          {copy.anyArgs}
        </Typography.Text>
      );
    }
    const text = (ruleContent ?? '').trim();
    const badgeColor =
      kind === 'json'
        ? 'green'
        : kind === 'invalid_json'
          ? 'warning'
          : kind === 'kv'
            ? 'blue'
            : 'default';
    const badgeLabel =
      kind === 'json'
        ? copy.condKindJson
        : kind === 'invalid_json'
          ? copy.condKindInvalidJson
          : kind === 'kv'
            ? copy.condKindKv
            : copy.condKindPattern;

    return (
      <Space size={6} wrap>
        <Tag color={badgeColor} style={{ marginInlineEnd: 0 }}>
          {badgeLabel}
        </Tag>
        <Tooltip title={text}>
          <Typography.Text
            code
            style={{
              maxWidth: 240,
              display: 'inline-block',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              verticalAlign: 'bottom',
            }}
          >
            {text}
          </Typography.Text>
        </Tooltip>
      </Space>
    );
  };

  const ruleColumns: ColumnsType<ToolPermissionRuleView> = [
    {
      title: copy.colScope,
      dataIndex: 'scopeType',
      width: 190,
      render: (scopeType: ToolPermissionScopeType, row) => {
        const resolvedName = resolveScopeDisplayName(scopeType, row.scopeId);
        return (
          <Space orientation="vertical" size={2}>
            <Tag color={scopeTagColor(scopeType)} style={{ marginInlineEnd: 0 }}>
              {copy.scopes[scopeType]}
            </Tag>
            {row.scopeId && (
              <Tooltip title={row.scopeId}>
                <Typography.Text
                  type="secondary"
                  style={{ fontSize: 12, fontFamily: 'monospace' }}
                >
                  {resolvedName
                    ? `${resolvedName} · ${shortId(row.scopeId)}`
                    : shortId(row.scopeId)}
                </Typography.Text>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: copy.colToolPattern,
      dataIndex: 'toolPattern',
      width: 190,
      render: (pattern: string) => (
        <Typography.Text code strong>
          {pattern}
        </Typography.Text>
      ),
    },
    {
      title: copy.colRuleContent,
      dataIndex: 'ruleContent',
      render: (content: string | null) => renderConditionCell(content),
    },
    {
      title: copy.colBehavior,
      dataIndex: 'behavior',
      width: 132,
      render: (behavior: ToolPermissionBehavior) => renderBehaviorTag(behavior),
    },
    {
      title: copy.colPriority,
      dataIndex: 'priority',
      width: 96,
      align: 'right',
      sorter: (a, b) => a.priority - b.priority,
      render: (priority: number) => (
        <Typography.Text style={{ fontFamily: 'monospace' }} strong>
          {priority}
        </Typography.Text>
      ),
    },
    {
      title: copy.colEnabled,
      dataIndex: 'enabled',
      width: 84,
      align: 'center',
      render: (enabled: boolean, row) => (
        <Tooltip title={isAdmin ? undefined : copy.adminOnlyTip}>
          <Switch
            size="small"
            checked={enabled}
            disabled={!isAdmin}
            loading={Boolean(togglingIds[row.id])}
            onChange={(next) => {
              void handleToggleEnabled(row, next);
            }}
          />
        </Tooltip>
      ),
    },
    {
      title: copy.colMeta,
      dataIndex: 'updatedAt',
      width: 170,
      render: (updatedAt: string, row) => (
        <Space orientation="vertical" size={0}>
          <Typography.Text style={{ fontSize: 12 }}>
            {formatDateTime(updatedAt)}
          </Typography.Text>
          {row.createdBy && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {row.createdBy}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: copy.colActions,
      key: 'actions',
      width: 210,
      fixed: 'right',
      render: (_, row) => (
        <Space size={4} wrap>
          <Button
            type="link"
            size="small"
            icon={<ExperimentOutlined aria-hidden />}
            onClick={() => loadRuleIntoSimulator(row)}
          >
            {copy.actionSimulate}
          </Button>
          {isAdmin && (
            <>
              <Button
                type="link"
                size="small"
                icon={<EditOutlined aria-hidden />}
                onClick={() => openEditModal(row)}
              >
                {copy.actionEdit}
              </Button>
              <Button
                type="link"
                size="small"
                danger
                loading={deletingId === row.id}
                icon={<DeleteOutlined aria-hidden />}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: copy.deleteConfirmTitle,
                    description: copy.deleteConfirmDesc(
                      row.toolPattern,
                      copy.behaviors[row.behavior].label,
                    ),
                    okText: copy.deleteOk,
                    cancelText: copy.cancel,
                    event,
                  }).then((ok) => {
                    if (ok) handleDeleteRule(row);
                  });
                }}
              >
                {copy.actionDelete}
              </Button>
            </>
          )}
        </Space>
      ),
    },
  ];

  const effectiveRuleColumns: ColumnsType<EffectiveRuleCandidate> = [
    {
      title: copy.colOrder,
      key: 'rank',
      width: 108,
      render: (_, row, idx) => {
        const isWinner =
          Boolean(simResult?.toolPermission.matched) &&
          ((row.id && simResult?.toolPermission.ruleId === row.id) ||
            (!simResult?.toolPermission.ruleId && idx === 0));
        return (
          <Space size={4}>
            <Typography.Text strong>#{idx + 1}</Typography.Text>
            {isWinner && <Tag color="blue">{copy.effectiveRuleWinner}</Tag>}
          </Space>
        );
      },
    },
    {
      title: copy.colScope,
      dataIndex: 'scopeType',
      width: 130,
      render: (scopeType: ToolPermissionEvalScopeType, row) => (
        <Space orientation="vertical" size={0}>
          <Tag color={scopeTagColor(scopeType)} style={{ marginInlineEnd: 0 }}>
            {copy.scopes[scopeType] ?? scopeType}
          </Tag>
          {row.scopeId && (
            <Tooltip title={row.scopeId}>
              <Typography.Text
                type="secondary"
                style={{ fontSize: 11, fontFamily: 'monospace' }}
              >
                {resolveScopeDisplayName(scopeType, row.scopeId) ??
                  shortId(row.scopeId)}
              </Typography.Text>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: copy.colRuleName,
      dataIndex: 'toolPattern',
      render: (pattern: string, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={6} wrap>
            <Typography.Text code>{pattern}</Typography.Text>
            {row.name && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {row.name}
              </Typography.Text>
            )}
          </Space>
          {row.ruleContent ? renderConditionCell(row.ruleContent) : null}
        </Space>
      ),
    },
    {
      title: copy.colBehavior,
      dataIndex: 'behavior',
      width: 120,
      render: (behavior: ToolPermissionBehavior) => renderBehaviorTag(behavior),
    },
    {
      title: copy.colPriority,
      dataIndex: 'priority',
      width: 78,
      align: 'right',
      render: (priority?: number | null) => (
        <Typography.Text style={{ fontFamily: 'monospace' }}>
          {priority ?? 0}
        </Typography.Text>
      ),
    },
  ];

  // ── Verdict banner palette from AntD theme tokens ───────────────────
  const verdictVisual = useMemo(() => {
    if (!simResult) return null;
    if (simResult.finalEffect === 'allow') {
      return {
        bg: token.colorSuccessBg,
        border: token.colorSuccessBorder,
        accent: token.colorSuccess,
        icon: (
          <CheckCircleFilled
            style={{ fontSize: 28, color: token.colorSuccess }}
            aria-hidden
          />
        ),
        label: copy.verdictActions.allow,
      };
    }
    if (simResult.finalEffect === 'ask') {
      return {
        bg: token.colorWarningBg,
        border: token.colorWarningBorder,
        accent: token.colorWarning,
        icon: (
          <ExclamationCircleFilled
            style={{ fontSize: 28, color: token.colorWarning }}
            aria-hidden
          />
        ),
        label: copy.verdictActions.ask,
      };
    }
    return {
      bg: token.colorErrorBg,
      border: token.colorErrorBorder,
      accent: token.colorError,
      icon: (
        <CloseCircleFilled
          style={{ fontSize: 28, color: token.colorError }}
          aria-hidden
        />
      ),
      label: copy.verdictActions.deny,
    };
  }, [simResult, token, copy.verdictActions]);

  const activeAdvancedCount =
    (simEmployeeVersionId.trim() ? 1 : 0) +
    (simSessionId.trim() ? 1 : 0) +
    (simSessionKind.trim() ? 1 : 0) +
    (simRuleContentOverride.trim() ? 1 : 0) +
    (simWriteRequiresApproval ? 1 : 0) +
    (simAllowDangerous ? 1 : 0) +
    (!simDangerousRequiresApproval ? 1 : 0);

  const modalContentKind = classifyRuleContent(watchedRuleContent);

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {/* Header & Overview */}
      <Card>
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <Space orientation="vertical" size={4} style={{ flex: 1, minWidth: 260 }}>
              <Space align="center" size={8}>
                <SafetyCertificateOutlined
                  style={{ fontSize: 18, color: token.colorPrimary }}
                  aria-hidden
                />
                <Typography.Title level={5} style={{ margin: 0 }}>
                  {copy.panelTitle}
                </Typography.Title>
              </Space>
              <Typography.Text type="secondary">{copy.panelDesc}</Typography.Text>
            </Space>
            <Space wrap>
              <Button
                icon={<ReloadOutlined aria-hidden />}
                loading={loading}
                onClick={() => {
                  void loadRules();
                }}
              >
                {copy.refresh}
              </Button>
              <Tooltip title={isAdmin ? undefined : copy.adminOnlyTip}>
                <Button
                  type="primary"
                  icon={<PlusOutlined aria-hidden />}
                  disabled={!isAdmin}
                  onClick={openCreateModal}
                >
                  {copy.createRule}
                </Button>
              </Tooltip>
            </Space>
          </div>

          <Alert
            type="info"
            showIcon
            icon={<InfoCircleOutlined aria-hidden />}
            title={copy.precedenceHint}
          />

          {!isAdmin && (
            <Alert
              type="warning"
              showIcon
              title={copy.readonlyNoticeTitle}
              description={copy.readonlyNoticeDesc}
            />
          )}

          {/* Compact stats bar */}
          <Space size={8} wrap>
            <Tag color="default">
              {copy.statTotal}: <strong>{stats.total}</strong>
            </Tag>
            <Tag color="blue">
              {copy.statEnabled}: <strong>{stats.enabledCount}</strong>
            </Tag>
            <Tag color="success">
              {copy.statAllow}: <strong>{stats.allowCount}</strong>
            </Tag>
            <Tag color="warning">
              {copy.statAsk}: <strong>{stats.askCount}</strong>
            </Tag>
            <Tag color="error">
              {copy.statDeny}: <strong>{stats.denyCount}</strong>
            </Tag>
          </Space>
        </Space>
      </Card>

      {/* Section 1: Rules Management Table */}
      <Card
        title={
          <Space size={8}>
            <span>{copy.rulesCardTitle}</span>
            <Badge
              count={filteredRules.length}
              showZero
              color={token.colorPrimary}
            />
          </Space>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {/* Filter toolbar */}
          <div
            style={{
              display: 'flex',
              gap: 10,
              flexWrap: 'wrap',
              alignItems: 'center',
            }}
          >
            <Segmented<ScopeFilterValue>
              value={scopeFilter}
              onChange={(val) => {
                setScopeFilter(val);
                if (val === 'global') setScopeIdFilter('');
              }}
              options={[
                { label: copy.filterScopeAll, value: 'all' },
                { label: copy.scopes.global, value: 'global' },
                { label: copy.scopes.project, value: 'project' },
                { label: copy.scopes.employee, value: 'employee' },
              ]}
            />

            {scopeFilter !== 'global' && (
              <AutoComplete
                allowClear
                style={{ minWidth: 220, flex: '0 1 260px' }}
                value={scopeIdFilter}
                onChange={setScopeIdFilter}
                placeholder={copy.filterScopeIdPlaceholder}
                options={
                  scopeFilter === 'project'
                    ? projectOptions
                    : scopeFilter === 'employee'
                      ? employeeOptions
                      : [...projectOptions, ...employeeOptions]
                }
                filterOption={(input, option) => {
                  const q = input.toLowerCase();
                  return (
                    String(option?.value ?? '')
                      .toLowerCase()
                      .includes(q) ||
                    String(option?.label ?? '')
                      .toLowerCase()
                      .includes(q)
                  );
                }}
              />
            )}

            <Select<EnabledFilterValue>
              value={enabledFilter}
              onChange={setEnabledFilter}
              style={{ width: 132 }}
              options={[
                { label: copy.filterEnabledAll, value: 'all' },
                { label: copy.filterEnabledOnly, value: 'enabled' },
                { label: copy.filterDisabledOnly, value: 'disabled' },
              ]}
            />

            <Input
              allowClear
              prefix={<SearchOutlined aria-hidden />}
              placeholder={copy.filterKeywordPlaceholder}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              style={{ flex: '1 1 220px', minWidth: 200 }}
            />

            {hasActiveFilters && (
              <Button
                icon={<UndoOutlined aria-hidden />}
                onClick={handleResetFilters}
              >
                {copy.resetFilters}
              </Button>
            )}
          </div>

          {loadError ? (
            <StateError
              error={loadError}
              title={copy.loadFailTitle}
              onRetry={() => {
                void loadRules();
              }}
            />
          ) : loading && rules.length === 0 ? (
            <Skeleton active paragraph={{ rows: 5 }} />
          ) : filteredRules.length === 0 ? (
            <Empty
              description={
                hasActiveFilters ? copy.emptyFiltered : copy.emptyNoRules
              }
            >
              {hasActiveFilters ? (
                <Button onClick={handleResetFilters}>{copy.resetFilters}</Button>
              ) : isAdmin ? (
                <Button
                  type="primary"
                  icon={<PlusOutlined aria-hidden />}
                  onClick={openCreateModal}
                >
                  {copy.createFirstRule}
                </Button>
              ) : null}
            </Empty>
          ) : (
            <Table<ToolPermissionRuleView>
              rowKey="id"
              size="middle"
              loading={loading}
              columns={ruleColumns}
              dataSource={filteredRules}
              scroll={{ x: 'max-content' }}
              pagination={{
                pageSize: 10,
                showSizeChanger: true,
                hideOnSinglePage: filteredRules.length <= 10,
              }}
            />
          )}
        </Space>
      </Card>

      {/* Section 2: Effective Policy Simulator */}
      <div ref={simulatorRef}>
        <Card
          title={
            <Space size={8}>
              <ExperimentOutlined
                style={{ color: token.colorPrimary }}
                aria-hidden
              />
              <span>{copy.simCardTitle}</span>
            </Space>
          }
          extra={
            <Space size={6} wrap>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {copy.simPresetsLabel}
              </Typography.Text>
              <Button
                size="small"
                onClick={() => applySimulatorPreset('write_override')}
              >
                {copy.simPresetWriteOverride}
              </Button>
              <Button
                size="small"
                onClick={() => applySimulatorPreset('prod_deny')}
              >
                {copy.simPresetProdDeny}
              </Button>
              <Button
                size="small"
                onClick={() => applySimulatorPreset('hard_boundary')}
              >
                {copy.simPresetHardBoundary}
              </Button>
            </Space>
          }
        >
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            <Typography.Text type="secondary">
              {copy.simCardDesc}
            </Typography.Text>

            <Row gutter={[16, 16]}>
              {/* Left Column: Simulator Inputs */}
              <Col xs={24} xl={11}>
                <Space
                  orientation="vertical"
                  size={12}
                  style={{ width: '100%' }}
                >
                  <Row gutter={[12, 12]}>
                    <Col xs={24} sm={14}>
                      <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                        {copy.simToolNameLabel} *
                      </Typography.Text>
                      <AutoComplete
                        style={{ width: '100%' }}
                        value={simToolName}
                        status={simToolNameError ? 'error' : undefined}
                        onChange={(val) => {
                          setSimToolName(val);
                          if (simToolNameError) setSimToolNameError(null);
                        }}
                        placeholder={copy.simToolNamePh}
                        options={toolNameOptions}
                        filterOption={(input, option) =>
                          String(option?.value ?? '')
                            .toLowerCase()
                            .includes(input.toLowerCase())
                        }
                      />
                      {simToolNameError && (
                        <Typography.Text
                          type="danger"
                          style={{ fontSize: 12, display: 'block', marginTop: 4 }}
                        >
                          {simToolNameError}
                        </Typography.Text>
                      )}
                    </Col>
                    <Col xs={24} sm={10}>
                      <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                        {copy.simToolTierLabel}
                      </Typography.Text>
                      <Select<ToolPermissionTier | ''>
                        style={{ width: '100%' }}
                        value={simToolTier}
                        onChange={setSimToolTier}
                        options={[
                          { label: copy.simToolTierAuto, value: '' },
                          ...TOOL_PERMISSION_TIERS.map((tier) => ({
                            label: copy.tiers[tier],
                            value: tier,
                          })),
                        ]}
                      />
                    </Col>
                  </Row>

                  <Row gutter={[12, 12]}>
                    <Col xs={24} sm={12}>
                      <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                        {copy.simProjectIdLabel}
                      </Typography.Text>
                      <AutoComplete
                        allowClear
                        style={{ width: '100%' }}
                        value={simProjectId}
                        onChange={setSimProjectId}
                        placeholder={copy.simProjectIdPh}
                        options={projectOptions}
                        filterOption={(input, option) => {
                          const q = input.toLowerCase();
                          return (
                            String(option?.value ?? '')
                              .toLowerCase()
                              .includes(q) ||
                            String(option?.label ?? '')
                              .toLowerCase()
                              .includes(q)
                          );
                        }}
                      />
                    </Col>
                    <Col xs={24} sm={12}>
                      <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                        {copy.simEmployeeIdLabel}
                      </Typography.Text>
                      <AutoComplete
                        allowClear
                        style={{ width: '100%' }}
                        value={simEmployeeId}
                        onChange={setSimEmployeeId}
                        placeholder={copy.simEmployeeIdPh}
                        options={employeeOptions}
                        filterOption={(input, option) => {
                          const q = input.toLowerCase();
                          return (
                            String(option?.value ?? '')
                              .toLowerCase()
                              .includes(q) ||
                            String(option?.label ?? '')
                              .toLowerCase()
                              .includes(q)
                          );
                        }}
                      />
                    </Col>
                  </Row>

                  {/* Tool Args JSON */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 4,
                      }}
                    >
                      <Typography.Text strong>
                        {copy.simArgsLabel}
                      </Typography.Text>
                      <Button
                        type="link"
                        size="small"
                        icon={<FormatPainterOutlined aria-hidden />}
                        onClick={handleFormatArgsJson}
                        style={{ paddingInline: 4 }}
                      >
                        {copy.formatJson}
                      </Button>
                    </div>
                    <Input.TextArea
                      rows={3}
                      value={simArgsJson}
                      status={simArgsError ? 'error' : undefined}
                      onChange={(e) => {
                        setSimArgsJson(e.target.value);
                        if (simArgsError) setSimArgsError(null);
                      }}
                      placeholder={copy.simArgsPh}
                      style={{ fontFamily: 'monospace', fontSize: 12 }}
                    />
                    {simArgsError && (
                      <Typography.Text
                        type="danger"
                        style={{ fontSize: 12, display: 'block', marginTop: 4 }}
                      >
                        {simArgsError}
                      </Typography.Text>
                    )}
                  </div>

                  {/* Employee approvalPolicy JSON */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                        marginBottom: 4,
                      }}
                    >
                      <Typography.Text strong>
                        {copy.simApprovalPolicyLabel}
                      </Typography.Text>
                      <Space size={4} wrap>
                        <Button
                          type="link"
                          size="small"
                          style={{ paddingInline: 4 }}
                          onClick={() => {
                            const tool = simToolName.trim() || 'trigger_task';
                            setSimApprovalPolicyJson(
                              JSON.stringify(
                                { tools: { [tool]: 'allow' } },
                                null,
                                2,
                              ),
                            );
                            setSimPolicyError(null);
                          }}
                        >
                          {copy.simPolicyTemplateAllow}
                        </Button>
                        <Button
                          type="link"
                          size="small"
                          style={{ paddingInline: 4 }}
                          onClick={() => {
                            setSimApprovalPolicyJson(
                              JSON.stringify(
                                { groups: { write: 'ask' } },
                                null,
                                2,
                              ),
                            );
                            setSimPolicyError(null);
                          }}
                        >
                          {copy.simPolicyTemplateAskWrite}
                        </Button>
                        <Button
                          type="link"
                          size="small"
                          style={{ paddingInline: 4 }}
                          onClick={() => {
                            const tool = simToolName.trim() || 'deploy_*';
                            setSimApprovalPolicyJson(
                              JSON.stringify(
                                {
                                  rules: [
                                    {
                                      name: isZh
                                        ? '生产环境拒绝'
                                        : 'Deny prod args',
                                      toolPattern: tool,
                                      ruleContent: '{"env":"prod"}',
                                      effect: 'deny',
                                      priority: 100,
                                    },
                                  ],
                                },
                                null,
                                2,
                              ),
                            );
                            setSimPolicyError(null);
                          }}
                        >
                          {copy.simPolicyTemplateDenyProd}
                        </Button>
                        <Button
                          type="link"
                          size="small"
                          icon={<FormatPainterOutlined aria-hidden />}
                          style={{ paddingInline: 4 }}
                          onClick={handleFormatPolicyJson}
                        >
                          {copy.formatJson}
                        </Button>
                        {simApprovalPolicyJson.trim() && (
                          <Button
                            type="link"
                            size="small"
                            danger
                            style={{ paddingInline: 4 }}
                            onClick={() => {
                              setSimApprovalPolicyJson('');
                              setSimPolicyError(null);
                            }}
                          >
                            {copy.simPolicyTemplateClear}
                          </Button>
                        )}
                      </Space>
                    </div>
                    <Input.TextArea
                      rows={5}
                      value={simApprovalPolicyJson}
                      status={simPolicyError ? 'error' : undefined}
                      onChange={(e) => {
                        setSimApprovalPolicyJson(e.target.value);
                        if (simPolicyError) setSimPolicyError(null);
                      }}
                      placeholder={copy.simApprovalPolicyPh}
                      style={{ fontFamily: 'monospace', fontSize: 12 }}
                    />
                    {simPolicyError && (
                      <Typography.Text
                        type="danger"
                        style={{ fontSize: 12, display: 'block', marginTop: 4 }}
                      >
                        {simPolicyError}
                      </Typography.Text>
                    )}
                  </div>

                  {/* Advanced Boundary & Session Context */}
                  <Collapse
                    size="small"
                    items={[
                      {
                        key: 'advanced',
                        label: (
                          <Space size={8}>
                            <SlidersOutlined aria-hidden />
                            <span>{copy.simAdvancedTitle}</span>
                            {activeAdvancedCount > 0 && (
                              <Badge
                                count={activeAdvancedCount}
                                color={token.colorPrimary}
                              />
                            )}
                          </Space>
                        ),
                        children: (
                          <Space
                            orientation="vertical"
                            size={10}
                            style={{ width: '100%' }}
                          >
                            <Row gutter={[12, 10]}>
                              <Col xs={24} sm={12}>
                                <Typography.Text
                                  type="secondary"
                                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                                >
                                  {copy.simEmployeeVersionIdLabel}
                                </Typography.Text>
                                <Input
                                  allowClear
                                  size="small"
                                  value={simEmployeeVersionId}
                                  onChange={(e) =>
                                    setSimEmployeeVersionId(e.target.value)
                                  }
                                  placeholder={copy.simEmployeeVersionIdPh}
                                />
                              </Col>
                              <Col xs={24} sm={12}>
                                <Typography.Text
                                  type="secondary"
                                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                                >
                                  {copy.simSessionIdLabel}
                                </Typography.Text>
                                <Input
                                  allowClear
                                  size="small"
                                  value={simSessionId}
                                  onChange={(e) =>
                                    setSimSessionId(e.target.value)
                                  }
                                  placeholder={copy.simSessionIdPh}
                                />
                              </Col>
                              <Col xs={24} sm={12}>
                                <Typography.Text
                                  type="secondary"
                                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                                >
                                  {copy.simSessionKindLabel}
                                </Typography.Text>
                                <Select
                                  allowClear
                                  size="small"
                                  style={{ width: '100%' }}
                                  value={simSessionKind || undefined}
                                  onChange={(val) =>
                                    setSimSessionKind(val ?? '')
                                  }
                                  placeholder={copy.simSessionKindPh}
                                  options={TOOL_PERMISSION_SESSION_KINDS.map(
                                    (kind) => ({ label: kind, value: kind }),
                                  )}
                                />
                              </Col>
                              <Col xs={24} sm={12}>
                                <Typography.Text
                                  type="secondary"
                                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                                >
                                  {copy.simRuleContentOverrideLabel}
                                </Typography.Text>
                                <Input
                                  allowClear
                                  size="small"
                                  value={simRuleContentOverride}
                                  onChange={(e) =>
                                    setSimRuleContentOverride(e.target.value)
                                  }
                                  placeholder={copy.simRuleContentOverridePh}
                                />
                              </Col>
                            </Row>
                            <Divider style={{ margin: '4px 0' }} />
                            <Space orientation="vertical" size={8}>
                              <Space size={8}>
                                <Switch
                                  size="small"
                                  checked={simWriteRequiresApproval}
                                  onChange={setSimWriteRequiresApproval}
                                />
                                <Typography.Text style={{ fontSize: 13 }}>
                                  {copy.simWriteRequiresApproval}
                                </Typography.Text>
                              </Space>
                              <Space size={8}>
                                <Switch
                                  size="small"
                                  checked={simAllowDangerous}
                                  onChange={setSimAllowDangerous}
                                />
                                <Typography.Text style={{ fontSize: 13 }}>
                                  {copy.simAllowDangerous}
                                </Typography.Text>
                              </Space>
                              <Space size={8}>
                                <Switch
                                  size="small"
                                  checked={simDangerousRequiresApproval}
                                  onChange={setSimDangerousRequiresApproval}
                                />
                                <Typography.Text style={{ fontSize: 13 }}>
                                  {copy.simDangerousRequiresApproval}
                                </Typography.Text>
                              </Space>
                            </Space>
                          </Space>
                        ),
                      },
                    ]}
                  />

                  <Space wrap>
                    <Button
                      type="primary"
                      size="large"
                      icon={<PlayCircleOutlined aria-hidden />}
                      loading={simulating}
                      onClick={() => {
                        void handleSimulate();
                      }}
                    >
                      {copy.simRunBtn}
                    </Button>
                    <Button
                      size="large"
                      icon={<UndoOutlined aria-hidden />}
                      disabled={simulating}
                      onClick={handleResetSimulator}
                    >
                      {copy.simResetBtn}
                    </Button>
                  </Space>
                </Space>
              </Col>

              {/* Right Column: Verdict & Trace */}
              <Col xs={24} xl={13}>
                {simError ? (
                  <StateError
                    error={simError}
                    title={copy.simFailTitle}
                    onRetry={() => {
                      void handleSimulate();
                    }}
                  />
                ) : !simResult || !verdictVisual ? (
                  <div
                    style={{
                      minHeight: 320,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      border: `1px dashed ${token.colorBorder}`,
                      borderRadius: token.borderRadiusLG,
                      padding: 24,
                      background: token.colorFillAlter,
                    }}
                  >
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        <Space orientation="vertical" size={4}>
                          <Typography.Text strong>
                            {copy.simEmptyTitle}
                          </Typography.Text>
                          <Typography.Text
                            type="secondary"
                            style={{ fontSize: 12 }}
                          >
                            {copy.simEmptyDesc}
                          </Typography.Text>
                        </Space>
                      }
                    />
                  </div>
                ) : (
                  <Space
                    orientation="vertical"
                    size={14}
                    style={{ width: '100%' }}
                  >
                    {/* Hero Verdict Banner */}
                    <div
                      style={{
                        background: verdictVisual.bg,
                        border: `1px solid ${verdictVisual.border}`,
                        borderRadius: token.borderRadiusLG,
                        padding: 16,
                      }}
                    >
                      <Space
                        orientation="vertical"
                        size={10}
                        style={{ width: '100%' }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                            flexWrap: 'wrap',
                          }}
                        >
                          <Space size={12} align="center">
                            {verdictVisual.icon}
                            <div>
                              <Typography.Text
                                type="secondary"
                                style={{ fontSize: 12, display: 'block' }}
                              >
                                {copy.verdictTitle} ·{' '}
                                <Typography.Text code>
                                  {simResult.toolName}
                                </Typography.Text>
                              </Typography.Text>
                              <Typography.Title
                                level={4}
                                style={{
                                  margin: 0,
                                  color: verdictVisual.accent,
                                }}
                              >
                                {verdictVisual.label}
                              </Typography.Title>
                            </div>
                          </Space>

                          <Space size={6} wrap>
                            <Tag
                              color={decidedByTagColor(simResult.decidedBy)}
                              style={{ fontSize: 13, padding: '2px 10px' }}
                            >
                              {copy.decidedByLabel}:{' '}
                              <strong>
                                {copy.decidedByMap[simResult.decidedBy]}
                              </strong>
                            </Tag>

                            <Tag
                              color={
                                simResult.overrodeBoundaryApproval
                                  ? 'cyan'
                                  : 'default'
                              }
                              icon={
                                simResult.overrodeBoundaryApproval ? (
                                  <ThunderboltOutlined aria-hidden />
                                ) : undefined
                              }
                              style={{ fontSize: 12, padding: '2px 8px' }}
                            >
                              {simResult.overrodeBoundaryApproval
                                ? copy.overrideGateYes
                                : copy.overrideGateNo}
                            </Tag>

                            {simResult.hardConstraint && (
                              <Tag
                                color="red"
                                icon={<StopOutlined aria-hidden />}
                                style={{ fontSize: 12, padding: '2px 8px' }}
                              >
                                {copy.hardConstraintLabel}:{' '}
                                {copy.hardConstraints[
                                  simResult.hardConstraint
                                ] ?? simResult.hardConstraint}{' '}
                                ({simResult.hardConstraint})
                              </Tag>
                            )}
                          </Space>
                        </div>

                        <div
                          style={{
                            background: token.colorBgContainer,
                            border: `1px solid ${token.colorBorderSecondary}`,
                            borderRadius: token.borderRadius,
                            padding: '10px 12px',
                          }}
                        >
                          <Typography.Text
                            type="secondary"
                            style={{ fontSize: 12, display: 'block', marginBottom: 2 }}
                          >
                            {copy.verdictReasonLabel}
                          </Typography.Text>
                          <Typography.Text strong>
                            {simResult.reason}
                          </Typography.Text>
                        </div>
                      </Space>
                    </div>

                    {/* Two-Layer Evaluation Breakdown */}
                    <Row gutter={[12, 12]}>
                      <Col xs={24} md={12}>
                        <Card
                          size="small"
                          title={
                            <Space size={6}>
                              <span>{copy.layerToolPermTitle}</span>
                              <Tag
                                color={
                                  simResult.toolPermission.matched
                                    ? 'blue'
                                    : 'default'
                                }
                              >
                                {simResult.toolPermission.matched
                                  ? copy.layerHit
                                  : copy.layerMiss}
                              </Tag>
                            </Space>
                          }
                        >
                          <Descriptions
                            size="small"
                            column={1}
                            colon={false}
                            styles={{
                              label: { width: 96, color: token.colorTextSecondary },
                            }}
                          >
                            <Descriptions.Item label={copy.layerEffect}>
                              {simResult.toolPermission.effect ? (
                                renderBehaviorTag(
                                  simResult.toolPermission.effect,
                                )
                              ) : (
                                <Tag>{copy.behaviorDefault}</Tag>
                              )}
                            </Descriptions.Item>
                            <Descriptions.Item label={copy.layerWinningRule}>
                              {simResult.toolPermission.ruleName ? (
                                <Typography.Text code>
                                  {simResult.toolPermission.ruleName}
                                </Typography.Text>
                              ) : (
                                <Typography.Text type="secondary">
                                  {copy.none}
                                </Typography.Text>
                              )}
                            </Descriptions.Item>
                            <Descriptions.Item label={copy.layerMatchedScope}>
                              {simResult.toolPermission.matchedScopeType ? (
                                <Space size={6}>
                                  <Tag
                                    color={scopeTagColor(
                                      simResult.toolPermission.matchedScopeType,
                                    )}
                                  >
                                    {
                                      copy.scopes[
                                        simResult.toolPermission
                                          .matchedScopeType
                                      ]
                                    }
                                  </Tag>
                                  {simResult.toolPermission.matchedPriority !==
                                    null && (
                                    <Typography.Text
                                      type="secondary"
                                      style={{ fontSize: 12 }}
                                    >
                                      P={simResult.toolPermission.matchedPriority}
                                    </Typography.Text>
                                  )}
                                </Space>
                              ) : (
                                <Typography.Text type="secondary">
                                  {copy.none}
                                </Typography.Text>
                              )}
                            </Descriptions.Item>
                            <Descriptions.Item label={copy.layerCandidateCount}>
                              <Typography.Text strong>
                                {simResult.toolPermission.effectiveRuleCount}
                              </Typography.Text>
                            </Descriptions.Item>
                            <Descriptions.Item label={copy.layerReason}>
                              <Typography.Text style={{ fontSize: 12 }}>
                                {simResult.toolPermission.reason}
                              </Typography.Text>
                            </Descriptions.Item>
                          </Descriptions>
                        </Card>
                      </Col>

                      <Col xs={24} md={12}>
                        <Card
                          size="small"
                          title={
                            <Space size={6}>
                              <span>{copy.layerEmpPolicyTitle}</span>
                              <Tag
                                color={
                                  simResult.employeeApprovalPolicy.matched
                                    ? 'purple'
                                    : 'default'
                                }
                              >
                                {simResult.employeeApprovalPolicy.matched
                                  ? copy.layerHit
                                  : copy.layerMiss}
                              </Tag>
                            </Space>
                          }
                        >
                          <Descriptions
                            size="small"
                            column={1}
                            colon={false}
                            styles={{
                              label: { width: 96, color: token.colorTextSecondary },
                            }}
                          >
                            <Descriptions.Item label={copy.layerEffect}>
                              {simResult.employeeApprovalPolicy.effect ? (
                                renderBehaviorTag(
                                  simResult.employeeApprovalPolicy.effect,
                                )
                              ) : (
                                <Typography.Text type="secondary">
                                  {copy.none}
                                </Typography.Text>
                              )}
                            </Descriptions.Item>
                            <Descriptions.Item label={copy.layerPolicySource}>
                              {simResult.employeeApprovalPolicy.source ? (
                                <Tag color="purple">
                                  {copy.policySources[
                                    simResult.employeeApprovalPolicy.source
                                  ] ?? simResult.employeeApprovalPolicy.source}
                                </Tag>
                              ) : (
                                <Typography.Text type="secondary">
                                  {copy.none}
                                </Typography.Text>
                              )}
                            </Descriptions.Item>
                            <Descriptions.Item label={copy.layerMatchedKey}>
                              {simResult.employeeApprovalPolicy.matchedKey ? (
                                <Typography.Text code>
                                  {simResult.employeeApprovalPolicy.matchedKey}
                                </Typography.Text>
                              ) : (
                                <Typography.Text type="secondary">
                                  {copy.none}
                                </Typography.Text>
                              )}
                            </Descriptions.Item>
                            <Descriptions.Item label={copy.layerEmpVersion}>
                              {simResult.employeeApprovalPolicy
                                .employeeVersionId ? (
                                <Tooltip
                                  title={
                                    simResult.employeeApprovalPolicy
                                      .employeeVersionId
                                  }
                                >
                                  <Typography.Text
                                    code
                                    style={{ fontSize: 12 }}
                                  >
                                    {shortId(
                                      simResult.employeeApprovalPolicy
                                        .employeeVersionId,
                                    )}
                                  </Typography.Text>
                                </Tooltip>
                              ) : (
                                <Typography.Text type="secondary">
                                  {copy.none}
                                </Typography.Text>
                              )}
                            </Descriptions.Item>
                            <Descriptions.Item label={copy.layerReason}>
                              <Typography.Text style={{ fontSize: 12 }}>
                                {simResult.employeeApprovalPolicy.reason}
                              </Typography.Text>
                            </Descriptions.Item>
                          </Descriptions>
                        </Card>
                      </Col>
                    </Row>

                    {/* Effective Candidate Rules Trace */}
                    <Card
                      size="small"
                      title={
                        <Space size={8}>
                          <span>{copy.effectiveRulesTitle}</span>
                          <Badge
                            count={simResult.effectiveRules.length}
                            showZero
                            color={
                              simResult.effectiveRules.length > 0
                                ? token.colorPrimary
                                : token.colorTextQuaternary
                            }
                          />
                        </Space>
                      }
                    >
                      {simResult.effectiveRules.length === 0 ? (
                        <Typography.Text type="secondary">
                          {copy.effectiveRulesEmpty}
                        </Typography.Text>
                      ) : (
                        <Table<EffectiveRuleCandidate>
                          size="small"
                          rowKey={(r, idx) =>
                            r.id ?? `${r.scopeType}-${r.toolPattern}-${idx}`
                          }
                          columns={effectiveRuleColumns}
                          dataSource={simResult.effectiveRules}
                          pagination={false}
                          scroll={{ x: 'max-content' }}
                        />
                      )}
                    </Card>
                  </Space>
                )}
              </Col>
            </Row>
          </Space>
        </Card>
      </div>

      {/* Create / Edit Rule Modal */}
      <Modal
        open={modalOpen}
        title={editingRule ? copy.modalEditTitle : copy.modalCreateTitle}
        okText={copy.modalSave}
        cancelText={copy.cancel}
        confirmLoading={savingRule}
        destroyOnHidden
        width={600}
        onOk={() => {
          void handleSaveRule();
        }}
        onCancel={() => {
          setModalOpen(false);
          setEditingRule(null);
        }}
      >
        <Form<RuleFormValues>
          form={ruleForm}
          layout="vertical"
          style={{ marginTop: 12 }}
        >
          <Form.Item
            name="scopeType"
            label={copy.fieldScopeType}
            rules={[{ required: true }]}
          >
            <Radio.Group
              optionType="button"
              buttonStyle="solid"
              onChange={(e) => {
                if (e.target.value === 'global') {
                  ruleForm.setFieldValue('scopeId', '');
                }
              }}
              options={TOOL_PERMISSION_SCOPE_TYPES.map((st) => ({
                label: copy.scopes[st],
                value: st,
              }))}
            />
          </Form.Item>

          {watchedScopeType && watchedScopeType !== 'global' && (
            <Form.Item
              name="scopeId"
              label={copy.fieldScopeId}
              rules={[
                {
                  validator: async (_, value: string | undefined) => {
                    const trimmed = (value ?? '').trim();
                    if (!trimmed) {
                      throw new Error(copy.fieldScopeIdRequired);
                    }
                    if (trimmed.length > TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH) {
                      throw new Error(copy.fieldScopeIdMax);
                    }
                  },
                },
              ]}
            >
              <AutoComplete
                allowClear
                placeholder={
                  watchedScopeType === 'project'
                    ? copy.fieldScopeIdProjectPh
                    : copy.fieldScopeIdEmployeePh
                }
                options={
                  watchedScopeType === 'project'
                    ? projectOptions
                    : employeeOptions
                }
                filterOption={(input, option) => {
                  const q = input.toLowerCase();
                  return (
                    String(option?.value ?? '')
                      .toLowerCase()
                      .includes(q) ||
                    String(option?.label ?? '')
                      .toLowerCase()
                      .includes(q)
                  );
                }}
              />
            </Form.Item>
          )}

          <Form.Item
            name="toolPattern"
            label={copy.fieldToolPattern}
            extra={
              <Space size={4} wrap style={{ marginTop: 6 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.quickInsert}
                </Typography.Text>
                {QUICK_TOOL_PATTERNS.map((pat) => (
                  <Tag
                    key={pat}
                    style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                    onClick={() => ruleForm.setFieldValue('toolPattern', pat)}
                  >
                    {pat}
                  </Tag>
                ))}
              </Space>
            }
            rules={[
              {
                validator: async (_, value: string | undefined) => {
                  const trimmed = (value ?? '').trim();
                  if (!trimmed) {
                    throw new Error(copy.fieldToolPatternRequired);
                  }
                  if (
                    trimmed.length > TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH
                  ) {
                    throw new Error(copy.fieldToolPatternMax);
                  }
                },
              },
            ]}
          >
            <Input
              placeholder={copy.fieldToolPatternPh}
              style={{ fontFamily: 'monospace' }}
            />
          </Form.Item>

          <Form.Item
            name="ruleContent"
            label={
              <Space size={8}>
                <span>{copy.fieldRuleContent}</span>
                {modalContentKind !== 'empty' && (
                  <Tag
                    color={
                      modalContentKind === 'json'
                        ? 'green'
                        : modalContentKind === 'invalid_json'
                          ? 'warning'
                          : modalContentKind === 'kv'
                            ? 'blue'
                            : 'default'
                    }
                    style={{ marginInlineEnd: 0 }}
                  >
                    {modalContentKind === 'json'
                      ? copy.condKindJson
                      : modalContentKind === 'invalid_json'
                        ? copy.condKindInvalidJson
                        : modalContentKind === 'kv'
                          ? copy.condKindKv
                          : copy.condKindPattern}
                  </Tag>
                )}
              </Space>
            }
            extra={
              <Space size={4} wrap style={{ marginTop: 6 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.quickInsert}
                </Typography.Text>
                {QUICK_RULE_CONTENTS.map((example) => (
                  <Tag
                    key={example}
                    style={{
                      cursor: 'pointer',
                      fontFamily: 'monospace',
                      marginInlineEnd: 0,
                    }}
                    onClick={() =>
                      ruleForm.setFieldValue('ruleContent', example)
                    }
                  >
                    {example}
                  </Tag>
                ))}
              </Space>
            }
            rules={[
              {
                max: TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH,
                message: copy.fieldRuleContentMax,
              },
            ]}
          >
            <Input.TextArea
              autoSize={{ minRows: 2, maxRows: 4 }}
              placeholder={copy.fieldRuleContentPh}
              style={{ fontFamily: 'monospace', fontSize: 12 }}
            />
          </Form.Item>

          <Row gutter={16}>
            <Col xs={24} sm={14}>
              <Form.Item
                name="behavior"
                label={copy.fieldBehavior}
                rules={[{ required: true }]}
              >
                <Radio.Group
                  optionType="button"
                  buttonStyle="solid"
                  options={TOOL_PERMISSION_BEHAVIORS.map((b) => ({
                    label: copy.behaviors[b].label,
                    value: b,
                  }))}
                />
              </Form.Item>
            </Col>
            <Col xs={14} sm={6}>
              <Form.Item
                name="priority"
                label={copy.fieldPriority}
                tooltip={copy.fieldPriorityTip}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  precision={0}
                  min={TOOL_PERMISSION_PRIORITY_MIN}
                  max={TOOL_PERMISSION_PRIORITY_MAX}
                />
              </Form.Item>
            </Col>
            <Col xs={10} sm={4}>
              <Form.Item
                name="enabled"
                label={copy.fieldEnabled}
                valuePropName="checked"
              >
                <Switch />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>
    </Space>
  );
}

export default ToolPermissionPolicyPanel;
