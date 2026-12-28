// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 3140 > 900、McpToolPlaygroundDrawer@L2044 函数体 1335 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * FEAT-MCP-PLAYGROUND-UI：MCP 工具在线 Schema 检查与安全演练台抽屉。
 *
 * 自包含中英双语抽屉组件（零未注册全局 i18n key、零通配 CSS transition），
 * 可直接接入 `McpHealthAndToolsPanel`（消费 `McpCompactToolItem` 自动按需拉取
 * `GET /api/mcp-servers/:id` 补齐 `inputSchema`）或 `McpServersPage`（直接传入
 * 已有 `inputSchema` 的缓存工具）：
 * 1. 根据 `inputSchema` 自动生成可视化参数表单（string/enum、number/integer 含
 *    min/max、boolean Switch、array/object 实时 JSON 编辑器），支持表单与原始
 *    JSON 双向实时同步、一键自动填充示例参数与实时校验徽标；
 * 2. 工具安全边界可视化卡片：展示 `readOnlyHint`、`destructiveHint`、
 *    `openWorldHint` 风险分级与 Agent 内置工具策略纳管状态；
 * 3. 一键生成多端调用片段（带剪贴板复制微动效）：
 *    - JSON-RPC `tools/call` 标准负载
 *    - AutoCodeFlow 工作台数字员工自然语言调用提示模板
 *    - `acf` CLI 排查/调用参考片段
 *    并附带原始 JSON Schema 折叠预览。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Collapse,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  ApiOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClearOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  CodeOutlined,
  CopyOutlined,
  DesktopOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  EyeOutlined,
  FileSearchOutlined,
  FormOutlined,
  GlobalOutlined,
  PlayCircleOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  SwapOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { client } from '../../api/client';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { message } from '../../utils/toast';

const { Text, Paragraph } = Typography;

// ───────────────────────── 导出契约类型 ─────────────────────────

/** MCP 协议工具注解元数据（兼容顶层字段与 `annotations` 嵌套对象）。 */
export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** 单条缓存 MCP 工具项（兼容 `McpCachedTool` 及扩展注解字段）。 */
export interface McpCachedToolItem {
  name: string;
  description?: string | null;
  inputSchema?: Record<string, unknown> | null;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
  idempotentHint?: boolean;
  trustedReadOnly?: boolean;
  annotations?: McpToolAnnotations | null;
}

/**
 * 演练台目标对象：与 `McpCompactToolItem` 完全结构兼容，可直接把检索表行对象
 * 传入 `target`，抽屉在缺失 `inputSchema` 时自动请求服务器详情补齐。
 */
export interface McpPlaygroundTarget {
  serverId: string;
  serverName: string;
  /** 可选：工具名；留空时自动拉取服务器详情并默认选中首个缓存工具。 */
  name?: string;
  description?: string | null;
  inputSchema?: Record<string, unknown> | null;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
  idempotentHint?: boolean;
  trustedReadOnly?: boolean;
  trustReadOnlyAnnotations?: boolean;
  serverUrl?: string;
  serverEnabled?: boolean;
  annotations?: McpToolAnnotations | null;
}

export interface McpToolPlaygroundDrawerProps {
  /** 要检查与演练的目标服务器/工具；为 `null` 时关闭抽屉。 */
  target: McpPlaygroundTarget | null;
  /** 关闭抽屉回调。 */
  onClose: () => void;
  /** 可选：调用方已持有的完整缓存工具对象（含 `inputSchema` 时可跳过首屏详情请求）。 */
  tool?: McpCachedToolItem | null;
  /** 可选：所属服务器已缓存的完整工具列表，用于在抽屉内快捷切换不同工具。 */
  tools?: McpCachedToolItem[];
  /** 可选：显式覆盖该服务器是否授信 `readOnlyHint` 注解。 */
  trustReadOnlyAnnotations?: boolean;
  /** 可选：实时试调完成后的回调。 */
  onInvoked?: () => void;
}

// ───────────────────────── 内部接口与类型 ─────────────────────────

interface LiveInvokeResponse {
  ok: boolean;
  isError: boolean;
  content: string;
  truncated: boolean;
}

interface LiveInvokeOutcome {
  result: LiveInvokeResponse;
  latencyMs: number;
  executedAt: string;
  toolName: string;
  parsedJson: string | null;
}

type OutputViewMode = 'pretty' | 'raw';

interface McpServerDetailResponse {
  id: string;
  name: string;
  url?: string;
  enabled?: boolean;
  status?: string;
  toolsHash?: string | null;
  trustReadOnlyAnnotations?: boolean;
  authRequired?: boolean;
  toolsCache?: McpCachedToolItem[];
}

type SchemaFieldKind =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'array'
  | 'object'
  | 'unknown';

interface ParsedSchemaField {
  name: string;
  kind: SchemaFieldKind;
  nullable: boolean;
  required: boolean;
  title?: string;
  description?: string;
  enumValues?: unknown[];
  constValue?: unknown;
  hasConst: boolean;
  defaultValue?: unknown;
  hasDefault: boolean;
  examples?: unknown[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  maxLength?: number;
  format?: string;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  raw: Record<string, unknown>;
}

interface ParsedInputSchema {
  fields: ParsedSchemaField[];
  requiredNames: string[];
  additionalProperties: boolean | Record<string, unknown> | undefined;
  rawSchema: Record<string, unknown>;
}

type ValidationIssueKind =
  | 'missing_required'
  | 'type_mismatch'
  | 'enum_mismatch'
  | 'range_error'
  | 'length_error'
  | 'json_syntax'
  | 'additional_property';

interface ValidationIssue {
  field: string;
  kind: ValidationIssueKind;
  message: string;
}

type RiskGrade = 'safe' | 'moderate' | 'destructive';

type GovernanceMode =
  | 'disabled'
  | 'trusted_readonly'
  | 'destructive_gate'
  | 'untrusted_readonly'
  | 'standard_approval';

interface SecurityAssessment {
  readOnlyHint: boolean | undefined;
  destructiveHint: boolean | undefined;
  openWorldHint: boolean | undefined;
  idempotentHint: boolean | undefined;
  trustReadOnlyAnnotations: boolean;
  serverEnabled: boolean;
  riskGrade: RiskGrade;
  governanceMode: GovernanceMode;
}

type EditorMode = 'form' | 'json';

// ───────────────────────── 内置双语文案（零全局 locale 依赖） ─────────────────────────

interface CopyBundle {
  listSep: string;
  drawerSubtitle: string;
  refreshSchema: string;
  loadingSchema: string;
  loadSchemaFail: string;
  retry: string;
  toolNotFoundTitle: string;
  toolNotFoundDesc: (toolName: string, serverName: string) => string;
  noDescription: string;
  serverDisabledTag: string;
  authRequiredTag: string;
  security: {
    cardTitle: string;
    riskSafe: string;
    riskModerate: string;
    riskDestructive: string;
    readOnlyTitle: string;
    readOnlyTrueBadge: string;
    readOnlyTrueDesc: string;
    readOnlyFalseBadge: string;
    readOnlyFalseDesc: string;
    readOnlyUnsetBadge: string;
    readOnlyUnsetDesc: string;
    destructiveTitle: string;
    destructiveTrueBadge: string;
    destructiveTrueDesc: string;
    destructiveFalseBadge: string;
    destructiveFalseDesc: string;
    destructiveInferredSafeBadge: string;
    destructiveInferredSafeDesc: string;
    destructiveUnsetBadge: string;
    destructiveUnsetDesc: string;
    openWorldTitle: string;
    openWorldTrueBadge: string;
    openWorldTrueDesc: string;
    openWorldFalseBadge: string;
    openWorldFalseDesc: string;
    openWorldUnsetBadge: string;
    openWorldUnsetDesc: string;
    policyTitle: string;
    policyDisabledBadge: string;
    policyDisabledDesc: string;
    policyTrustedBadge: string;
    policyTrustedDesc: string;
    policyDestructiveBadge: string;
    policyDestructiveDesc: string;
    policyUntrustedBadge: string;
    policyUntrustedDesc: string;
    policyStandardBadge: string;
    policyStandardDesc: string;
    idempotentTrueTag: string;
    idempotentFalseTag: string;
  };
  form: {
    cardTitle: string;
    modeForm: string;
    modeJson: string;
    autoFillBtn: string;
    autoFilledToast: string;
    clearBtn: string;
    formatJsonBtn: string;
    requiredBadge: string;
    optionalBadge: string;
    unsetLabel: string;
    boolTrue: string;
    boolFalse: string;
    clearFieldBtn: string;
    noParamsTitle: string;
    noParamsDesc: string;
    selectEnumPlaceholder: string;
    inputStringPlaceholder: (field: string) => string;
    inputNumberPlaceholder: (range: string) => string;
    inputArrayPlaceholder: string;
    inputObjectPlaceholder: string;
    rawJsonHint: string;
    rawJsonErrorTitle: string;
    rawJsonInvalidSyntax: string;
    rawJsonMustBeObject: string;
    switchWithInvalidJsonNotice: string;
    complexInvalidJson: string;
    complexMustBeArray: string;
    complexMustBeObject: string;
    formatOkToast: string;
    rangeLabel: (min?: number, max?: number) => string;
  };
  validation: {
    validBadge: string;
    validDetail: (count: number) => string;
    invalidBadge: (count: number) => string;
    missingRequiredHeading: string;
    otherIssuesHeading: string;
    missingRequiredMsg: (field: string) => string;
    typeMismatchMsg: (field: string, expected: string, actual: string) => string;
    integerRequiredMsg: (field: string) => string;
    enumMismatchMsg: (field: string, allowed: string) => string;
    minValueMsg: (field: string, min: number, exclusive: boolean) => string;
    maxValueMsg: (field: string, max: number, exclusive: boolean) => string;
    minLengthMsg: (field: string, min: number) => string;
    maxLengthMsg: (field: string, max: number) => string;
    minItemsMsg: (field: string, min: number) => string;
    maxItemsMsg: (field: string, max: number) => string;
    additionalPropMsg: (field: string) => string;
  };
  snippets: {
    cardTitle: string;
    tabJsonRpc: string;
    tabWorkbench: string;
    tabCli: string;
    jsonRpcCaption: (url?: string) => string;
    workbenchCaption: string;
    cliCaption: string;
    copyBtn: string;
    copiedBtn: string;
    copiedToast: string;
    copyFailToast: string;
    invalidArgsWarn: string;
  };
  schemaPreview: {
    panelTitle: string;
    fieldCountTag: (total: number, required: number) => string;
    copySchemaBtn: string;
  };
  toolSwitcher: {
    label: string;
    placeholder: string;
    countTag: (count: number) => string;
    noCachedToolsTitle: string;
    noCachedToolsDesc: (serverName: string) => string;
  };
  invoke: {
    cardTitle: string;
    runBtn: string;
    runningBtn: string;
    clearOutputBtn: string;
    idleHint: string;
    runningHint: (toolName: string) => string;
    serverDisabledHint: string;
    invalidJsonBeforeRun: string;
    schemaWarnHint: string;
    requestFailTitle: string;
    successTag: string;
    remoteErrorTag: string;
    truncatedTag: string;
    viewPretty: string;
    viewRaw: string;
    copyOutputBtn: string;
    emptyOutput: string;
    destructiveConfirmTitle: string;
    destructiveConfirmDesc: (toolName: string) => string;
    destructiveConfirmOk: string;
    destructiveConfirmCancel: string;
  };
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    listSep: '、',
    drawerSubtitle: '在线 Schema 检查与安全演练台',
    refreshSchema: '刷新 Schema',
    loadingSchema: '正在加载 MCP 工具完整 Schema...',
    loadSchemaFail: '加载 MCP 服务器详情失败',
    retry: '重试',
    toolNotFoundTitle: '未在服务器最新缓存中找到该工具',
    toolNotFoundDesc: (toolName, serverName) =>
      `工具「${toolName}」未出现在服务器「${serverName}」当前工具缓存中，可能已发生远端漂移；仍可使用原始 JSON 模式构造调用负载。`,
    noDescription: '远端工具未提供描述信息',
    serverDisabledTag: '服务器已停用',
    authRequiredTag: '需重新鉴权',
    security: {
      cardTitle: '工具安全边界与治理策略',
      riskSafe: '低风险 · 只读安全',
      riskModerate: '中风险 · 标准审批',
      riskDestructive: '高风险 · 破坏性需审批',
      readOnlyTitle: '只读注解（readOnlyHint）',
      readOnlyTrueBadge: '只读安全',
      readOnlyTrueDesc: '远端声明不会修改外部状态（readOnlyHint = true）。',
      readOnlyFalseBadge: '非只读 / 写入',
      readOnlyFalseDesc: '远端显式声明存在写入或状态变更（readOnlyHint = false）。',
      readOnlyUnsetBadge: '未声明（按写入处理）',
      readOnlyUnsetDesc: '未提供 readOnlyHint，控制面按 fail-closed 视为写入工具。',
      destructiveTitle: '破坏性注解（destructiveHint）',
      destructiveTrueBadge: '破坏性 · 强制审批',
      destructiveTrueDesc: '可能触发不可逆删除或覆写，执行前必须人工复核确认。',
      destructiveFalseBadge: '非破坏性',
      destructiveFalseDesc: '远端声明不会执行破坏性覆写（destructiveHint = false）。',
      destructiveInferredSafeBadge: '只读隐含非破坏',
      destructiveInferredSafeDesc: '已声明只读且未标记破坏性注解。',
      destructiveUnsetBadge: '未声明（保守管控）',
      destructiveUnsetDesc: '未声明 destructiveHint，按潜在写副作用保守执行审批拦截。',
      openWorldTitle: '外部交互边界（openWorldHint）',
      openWorldTrueBadge: '外部世界交互',
      openWorldTrueDesc: '会访问开放外部实体/公网服务，存在外联与数据外泄面。',
      openWorldFalseBadge: '封闭域操作',
      openWorldFalseDesc: '作用范围限定在已知封闭系统边界内（openWorldHint = false）。',
      openWorldUnsetBadge: '未声明（默认外部 MCP）',
      openWorldUnsetDesc: '通过远端 MCP 传输端点执行，默认视作外部系统交互。',
      policyTitle: 'Agent 内置工具策略纳管',
      policyDisabledBadge: '未纳管 · 服务器已停用',
      policyDisabledDesc: '所属 MCP 服务器当前处于停用状态，数字员工无法通过 call_mcp_tool 发现或调用。',
      policyTrustedBadge: '已纳管 · 可信只读免审',
      policyTrustedDesc: '纳入 Agent call_mcp_tool 策略与会话 mcpToolGrants；服务器已开启可信只读，可免人工审批直通。',
      policyDestructiveBadge: '已纳管 · 高危强审批闸门',
      policyDestructiveDesc: '纳入 Agent call_mcp_tool 写闸门（approvalRequired = true）与 mcpToolGrants，强制人工审批后方可执行。',
      policyUntrustedBadge: '已纳管 · 未授信需审批',
      policyUntrustedDesc: '纳入 Agent 工具策略；虽声明 readOnlyHint = true，但服务器未开启可信只读授信，仍需人工审批。',
      policyStandardBadge: '已纳管 · 标准逐次审批',
      policyStandardDesc: '纳入 Agent call_mcp_tool 写级策略（tier = write, approvalRequired = true）及 mcpToolGrants 授权白名单。',
      idempotentTrueTag: '幂等（idempotentHint）',
      idempotentFalseTag: '非幂等',
    },
    form: {
      cardTitle: '参数 Schema 演练表单',
      modeForm: '表单模式',
      modeJson: '原始 JSON',
      autoFillBtn: '自动填充示例参数',
      autoFilledToast: '已根据 Schema 自动填充示例参数',
      clearBtn: '清空',
      formatJsonBtn: '格式化 JSON',
      requiredBadge: '必填',
      optionalBadge: '可选',
      unsetLabel: '未设置',
      boolTrue: 'true',
      boolFalse: 'false',
      clearFieldBtn: '置空',
      noParamsTitle: '无输入参数',
      noParamsDesc: '该工具的 inputSchema 未定义任何属性字段，可直接以空对象 {} 调用，或切换至「原始 JSON」手动构造。',
      selectEnumPlaceholder: '请选择枚举值',
      inputStringPlaceholder: (field) => `输入 ${field} 字符串值`,
      inputNumberPlaceholder: (range) =>
        range ? `输入数值（范围 ${range}）` : '输入数值',
      inputArrayPlaceholder: '输入 JSON 数组，例如 ["item-1"]',
      inputObjectPlaceholder: '输入 JSON 对象，例如 {"key": "value"}',
      rawJsonHint: '编辑顶层 JSON 对象时与表单模式实时双向同步。',
      rawJsonErrorTitle: 'JSON 解析失败',
      rawJsonInvalidSyntax: 'JSON 语法无效，请检查引号、逗号或括号匹配。',
      rawJsonMustBeObject: '顶层参数必须是 JSON 对象（{ ... }），不能为数组或基础类型。',
      switchWithInvalidJsonNotice:
        '原始 JSON 存在未修复的语法错误，当前表单仍展示最近一次有效对象。',
      complexInvalidJson: 'JSON 格式错误，请检查语法',
      complexMustBeArray: '类型不匹配：需要 JSON 数组（[ ... ]）',
      complexMustBeObject: '类型不匹配：需要 JSON 对象（{ ... }）',
      formatOkToast: '已完成 JSON 格式化',
      rangeLabel: (min, max) => {
        if (min !== undefined && max !== undefined) return `${min} ~ ${max}`;
        if (min !== undefined) return `>= ${min}`;
        if (max !== undefined) return `<= ${max}`;
        return '';
      },
    },
    validation: {
      validBadge: '参数校验通过',
      validDetail: (count) =>
        count === 0
          ? '无必填参数约束，当前负载 {} 可直接演练。'
          : `已通过全部 ${count} 项 Schema 字段约束校验。`,
      invalidBadge: (count) => `${count} 项校验异常`,
      missingRequiredHeading: '缺少必填参数',
      otherIssuesHeading: '类型或约束不匹配',
      missingRequiredMsg: (field) => `缺少必填参数「${field}」`,
      typeMismatchMsg: (field, expected, actual) =>
        `参数「${field}」类型不匹配：期望 ${expected}，实际为 ${actual}`,
      integerRequiredMsg: (field) => `参数「${field}」必须是整数（integer）`,
      enumMismatchMsg: (field, allowed) =>
        `参数「${field}」不在允许枚举范围内（${allowed}）`,
      minValueMsg: (field, min, exclusive) =>
        `参数「${field}」必须 ${exclusive ? '>' : '>='} ${min}`,
      maxValueMsg: (field, max, exclusive) =>
        `参数「${field}」必须 ${exclusive ? '<' : '<='} ${max}`,
      minLengthMsg: (field, min) => `参数「${field}」长度至少为 ${min} 个字符`,
      maxLengthMsg: (field, max) => `参数「${field}」长度不能超过 ${max} 个字符`,
      minItemsMsg: (field, min) => `参数「${field}」数组元素不能少于 ${min} 项`,
      maxItemsMsg: (field, max) => `参数「${field}」数组元素不能超过 ${max} 项`,
      additionalPropMsg: (field) =>
        `参数「${field}」不在 Schema 定义中（additionalProperties = false）`,
    },
    snippets: {
      cardTitle: '多端调用代码片段',
      tabJsonRpc: 'JSON-RPC tools/call',
      tabWorkbench: '工作台数字员工提示',
      tabCli: 'acf CLI 排查/调用',
      jsonRpcCaption: (url) =>
        url
          ? `标准 MCP JSON-RPC 2.0 请求体（端点：${url}）`
          : '标准 MCP JSON-RPC 2.0 `tools/call` 请求体，随上方参数实时更新。',
      workbenchCaption:
        '可直接复制粘贴到 AutoCodeFlow 工作台与数字员工对话，安全验证 MCP 工具调用与审批流程。',
      cliCaption:
        '使用 acf CLI 探活与检索工具元数据，并附带控制面直调验证参考命令。',
      copyBtn: '复制代码',
      copiedBtn: '已复制',
      copiedToast: '已复制到剪贴板',
      copyFailToast: '复制失败，请检查浏览器剪贴板权限',
      invalidArgsWarn: '当前参数存在未通过的校验项，下方片段已按当前输入实时生成，执行前建议先修正。',
    },
    schemaPreview: {
      panelTitle: '原始 JSON Schema 预览',
      fieldCountTag: (total, required) => `${total} 个字段 · ${required} 个必填`,
      copySchemaBtn: '复制 Schema',
    },
    toolSwitcher: {
      label: '当前调试工具',
      placeholder: '选择该服务器上的 MCP 工具',
      countTag: (count) => `共 ${count} 个工具`,
      noCachedToolsTitle: '该服务器暂无已缓存工具',
      noCachedToolsDesc: (serverName) =>
        `服务器「${serverName}」尚未缓存任何工具定义。请先在服务器列表点击「测试连接」或执行健康探活以拉取工具清单。`,
    },
    invoke: {
      cardTitle: '实时试调与响应输出',
      runBtn: '试调执行',
      runningBtn: '执行中…',
      clearOutputBtn: '清空结果',
      idleHint:
        '点击右上角「试调执行」，直接通过控制面 POST /mcp-servers/:id/invoke 向远端 MCP 服务器发送真实调用并检查返回内容。',
      runningHint: (toolName) => `正在向远端 MCP 服务器调用工具 ${toolName}…`,
      serverDisabledHint: '该 MCP 服务器当前已停用，启用后方可执行实时试调。',
      invalidJsonBeforeRun: '当前 JSON 参数存在语法或格式错误，请先修正后再执行。',
      schemaWarnHint:
        '当前参数存在未通过的 Schema 校验项；仍可尝试调用，但远端 MCP 服务器可能拒绝入参。',
      requestFailTitle: 'MCP 工具试调失败',
      successTag: '远端返回正常',
      remoteErrorTag: '远端返回错误 (isError)',
      truncatedTag: '输出已截断',
      viewPretty: 'JSON 格式化',
      viewRaw: '原始输出',
      copyOutputBtn: '复制输出',
      emptyOutput: '（远端返回空内容）',
      destructiveConfirmTitle: '确认执行破坏性 MCP 工具？',
      destructiveConfirmDesc: (toolName) =>
        `工具「${toolName}」标记了 destructiveHint=true，可能触发不可逆写入或删除，确认立即向远端发起调用？`,
      destructiveConfirmOk: '确认执行',
      destructiveConfirmCancel: '取消',
    },
  },
  en: {
    listSep: ', ',
    drawerSubtitle: 'Online Schema Inspector & Security Playground',
    refreshSchema: 'Refresh Schema',
    loadingSchema: 'Loading full MCP tool schema...',
    loadSchemaFail: 'Failed to load MCP server detail',
    retry: 'Retry',
    toolNotFoundTitle: 'Tool not found in latest server cache',
    toolNotFoundDesc: (toolName, serverName) =>
      `Tool "${toolName}" was not found in cached tools of "${serverName}". It may have drifted remotely; you can still craft payloads in Raw JSON mode.`,
    noDescription: 'No description provided by remote tool',
    serverDisabledTag: 'Server Disabled',
    authRequiredTag: 'Re-auth Required',
    security: {
      cardTitle: 'Security Boundary & Governance Policy',
      riskSafe: 'Low Risk · Read-only Safe',
      riskModerate: 'Moderate · Standard Approval',
      riskDestructive: 'High Risk · Destructive Approval',
      readOnlyTitle: 'Read-only Annotation (readOnlyHint)',
      readOnlyTrueBadge: 'Read-only Safe',
      readOnlyTrueDesc: 'Remote declares no external state mutation (readOnlyHint = true).',
      readOnlyFalseBadge: 'State-mutating',
      readOnlyFalseDesc: 'Remote explicitly declares write/mutation effects (readOnlyHint = false).',
      readOnlyUnsetBadge: 'Undeclared (Treated as Write)',
      readOnlyUnsetDesc: 'readOnlyHint omitted; control plane treats as write (fail-closed).',
      destructiveTitle: 'Destructive Annotation (destructiveHint)',
      destructiveTrueBadge: 'Destructive · Approval Required',
      destructiveTrueDesc: 'May perform irreversible deletion or overwrite; requires human approval.',
      destructiveFalseBadge: 'Non-destructive',
      destructiveFalseDesc: 'Remote declares no destructive overwrite (destructiveHint = false).',
      destructiveInferredSafeBadge: 'Read-only (Non-destructive)',
      destructiveInferredSafeDesc: 'Declared read-only with no destructive hint.',
      destructiveUnsetBadge: 'Undeclared (Conservatively Gated)',
      destructiveUnsetDesc: 'destructiveHint omitted; gated conservatively behind approval.',
      openWorldTitle: 'External Scope (openWorldHint)',
      openWorldTrueBadge: 'Open-world External',
      openWorldTrueDesc: 'Interacts with external systems or networks beyond closed local state.',
      openWorldFalseBadge: 'Closed-world',
      openWorldFalseDesc: 'Scoped within a closed, bounded system (openWorldHint = false).',
      openWorldUnsetBadge: 'Undeclared (External MCP)',
      openWorldUnsetDesc: 'Executed over an external MCP transport endpoint by default.',
      policyTitle: 'Agent Built-in Tool Policy Governance',
      policyDisabledBadge: 'Inactive · Server Disabled',
      policyDisabledDesc: 'Parent MCP server is disabled; Agents cannot discover or call this tool.',
      policyTrustedBadge: 'Governed · Trusted Read-only Exempt',
      policyTrustedDesc: 'Governed by Agent call_mcp_tool policy & mcpToolGrants; server trusts readOnlyHint so read-only calls bypass manual approval.',
      policyDestructiveBadge: 'Governed · Mandatory Approval Gate',
      policyDestructiveDesc: 'Governed by Agent call_mcp_tool write gate (approvalRequired = true) & mcpToolGrants; human confirmation is strictly required.',
      policyUntrustedBadge: 'Governed · Untrusted Hint (Approval)',
      policyUntrustedDesc: 'Governed by Agent tool policy; readOnlyHint = true is declared, but server trustReadOnlyAnnotations is off (fail-closed).',
      policyStandardBadge: 'Governed · Standard Per-Call Approval',
      policyStandardDesc: 'Governed by Agent call_mcp_tool write policy (tier = write, approvalRequired = true) and session mcpToolGrants allowlist.',
      idempotentTrueTag: 'Idempotent (idempotentHint)',
      idempotentFalseTag: 'Non-idempotent',
    },
    form: {
      cardTitle: 'Interactive Schema Parameter Form',
      modeForm: 'Form Mode',
      modeJson: 'Raw JSON',
      autoFillBtn: 'Auto-fill Sample',
      autoFilledToast: 'Sample arguments generated from inputSchema',
      clearBtn: 'Clear',
      formatJsonBtn: 'Format JSON',
      requiredBadge: 'Required',
      optionalBadge: 'Optional',
      unsetLabel: 'Unset',
      boolTrue: 'true',
      boolFalse: 'false',
      clearFieldBtn: 'Clear',
      noParamsTitle: 'No Input Parameters',
      noParamsDesc: 'This tool defines no properties in inputSchema. You can invoke it with {} or switch to Raw JSON mode.',
      selectEnumPlaceholder: 'Select enum value',
      inputStringPlaceholder: (field) => `Enter string value for ${field}`,
      inputNumberPlaceholder: (range) =>
        range ? `Enter number (${range})` : 'Enter number',
      inputArrayPlaceholder: 'Enter JSON array, e.g. ["item-1"]',
      inputObjectPlaceholder: 'Enter JSON object, e.g. {"key": "value"}',
      rawJsonHint: 'Changes here sync bidirectionally with Form Mode in real time.',
      rawJsonErrorTitle: 'Invalid JSON Payload',
      rawJsonInvalidSyntax: 'JSON syntax error. Please check quotes, commas, or brackets.',
      rawJsonMustBeObject: 'Root payload must be a JSON object ({ ... }), not an array or primitive.',
      switchWithInvalidJsonNotice:
        'Raw JSON currently has syntax errors; Form Mode shows the last valid object.',
      complexInvalidJson: 'Invalid JSON syntax',
      complexMustBeArray: 'Type mismatch: expected JSON array ([ ... ])',
      complexMustBeObject: 'Type mismatch: expected JSON object ({ ... })',
      formatOkToast: 'JSON formatted',
      rangeLabel: (min, max) => {
        if (min !== undefined && max !== undefined) return `${min} ~ ${max}`;
        if (min !== undefined) return `>= ${min}`;
        if (max !== undefined) return `<= ${max}`;
        return '';
      },
    },
    validation: {
      validBadge: 'Schema Valid',
      validDetail: (count) =>
        count === 0
          ? 'No required parameters; {} is ready to test.'
          : `All ${count} schema parameter constraint(s) satisfied.`,
      invalidBadge: (count) => `${count} Validation Issue(s)`,
      missingRequiredHeading: 'Missing Required',
      otherIssuesHeading: 'Type / Constraint Mismatches',
      missingRequiredMsg: (field) => `Missing required parameter "${field}"`,
      typeMismatchMsg: (field, expected, actual) =>
        `Parameter "${field}" type mismatch: expected ${expected}, got ${actual}`,
      integerRequiredMsg: (field) => `Parameter "${field}" must be an integer`,
      enumMismatchMsg: (field, allowed) =>
        `Parameter "${field}" must be one of: ${allowed}`,
      minValueMsg: (field, min, exclusive) =>
        `Parameter "${field}" must be ${exclusive ? '>' : '>='} ${min}`,
      maxValueMsg: (field, max, exclusive) =>
        `Parameter "${field}" must be ${exclusive ? '<' : '<='} ${max}`,
      minLengthMsg: (field, min) => `Parameter "${field}" length must be >= ${min}`,
      maxLengthMsg: (field, max) => `Parameter "${field}" length must be <= ${max}`,
      minItemsMsg: (field, min) => `Parameter "${field}" must have >= ${min} item(s)`,
      maxItemsMsg: (field, max) => `Parameter "${field}" must have <= ${max} item(s)`,
      additionalPropMsg: (field) =>
        `Parameter "${field}" is not allowed (additionalProperties = false)`,
    },
    snippets: {
      cardTitle: 'Multi-Channel Invocation Snippets',
      tabJsonRpc: 'JSON-RPC tools/call',
      tabWorkbench: 'Workbench Employee Prompt',
      tabCli: 'acf CLI Diagnostics / Invoke',
      jsonRpcCaption: (url) =>
        url
          ? `Standard MCP JSON-RPC 2.0 request body (endpoint: ${url})`
          : 'Standard MCP JSON-RPC 2.0 tools/call payload synced live with arguments above.',
      workbenchCaption:
        'Paste directly into AutoCodeFlow Workbench to test this tool with a Digital Employee and verify approval gates.',
      cliCaption:
        'Probe & search cached tools with acf CLI, plus an admin API invoke verification command.',
      copyBtn: 'Copy Snippet',
      copiedBtn: 'Copied',
      copiedToast: 'Copied to clipboard',
      copyFailToast: 'Copy failed; check clipboard permissions',
      invalidArgsWarn:
        'Some argument checks are failing. Snippets below still reflect current inputs; fix issues before running.',
    },
    schemaPreview: {
      panelTitle: 'Raw JSON Schema Preview',
      fieldCountTag: (total, required) => `${total} fields · ${required} required`,
      copySchemaBtn: 'Copy Schema',
    },
    toolSwitcher: {
      label: 'Active Tool',
      placeholder: 'Select a tool on this MCP server',
      countTag: (count) => `${count} tool(s)`,
      noCachedToolsTitle: 'No cached tools on this server',
      noCachedToolsDesc: (serverName) =>
        `Server "${serverName}" has no cached tool definitions yet. Run "Test Connection" or a health probe first to fetch its tool catalog.`,
    },
    invoke: {
      cardTitle: 'Live Execution & Output Inspector',
      runBtn: 'Run Tool',
      runningBtn: 'Running…',
      clearOutputBtn: 'Clear Output',
      idleHint:
        'Click "Run Tool" to send a live request via POST /mcp-servers/:id/invoke and inspect the remote MCP response directly here.',
      runningHint: (toolName) => `Invoking remote MCP tool ${toolName}…`,
      serverDisabledHint:
        'This MCP server is currently disabled. Enable it before running a live test invocation.',
      invalidJsonBeforeRun:
        'JSON arguments have syntax or type errors. Fix them before running.',
      schemaWarnHint:
        'Current arguments have schema validation issues; you can still run to test remote validation behavior.',
      requestFailTitle: 'MCP tool invocation failed',
      successTag: 'Success',
      remoteErrorTag: 'Remote Error (isError)',
      truncatedTag: 'Truncated',
      viewPretty: 'Pretty JSON',
      viewRaw: 'Raw Output',
      copyOutputBtn: 'Copy Output',
      emptyOutput: '(Remote returned empty content)',
      destructiveConfirmTitle: 'Run destructive MCP tool?',
      destructiveConfirmDesc: (toolName) =>
        `Tool "${toolName}" declares destructiveHint=true and may cause irreversible changes. Send a live call now?`,
      destructiveConfirmOk: 'Run Anyway',
      destructiveConfirmCancel: 'Cancel',
    },
  },
};

function tryPrettyJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === 'object') {
      return JSON.stringify(parsed, null, 2);
    }
  } catch {
    return null;
  }
  return null;
}

// ───────────────────────── Schema 解析、示例生成与实时校验 ─────────────────────────

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asFiniteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function normalizeSchemaKind(raw: Record<string, unknown>): {
  kind: SchemaFieldKind;
  nullable: boolean;
} {
  const rawType = raw.type;
  let nullable = raw.nullable === true;
  let primary: string | undefined;

  if (typeof rawType === 'string') {
    primary = rawType;
  } else if (Array.isArray(rawType)) {
    const types = rawType.filter((item): item is string => typeof item === 'string');
    if (types.includes('null')) nullable = true;
    primary = types.find((item) => item !== 'null');
  }

  if (
    primary === 'string' ||
    primary === 'number' ||
    primary === 'integer' ||
    primary === 'boolean' ||
    primary === 'array' ||
    primary === 'object'
  ) {
    return { kind: primary, nullable };
  }

  if (Array.isArray(raw.enum) && raw.enum.length > 0) {
    const sample = raw.enum.find((item) => item !== null);
    if (typeof sample === 'number') {
      return { kind: Number.isInteger(sample) ? 'integer' : 'number', nullable };
    }
    if (typeof sample === 'boolean') return { kind: 'boolean', nullable };
    return { kind: 'string', nullable };
  }

  if (isPlainObject(raw.properties)) return { kind: 'object', nullable };
  if (raw.items !== undefined) return { kind: 'array', nullable };
  return { kind: 'unknown', nullable };
}

function parseInputSchema(
  inputSchema: Record<string, unknown> | null | undefined,
): ParsedInputSchema {
  const rawSchema = isPlainObject(inputSchema) ? inputSchema : {};
  const properties = isPlainObject(rawSchema.properties)
    ? rawSchema.properties
    : {};
  const requiredNames = Array.isArray(rawSchema.required)
    ? rawSchema.required.filter((item): item is string => typeof item === 'string')
    : [];
  const requiredSet = new Set(requiredNames);

  const fields: ParsedSchemaField[] = Object.entries(properties).map(
    ([name, value]) => {
      const prop = isPlainObject(value) ? value : {};
      const { kind, nullable } = normalizeSchemaKind(prop);
      const enumValues = Array.isArray(prop.enum) ? prop.enum : undefined;
      const examples = Array.isArray(prop.examples)
        ? prop.examples
        : prop.example !== undefined
          ? [prop.example]
          : undefined;

      return {
        name,
        kind,
        nullable,
        required: requiredSet.has(name),
        title: typeof prop.title === 'string' ? prop.title : undefined,
        description:
          typeof prop.description === 'string' ? prop.description : undefined,
        enumValues,
        constValue: prop.const,
        hasConst: Object.prototype.hasOwnProperty.call(prop, 'const'),
        defaultValue: prop.default,
        hasDefault: Object.prototype.hasOwnProperty.call(prop, 'default'),
        examples,
        minimum: asFiniteNumber(prop.minimum),
        maximum: asFiniteNumber(prop.maximum),
        exclusiveMinimum: asFiniteNumber(prop.exclusiveMinimum),
        exclusiveMaximum: asFiniteNumber(prop.exclusiveMaximum),
        minLength: asFiniteNumber(prop.minLength),
        maxLength: asFiniteNumber(prop.maxLength),
        format: typeof prop.format === 'string' ? prop.format : undefined,
        pattern: typeof prop.pattern === 'string' ? prop.pattern : undefined,
        minItems: asFiniteNumber(prop.minItems),
        maxItems: asFiniteNumber(prop.maxItems),
        raw: prop,
      };
    },
  );

  // 必填项排在前面，同时保留同组内的原始声明顺序
  fields.sort((a, b) => Number(b.required) - Number(a.required));

  const additionalProperties =
    typeof rawSchema.additionalProperties === 'boolean' ||
    isPlainObject(rawSchema.additionalProperties)
      ? rawSchema.additionalProperties
      : undefined;

  return {
    fields,
    requiredNames,
    additionalProperties,
    rawSchema,
  };
}

function cloneJsonValue<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function buildSampleValue(
  raw: Record<string, unknown>,
  fieldName: string,
  depth = 0,
): unknown {
  if (Object.prototype.hasOwnProperty.call(raw, 'default') && raw.default !== undefined) {
    return cloneJsonValue(raw.default);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'const') && raw.const !== undefined) {
    return cloneJsonValue(raw.const);
  }
  if (Array.isArray(raw.examples) && raw.examples.length > 0) {
    return cloneJsonValue(raw.examples[0]);
  }
  if (raw.example !== undefined) {
    return cloneJsonValue(raw.example);
  }
  if (Array.isArray(raw.enum) && raw.enum.length > 0) {
    const preferred = raw.enum.find((item) => item !== null);
    return cloneJsonValue(preferred !== undefined ? preferred : raw.enum[0]);
  }

  const { kind } = normalizeSchemaKind(raw);
  if (kind === 'string') {
    const format = typeof raw.format === 'string' ? raw.format : '';
    let value = `sample_${fieldName}`;
    if (format === 'uuid') value = '00000000-0000-4000-8000-000000000001';
    else if (format === 'email') value = 'ops@example.com';
    else if (format === 'uri' || format === 'url') value = 'https://example.com/mcp';
    else if (format === 'date-time') value = '2026-01-15T09:30:00Z';
    else if (format === 'date') value = '2026-01-15';

    const minLength = asFiniteNumber(raw.minLength);
    const maxLength = asFiniteNumber(raw.maxLength);
    if (minLength !== undefined && value.length < minLength) {
      value = value.padEnd(Math.min(minLength, 64), 'x');
    }
    if (maxLength !== undefined && value.length > maxLength) {
      value = value.slice(0, Math.max(0, Math.floor(maxLength)));
    }
    return value;
  }

  if (kind === 'integer' || kind === 'number') {
    const min = asFiniteNumber(raw.minimum);
    const max = asFiniteNumber(raw.maximum);
    const exMin = asFiniteNumber(raw.exclusiveMinimum);
    const exMax = asFiniteNumber(raw.exclusiveMaximum);
    const lower =
      exMin !== undefined
        ? kind === 'integer'
          ? Math.floor(exMin) + 1
          : exMin + 0.5
        : min;
    const upper =
      exMax !== undefined
        ? kind === 'integer'
          ? Math.ceil(exMax) - 1
          : exMax - 0.5
        : max;

    let candidate = kind === 'integer' ? 10 : 1;
    if (lower !== undefined && upper !== undefined) {
      if (candidate < lower || candidate > upper) {
        const mid = (lower + upper) / 2;
        candidate = kind === 'integer' ? Math.round(mid) : Number(mid.toFixed(2));
        if (candidate < lower) candidate = kind === 'integer' ? Math.ceil(lower) : lower;
        if (candidate > upper) candidate = kind === 'integer' ? Math.floor(upper) : upper;
      }
    } else if (lower !== undefined && candidate < lower) {
      candidate = kind === 'integer' ? Math.ceil(lower) : lower;
    } else if (upper !== undefined && candidate > upper) {
      candidate = kind === 'integer' ? Math.floor(upper) : upper;
    }
    return candidate;
  }

  if (kind === 'boolean') return true;

  if (kind === 'array') {
    if (depth >= 2) return [];
    const minItems = asFiniteNumber(raw.minItems);
    const count = Math.max(1, Math.min(3, minItems ?? 1));
    const itemSchema = isPlainObject(raw.items) ? raw.items : { type: 'string' };
    return Array.from({ length: count }, (_, idx) =>
      buildSampleValue(itemSchema, `${fieldName}_${idx + 1}`, depth + 1),
    );
  }

  if (kind === 'object') {
    if (depth >= 2) return {};
    if (isPlainObject(raw.properties) && Object.keys(raw.properties).length > 0) {
      const nested: Record<string, unknown> = {};
      for (const [subName, subSchema] of Object.entries(raw.properties)) {
        nested[subName] = buildSampleValue(
          isPlainObject(subSchema) ? subSchema : {},
          subName,
          depth + 1,
        );
      }
      return nested;
    }
    return { key: 'value' };
  }

  return `sample_${fieldName}`;
}

function buildSampleArguments(parsed: ParsedInputSchema): Record<string, unknown> {
  const sample: Record<string, unknown> = {};
  for (const field of parsed.fields) {
    sample[field.name] = buildSampleValue(field.raw, field.name, 0);
  }
  return sample;
}

function describeJsType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function syncComplexDrafts(
  fields: ParsedSchemaField[],
  args: Record<string, unknown>,
): Record<string, string> {
  const drafts: Record<string, string> = {};
  for (const field of fields) {
    if (field.kind === 'array' || field.kind === 'object') {
      const current = args[field.name];
      drafts[field.name] =
        current !== undefined ? JSON.stringify(current, null, 2) : '';
    }
  }
  return drafts;
}

function validateArguments(
  parsed: ParsedInputSchema,
  args: Record<string, unknown>,
  complexErrors: Record<string, string>,
  rawJsonError: string | null,
  copy: CopyBundle,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (rawJsonError) {
    issues.push({
      field: '$root',
      kind: 'json_syntax',
      message: rawJsonError,
    });
  }

  const knownFields = new Set<string>();

  for (const field of parsed.fields) {
    knownFields.add(field.name);
    if (complexErrors[field.name]) {
      issues.push({
        field: field.name,
        kind: 'json_syntax',
        message: `${field.name}: ${complexErrors[field.name]}`,
      });
      continue;
    }

    const exists = Object.prototype.hasOwnProperty.call(args, field.name);
    const val = args[field.name];
    const isEmptyRequiredString =
      field.kind === 'string' &&
      val === '' &&
      field.minLength !== 0 &&
      !(field.enumValues?.includes(''));

    if (!exists || val === undefined || (field.required && isEmptyRequiredString)) {
      if (field.required) {
        issues.push({
          field: field.name,
          kind: 'missing_required',
          message: copy.validation.missingRequiredMsg(field.name),
        });
      }
      continue;
    }

    if (val === null) {
      if (!field.nullable) {
        issues.push({
          field: field.name,
          kind: 'type_mismatch',
          message: copy.validation.typeMismatchMsg(field.name, field.kind, 'null'),
        });
      }
      continue;
    }

    // 基础类型校验
    if (field.kind === 'string') {
      if (typeof val !== 'string') {
        issues.push({
          field: field.name,
          kind: 'type_mismatch',
          message: copy.validation.typeMismatchMsg(
            field.name,
            'string',
            describeJsType(val),
          ),
        });
        continue;
      }
      if (field.minLength !== undefined && val.length < field.minLength) {
        issues.push({
          field: field.name,
          kind: 'length_error',
          message: copy.validation.minLengthMsg(field.name, field.minLength),
        });
      }
      if (field.maxLength !== undefined && val.length > field.maxLength) {
        issues.push({
          field: field.name,
          kind: 'length_error',
          message: copy.validation.maxLengthMsg(field.name, field.maxLength),
        });
      }
    } else if (field.kind === 'number' || field.kind === 'integer') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        issues.push({
          field: field.name,
          kind: 'type_mismatch',
          message: copy.validation.typeMismatchMsg(
            field.name,
            field.kind,
            describeJsType(val),
          ),
        });
        continue;
      }
      if (field.kind === 'integer' && !Number.isInteger(val)) {
        issues.push({
          field: field.name,
          kind: 'type_mismatch',
          message: copy.validation.integerRequiredMsg(field.name),
        });
      }
      if (field.minimum !== undefined && val < field.minimum) {
        issues.push({
          field: field.name,
          kind: 'range_error',
          message: copy.validation.minValueMsg(field.name, field.minimum, false),
        });
      }
      if (field.exclusiveMinimum !== undefined && val <= field.exclusiveMinimum) {
        issues.push({
          field: field.name,
          kind: 'range_error',
          message: copy.validation.minValueMsg(
            field.name,
            field.exclusiveMinimum,
            true,
          ),
        });
      }
      if (field.maximum !== undefined && val > field.maximum) {
        issues.push({
          field: field.name,
          kind: 'range_error',
          message: copy.validation.maxValueMsg(field.name, field.maximum, false),
        });
      }
      if (field.exclusiveMaximum !== undefined && val >= field.exclusiveMaximum) {
        issues.push({
          field: field.name,
          kind: 'range_error',
          message: copy.validation.maxValueMsg(
            field.name,
            field.exclusiveMaximum,
            true,
          ),
        });
      }
    } else if (field.kind === 'boolean') {
      if (typeof val !== 'boolean') {
        issues.push({
          field: field.name,
          kind: 'type_mismatch',
          message: copy.validation.typeMismatchMsg(
            field.name,
            'boolean',
            describeJsType(val),
          ),
        });
        continue;
      }
    } else if (field.kind === 'array') {
      if (!Array.isArray(val)) {
        issues.push({
          field: field.name,
          kind: 'type_mismatch',
          message: copy.validation.typeMismatchMsg(
            field.name,
            'array',
            describeJsType(val),
          ),
        });
        continue;
      }
      if (field.minItems !== undefined && val.length < field.minItems) {
        issues.push({
          field: field.name,
          kind: 'range_error',
          message: copy.validation.minItemsMsg(field.name, field.minItems),
        });
      }
      if (field.maxItems !== undefined && val.length > field.maxItems) {
        issues.push({
          field: field.name,
          kind: 'range_error',
          message: copy.validation.maxItemsMsg(field.name, field.maxItems),
        });
      }
    } else if (field.kind === 'object') {
      if (!isPlainObject(val)) {
        issues.push({
          field: field.name,
          kind: 'type_mismatch',
          message: copy.validation.typeMismatchMsg(
            field.name,
            'object',
            describeJsType(val),
          ),
        });
        continue;
      }
    }

    if (field.enumValues && field.enumValues.length > 0) {
      const matched = field.enumValues.some((allowed) => Object.is(allowed, val));
      if (!matched) {
        issues.push({
          field: field.name,
          kind: 'enum_mismatch',
          message: copy.validation.enumMismatchMsg(
            field.name,
            field.enumValues.map((item) => JSON.stringify(item)).join(copy.listSep),
          ),
        });
      }
    }
  }

  // additionalProperties: false 校验
  if (parsed.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!knownFields.has(key)) {
        issues.push({
          field: key,
          kind: 'additional_property',
          message: copy.validation.additionalPropMsg(key),
        });
      }
    }
  }

  return issues;
}

// ───────────────────────── 安全边界评估 ─────────────────────────

function readBoolHint(
  sources: Array<Record<string, unknown> | null | undefined>,
  key: keyof McpToolAnnotations,
): boolean | undefined {
  for (const src of sources) {
    if (!src) continue;
    const direct = src[key];
    if (typeof direct === 'boolean') return direct;
  }
  return undefined;
}

function assessSecurityBoundary(
  target: McpPlaygroundTarget,
  resolvedTool: McpCachedToolItem | null,
  serverDetail: McpServerDetailResponse | null,
  trustOverride: boolean | undefined,
): SecurityAssessment {
  const schemaObj = isPlainObject(resolvedTool?.inputSchema)
    ? resolvedTool.inputSchema
    : isPlainObject(target.inputSchema)
      ? target.inputSchema
      : null;
  const schemaAnnotations =
    schemaObj && isPlainObject(schemaObj['x-mcp-annotations'])
      ? (schemaObj['x-mcp-annotations'] as Record<string, unknown>)
      : null;

  const sources: Array<Record<string, unknown> | null | undefined> = [
    resolvedTool as Record<string, unknown> | null,
    resolvedTool?.annotations as Record<string, unknown> | null | undefined,
    target as unknown as Record<string, unknown>,
    target.annotations as Record<string, unknown> | null | undefined,
    schemaAnnotations,
  ];

  const readOnlyHint = readBoolHint(sources, 'readOnlyHint');
  const destructiveHint = readBoolHint(sources, 'destructiveHint');
  const openWorldHint = readBoolHint(sources, 'openWorldHint');
  const idempotentHint = readBoolHint(sources, 'idempotentHint');

  const trustReadOnlyAnnotations =
    trustOverride ??
    serverDetail?.trustReadOnlyAnnotations ??
    target.trustReadOnlyAnnotations ??
    (target.trustedReadOnly === true || resolvedTool?.trustedReadOnly === true);

  const serverEnabled =
    serverDetail?.enabled ?? target.serverEnabled ?? true;

  let riskGrade: RiskGrade = 'moderate';
  if (destructiveHint === true) {
    riskGrade = 'destructive';
  } else if (readOnlyHint === true) {
    riskGrade = 'safe';
  }

  let governanceMode: GovernanceMode = 'standard_approval';
  if (!serverEnabled) {
    governanceMode = 'disabled';
  } else if (destructiveHint === true) {
    governanceMode = 'destructive_gate';
  } else if (readOnlyHint === true && trustReadOnlyAnnotations) {
    governanceMode = 'trusted_readonly';
  } else if (readOnlyHint === true && !trustReadOnlyAnnotations) {
    governanceMode = 'untrusted_readonly';
  }

  return {
    readOnlyHint,
    destructiveHint,
    openWorldHint,
    idempotentHint,
    trustReadOnlyAnnotations,
    serverEnabled,
    riskGrade,
    governanceMode,
  };
}

// ───────────────────────── 多端调用代码片段生成 ─────────────────────────

function shellEscapeSingleQuoted(text: string): string {
  return text.replace(/'/g, "'\\''");
}

function buildInvocationSnippets(params: {
  serverId: string;
  serverName: string;
  toolName: string;
  args: Record<string, unknown>;
  isEn: boolean;
}): {
  jsonRpc: string;
  workbench: string;
  cli: string;
} {
  const { serverId, serverName, toolName, args, isEn } = params;
  const formattedArgs = JSON.stringify(args, null, 2);

  const jsonRpc = JSON.stringify(
    {
      jsonrpc: '2.0',
      id: 'playground-1',
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: args,
      },
    },
    null,
    2,
  );

  const workbench = isEn
    ? [
        `Please invoke MCP tool \`${toolName}\` on server "${serverName}" (serverId: ${serverId}) for a controlled verification run.`,
        '',
        'Arguments (JSON):',
        '```json',
        formattedArgs,
        '```',
        '',
        'Checklist:',
        '1. Confirm the cached schema and permission boundary with `list_mcp_tools` / `describe_mcp_tool` first.',
        '2. Execute via `call_mcp_tool` using the exact arguments above (if an approval gate is triggered, explain the risk and wait for my approval).',
        '3. Summarize the output concisely, or report troubleshooting steps if the remote server returns an error.',
      ].join('\n')
    : [
        `请使用 MCP 服务器「${serverName}」（serverId: ${serverId}）上的工具 \`${toolName}\` 执行一次受控演练调用。`,
        '',
        '调用参数（JSON）：',
        '```json',
        formattedArgs,
        '```',
        '',
        '执行要求：',
        '1. 先调用 `list_mcp_tools` / `describe_mcp_tool` 核对工具定义与权限边界；',
        '2. 严格按上述参数通过 `call_mcp_tool` 发起调用（如触发人工审批闸门，请先说明风险并等待我确认）；',
        '3. 返回结构化结果摘要，如远端报错请给出排查建议。',
      ].join('\n');

  const invokeBody = JSON.stringify({ toolName, args });
  const safeServerId = shellEscapeSingleQuoted(serverId);
  const safeToolName = shellEscapeSingleQuoted(toolName);
  const safeBody = shellEscapeSingleQuoted(invokeBody);
  const encodedId = encodeURIComponent(serverId);

  const cli = [
    '# 1. Probe MCP server health & refresh cached tool schema',
    `acf mcp probe '${safeServerId}'`,
    '',
    '# 2. Inspect cached tool entry via acf CLI',
    `acf mcp tools --server '${safeServerId}' -q '${safeToolName}' --json`,
    '',
    '# 3. Direct admin verification invoke against AutoCodeFlow control plane',
    `curl -sS -X POST "\${ACF_API_URL:-http://localhost:3000/api}/mcp-servers/${encodedId}/invoke" \\`,
    '  -H "Authorization: Bearer ${ACF_TOKEN:?Please export ACF_TOKEN first}" \\',
    '  -H "Content-Type: application/json" \\',
    `  -d '${safeBody}'`,
  ].join('\n');

  return { jsonRpc, workbench, cli };
}

// ───────────────────────── 带复制微动效按钮 ─────────────────────────

interface CopySnippetButtonProps {
  text: string;
  label: string;
  copiedLabel: string;
  copiedToast: string;
  copyFailToast: string;
  testId?: string;
}

function CopySnippetButton({
  text,
  label,
  copiedLabel,
  copiedToast,
  copyFailToast,
  testId,
}: CopySnippetButtonProps) {
  const { token } = theme.useToken();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      message.success(copiedToast);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1800);
    } else {
      message.error(copyFailToast);
    }
  };

  return (
    <Button
      size="small"
      type={copied ? 'default' : 'primary'}
      ghost={!copied}
      icon={copied ? <CheckOutlined /> : <CopyOutlined />}
      data-testid={testId}
      data-copied={copied ? 'true' : 'false'}
      onClick={(e) => void handleCopy(e)}
      style={{
        backgroundColor: copied ? token.colorSuccessBg : undefined,
        borderColor: copied ? token.colorSuccessBorder : undefined,
        color: copied ? token.colorSuccessText : undefined,
        transform: copied ? 'scale(1.03)' : 'scale(1)',
        transition:
          'background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, transform 0.15s ease',
      }}
    >
      {copied ? copiedLabel : label}
    </Button>
  );
}

// ───────────────────────── 安全边界可视化卡片 ─────────────────────────

interface SecurityBoundaryCardProps {
  assessment: SecurityAssessment;
  copy: CopyBundle;
}

function SecurityBoundaryCard({ assessment, copy }: SecurityBoundaryCardProps) {
  const { token } = theme.useToken();
  const sec = copy.security;

  const riskBadge =
    assessment.riskGrade === 'destructive'
      ? { color: 'error' as const, icon: <StopOutlined />, label: sec.riskDestructive }
      : assessment.riskGrade === 'safe'
        ? { color: 'success' as const, icon: <SafetyCertificateOutlined />, label: sec.riskSafe }
        : { color: 'warning' as const, icon: <WarningOutlined />, label: sec.riskModerate };

  const readOnlyCell =
    assessment.readOnlyHint === true
      ? {
          bg: token.colorSuccessBg,
          border: token.colorSuccessBorder,
          tagColor: 'success' as const,
          icon: <EyeOutlined style={{ color: token.colorSuccess }} />,
          badge: sec.readOnlyTrueBadge,
          desc: sec.readOnlyTrueDesc,
        }
      : assessment.readOnlyHint === false
        ? {
            bg: token.colorWarningBg,
            border: token.colorWarningBorder,
            tagColor: 'warning' as const,
            icon: <ExclamationCircleOutlined style={{ color: token.colorWarning }} />,
            badge: sec.readOnlyFalseBadge,
            desc: sec.readOnlyFalseDesc,
          }
        : {
            bg: token.colorFillQuaternary,
            border: token.colorBorderSecondary,
            tagColor: 'default' as const,
            icon: <ExclamationCircleOutlined style={{ color: token.colorTextSecondary }} />,
            badge: sec.readOnlyUnsetBadge,
            desc: sec.readOnlyUnsetDesc,
          };

  const destructiveCell =
    assessment.destructiveHint === true
      ? {
          bg: token.colorErrorBg,
          border: token.colorErrorBorder,
          tagColor: 'error' as const,
          icon: <StopOutlined style={{ color: token.colorError }} />,
          badge: sec.destructiveTrueBadge,
          desc: sec.destructiveTrueDesc,
        }
      : assessment.destructiveHint === false
        ? {
            bg: token.colorSuccessBg,
            border: token.colorSuccessBorder,
            tagColor: 'success' as const,
            icon: <CheckCircleOutlined style={{ color: token.colorSuccess }} />,
            badge: sec.destructiveFalseBadge,
            desc: sec.destructiveFalseDesc,
          }
        : assessment.readOnlyHint === true
          ? {
              bg: token.colorFillQuaternary,
              border: token.colorBorderSecondary,
              tagColor: 'default' as const,
              icon: <CheckCircleOutlined style={{ color: token.colorSuccess }} />,
              badge: sec.destructiveInferredSafeBadge,
              desc: sec.destructiveInferredSafeDesc,
            }
          : {
              bg: token.colorFillQuaternary,
              border: token.colorBorderSecondary,
              tagColor: 'warning' as const,
              icon: <WarningOutlined style={{ color: token.colorWarning }} />,
              badge: sec.destructiveUnsetBadge,
              desc: sec.destructiveUnsetDesc,
            };

  const openWorldCell =
    assessment.openWorldHint === true
      ? {
          bg: token.colorInfoBg,
          border: token.colorInfoBorder,
          tagColor: 'processing' as const,
          icon: <GlobalOutlined style={{ color: token.colorInfo }} />,
          badge: sec.openWorldTrueBadge,
          desc: sec.openWorldTrueDesc,
        }
      : assessment.openWorldHint === false
        ? {
            bg: token.colorFillQuaternary,
            border: token.colorBorderSecondary,
            tagColor: 'default' as const,
            icon: <GlobalOutlined style={{ color: token.colorTextSecondary }} />,
            badge: sec.openWorldFalseBadge,
            desc: sec.openWorldFalseDesc,
          }
        : {
            bg: token.colorInfoBg,
            border: token.colorBorderSecondary,
            tagColor: 'blue' as const,
            icon: <GlobalOutlined style={{ color: token.colorInfo }} />,
            badge: sec.openWorldUnsetBadge,
            desc: sec.openWorldUnsetDesc,
          };

  const policyCell =
    assessment.governanceMode === 'disabled'
      ? {
          bg: token.colorFillQuaternary,
          border: token.colorBorderSecondary,
          tagColor: 'default' as const,
          icon: <CloseCircleOutlined style={{ color: token.colorTextSecondary }} />,
          badge: sec.policyDisabledBadge,
          desc: sec.policyDisabledDesc,
        }
      : assessment.governanceMode === 'trusted_readonly'
        ? {
            bg: token.colorSuccessBg,
            border: token.colorSuccessBorder,
            tagColor: 'success' as const,
            icon: <SafetyCertificateOutlined style={{ color: token.colorSuccess }} />,
            badge: sec.policyTrustedBadge,
            desc: sec.policyTrustedDesc,
          }
        : assessment.governanceMode === 'destructive_gate'
          ? {
              bg: token.colorErrorBg,
              border: token.colorErrorBorder,
              tagColor: 'error' as const,
              icon: <SafetyCertificateOutlined style={{ color: token.colorError }} />,
              badge: sec.policyDestructiveBadge,
              desc: sec.policyDestructiveDesc,
            }
          : assessment.governanceMode === 'untrusted_readonly'
            ? {
                bg: token.colorWarningBg,
                border: token.colorWarningBorder,
                tagColor: 'warning' as const,
                icon: <SafetyCertificateOutlined style={{ color: token.colorWarning }} />,
                badge: sec.policyUntrustedBadge,
                desc: sec.policyUntrustedDesc,
              }
            : {
                bg: token.colorInfoBg,
                border: token.colorInfoBorder,
                tagColor: 'blue' as const,
                icon: <SafetyCertificateOutlined style={{ color: token.colorPrimary }} />,
                badge: sec.policyStandardBadge,
                desc: sec.policyStandardDesc,
              };

  const cells = [
    { key: 'readOnlyHint', title: sec.readOnlyTitle, ...readOnlyCell },
    { key: 'destructiveHint', title: sec.destructiveTitle, ...destructiveCell },
    { key: 'openWorldHint', title: sec.openWorldTitle, ...openWorldCell },
    { key: 'agentPolicy', title: sec.policyTitle, ...policyCell },
  ];

  return (
    <Card
      size="small"
      data-testid="mcp-security-boundary-card"
      title={
        <Space size={8}>
          <SafetyCertificateOutlined style={{ color: token.colorPrimary }} />
          <span>{sec.cardTitle}</span>
        </Space>
      }
      extra={
        <Space size={6} wrap>
          {assessment.idempotentHint !== undefined && (
            <Tag color={assessment.idempotentHint ? 'cyan' : 'default'}>
              {assessment.idempotentHint
                ? sec.idempotentTrueTag
                : sec.idempotentFalseTag}
            </Tag>
          )}
          <Tag color={riskBadge.color} icon={riskBadge.icon}>
            {riskBadge.label}
          </Tag>
        </Space>
      }
      styles={{ body: { padding: 12 } }}
    >
      <Row gutter={[10, 10]}>
        {cells.map((cell) => (
          <Col xs={24} sm={12} key={cell.key}>
            <div
              data-testid={`mcp-security-cell-${cell.key}`}
              style={{
                height: '100%',
                padding: '10px 12px',
                borderRadius: token.borderRadiusLG,
                backgroundColor: cell.bg,
                border: `1px solid ${cell.border}`,
              }}
            >
              <Space
                orientation="vertical"
                size={6}
                style={{ width: '100%' }}
              >
                <Space
                  size={6}
                  style={{ width: '100%', justifyContent: 'space-between' }}
                  wrap
                >
                  <Space size={6}>
                    {cell.icon}
                    <Text strong style={{ fontSize: 12 }}>
                      {cell.title}
                    </Text>
                  </Space>
                  <Tag color={cell.tagColor} style={{ marginInlineEnd: 0 }}>
                    {cell.badge}
                  </Tag>
                </Space>
                <Text type="secondary" style={{ fontSize: 12, lineHeight: 1.5 }}>
                  {cell.desc}
                </Text>
              </Space>
            </div>
          </Col>
        ))}
      </Row>
    </Card>
  );
}

// ───────────────────────── 单字段可视化表单控件 ─────────────────────────

interface SchemaFieldControlProps {
  field: ParsedSchemaField;
  value: unknown;
  complexDraft: string;
  complexError?: string;
  fieldIssues: ValidationIssue[];
  copy: CopyBundle;
  onChangeValue: (name: string, nextVal: unknown, remove?: boolean) => void;
  onChangeComplex: (
    field: ParsedSchemaField,
    rawText: string,
  ) => void;
  onFormatComplex: (field: ParsedSchemaField) => void;
}

function SchemaFieldControl({
  field,
  value,
  complexDraft,
  complexError,
  fieldIssues,
  copy,
  onChangeValue,
  onChangeComplex,
  onFormatComplex,
}: SchemaFieldControlProps) {
  const { token } = theme.useToken();
  const hasError = Boolean(complexError) || fieldIssues.length > 0;
  const rangeHint = copy.form.rangeLabel(
    field.minimum ?? field.exclusiveMinimum,
    field.maximum ?? field.exclusiveMaximum,
  );

  // enum 下拉（按字符串索引精确还原原始类型，支持 string / number / boolean 枚举）
  const enumOptions = useMemo(() => {
    if (!field.enumValues) return [];
    return field.enumValues.map((item, idx) => ({
      value: String(idx),
      label: typeof item === 'string' ? item : JSON.stringify(item),
      raw: item,
    }));
  }, [field.enumValues]);

  const selectedEnumKey = useMemo(() => {
    if (!field.enumValues || value === undefined) return undefined;
    const idx = field.enumValues.findIndex((item) => Object.is(item, value));
    return idx >= 0 ? String(idx) : undefined;
  }, [field.enumValues, value]);

  const effectiveMin =
    field.minimum ??
    (field.exclusiveMinimum !== undefined
      ? field.kind === 'integer'
        ? Math.floor(field.exclusiveMinimum) + 1
        : field.exclusiveMinimum
      : undefined);

  const effectiveMax =
    field.maximum ??
    (field.exclusiveMaximum !== undefined
      ? field.kind === 'integer'
        ? Math.ceil(field.exclusiveMaximum) - 1
        : field.exclusiveMaximum
      : undefined);

  const typeLabel = field.enumValues
    ? `${field.kind} · enum`
    : field.format
      ? `${field.kind} (${field.format})`
      : field.kind;

  return (
    <div
      data-testid={`mcp-field-row-${field.name}`}
      style={{
        padding: '10px 12px',
        borderRadius: token.borderRadiusLG,
        border: `1px solid ${hasError ? token.colorErrorBorder : token.colorBorderSecondary}`,
        backgroundColor: hasError
          ? token.colorErrorBg
          : token.colorBgContainer,
        transition: 'border-color 0.2s ease, background-color 0.2s ease',
      }}
    >
      <Space orientation="vertical" size={6} style={{ width: '100%' }}>
        {/* 字段标题行：字段名 + 必填标红 + 类型徽标 + 约束提示 + 描述 Tooltip */}
        <Space
          size={6}
          wrap
          style={{ width: '100%', justifyContent: 'space-between' }}
        >
          <Space size={6} wrap>
            {field.required && (
              <Text
                aria-hidden="true"
                style={{
                  color: token.colorError,
                  fontWeight: 700,
                  lineHeight: 1,
                }}
              >
                *
              </Text>
            )}
            <Text code strong>
              {field.name}
            </Text>
            {field.required ? (
              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                {copy.form.requiredBadge}
              </Tag>
            ) : (
              <Tag color="default" style={{ marginInlineEnd: 0 }}>
                {copy.form.optionalBadge}
              </Tag>
            )}
            <Tag
              color="geekblue"
              style={{
                marginInlineEnd: 0,
                fontFamily: token.fontFamilyCode,
                fontSize: 11,
              }}
            >
              {typeLabel}
            </Tag>
            {rangeHint && (
              <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {rangeHint}
              </Tag>
            )}
            {field.description && (
              <Tooltip title={field.description}>
                <QuestionCircleOutlined
                  aria-label={`${field.name} description`}
                  style={{ color: token.colorTextSecondary, cursor: 'help' }}
                />
              </Tooltip>
            )}
          </Space>

          {(field.kind === 'array' || field.kind === 'object') && (
            <Button
              size="small"
              type="text"
              icon={<CodeOutlined />}
              onClick={() => onFormatComplex(field)}
            >
              {copy.form.formatJsonBtn}
            </Button>
          )}
        </Space>

        {field.description && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {field.description}
          </Text>
        )}

        {/* 按类型渲染对应交互控件 */}
        {field.enumValues && field.enumValues.length > 0 ? (
          <Select
            allowClear
            style={{ width: '100%' }}
            status={hasError ? 'error' : undefined}
            placeholder={copy.form.selectEnumPlaceholder}
            aria-label={field.name}
            data-testid={`mcp-input-${field.name}`}
            value={selectedEnumKey}
            options={enumOptions.map(({ value: optVal, label }) => ({
              value: optVal,
              label,
            }))}
            onChange={(nextKey: string | undefined) => {
              if (nextKey === undefined) {
                onChangeValue(field.name, undefined, true);
                return;
              }
              const matched = enumOptions.find((opt) => opt.value === nextKey);
              if (matched) {
                onChangeValue(field.name, matched.raw);
              }
            }}
          />
        ) : field.kind === 'boolean' ? (
          <Space size={10} align="center">
            <Switch
              aria-label={field.name}
              data-testid={`mcp-input-${field.name}`}
              checked={value === true}
              onChange={(checked) => onChangeValue(field.name, checked)}
            />
            <Text code type={value === undefined ? 'secondary' : undefined}>
              {value === undefined
                ? copy.form.unsetLabel
                : value === true
                  ? copy.form.boolTrue
                  : copy.form.boolFalse}
            </Text>
            {value !== undefined && !field.required && (
              <Button
                size="small"
                type="link"
                onClick={() => onChangeValue(field.name, undefined, true)}
              >
                {copy.form.clearFieldBtn}
              </Button>
            )}
          </Space>
        ) : field.kind === 'number' || field.kind === 'integer' ? (
          <InputNumber
            style={{ width: '100%' }}
            status={hasError ? 'error' : undefined}
            aria-label={field.name}
            data-testid={`mcp-input-${field.name}`}
            min={effectiveMin}
            max={effectiveMax}
            step={field.kind === 'integer' ? 1 : 0.1}
            precision={field.kind === 'integer' ? 0 : undefined}
            placeholder={copy.form.inputNumberPlaceholder(rangeHint)}
            value={typeof value === 'number' ? value : null}
            onChange={(nextVal) => {
              if (nextVal === null || nextVal === undefined) {
                onChangeValue(field.name, undefined, true);
              } else {
                onChangeValue(field.name, Number(nextVal));
              }
            }}
          />
        ) : field.kind === 'array' || field.kind === 'object' ? (
          <Input.TextArea
            rows={3}
            status={hasError ? 'error' : undefined}
            aria-label={field.name}
            data-testid={`mcp-input-${field.name}`}
            value={complexDraft}
            placeholder={
              field.kind === 'array'
                ? copy.form.inputArrayPlaceholder
                : copy.form.inputObjectPlaceholder
            }
            onChange={(e) => onChangeComplex(field, e.target.value)}
            style={{ fontFamily: token.fontFamilyCode, fontSize: 12 }}
          />
        ) : (
          <Input
            allowClear
            status={hasError ? 'error' : undefined}
            aria-label={field.name}
            data-testid={`mcp-input-${field.name}`}
            placeholder={copy.form.inputStringPlaceholder(field.name)}
            value={typeof value === 'string' ? value : value === undefined ? '' : String(value)}
            onChange={(e) => {
              const next = e.target.value;
              if (next === '' && !field.required) {
                onChangeValue(field.name, undefined, true);
              } else {
                onChangeValue(field.name, next);
              }
            }}
          />
        )}

        {/* 字段级实时校验错误 */}
        {complexError ? (
          <Text type="danger" style={{ fontSize: 12 }}>
            {complexError}
          </Text>
        ) : (
          fieldIssues.map((issue, idx) => (
            <Text key={`${issue.kind}-${idx}`} type="danger" style={{ fontSize: 12 }}>
              {issue.message}
            </Text>
          ))
        )}
      </Space>
    </div>
  );
}

// ───────────────────────── 主抽屉组件 ─────────────────────────

export function McpToolPlaygroundDrawer({
  target,
  onClose,
  tool: explicitTool,
  tools: explicitTools,
  trustReadOnlyAnnotations,
  onInvoked,
}: McpToolPlaygroundDrawerProps) {
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  // 服务器详情与 Schema 加载状态
  const [serverDetail, setServerDetail] =
    useState<McpServerDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // 同服务器多工具切换状态（当用户在抽屉内切换工具时生效）
  const [selectedToolName, setSelectedToolName] = useState<string | null>(null);

  // 表单 / 原始 JSON 双向演练状态
  const [editorMode, setEditorMode] = useState<EditorMode>('form');
  const [argsObject, setArgsObject] = useState<Record<string, unknown>>({});
  const [rawJsonText, setRawJsonText] = useState<string>('{}');
  const [rawJsonError, setRawJsonError] = useState<string | null>(null);
  const [complexDrafts, setComplexDrafts] = useState<Record<string, string>>({});
  const [complexErrors, setComplexErrors] = useState<Record<string, string>>({});

  // 实时试调执行与输出检查状态
  const [invoking, setInvoking] = useState(false);
  const [invokeOutcome, setInvokeOutcome] = useState<LiveInvokeOutcome | null>(
    null,
  );
  const [invokeError, setInvokeError] = useState<{
    message: string;
    latencyMs: number;
  } | null>(null);
  const [outputView, setOutputView] = useState<OutputViewMode>('pretty');
  const invokeSeqRef = useRef(0);

  const targetKey = target ? `${target.serverId}::${target.name ?? ''}` : null;
  const hasInlineSchema = Boolean(
    target?.name &&
      (isPlainObject(explicitTool?.inputSchema) ||
        isPlainObject(target?.inputSchema) ||
        Boolean(
          explicitTools?.some(
            (item) =>
              item.name === target.name && isPlainObject(item.inputSchema),
          ),
        )),
  );

  // 切换目标服务器/工具时重置演练态
  useEffect(() => {
    invokeSeqRef.current += 1;
    setSelectedToolName(null);
    setArgsObject({});
    setRawJsonText('{}');
    setRawJsonError(null);
    setComplexDrafts({});
    setComplexErrors({});
    setEditorMode('form');
    setServerDetail(null);
    setDetailError(null);
    setReloadNonce(0);
    setInvoking(false);
    setInvokeOutcome(null);
    setInvokeError(null);
    setOutputView('pretty');
  }, [targetKey]);

  // 组件卸载时使在途调用失效，避免卸载后 setState
  useEffect(() => {
    return () => {
      invokeSeqRef.current += 1;
    };
  }, []);

  // 当未直接提供 inputSchema 或用户手动点击「刷新 Schema」时拉取 GET /api/mcp-servers/:id
  useEffect(() => {
    if (!target || !target.serverId) {
      setLoadingDetail(false);
      return;
    }
    if (hasInlineSchema && reloadNonce === 0) {
      setLoadingDetail(false);
      return;
    }

    const controller = new AbortController();
    setLoadingDetail(true);
    setDetailError(null);

    client
      .get<McpServerDetailResponse>(
        `/mcp-servers/${encodeURIComponent(target.serverId)}`,
        {
          signal: controller.signal,
          skipGlobalToast: true,
        },
      )
      .then((res) => {
        if (!controller.signal.aborted) {
          setServerDetail(res);
          setLoadingDetail(false);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setDetailError(getErrMsg(err, copy.loadSchemaFail));
          setLoadingDetail(false);
        }
      });

    return () => controller.abort();
  }, [target, targetKey, hasInlineSchema, reloadNonce, copy.loadSchemaFail]);

  // 当前服务器可用工具列表（优先已刷新的 serverDetail，其次父页面传入的 tools）
  const availableTools = useMemo<McpCachedToolItem[]>(() => {
    if (serverDetail?.toolsCache) return serverDetail.toolsCache;
    if (explicitTools && explicitTools.length > 0) return explicitTools;
    return [];
  }, [serverDetail, explicitTools]);

  // 实际生效的工具名：抽屉内手动选择 > 初始 target.name > 服务器缓存首个工具
  const effectiveToolName = useMemo(() => {
    if (!target) return '';
    if (selectedToolName) return selectedToolName;
    if (target.name) return target.name;
    return availableTools[0]?.name ?? '';
  }, [target, selectedToolName, availableTools]);

  const isSwitchedTool = Boolean(
    target &&
      effectiveToolName &&
      target.name &&
      effectiveToolName !== target.name,
  );

  // 合并最终工具定义：显式刷新后的 serverDetail 优先，其次 explicitTool / explicitTools，最后 target
  const matchedCachedTool = useMemo<McpCachedToolItem | null>(() => {
    if (!target || !effectiveToolName) return null;
    if (serverDetail?.toolsCache) {
      const found = serverDetail.toolsCache.find(
        (item) => item.name === effectiveToolName,
      );
      if (found) return found;
    }
    if (explicitTool && explicitTool.name === effectiveToolName) {
      return explicitTool;
    }
    if (explicitTools && explicitTools.length > 0) {
      const found = explicitTools.find(
        (item) => item.name === effectiveToolName,
      );
      if (found) return found;
    }
    if (!isSwitchedTool && isPlainObject(target.inputSchema)) {
      return {
        name: effectiveToolName,
        description: target.description ?? null,
        inputSchema: target.inputSchema,
        readOnlyHint: target.readOnlyHint,
        destructiveHint: target.destructiveHint,
        openWorldHint: target.openWorldHint,
        idempotentHint: target.idempotentHint,
        trustedReadOnly: target.trustedReadOnly,
        annotations: target.annotations,
      };
    }
    return null;
  }, [
    target,
    effectiveToolName,
    serverDetail,
    explicitTool,
    explicitTools,
    isSwitchedTool,
  ]);

  const effectiveTarget = useMemo<McpPlaygroundTarget | null>(() => {
    if (!target) return null;
    if (!isSwitchedTool && target.name) return target;
    return {
      serverId: target.serverId,
      serverName: serverDetail?.name ?? target.serverName,
      name: effectiveToolName,
      description: matchedCachedTool?.description ?? null,
      inputSchema: matchedCachedTool?.inputSchema ?? null,
      readOnlyHint: matchedCachedTool?.readOnlyHint,
      destructiveHint: matchedCachedTool?.destructiveHint,
      openWorldHint: matchedCachedTool?.openWorldHint,
      idempotentHint: matchedCachedTool?.idempotentHint,
      trustedReadOnly: matchedCachedTool?.trustedReadOnly,
      annotations: matchedCachedTool?.annotations ?? null,
      trustReadOnlyAnnotations:
        serverDetail?.trustReadOnlyAnnotations ??
        target.trustReadOnlyAnnotations,
      serverUrl: serverDetail?.url ?? target.serverUrl,
      serverEnabled: serverDetail?.enabled ?? target.serverEnabled,
    };
  }, [
    target,
    isSwitchedTool,
    effectiveToolName,
    matchedCachedTool,
    serverDetail,
  ]);

  const missingInCache = Boolean(
    target &&
      effectiveToolName &&
      !loadingDetail &&
      serverDetail?.toolsCache &&
      !serverDetail.toolsCache.some((item) => item.name === effectiveToolName) &&
      !hasInlineSchema,
  );

  const noCachedTools = Boolean(
    target && !loadingDetail && !detailError && !effectiveToolName,
  );

  const parsedSchema = useMemo(
    () =>
      parseInputSchema(
        matchedCachedTool?.inputSchema ??
          (!isSwitchedTool ? target?.inputSchema : null),
      ),
    [matchedCachedTool, target, isSwitchedTool],
  );

  const securityAssessment = useMemo<SecurityAssessment | null>(() => {
    if (!effectiveTarget || !effectiveToolName) return null;
    return assessSecurityBoundary(
      effectiveTarget,
      matchedCachedTool,
      serverDetail,
      trustReadOnlyAnnotations,
    );
  }, [
    effectiveTarget,
    effectiveToolName,
    matchedCachedTool,
    serverDetail,
    trustReadOnlyAnnotations,
  ]);

  // 实时校验结果
  const validationIssues = useMemo(
    () =>
      validateArguments(
        parsedSchema,
        argsObject,
        complexErrors,
        rawJsonError,
        copy,
      ),
    [parsedSchema, argsObject, complexErrors, rawJsonError, copy],
  );

  const missingRequiredFields = useMemo(
    () =>
      validationIssues
        .filter((issue) => issue.kind === 'missing_required')
        .map((issue) => issue.field),
    [validationIssues],
  );

  const otherValidationIssues = useMemo(
    () => validationIssues.filter((issue) => issue.kind !== 'missing_required'),
    [validationIssues],
  );

  const issuesByField = useMemo(() => {
    const map = new Map<string, ValidationIssue[]>();
    for (const issue of validationIssues) {
      if (issue.field === '$root') continue;
      const list = map.get(issue.field) ?? [];
      list.push(issue);
      map.set(issue.field, list);
    }
    return map;
  }, [validationIssues]);

  // 表单改动 -> 实时同步至原始 JSON
  const handleFormValueChange = useCallback(
    (name: string, nextVal: unknown, remove = false) => {
      setArgsObject((prev) => {
        const next = { ...prev };
        if (remove || nextVal === undefined) {
          delete next[name];
        } else {
          next[name] = nextVal;
        }
        setRawJsonText(JSON.stringify(next, null, 2));
        setRawJsonError(null);
        return next;
      });
    },
    [],
  );

  // array/object 字段编辑 -> 实时语法与类型校验并同步
  const handleComplexFieldChange = useCallback(
    (field: ParsedSchemaField, rawText: string) => {
      setComplexDrafts((prev) => ({ ...prev, [field.name]: rawText }));
      const trimmed = rawText.trim();

      if (!trimmed) {
        setComplexErrors((prev) => {
          const next = { ...prev };
          delete next[field.name];
          return next;
        });
        handleFormValueChange(field.name, undefined, true);
        return;
      }

      try {
        const parsed = JSON.parse(trimmed);
        if (field.kind === 'array' && !Array.isArray(parsed)) {
          setComplexErrors((prev) => ({
            ...prev,
            [field.name]: copy.form.complexMustBeArray,
          }));
          return;
        }
        if (field.kind === 'object' && !isPlainObject(parsed)) {
          setComplexErrors((prev) => ({
            ...prev,
            [field.name]: copy.form.complexMustBeObject,
          }));
          return;
        }
        setComplexErrors((prev) => {
          const next = { ...prev };
          delete next[field.name];
          return next;
        });
        handleFormValueChange(field.name, parsed);
      } catch {
        setComplexErrors((prev) => ({
          ...prev,
          [field.name]: copy.form.complexInvalidJson,
        }));
      }
    },
    [
      copy.form.complexInvalidJson,
      copy.form.complexMustBeArray,
      copy.form.complexMustBeObject,
      handleFormValueChange,
    ],
  );

  const handleFormatComplexField = useCallback(
    (field: ParsedSchemaField) => {
      const currentDraft = complexDrafts[field.name] ?? '';
      if (!currentDraft.trim()) return;
      try {
        const parsed = JSON.parse(currentDraft);
        const formatted = JSON.stringify(parsed, null, 2);
        setComplexDrafts((prev) => ({ ...prev, [field.name]: formatted }));
        message.success(copy.form.formatOkToast);
      } catch {
        setComplexErrors((prev) => ({
          ...prev,
          [field.name]: copy.form.complexInvalidJson,
        }));
      }
    },
    [complexDrafts, copy.form.complexInvalidJson, copy.form.formatOkToast],
  );

  // 原始 JSON 模式改动 -> 实时反向同步至表单
  const handleRawJsonChange = useCallback(
    (nextText: string) => {
      setRawJsonText(nextText);
      const trimmed = nextText.trim();
      if (!trimmed) {
        setRawJsonError(null);
        setArgsObject({});
        setComplexDrafts(syncComplexDrafts(parsedSchema.fields, {}));
        setComplexErrors({});
        return;
      }
      try {
        const parsed = JSON.parse(trimmed);
        if (!isPlainObject(parsed)) {
          setRawJsonError(copy.form.rawJsonMustBeObject);
          return;
        }
        setRawJsonError(null);
        setArgsObject(parsed);
        setComplexDrafts(syncComplexDrafts(parsedSchema.fields, parsed));
        setComplexErrors({});
      } catch {
        setRawJsonError(copy.form.rawJsonInvalidSyntax);
      }
    },
    [
      parsedSchema.fields,
      copy.form.rawJsonInvalidSyntax,
      copy.form.rawJsonMustBeObject,
    ],
  );

  const handleFormatRawJson = useCallback(() => {
    const trimmed = rawJsonText.trim();
    if (!trimmed) {
      setRawJsonText('{}');
      return;
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (!isPlainObject(parsed)) {
        setRawJsonError(copy.form.rawJsonMustBeObject);
        return;
      }
      setRawJsonText(JSON.stringify(parsed, null, 2));
      setRawJsonError(null);
      message.success(copy.form.formatOkToast);
    } catch {
      setRawJsonError(copy.form.rawJsonInvalidSyntax);
    }
  }, [
    rawJsonText,
    copy.form.formatOkToast,
    copy.form.rawJsonInvalidSyntax,
    copy.form.rawJsonMustBeObject,
  ]);

  // 一键自动填充示例参数
  const handleAutoFillSample = useCallback(() => {
    const sample = buildSampleArguments(parsedSchema);
    setArgsObject(sample);
    setRawJsonText(JSON.stringify(sample, null, 2));
    setRawJsonError(null);
    setComplexDrafts(syncComplexDrafts(parsedSchema.fields, sample));
    setComplexErrors({});
    message.success(copy.form.autoFilledToast);
  }, [parsedSchema, copy.form.autoFilledToast]);

  // 清空参数
  const handleClearArgs = useCallback(() => {
    setArgsObject({});
    setRawJsonText('{}');
    setRawJsonError(null);
    setComplexDrafts({});
    setComplexErrors({});
  }, []);

  // 在同一 MCP 服务器内切换调试目标工具
  const handleSwitchTool = useCallback((nextToolName: string) => {
    invokeSeqRef.current += 1;
    setSelectedToolName(nextToolName);
    setArgsObject({});
    setRawJsonText('{}');
    setRawJsonError(null);
    setComplexDrafts({});
    setComplexErrors({});
    setInvoking(false);
    setInvokeOutcome(null);
    setInvokeError(null);
    setOutputView('pretty');
  }, []);

  // 实时试调当前 MCP 工具（POST /mcp-servers/:id/invoke）
  const handleRunTool = useCallback(async () => {
    if (!target || !effectiveToolName) return;
    if (rawJsonError || Object.keys(complexErrors).length > 0) {
      message.error(copy.invoke.invalidJsonBeforeRun);
      return;
    }
    const seq = ++invokeSeqRef.current;
    setInvoking(true);
    setInvokeError(null);
    const startedAt = Date.now();
    try {
      const res = await client.post<LiveInvokeResponse>(
        `/mcp-servers/${encodeURIComponent(target.serverId)}/invoke`,
        { toolName: effectiveToolName, args: argsObject },
        { skipGlobalToast: true },
      );
      if (invokeSeqRef.current !== seq) return;
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const content = typeof res?.content === 'string' ? res.content : '';
      const parsedJson = tryPrettyJson(content);
      setInvokeOutcome({
        result: {
          ok: Boolean(res?.ok),
          isError: Boolean(res?.isError),
          content,
          truncated: Boolean(res?.truncated),
        },
        latencyMs,
        executedAt: new Date().toLocaleTimeString(),
        toolName: effectiveToolName,
        parsedJson,
      });
      setOutputView(parsedJson ? 'pretty' : 'raw');
      onInvoked?.();
    } catch (err: unknown) {
      if (invokeSeqRef.current !== seq) return;
      const latencyMs = Math.max(0, Date.now() - startedAt);
      setInvokeOutcome(null);
      setInvokeError({
        message: getErrMsg(err, copy.invoke.requestFailTitle),
        latencyMs,
      });
    } finally {
      if (invokeSeqRef.current === seq) {
        setInvoking(false);
      }
    }
  }, [
    target,
    effectiveToolName,
    rawJsonError,
    complexErrors,
    argsObject,
    copy.invoke.invalidJsonBeforeRun,
    copy.invoke.requestFailTitle,
    onInvoked,
  ]);

  const handleClearInvokeOutput = useCallback(() => {
    setInvokeOutcome(null);
    setInvokeError(null);
  }, []);

  const effectiveDescription =
    matchedCachedTool?.description ??
    (!isSwitchedTool ? target?.description : null) ??
    null;
  const effectiveServerName = serverDetail?.name ?? target?.serverName ?? '';
  const effectiveServerUrl = serverDetail?.url ?? target?.serverUrl;
  const effectiveServerEnabled =
    serverDetail?.enabled ?? target?.serverEnabled ?? true;
  const hasJsonSyntaxErrors =
    rawJsonError !== null || Object.keys(complexErrors).length > 0;
  const canInvoke =
    Boolean(effectiveToolName) &&
    effectiveServerEnabled &&
    !hasJsonSyntaxErrors;
  const showToolSwitcher =
    availableTools.length > 1 ||
    (availableTools.length >= 1 && !target?.name);

  const displayedInvokeOutput = useMemo(() => {
    if (!invokeOutcome) return '';
    if (outputView === 'pretty' && invokeOutcome.parsedJson !== null) {
      return invokeOutcome.parsedJson;
    }
    return invokeOutcome.result.content;
  }, [invokeOutcome, outputView]);

  const snippets = useMemo(() => {
    if (!target || !effectiveToolName) {
      return { jsonRpc: '', workbench: '', cli: '' };
    }
    return buildInvocationSnippets({
      serverId: target.serverId,
      serverName: effectiveServerName,
      toolName: effectiveToolName,
      args: argsObject,
      isEn,
    });
  }, [target, effectiveServerName, effectiveToolName, argsObject, isEn]);

  const rawSchemaJson = useMemo(
    () => JSON.stringify(parsedSchema.rawSchema, null, 2),
    [parsedSchema.rawSchema],
  );

  const isValid = validationIssues.length === 0;

  const codeBlockStyle: React.CSSProperties = {
    margin: 0,
    padding: '12px 14px',
    borderRadius: token.borderRadiusLG,
    backgroundColor: token.colorFillTertiary,
    border: `1px solid ${token.colorBorderSecondary}`,
    overflowX: 'auto',
    maxHeight: 280,
    fontSize: 12,
    lineHeight: 1.6,
    fontFamily: token.fontFamilyCode,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  };

  return (
    <Drawer
      open={target !== null}
      onClose={onClose}
      size={720}
      destroyOnHidden
      title={
        target ? (
          <Space size={8} wrap>
            <ExperimentOutlined style={{ color: token.colorPrimary }} />
            {effectiveToolName && (
              <Text code strong style={{ fontSize: 14 }}>
                {effectiveToolName}
              </Text>
            )}
            <Tag icon={<CloudServerOutlined />} color="blue" style={{ marginInlineEnd: 0 }}>
              {effectiveServerName}
            </Tag>
            {!effectiveServerEnabled && (
              <Tag color="default" style={{ marginInlineEnd: 0 }}>
                {copy.serverDisabledTag}
              </Tag>
            )}
            {serverDetail?.authRequired && (
              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                {copy.authRequiredTag}
              </Tag>
            )}
          </Space>
        ) : null
      }
      extra={
        target ? (
          <Space size={8}>
            {effectiveToolName && (
              <Tag
                data-testid="mcp-playground-header-status"
                color={isValid ? 'success' : 'error'}
                icon={isValid ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
                style={{ marginInlineEnd: 0 }}
              >
                {isValid
                  ? copy.validation.validBadge
                  : copy.validation.invalidBadge(validationIssues.length)}
              </Tag>
            )}
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loadingDetail}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              {copy.refreshSchema}
            </Button>
          </Space>
        ) : null
      }
    >
      {target && (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {/* 顶部简介、工具切换与描述 */}
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.drawerSubtitle}
            </Text>

            {showToolSwitcher && (
              <div
                data-testid="mcp-playground-tool-switcher"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                  padding: '8px 10px',
                  borderRadius: token.borderRadiusLG,
                  backgroundColor: token.colorFillQuaternary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Space size={6}>
                  <SwapOutlined style={{ color: token.colorPrimary }} />
                  <Text strong style={{ fontSize: 12 }}>
                    {copy.toolSwitcher.label}
                  </Text>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {copy.toolSwitcher.countTag(availableTools.length)}
                  </Tag>
                </Space>
                <Select
                  size="small"
                  showSearch
                  optionFilterProp="label"
                  style={{ flex: 1, minWidth: 220 }}
                  data-testid="mcp-playground-tool-select"
                  placeholder={copy.toolSwitcher.placeholder}
                  value={effectiveToolName || undefined}
                  onChange={handleSwitchTool}
                  options={availableTools.map((item) => ({
                    value: item.name,
                    label: item.description
                      ? `${item.name} — ${item.description}`
                      : item.name,
                  }))}
                />
              </div>
            )}

            {effectiveToolName && (
              <Paragraph
                style={{ margin: 0, color: token.colorText }}
                type={effectiveDescription ? undefined : 'secondary'}
              >
                {effectiveDescription ?? copy.noDescription}
              </Paragraph>
            )}
          </Space>

          {/* Schema 加载中 / 错误 / 无工具 / 漂移缺失提示 */}
          {loadingDetail && (
            <div
              style={{
                textAlign: 'center',
                padding: '20px 0',
                borderRadius: token.borderRadiusLG,
                backgroundColor: token.colorFillQuaternary,
              }}
            >
              <Spin description={copy.loadingSchema} />
            </div>
          )}

          {detailError && (
            <Alert
              type="error"
              showIcon
              title={copy.loadSchemaFail}
              description={detailError}
              action={
                <Button
                  size="small"
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
                  {copy.retry}
                </Button>
              }
            />
          )}

          {noCachedTools && (
            <Empty
              data-testid="mcp-playground-no-tools"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Space orientation="vertical" size={4}>
                  <Text strong>{copy.toolSwitcher.noCachedToolsTitle}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.toolSwitcher.noCachedToolsDesc(effectiveServerName)}
                  </Text>
                </Space>
              }
            />
          )}

          {missingInCache && (
            <Alert
              type="warning"
              showIcon
              title={copy.toolNotFoundTitle}
              description={copy.toolNotFoundDesc(
                effectiveToolName,
                effectiveServerName,
              )}
            />
          )}

          {!noCachedTools && (
            <>

          {/* ──────────── 1. 工具安全边界可视化卡片 ──────────── */}
          {securityAssessment && (
            <SecurityBoundaryCard assessment={securityAssessment} copy={copy} />
          )}

          {/* ──────────── 2. 可视化参数表单 / 原始 JSON 双向演练区 ──────────── */}
          <Card
            size="small"
            data-testid="mcp-playground-form-card"
            title={
              <Space size={8}>
                <FormOutlined style={{ color: token.colorPrimary }} />
                <span>{copy.form.cardTitle}</span>
              </Space>
            }
            extra={
              <Space size={8} wrap>
                <Segmented
                  size="small"
                  data-testid="mcp-editor-mode-switch"
                  value={editorMode}
                  onChange={(val) => setEditorMode(val as EditorMode)}
                  options={[
                    {
                      value: 'form',
                      label: copy.form.modeForm,
                      icon: <FormOutlined />,
                    },
                    {
                      value: 'json',
                      label: copy.form.modeJson,
                      icon: <CodeOutlined />,
                    },
                  ]}
                />
                <Button
                  size="small"
                  type="primary"
                  ghost
                  icon={<ThunderboltOutlined />}
                  data-testid="mcp-autofill-sample-btn"
                  disabled={parsedSchema.fields.length === 0}
                  onClick={handleAutoFillSample}
                >
                  {copy.form.autoFillBtn}
                </Button>
                <Button
                  size="small"
                  icon={<ClearOutlined />}
                  data-testid="mcp-clear-args-btn"
                  onClick={handleClearArgs}
                >
                  {copy.form.clearBtn}
                </Button>
              </Space>
            }
            styles={{ body: { padding: 14 } }}
          >
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              {/* 实时校验状态徽标与明细 */}
              <div
                data-testid="mcp-validation-status-bar"
                style={{
                  padding: '8px 12px',
                  borderRadius: token.borderRadiusLG,
                  backgroundColor: isValid
                    ? token.colorSuccessBg
                    : token.colorErrorBg,
                  border: `1px solid ${isValid ? token.colorSuccessBorder : token.colorErrorBorder}`,
                }}
              >
                <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                  <Space size={8} wrap>
                    <Badge status={isValid ? 'success' : 'error'} />
                    <Text
                      strong
                      style={{
                        color: isValid
                          ? token.colorSuccessText
                          : token.colorErrorText,
                        fontSize: 13,
                      }}
                    >
                      {isValid
                        ? copy.validation.validBadge
                        : copy.validation.invalidBadge(validationIssues.length)}
                    </Text>
                    {isValid && (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.validation.validDetail(parsedSchema.fields.length)}
                      </Text>
                    )}
                  </Space>

                  {missingRequiredFields.length > 0 && (
                    <Space size={6} wrap>
                      <Text type="danger" style={{ fontSize: 12 }}>
                        {copy.validation.missingRequiredHeading}
                      </Text>
                      {missingRequiredFields.map((name) => (
                        <Tag key={name} color="error" style={{ marginInlineEnd: 0 }}>
                          {name}
                        </Tag>
                      ))}
                    </Space>
                  )}

                  {otherValidationIssues.length > 0 && (
                    <Space orientation="vertical" size={2} style={{ width: '100%' }}>
                      <Text type="danger" style={{ fontSize: 12 }}>
                        {copy.validation.otherIssuesHeading}
                      </Text>
                      {otherValidationIssues.slice(0, 5).map((issue, idx) => (
                        <Text
                          key={`${issue.field}-${issue.kind}-${idx}`}
                          type="danger"
                          style={{ fontSize: 12 }}
                        >
                          · {issue.message}
                        </Text>
                      ))}
                    </Space>
                  )}
                </Space>
              </div>

              {editorMode === 'form' ? (
                <>
                  {rawJsonError && (
                    <Alert
                      type="warning"
                      showIcon
                      title={copy.form.switchWithInvalidJsonNotice}
                    />
                  )}
                  {parsedSchema.fields.length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        <Space orientation="vertical" size={4}>
                          <Text strong>{copy.form.noParamsTitle}</Text>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.form.noParamsDesc}
                          </Text>
                        </Space>
                      }
                    />
                  ) : (
                    <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                      {parsedSchema.fields.map((field) => (
                        <SchemaFieldControl
                          key={field.name}
                          field={field}
                          value={argsObject[field.name]}
                          complexDraft={complexDrafts[field.name] ?? ''}
                          complexError={complexErrors[field.name]}
                          fieldIssues={issuesByField.get(field.name) ?? []}
                          copy={copy}
                          onChangeValue={handleFormValueChange}
                          onChangeComplex={handleComplexFieldChange}
                          onFormatComplex={handleFormatComplexField}
                        />
                      ))}
                    </Space>
                  )}
                </>
              ) : (
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  <Space
                    style={{ width: '100%', justifyContent: 'space-between' }}
                    wrap
                  >
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.form.rawJsonHint}
                    </Text>
                    <Button
                      size="small"
                      icon={<CodeOutlined />}
                      onClick={handleFormatRawJson}
                    >
                      {copy.form.formatJsonBtn}
                    </Button>
                  </Space>
                  <Input.TextArea
                    rows={10}
                    status={rawJsonError ? 'error' : undefined}
                    aria-label={copy.form.modeJson}
                    data-testid="mcp-raw-json-editor"
                    value={rawJsonText}
                    onChange={(e) => handleRawJsonChange(e.target.value)}
                    style={{
                      fontFamily: token.fontFamilyCode,
                      fontSize: 12,
                      lineHeight: 1.6,
                    }}
                  />
                  {rawJsonError && (
                    <Alert
                      type="error"
                      showIcon
                      title={copy.form.rawJsonErrorTitle}
                      description={rawJsonError}
                    />
                  )}
                </Space>
              )}
            </Space>
          </Card>

          {/* ──────────── 3. 实时试调执行与响应输出检查 ──────────── */}
          <Card
            size="small"
            data-testid="mcp-live-invoke-card"
            title={
              <Space size={8}>
                <PlayCircleOutlined style={{ color: token.colorPrimary }} />
                <span>{copy.invoke.cardTitle}</span>
              </Space>
            }
            extra={
              <Space size={8} wrap>
                {(invokeOutcome || invokeError) && (
                  <Button
                    size="small"
                    icon={<ClearOutlined />}
                    data-testid="mcp-clear-invoke-output-btn"
                    onClick={handleClearInvokeOutput}
                  >
                    {copy.invoke.clearOutputBtn}
                  </Button>
                )}
                {securityAssessment?.destructiveHint === true ? (
                  <Popconfirm
                    title={copy.invoke.destructiveConfirmTitle}
                    description={copy.invoke.destructiveConfirmDesc(
                      effectiveToolName,
                    )}
                    okText={copy.invoke.destructiveConfirmOk}
                    cancelText={copy.invoke.destructiveConfirmCancel}
                    okButtonProps={{ danger: true }}
                    onConfirm={() => void handleRunTool()}
                  >
                    <Button
                      size="small"
                      type="primary"
                      danger
                      icon={<PlayCircleOutlined />}
                      loading={invoking}
                      disabled={!canInvoke}
                      data-testid="mcp-playground-run-btn"
                    >
                      {invoking ? copy.invoke.runningBtn : copy.invoke.runBtn}
                    </Button>
                  </Popconfirm>
                ) : (
                  <Button
                    size="small"
                    type="primary"
                    icon={<PlayCircleOutlined />}
                    loading={invoking}
                    disabled={!canInvoke}
                    data-testid="mcp-playground-run-btn"
                    onClick={() => void handleRunTool()}
                  >
                    {invoking ? copy.invoke.runningBtn : copy.invoke.runBtn}
                  </Button>
                )}
              </Space>
            }
            styles={{ body: { padding: 14 } }}
          >
            <Space orientation="vertical" size={10} style={{ width: '100%' }}>
              {!effectiveServerEnabled && (
                <Alert
                  type="warning"
                  showIcon
                  title={copy.invoke.serverDisabledHint}
                />
              )}

              {effectiveServerEnabled && !isValid && !hasJsonSyntaxErrors && (
                <Alert
                  type="info"
                  showIcon
                  title={copy.invoke.schemaWarnHint}
                />
              )}

              {invoking && (
                <div
                  style={{
                    textAlign: 'center',
                    padding: '16px 0',
                    borderRadius: token.borderRadiusLG,
                    backgroundColor: token.colorFillQuaternary,
                  }}
                >
                  <Spin description={copy.invoke.runningHint(effectiveToolName)} />
                </div>
              )}

              {!invoking && invokeError && (
                <Alert
                  type="error"
                  showIcon
                  data-testid="mcp-invoke-error"
                  title={copy.invoke.requestFailTitle}
                  description={`${invokeError.message} (${invokeError.latencyMs} ms)`}
                />
              )}

              {!invoking && invokeOutcome && (
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <Space size={6} wrap>
                      <Tag
                        data-testid="mcp-invoke-status-tag"
                        color={invokeOutcome.result.isError ? 'error' : 'success'}
                        icon={
                          invokeOutcome.result.isError ? (
                            <CloseCircleOutlined />
                          ) : (
                            <CheckCircleOutlined />
                          )
                        }
                        style={{ marginInlineEnd: 0 }}
                      >
                        {invokeOutcome.result.isError
                          ? copy.invoke.remoteErrorTag
                          : copy.invoke.successTag}
                      </Tag>
                      {invokeOutcome.result.truncated && (
                        <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                          {copy.invoke.truncatedTag}
                        </Tag>
                      )}
                      <Tag
                        icon={<ClockCircleOutlined />}
                        style={{ marginInlineEnd: 0 }}
                      >
                        {invokeOutcome.latencyMs} ms
                      </Tag>
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        {invokeOutcome.executedAt}
                      </Text>
                    </Space>

                    <Space size={6} wrap>
                      {invokeOutcome.parsedJson !== null && (
                        <Segmented<OutputViewMode>
                          size="small"
                          value={outputView}
                          onChange={setOutputView}
                          options={[
                            { value: 'pretty', label: copy.invoke.viewPretty },
                            { value: 'raw', label: copy.invoke.viewRaw },
                          ]}
                        />
                      )}
                      <CopySnippetButton
                        text={displayedInvokeOutput}
                        label={copy.invoke.copyOutputBtn}
                        copiedLabel={copy.snippets.copiedBtn}
                        copiedToast={copy.snippets.copiedToast}
                        copyFailToast={copy.snippets.copyFailToast}
                        testId="mcp-copy-invoke-output"
                      />
                    </Space>
                  </div>

                  <pre
                    data-testid="mcp-invoke-output"
                    style={{ ...codeBlockStyle, maxHeight: 360 }}
                  >
                    <code>
                      {displayedInvokeOutput || copy.invoke.emptyOutput}
                    </code>
                  </pre>
                </Space>
              )}

              {!invoking && !invokeError && !invokeOutcome && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.invoke.idleHint}
                </Text>
              )}
            </Space>
          </Card>

          {/* ──────────── 4. 一键多端调用代码片段 ──────────── */}
          <Card
            size="small"
            data-testid="mcp-snippets-card"
            title={
              <Space size={8}>
                <CodeOutlined style={{ color: token.colorPrimary }} />
                <span>{copy.snippets.cardTitle}</span>
              </Space>
            }
            styles={{ body: { padding: '8px 14px 14px' } }}
          >
            {!isValid && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 10 }}
                title={copy.snippets.invalidArgsWarn}
              />
            )}
            <Tabs
              size="small"
              defaultActiveKey="jsonrpc"
              items={[
                {
                  key: 'jsonrpc',
                  label: (
                    <Space size={6}>
                      <ApiOutlined />
                      <span>{copy.snippets.tabJsonRpc}</span>
                    </Space>
                  ),
                  children: (
                    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                      <Space
                        style={{ width: '100%', justifyContent: 'space-between' }}
                        wrap
                      >
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.snippets.jsonRpcCaption(effectiveServerUrl)}
                        </Text>
                        <CopySnippetButton
                          text={snippets.jsonRpc}
                          label={copy.snippets.copyBtn}
                          copiedLabel={copy.snippets.copiedBtn}
                          copiedToast={copy.snippets.copiedToast}
                          copyFailToast={copy.snippets.copyFailToast}
                          testId="mcp-copy-jsonrpc"
                        />
                      </Space>
                      <pre data-testid="mcp-snippet-jsonrpc" style={codeBlockStyle}>
                        <code>{snippets.jsonRpc}</code>
                      </pre>
                    </Space>
                  ),
                },
                {
                  key: 'workbench',
                  label: (
                    <Space size={6}>
                      <RobotOutlined />
                      <span>{copy.snippets.tabWorkbench}</span>
                    </Space>
                  ),
                  children: (
                    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                      <Space
                        style={{ width: '100%', justifyContent: 'space-between' }}
                        wrap
                      >
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.snippets.workbenchCaption}
                        </Text>
                        <CopySnippetButton
                          text={snippets.workbench}
                          label={copy.snippets.copyBtn}
                          copiedLabel={copy.snippets.copiedBtn}
                          copiedToast={copy.snippets.copiedToast}
                          copyFailToast={copy.snippets.copyFailToast}
                          testId="mcp-copy-workbench"
                        />
                      </Space>
                      <pre data-testid="mcp-snippet-workbench" style={codeBlockStyle}>
                        <code>{snippets.workbench}</code>
                      </pre>
                    </Space>
                  ),
                },
                {
                  key: 'cli',
                  label: (
                    <Space size={6}>
                      <DesktopOutlined />
                      <span>{copy.snippets.tabCli}</span>
                    </Space>
                  ),
                  children: (
                    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                      <Space
                        style={{ width: '100%', justifyContent: 'space-between' }}
                        wrap
                      >
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.snippets.cliCaption}
                        </Text>
                        <CopySnippetButton
                          text={snippets.cli}
                          label={copy.snippets.copyBtn}
                          copiedLabel={copy.snippets.copiedBtn}
                          copiedToast={copy.snippets.copiedToast}
                          copyFailToast={copy.snippets.copyFailToast}
                          testId="mcp-copy-cli"
                        />
                      </Space>
                      <pre data-testid="mcp-snippet-cli" style={codeBlockStyle}>
                        <code>{snippets.cli}</code>
                      </pre>
                    </Space>
                  ),
                },
              ]}
            />
          </Card>

          {/* ──────────── 5. 原始 JSON Schema 折叠预览 ──────────── */}
          <Collapse
            size="small"
            data-testid="mcp-raw-schema-collapse"
            items={[
              {
                key: 'raw-schema',
                label: (
                  <Space size={8} wrap>
                    <FileSearchOutlined style={{ color: token.colorPrimary }} />
                    <Text strong>{copy.schemaPreview.panelTitle}</Text>
                    <Tag style={{ marginInlineEnd: 0 }}>
                      {copy.schemaPreview.fieldCountTag(
                        parsedSchema.fields.length,
                        parsedSchema.requiredNames.length,
                      )}
                    </Tag>
                  </Space>
                ),
                extra: (
                  <CopySnippetButton
                    text={rawSchemaJson}
                    label={copy.schemaPreview.copySchemaBtn}
                    copiedLabel={copy.snippets.copiedBtn}
                    copiedToast={copy.snippets.copiedToast}
                    copyFailToast={copy.snippets.copyFailToast}
                    testId="mcp-copy-raw-schema"
                  />
                ),
                children: (
                  <pre data-testid="mcp-raw-schema-code" style={codeBlockStyle}>
                    <code>{rawSchemaJson}</code>
                  </pre>
                ),
              },
            ]}
          />
            </>
          )}
        </Space>
      )}
    </Drawer>
  );
}

export default McpToolPlaygroundDrawer;
