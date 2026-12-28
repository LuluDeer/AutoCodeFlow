// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2016 > 900、ApprovalRiskHighlightCard@L1285 函数体 951 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UX-OPT-APPROVAL-EXPERIENCE —— 审批卡片高风险指令可视化解析与安全确认组件。
 *
 * 目标：让审批人在 3 秒内看穿待审批工具调用的真实风险与影响范围：
 * 1. 纯函数 `analyzeApprovalRisk`：自动识别破坏性删除、危险 SQL、Kubernetes 删除、
 *    生产环境目标、delete_/deploy_ 工具、chmod 777、跨网出站等风险信号，评定
 *    `low | medium | high | critical` 四级风险；
 * 2. 结构化呈现：动作摘要 + 目标资源胶囊 + 关键参数键值表（敏感键自动视觉脱敏）
 *    + 脱敏高亮命令行框（支持一键复制脱敏命令）；
 * 3. 高危/极高危默认标注可折叠红橙警示框并列出命中信号，内置防误点确认模式回调。
 *
 * 纪律：
 * - 独立内置中英双语词典，零未注册全局 i18n key（通过 i18n-source-guard）；
 * - 零硬编码全角孤立标点 / join 全角分隔符（通过 i18n-punctuation-guard）；
 * - 零 `transition: all`，所有过渡显式声明非布局属性（遵循 transition-property 守卫）；
 * - 全部颜色消费 `--cx-*` / `--acf-*` 与 Ant Design `theme.useToken()`，亮/暗双主题适配。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Button, Checkbox, Tag, Tooltip, Typography, theme } from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  EyeInvisibleOutlined,
  FireOutlined,
  InfoCircleOutlined,
  LockOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';

const { Text } = Typography;

export type ApprovalRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type ApprovalRiskSignalId =
  | 'destructive_rm'
  | 'destructive_sql'
  | 'k8s_delete'
  | 'production_target'
  | 'delete_tool'
  | 'deploy_tool'
  | 'insecure_chmod'
  | 'cross_network_egress';

export interface BilingualText {
  zh: string;
  en: string;
}

export interface ApprovalRiskSignal {
  id: ApprovalRiskSignalId;
  severity: ApprovalRiskLevel;
  label: BilingualText;
  detail: BilingualText;
  /** 已脱敏的命中证据片段 */
  evidence?: string;
}

export interface ApprovalRiskResourcePill {
  kind: string;
  value: string;
  isProduction: boolean;
}

export interface ApprovalRiskParamRow {
  key: string;
  displayValue: string;
  sensitive: boolean;
  highlighted: boolean;
  truncated: boolean;
}

export type ApprovalRiskCommandSegmentKind =
  | 'plain'
  | 'danger'
  | 'warn'
  | 'redacted'
  | 'target';

export interface ApprovalRiskCommandSegment {
  text: string;
  kind: ApprovalRiskCommandSegmentKind;
}

export interface AnalyzeApprovalRiskInput {
  toolName: string;
  /** 支持普通对象、JSON 字符串或后端 previewEnvelope `{ truncated, omittedBytes?, args }` */
  args?: Record<string, unknown> | string | null;
  command?: string | null;
  resourceKind?: string | null;
  resourceId?: string | null;
}

export interface ApprovalRiskAnalysis {
  level: ApprovalRiskLevel;
  score: number;
  requiresGuardConfirm: boolean;
  defaultWarningExpanded: boolean;
  signals: ApprovalRiskSignal[];
  actionSummary: BilingualText;
  resources: ApprovalRiskResourcePill[];
  params: ApprovalRiskParamRow[];
  sanitizedCommand: string | null;
  hasRedactedSecrets: boolean;
  commandSegments: ApprovalRiskCommandSegment[];
}

export interface ApprovalRiskConfirmPayload {
  level: ApprovalRiskLevel;
  signals: ApprovalRiskSignal[];
  guardConfirmed: boolean;
  sanitizedCommand: string | null;
}

export type ApprovalRiskConfirmMode =
  | 'auto'
  | 'checkbox'
  | 'two-step'
  | 'always'
  | 'off';

export interface ApprovalRiskHighlightCardProps extends AnalyzeApprovalRiskInput {
  /** 可选语言覆写；默认跟随当前 i18next 语言 */
  locale?: 'zh' | 'en';
  /** 可选审批说明/背景 */
  reason?: string | null;
  /** 是否处于待审批态（为 true 且传入操作回调时展示底栏安全确认动作） */
  pending?: boolean;
  /** 操作提交中态 */
  acting?: boolean;
  /** 禁用操作按钮（例如无审批权限） */
  disabled?: boolean;
  /** 红橙风险警示框初始是否展开信号明细（默认高危/极高危展开，低中危无警示框） */
  defaultAlertExpanded?: boolean;
  /** 参数键值表初始是否展开（默认展开） */
  defaultParamsExpanded?: boolean;
  /** 防误点确认模式，默认 `auto`（仅 high/critical 启用二次核对防护） */
  confirmMode?: ApprovalRiskConfirmMode;
  /** 通过防误点确认后的放行回调 */
  onConfirmApprove?: (payload: ApprovalRiskConfirmPayload) => void | Promise<void>;
  /** 拒绝回调（始终允许一键拒绝，不受防误点门禁阻塞） */
  onReject?: (payload: ApprovalRiskConfirmPayload) => void | Promise<void>;
  /** 通知父组件当前是否已满足防误点放行条件（便于挂载到外部按钮） */
  onGuardReadyChange?: (ready: boolean, analysis: ApprovalRiskAnalysis) => void;
  /** 点击一键复制脱敏命令后的可选回调 */
  onCopyCommand?: (sanitizedCommand: string) => void;
  className?: string;
  style?: CSSProperties;
}

/* ── 内置中英双语词典（零未注册全局 i18n key、零孤立全角标点） ─────────── */

type LocaleKey = 'zh' | 'en';

interface CardCopy {
  levelLabel: Record<ApprovalRiskLevel, string>;
  signalCount: (count: number) => string;
  alertTitleCritical: string;
  alertTitleHigh: string;
  alertTitleMedium: string;
  collapseSignals: string;
  expandSignals: string;
  resourcesLabel: string;
  prodBadge: string;
  commandLabel: string;
  secretsRedactedBadge: string;
  copyCommand: string;
  copiedCommand: string;
  copyFailed: string;
  paramsLabel: string;
  paramsCount: (count: number) => string;
  collapseParams: string;
  expandParams: string;
  showMoreParams: (hidden: number) => string;
  showLessParams: string;
  maskedBadge: string;
  maskedValue: string;
  reasonLabel: string;
  guardCheckboxLabel: string;
  guardHintHigh: string;
  guardHintCritical: string;
  guardArmedHint: string;
  approveBtn: string;
  approveBtnHigh: string;
  approveBtnCritical: string;
  approveBtnArming: string;
  cancelArmBtn: string;
  rejectBtn: string;
  listSep: string;
  resourceKindLabel: Record<string, string>;
}

const COPY: Record<LocaleKey, CardCopy> = {
  zh: {
    levelLabel: {
      low: '低风险',
      medium: '中风险',
      high: '高风险',
      critical: '极高危',
    },
    signalCount: (count) => `命中 ${count} 项风险信号`,
    alertTitleCritical: '极高危操作预警：执行前请逐项核对影响范围',
    alertTitleHigh: '高风险操作警示：可能改变线上状态或造成不可逆影响',
    alertTitleMedium: '中风险提示：涉及环境变更或外部网络通信',
    collapseSignals: '收起明细',
    expandSignals: '展开明细',
    resourcesLabel: '目标资源',
    prodBadge: '生产',
    commandLabel: '待执行命令（已脱敏）',
    secretsRedactedBadge: '敏感字段已脱敏',
    copyCommand: '复制命令',
    copiedCommand: '已复制',
    copyFailed: '复制失败',
    paramsLabel: '关键参数',
    paramsCount: (count) => `${count} 项`,
    collapseParams: '收起参数',
    expandParams: '展开参数',
    showMoreParams: (hidden) => `展开其余 ${hidden} 项参数`,
    showLessParams: '收起多余参数',
    maskedBadge: '已脱敏',
    maskedValue: '••••••••',
    reasonLabel: '申请说明',
    guardCheckboxLabel: '我已核对上述风险信号与目标影响范围，确认放行本次调用',
    guardHintHigh: '高风险防误点：请先勾选确认核对框后放行',
    guardHintCritical: '极高危防误点：请务必核实目标环境与命令后再勾选放行',
    guardArmedHint: '防误点二次确认：再次点击右侧按钮即正式放行，或点击取消',
    approveBtn: '确认放行',
    approveBtnHigh: '确认放行高风险操作',
    approveBtnCritical: '确认放行极高危操作',
    approveBtnArming: '再次点击确认放行',
    cancelArmBtn: '取消',
    rejectBtn: '拒绝执行',
    listSep: '、',
    resourceKindLabel: {
      domain: '域名',
      url: '地址',
      path: '路径',
      k8s: 'K8s',
      namespace: '命名空间',
      table: '数据表',
      database: '数据库',
      env: '环境',
      service: '服务',
      host: '主机',
      resource: '资源',
    },
  },
  en: {
    levelLabel: {
      low: 'Low Risk',
      medium: 'Medium Risk',
      high: 'High Risk',
      critical: 'Critical Risk',
    },
    signalCount: (count) =>
      count === 1 ? '1 risk signal detected' : `${count} risk signals detected`,
    alertTitleCritical: 'Critical Risk Alert: Verify blast radius before approving',
    alertTitleHigh: 'High Risk Warning: May mutate live state or cause irreversible impact',
    alertTitleMedium: 'Medium Risk Notice: Involves deployment or external network traffic',
    collapseSignals: 'Hide signals',
    expandSignals: 'Show signals',
    resourcesLabel: 'Target Resources',
    prodBadge: 'PROD',
    commandLabel: 'Command Preview (Sanitized)',
    secretsRedactedBadge: 'Secrets redacted',
    copyCommand: 'Copy command',
    copiedCommand: 'Copied',
    copyFailed: 'Copy failed',
    paramsLabel: 'Key Parameters',
    paramsCount: (count) => `${count}`,
    collapseParams: 'Collapse',
    expandParams: 'Expand',
    showMoreParams: (hidden) => `Show ${hidden} more parameters`,
    showLessParams: 'Show fewer',
    maskedBadge: 'Redacted',
    maskedValue: '••••••••',
    reasonLabel: 'Reason',
    guardCheckboxLabel:
      'I have reviewed the risk signals and target scope and confirm this execution',
    guardHintHigh: 'Misclick guard: check the confirmation box above before approving',
    guardHintCritical:
      'Critical misclick guard: verify target environment and command before confirming',
    guardArmedHint: 'Two-step guard armed: click confirm again to proceed, or cancel',
    approveBtn: 'Approve',
    approveBtnHigh: 'Confirm High-Risk Approval',
    approveBtnCritical: 'Confirm Critical Approval',
    approveBtnArming: 'Click Again to Confirm',
    cancelArmBtn: 'Cancel',
    rejectBtn: 'Reject',
    listSep: ', ',
    resourceKindLabel: {
      domain: 'Domain',
      url: 'URL',
      path: 'Path',
      k8s: 'K8s',
      namespace: 'Namespace',
      table: 'Table',
      database: 'Database',
      env: 'Env',
      service: 'Service',
      host: 'Host',
      resource: 'Resource',
    },
  },
};

/* ── 纯函数解析常量与正则 ────────────────────────────────────────────────── */

const RISK_RANK: Record<ApprovalRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

const REDACTED_TOKEN = '[REDACTED]';
const MASKED_DISPLAY = '••••••••';
const MAX_PARAM_VALUE_CHARS = 180;
const MAX_FLATTENED_PARAMS = 24;
const INITIAL_VISIBLE_PARAMS = 6;
const MAX_RESOURCE_PILLS = 8;

const SENSITIVE_KEY_RE =
  /(token|secret|password|passwd|pwd|authorization|bearer|credential|cookie|api[-_]?key|access[-_]?key|private[-_]?key|secret[-_]?key|auth[-_]?key|signing[-_]?key|ssh[-_]?key|^key$|[_.-]key$|Key$)/i;

const ALREADY_REDACTED_RE = /^(?:\[REDACTED\]|\*{3,}|•{3,}|<redacted>)$/i;

const RM_RF_RE =
  /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*|-[a-zA-Z]*r[a-zA-Z]*\s+-[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*\s+-[a-zA-Z]*r[a-zA-Z]*|--recursive\b[^\n;&|]*--force\b|--force\b[^\n;&|]*--recursive\b)(?:\s+[^\s;&|]+)?/i;

const SQL_CRITICAL_RE =
  /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX)\s*(?:IF\s+EXISTS\s+)?[^\s;,(]+|DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+(?:TABLE\s+)?[^\s;,(]+)\b/i;

const SQL_UNBOUNDED_DELETE_RE = /\bDELETE\s+FROM\s+[^\s;,(]+(?:\s*;|\s*$)/i;

const KUBECTL_DELETE_RE =
  /\b(?:kubectl\s+delete\b[^\n;&|]*|helm\s+(?:uninstall|delete)\b[^\n;&|]*)/i;

const K8S_WIDE_BLAST_RE =
  /(?:--all-namespaces\b|\s-A(?:\s|$)|--all\b|--force\b|--grace-period=0\b)/i;

const CHMOD_777_RE =
  /\bchmod\s+(?:-[a-zA-Z]+\s+)*(?:0?777|a\+rwx|ugo\+rwx|a=rwx)\b(?:\s+[^\s;&|]+)?/i;

const CHMOD_RECURSIVE_ROOT_RE =
  /\bchmod\s+-[a-zA-Z]*R[a-zA-Z]*\s+(?:0?777|a\+rwx)\s+\/(?:\s|$|etc|usr|var|srv|opt|home)/i;

const PROD_TOKEN_RE =
  /(?:^|[\s/:.@_-])(?:prod|production|prd)(?=$|[\s/:.@_-]|[-_](?:db|api|web|app|k8s|cluster|us|eu|cn|ap|east|west|north|south|0?\d+))/i;

const DELETE_TOOL_RE =
  /(?:^|[._-])(?:delete|remove|purge|destroy|drop)(?:$|[._-])|^(?:delete|remove|purge|destroy|drop)[A-Z]/;

const DEPLOY_TOOL_RE =
  /(?:^|[._-])(?:deploy|release|rollout|rollback)(?:$|[._-])|^(?:deploy|release|rollout|rollback)[A-Z]/;

const URL_RE =
  /\b(?:https?|wss?|sftp|ftp):\/\/(?:[^\s"'`<>)}[\]]|\[REDACTED\]|\[[0-9a-fA-F:]+\])+/gi;

const LOOPBACK_HOST_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|::1)(?::\d+)?$/i;

const EGRESS_CLI_RE =
  /\b(?:curl|wget|scp|sftp|rsync|ssh|nc|ncat|netcat|socat)\b[^\n;&|]*/i;

const PIPE_TO_SHELL_RE =
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|ash|dash)\b/i;

const EGRESS_UPLOAD_RE =
  /(?:\b(?:scp|rsync|sftp)\b|\s(?:-X\s*(?:POST|PUT|PATCH)|--data(?:-binary|-raw|-urlencode)?|-d\s|-F\s|--upload-file|-T\s))/i;

const REMOTE_USER_HOST_RE = /\b[a-zA-Z0-9._-]+@([a-zA-Z0-9.-]+)(?::|\/|\s|$)/;

const ABS_PATH_RE = /(?:^|[\s"'=])(\/(?:etc|var|srv|opt|home|root|usr|data|app|mnt|prod|production)[a-zA-Z0-9._/-]*)/g;

const TARGET_PARAM_KINDS: Record<string, string> = {
  domain: 'domain',
  host: 'host',
  hostname: 'host',
  url: 'url',
  endpoint: 'url',
  uri: 'url',
  webhook: 'url',
  path: 'path',
  filepath: 'path',
  file: 'path',
  dir: 'path',
  directory: 'path',
  target: 'resource',
  namespace: 'namespace',
  cluster: 'k8s',
  deployment: 'k8s',
  pod: 'k8s',
  table: 'table',
  database: 'database',
  db: 'database',
  schema: 'database',
  env: 'env',
  environment: 'env',
  stage: 'env',
  service: 'service',
  app: 'service',
  application: 'service',
};

const COMMAND_PARAM_KEYS = ['command', 'cmd', 'script', 'sql', 'query', 'shell', 'text'];

function maxRisk(a: ApprovalRiskLevel, b: ApprovalRiskLevel): ApprovalRiskLevel {
  return RISK_RANK[a] >= RISK_RANK[b] ? a : b;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 解析对象、JSON 字符串或后端 previewEnvelope `{ truncated, omittedBytes?, args }` */
function normalizeArgs(
  raw: Record<string, unknown> | string | null | undefined,
): { obj: Record<string, unknown> | null; fallbackText: string | null } {
  if (!raw) return { obj: null, fallbackText: null };
  if (isPlainObject(raw)) {
    if ('args' in raw && (typeof raw.args === 'string' || isPlainObject(raw.args))) {
      const inner = normalizeArgs(raw.args as Record<string, unknown> | string);
      if (inner.obj) return inner;
    }
    return { obj: raw, fallbackText: null };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { obj: null, fallbackText: null };
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainObject(parsed)) {
        if ('args' in parsed && (typeof parsed.args === 'string' || isPlainObject(parsed.args))) {
          const inner = normalizeArgs(parsed.args as Record<string, unknown> | string);
          if (inner.obj) return inner;
          if (inner.fallbackText) return inner;
        }
        return { obj: parsed, fallbackText: null };
      }
    } catch {
      // 非完整 JSON（例如截断文本）：保留原串用于风险识别，不吞掉
    }
    return { obj: null, fallbackText: trimmed };
  }
  return { obj: null, fallbackText: null };
}

function isSensitiveKey(key: string): boolean {
  const segments = key.split('.');
  return segments.some((seg) => SENSITIVE_KEY_RE.test(seg));
}

function stringifyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

interface FlatEntry {
  key: string;
  leafKey: string;
  rawValue: string;
  sensitive: boolean;
}

function flattenArgs(
  obj: Record<string, unknown>,
  prefix = '',
  parentSensitive = false,
  depth = 0,
  acc: FlatEntry[] = [],
): FlatEntry[] {
  for (const [k, v] of Object.entries(obj)) {
    if (acc.length >= MAX_FLATTENED_PARAMS) break;
    const fullKey = prefix ? `${prefix}.${k}` : k;
    const sensitive = parentSensitive || isSensitiveKey(k);
    if (isPlainObject(v) && depth < 2 && Object.keys(v).length > 0 && Object.keys(v).length <= 8) {
      flattenArgs(v, fullKey, sensitive, depth + 1, acc);
    } else {
      const rawValue = stringifyValue(v);
      acc.push({
        key: fullKey,
        leafKey: k,
        rawValue,
        sensitive: sensitive || ALREADY_REDACTED_RE.test(rawValue.trim()),
      });
    }
  }
  return acc;
}

/** 对命令行中内联凭据做脱敏，保留主机名与路径以便风险分析 */
function sanitizeCommandText(raw: string): { text: string; redacted: boolean } {
  let redacted = false;
  let result = raw;

  const mark = (replacement: string): string => {
    redacted = true;
    return replacement;
  };

  // 1. URL Basic Auth: https://user:secret@host → https://user:[REDACTED]@host
  result = result.replace(
    /(\b(?:https?|wss?|sftp|ftp|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi,
    (_m, p1: string, _secret: string, p3: string) => `${p1}${mark(REDACTED_TOKEN)}${p3}`,
  );

  // 2. Authorization / API-Key HTTP Headers
  result = result.replace(
    /((?:Authorization|X-API-Key|X-Auth-Token|Api-Key)\s*:\s*(?:Bearer\s+|Basic\s+|Token\s+)?)([^\s"';`]+)/gi,
    (_m, prefix: string, val: string) => {
      if (val === REDACTED_TOKEN) { // constant-time-exempt: 与脱敏占位符常量 REDACTED_TOKEN 比较，非凭据
        redacted = true;
        return `${prefix}${REDACTED_TOKEN}`;
      }
      return `${prefix}${mark(REDACTED_TOKEN)}`;
    },
  );

  // 3. Env assignments: API_KEY=xxx / DB_PASSWORD="xxx"
  result = result.replace(
    /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH_?KEY|CREDENTIAL)[A-Z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|]+)/gi,
    (_m, key: string, val: string) => {
      if (val === REDACTED_TOKEN) { // constant-time-exempt: 与脱敏占位符常量 REDACTED_TOKEN 比较，非凭据
        redacted = true;
        return `${key}=${REDACTED_TOKEN}`;
      }
      return `${key}=${mark(REDACTED_TOKEN)}`;
    },
  );

  // 4. Explicit CLI secret flags: --token=xxx / --password xxx / --api-key xxx
  result = result.replace(
    /(--(?:token|auth-token|access-token|secret|client-secret|password|passwd|api-key|apikey|access-key|private-key|bearer))(\s*=\s*|\s+)("[^"]*"|'[^']*'|[^\s;&|]+)/gi,
    (_m, flag: string, sep: string, val: string) => {
      if (val === REDACTED_TOKEN) { // constant-time-exempt: 与脱敏占位符常量 REDACTED_TOKEN 比较，非凭据
        redacted = true;
        return `${flag}${sep}${REDACTED_TOKEN}`;
      }
      return `${flag}${sep}${mark(REDACTED_TOKEN)}`;
    },
  );

  // 5. Well-known high-entropy token formats
  result = result.replace(
    /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16})\b/g,
    () => mark(REDACTED_TOKEN),
  );

  if (result.includes(REDACTED_TOKEN)) {
    redacted = true;
  }

  return { text: result, redacted };
}

function extractUrlHost(urlText: string): string | null {
  const parsable = urlText.replace(/\[REDACTED\]/g, 'redacted');
  try {
    const parsed = new URL(parsable);
    return parsed.host || parsed.hostname || null;
  } catch {
    const match = /^[a-z0-9+.-]+:\/\/(?:[^/\s@]+@)?([^/\s:?#]+)/i.exec(parsable);
    return match ? match[1] : null;
  }
}

function isExternalHost(host: string | null): boolean {
  if (!host) return false;
  return !LOOPBACK_HOST_RE.test(host.trim());
}

function isProductionValue(value: string): boolean {
  return PROD_TOKEN_RE.test(value);
}

function resolveCommandSource(
  explicitCommand: string | null | undefined,
  argsObj: Record<string, unknown> | null,
  fallbackText: string | null,
): string | null {
  if (typeof explicitCommand === 'string' && explicitCommand.trim()) {
    return explicitCommand.trim();
  }
  if (argsObj) {
    for (const key of COMMAND_PARAM_KEYS) {
      const val = argsObj[key];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
  }
  if (fallbackText && fallbackText.trim()) {
    return fallbackText.trim();
  }
  return null;
}

function extractResources(
  input: AnalyzeApprovalRiskInput,
  entries: FlatEntry[],
  sanitizedCommand: string | null,
): ApprovalRiskResourcePill[] {
  const seen = new Set<string>();
  const pills: ApprovalRiskResourcePill[] = [];

  const push = (kind: string, rawVal: string) => {
    const value = rawVal.trim().replace(/[;,'"`]+$/, '');
    if (!value || value === REDACTED_TOKEN || pills.length >= MAX_RESOURCE_PILLS) return; // constant-time-exempt: 与脱敏占位符常量 REDACTED_TOKEN 比较，非凭据
    const dedupeKey = `${kind.toLowerCase()}:${value.toLowerCase()}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    pills.push({
      kind,
      value: value.length > 72 ? `${value.slice(0, 69)}...` : value,
      isProduction: isProductionValue(value),
    });
  };

  if (input.resourceId && input.resourceId.trim()) {
    push(input.resourceKind?.trim() || 'resource', input.resourceId.trim());
  }

  for (const entry of entries) {
    if (entry.sensitive) continue;
    const mappedKind = TARGET_PARAM_KINDS[entry.leafKey.toLowerCase()];
    if (mappedKind && entry.rawValue.trim()) {
      const { text: cleanVal } = sanitizeCommandText(entry.rawValue.trim());
      if (mappedKind === 'url') {
        const host = extractUrlHost(cleanVal);
        push(host ? 'domain' : 'url', host ?? cleanVal);
      } else {
        push(mappedKind, cleanVal);
      }
    }
  }

  if (sanitizedCommand) {
    // URLs -> domain pills
    for (const match of sanitizedCommand.matchAll(URL_RE)) {
      const host = extractUrlHost(match[0]);
      if (host) push('domain', host);
    }

    // kubectl delete <kind> <name> (-n <ns>)
    const k8sRes = /\bkubectl\s+delete\s+([a-zA-Z0-9._/-]+)(?:\s+([a-zA-Z0-9._/-]+))?/i.exec(
      sanitizedCommand,
    );
    if (k8sRes) {
      const target =
        k8sRes[2] && !k8sRes[2].startsWith('-') ? `${k8sRes[1]}/${k8sRes[2]}` : k8sRes[1];
      push('k8s', target);
    }
    const k8sNs = /(?:-n|--namespace)(?:=|\s+)([a-zA-Z0-9._-]+)/i.exec(sanitizedCommand);
    if (k8sNs?.[1]) {
      push('namespace', k8sNs[1]);
    }

    // SQL table / db
    const sqlTarget =
      /\b(?:DROP\s+(TABLE|DATABASE|SCHEMA)\s+(?:IF\s+EXISTS\s+)?|TRUNCATE\s+(?:TABLE\s+)?|DELETE\s+FROM\s+)([`"[\]a-zA-Z0-9._-]+)/i.exec(
        sanitizedCommand,
      );
    if (sqlTarget?.[2]) {
      const cleanName = sqlTarget[2].replace(/^[`"[]|[`"\]]$/g, '');
      const kind = sqlTarget[1]?.toLowerCase() === 'database' ? 'database' : 'table';
      push(kind, cleanName);
    }

    // Remote SSH / SCP host
    const remote = REMOTE_USER_HOST_RE.exec(sanitizedCommand);
    if (remote?.[1] && isExternalHost(remote[1])) {
      push('host', remote[1]);
    }

    // Absolute filesystem paths
    for (const m of sanitizedCommand.matchAll(ABS_PATH_RE)) {
      if (m[1]) push('path', m[1]);
    }
  }

  return pills;
}

interface HighlightSpan {
  start: number;
  end: number;
  kind: ApprovalRiskCommandSegmentKind;
  priority: number;
}

function buildCommandSegments(command: string): ApprovalRiskCommandSegment[] {
  if (!command) return [];

  const spans: HighlightSpan[] = [];
  const collect = (
    regex: RegExp,
    kind: ApprovalRiskCommandSegmentKind,
    priority: number,
    predicate?: (matched: string) => boolean,
  ) => {
    const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
    const re = new RegExp(regex.source, flags);
    for (const m of command.matchAll(re)) {
      if (m.index === undefined || m[0].length === 0) continue;
      if (predicate && !predicate(m[0])) continue;
      spans.push({
        start: m.index,
        end: m.index + m[0].length,
        kind,
        priority,
      });
    }
  };

  collect(/\[REDACTED\]/g, 'redacted', 100);
  collect(RM_RF_RE, 'danger', 90);
  collect(SQL_CRITICAL_RE, 'danger', 90);
  collect(SQL_UNBOUNDED_DELETE_RE, 'danger', 85);
  collect(KUBECTL_DELETE_RE, 'danger', 85);
  collect(CHMOD_777_RE, 'danger', 85);
  collect(/\|\s*(?:sudo\s+)?(?:sh|bash|zsh|ash|dash)\b/gi, 'danger', 88);
  collect(/\b(?:sudo|--force|--all-namespaces|--all|--no-preserve-root)\b/gi, 'warn', 60);
  collect(URL_RE, 'target', 50);
  collect(
    /\/(?:etc|var|srv|opt|home|root|data|prod|production)[a-zA-Z0-9._/-]*/gi,
    'target',
    45,
  );
  collect(
    /\b[a-zA-Z0-9._-]*(?:prod(?:uction)?|prd)[a-zA-Z0-9._-]*\b/gi,
    'target',
    44,
    (matched) => isProductionValue(matched),
  );

  // 高优先级先占位，消除重叠
  spans.sort((a, b) => b.priority - a.priority || a.start - b.start || b.end - a.end);
  const accepted: HighlightSpan[] = [];
  for (const span of spans) {
    const overlaps = accepted.some((other) => span.start < other.end && span.end > other.start);
    if (!overlaps) accepted.push(span);
  }
  accepted.sort((a, b) => a.start - b.start);

  const segments: ApprovalRiskCommandSegment[] = [];
  let cursor = 0;
  for (const span of accepted) {
    if (span.start > cursor) {
      segments.push({ text: command.slice(cursor, span.start), kind: 'plain' });
    }
    segments.push({ text: command.slice(span.start, span.end), kind: span.kind });
    cursor = span.end;
  }
  if (cursor < command.length) {
    segments.push({ text: command.slice(cursor), kind: 'plain' });
  }

  return segments;
}

function buildActionSummary(
  toolName: string,
  signals: ApprovalRiskSignal[],
  resources: ApprovalRiskResourcePill[],
): BilingualText {
  const signalIds = new Set(signals.map((s) => s.id));
  const primaryTarget = resources[0]?.value;
  const suffixZh = primaryTarget ? ` · ${primaryTarget}` : '';
  const suffixEn = primaryTarget ? ` · ${primaryTarget}` : '';

  if (signalIds.has('destructive_rm')) {
    return {
      zh: `递归强制删除文件或目录（不可逆）${suffixZh}`,
      en: `Recursively force-delete files or directories (irreversible)${suffixEn}`,
    };
  }
  if (signalIds.has('destructive_sql')) {
    return {
      zh: `执行破坏性数据库语句（删表/删库/清空）${suffixZh}`,
      en: `Execute destructive database statement (DROP / TRUNCATE)${suffixEn}`,
    };
  }
  if (signalIds.has('k8s_delete')) {
    return {
      zh: `删除 Kubernetes 集群资源${suffixZh}`,
      en: `Delete Kubernetes cluster resource${suffixEn}`,
    };
  }
  if (signalIds.has('deploy_tool') && signalIds.has('production_target')) {
    return {
      zh: `向生产环境执行发布或变更部署${suffixZh}`,
      en: `Deploy or mutate production environment${suffixEn}`,
    };
  }
  if (signalIds.has('delete_tool')) {
    return {
      zh: `执行资源删除操作（${toolName}）${suffixZh}`,
      en: `Delete target resource via ${toolName}${suffixEn}`,
    };
  }
  if (signalIds.has('insecure_chmod')) {
    return {
      zh: `放宽文件或目录权限至全局可读写执行${suffixZh}`,
      en: `Relax file or directory permissions to world-writable (777)${suffixEn}`,
    };
  }
  if (signalIds.has('deploy_tool')) {
    return {
      zh: `执行服务部署或版本发布（${toolName}）${suffixZh}`,
      en: `Execute deployment or release change via ${toolName}${suffixEn}`,
    };
  }
  if (signalIds.has('production_target')) {
    return {
      zh: `访问或变更生产环境资源（${toolName}）${suffixZh}`,
      en: `Access or mutate production resource via ${toolName}${suffixEn}`,
    };
  }
  if (signalIds.has('cross_network_egress')) {
    return {
      zh: `发起跨网外部网络请求或传输${suffixZh}`,
      en: `Perform cross-network outbound request or transfer${suffixEn}`,
    };
  }

  const lower = toolName.toLowerCase();
  if (/^(?:read|get|list|describe|inspect|search|query|check|view)[_.-]?/.test(lower)) {
    return {
      zh: `只读查询或检查（${toolName}）${suffixZh}`,
      en: `Read-only inspection via ${toolName}${suffixEn}`,
    };
  }
  if (/^(?:terminal|shell|exec|run|bash)/.test(lower)) {
    return {
      zh: `执行终端命令（${toolName}）${suffixZh}`,
      en: `Execute shell command via ${toolName}${suffixEn}`,
    };
  }
  return {
    zh: `调用工具 ${toolName}${suffixZh}`,
    en: `Invoke tool ${toolName}${suffixEn}`,
  };
}

/**
 * 纯函数风险解析器：在不依赖 React / i18n 实例的前提下，将审批入参解析为
 * 风险等级、命中信号列表、动作摘要、目标资源胶囊、脱敏键值表与高亮命令行片段。
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure risk analyzer exported alongside card component per module boundary
export function analyzeApprovalRisk(input: AnalyzeApprovalRiskInput): ApprovalRiskAnalysis {
  const toolName = (input.toolName ?? '').trim() || 'unknown_tool';
  const { obj: argsObj, fallbackText } = normalizeArgs(input.args);
  const rawCommand = resolveCommandSource(input.command, argsObj, fallbackText);

  const cmdSanitized = rawCommand ? sanitizeCommandText(rawCommand) : null;
  const sanitizedCommand = cmdSanitized ? cmdSanitized.text : null;

  const flatEntries = argsObj ? flattenArgs(argsObj) : [];
  let hasRedactedSecrets = Boolean(cmdSanitized?.redacted);

  // 组装脱敏后的全量扫描语料（不含真实凭据值）
  const safeParts: string[] = [toolName];
  if (sanitizedCommand) safeParts.push(sanitizedCommand);
  if (input.resourceKind) safeParts.push(input.resourceKind);
  if (input.resourceId) safeParts.push(input.resourceId);

  for (const entry of flatEntries) {
    if (entry.sensitive) {
      hasRedactedSecrets = true;
      continue;
    }
    const { text: cleanVal, redacted } = sanitizeCommandText(entry.rawValue);
    if (redacted) hasRedactedSecrets = true;
    safeParts.push(`${entry.key}=${cleanVal}`);
  }

  const corpus = safeParts.join('\n');
  const resources = extractResources(input, flatEntries, sanitizedCommand);

  const signals: ApprovalRiskSignal[] = [];
  const addSignal = (signal: ApprovalRiskSignal) => {
    if (!signals.some((existing) => existing.id === signal.id)) {
      signals.push(signal);
    }
  };

  // 1. rm -rf 破坏性递归删除
  const rmMatch = RM_RF_RE.exec(corpus);
  if (rmMatch) {
    addSignal({
      id: 'destructive_rm',
      severity: 'critical',
      label: {
        zh: '破坏性强制删除（rm -rf）',
        en: 'Destructive force delete (rm -rf)',
      },
      detail: {
        zh: '命中递归强制删除指令，一旦放行文件将无法恢复。',
        en: 'Detected recursive force-delete command; deleted files cannot be recovered.',
      },
      evidence: rmMatch[0].trim(),
    });
  }

  // 2. DROP TABLE / DROP DATABASE / TRUNCATE / 无条件 DELETE FROM
  const sqlCriticalMatch = SQL_CRITICAL_RE.exec(corpus);
  const sqlDeleteMatch = !sqlCriticalMatch ? SQL_UNBOUNDED_DELETE_RE.exec(corpus) : null;
  if (sqlCriticalMatch) {
    addSignal({
      id: 'destructive_sql',
      severity: 'critical',
      label: {
        zh: '破坏性 SQL 结构/数据清除',
        en: 'Destructive SQL schema/data wipe',
      },
      detail: {
        zh: '命中 DROP / TRUNCATE 语句，可能导致整表或整库数据永久丢失。',
        en: 'Detected DROP/TRUNCATE statement that can permanently wipe tables or databases.',
      },
      evidence: sqlCriticalMatch[0].trim(),
    });
  } else if (sqlDeleteMatch) {
    addSignal({
      id: 'destructive_sql',
      severity: 'high',
      label: {
        zh: '无条件 SQL 批量删除',
        en: 'Unbounded SQL DELETE statement',
      },
      detail: {
        zh: '命中缺少 WHERE 条件的 DELETE FROM 语句，可能清空整张表。',
        en: 'Detected DELETE FROM without a WHERE clause; may remove every row in the table.',
      },
      evidence: sqlDeleteMatch[0].trim(),
    });
  }

  // 3. kubectl delete / helm uninstall
  const k8sMatch = KUBECTL_DELETE_RE.exec(corpus);
  if (k8sMatch) {
    const wideBlast = K8S_WIDE_BLAST_RE.test(k8sMatch[0]);
    addSignal({
      id: 'k8s_delete',
      severity: wideBlast ? 'critical' : 'high',
      label: {
        zh: 'Kubernetes 集群资源删除',
        en: 'Kubernetes resource deletion',
      },
      detail: wideBlast
        ? {
            zh: '命中批量或强制删除集群资源的指令，可能造成大面积服务中断。',
            en: 'Detected cluster-wide or forced Kubernetes deletion with broad outage blast radius.',
          }
        : {
            zh: '命中 kubectl delete / helm uninstall，可能直接下线运行中的工作负载。',
            en: 'Detected kubectl delete / helm uninstall that may terminate live workloads.',
          },
      evidence: k8sMatch[0].trim().slice(0, 96),
    });
  }

  // 4. 生产环境域名 / 路径 / 参数 / 资源标识
  const prodResource = resources.find((pill) => pill.isProduction);
  const prodEvidence =
    prodResource?.value ??
    (input.resourceId && isProductionValue(input.resourceId) ? input.resourceId : undefined) ??
    (() => {
      const prodTokenScan =
        /(?:https?:\/\/[^\s"'`]*(?:prod|prd)[^\s"'`]*|\/[^\s"'`]*(?:prod|prd)[^\s"'`]*|\b[a-zA-Z0-9._-]*(?:prod(?:uction)?|prd)[a-zA-Z0-9._-]*\b)/gi;
      for (const m of corpus.matchAll(prodTokenScan)) {
        if (isProductionValue(m[0])) return m[0];
      }
      return undefined;
    })();

  if (prodEvidence) {
    addSignal({
      id: 'production_target',
      severity: 'high',
      label: {
        zh: '命中生产环境目标',
        en: 'Production environment target',
      },
      detail: {
        zh: '目标域名、路径或环境标识指向生产环境，请确认变更窗口与回滚方案。',
        en: 'Target domain, path, or environment points to production; verify change window and rollback plan.',
      },
      evidence: prodEvidence.slice(0, 96),
    });
  }

  // 5. delete_* 工具调用
  if (DELETE_TOOL_RE.test(toolName)) {
    addSignal({
      id: 'delete_tool',
      severity: 'high',
      label: {
        zh: '删除类工具调用',
        en: 'Deletion tool invocation',
      },
      detail: {
        zh: `工具名 ${toolName} 属于删除/销毁类操作，执行后可能无法撤销。`,
        en: `Tool ${toolName} performs a delete/destroy mutation that may not be reversible.`,
      },
      evidence: toolName,
    });
  }

  // 6. deploy_* 工具调用
  if (DEPLOY_TOOL_RE.test(toolName)) {
    addSignal({
      id: 'deploy_tool',
      severity: 'medium',
      label: {
        zh: '发布/部署类工具调用',
        en: 'Deployment / release tool invocation',
      },
      detail: {
        zh: `工具名 ${toolName} 会触发服务部署或版本变更，请核对目标环境与镜像版本。`,
        en: `Tool ${toolName} triggers a deployment or release change; verify target environment and version.`,
      },
      evidence: toolName,
    });
  }

  // 7. chmod 777
  const chmodMatch = CHMOD_777_RE.exec(corpus);
  if (chmodMatch) {
    const recursiveRoot = CHMOD_RECURSIVE_ROOT_RE.test(corpus);
    addSignal({
      id: 'insecure_chmod',
      severity: recursiveRoot ? 'critical' : 'high',
      label: {
        zh: '高危权限放宽（chmod 777）',
        en: 'Insecure permissions (chmod 777)',
      },
      detail: {
        zh: '授予所有用户读/写/执行权限，存在提权与敏感文件被篡改风险。',
        en: 'Grants world-readable/writable/executable permissions, creating privilege and tampering risks.',
      },
      evidence: chmodMatch[0].trim(),
    });
  }

  // 8. 跨网出站（非 loopback 外部 URL 或远程网络传输命令）
  let egressEvidence: string | undefined;
  for (const m of corpus.matchAll(URL_RE)) {
    const host = extractUrlHost(m[0]);
    if (isExternalHost(host)) {
      egressEvidence = host ?? m[0];
      break;
    }
  }
  if (!egressEvidence) {
    const remoteMatch = REMOTE_USER_HOST_RE.exec(corpus);
    if (remoteMatch?.[1] && isExternalHost(remoteMatch[1])) {
      egressEvidence = remoteMatch[1];
    }
  }
  if (!egressEvidence && sanitizedCommand) {
    const cliMatch = EGRESS_CLI_RE.exec(sanitizedCommand);
    if (cliMatch) {
      const hasLoopbackOnly =
        /\b(?:localhost|127(?:\.\d{1,3}){3}|::1)\b/i.test(cliMatch[0]) &&
        !/\b(?!(?:127|0)\.)\d{1,3}(?:\.\d{1,3}){3}\b/.test(cliMatch[0]);
      if (!hasLoopbackOnly) {
        egressEvidence = cliMatch[0].trim().slice(0, 72);
      }
    }
  }

  if (egressEvidence) {
    const pipeShell = sanitizedCommand ? PIPE_TO_SHELL_RE.test(sanitizedCommand) : false;
    const dataUpload = sanitizedCommand ? EGRESS_UPLOAD_RE.test(sanitizedCommand) : false;
    addSignal({
      id: 'cross_network_egress',
      severity: pipeShell ? 'critical' : dataUpload ? 'high' : 'medium',
      label: pipeShell
        ? {
            zh: '跨网下载并直接执行脚本',
            en: 'Remote script download piped to shell',
          }
        : {
            zh: '跨网出站通信',
            en: 'Cross-network outbound egress',
          },
      detail: pipeShell
        ? {
            zh: '从外部网络拉取内容并直接管道输入 Shell 执行，存在远程代码执行风险。',
            en: 'Fetches remote content and pipes directly into a shell, posing remote code execution risk.',
          }
        : {
            zh: '检测到面向外部主机/域名的网络出站访问，请确认数据外泄与合规边界。',
            en: 'Detected outbound network access to an external host/domain; verify data exfiltration boundaries.',
          },
      evidence: egressEvidence,
    });
  }

  // 综合风险评级（单信号上限 + 组合升级）
  let level: ApprovalRiskLevel = 'low';
  for (const sig of signals) {
    level = maxRisk(level, sig.severity);
  }

  const hasProd = signals.some((s) => s.id === 'production_target');
  const hasMutating = signals.some(
    (s) =>
      s.id === 'deploy_tool' ||
      s.id === 'delete_tool' ||
      s.id === 'k8s_delete' ||
      s.id === 'insecure_chmod' ||
      s.id === 'destructive_rm' ||
      s.id === 'destructive_sql',
  );
  const highCount = signals.filter((s) => s.severity === 'high').length;
  const mediumCount = signals.filter((s) => s.severity === 'medium').length;

  if (hasProd && hasMutating) {
    level = 'critical';
  } else if (highCount >= 2) {
    level = 'critical';
  } else if (level === 'medium' && mediumCount >= 2) {
    level = 'high';
  }

  // 按严重度降序排列命中信号，便于 3 秒内先看最严重风险
  const orderedSignals = [...signals].sort(
    (a, b) => RISK_RANK[b.severity] - RISK_RANK[a.severity],
  );

  // 数值评分（0-100）
  const baseScore =
    level === 'critical' ? 92 : level === 'high' ? 74 : level === 'medium' ? 45 : 10;
  const score = Math.min(100, baseScore + Math.max(0, orderedSignals.length - 1) * 4);

  // 构建脱敏参数键值表
  const params: ApprovalRiskParamRow[] = flatEntries.map((entry) => {
    if (entry.sensitive) {
      return {
        key: entry.key,
        displayValue: MASKED_DISPLAY,
        sensitive: true,
        highlighted: false,
        truncated: false,
      };
    }
    const { text: safeVal } = sanitizeCommandText(entry.rawValue);
    const truncated = safeVal.length > MAX_PARAM_VALUE_CHARS;
    const displayValue = truncated ? `${safeVal.slice(0, MAX_PARAM_VALUE_CHARS)}...` : safeVal;
    const highlighted =
      isProductionValue(safeVal) ||
      RM_RF_RE.test(safeVal) ||
      SQL_CRITICAL_RE.test(safeVal) ||
      KUBECTL_DELETE_RE.test(safeVal) ||
      CHMOD_777_RE.test(safeVal);
    return {
      key: entry.key,
      displayValue,
      sensitive: false,
      highlighted,
      truncated,
    };
  });

  const commandSegments = sanitizedCommand ? buildCommandSegments(sanitizedCommand) : [];
  const actionSummary = buildActionSummary(toolName, orderedSignals, resources);
  const requiresGuardConfirm = level === 'high' || level === 'critical';

  return {
    level,
    score,
    requiresGuardConfirm,
    defaultWarningExpanded: requiresGuardConfirm,
    signals: orderedSignals,
    actionSummary,
    resources,
    params,
    sanitizedCommand,
    hasRedactedSecrets,
    commandSegments,
  };
}

/* ── 视觉令牌解析（完整亮/暗双主题语义令牌，零硬编码白底） ──────────────── */

interface RiskPalette {
  accent: string;
  softBg: string;
  border: string;
  tagBg: string;
  tagText: string;
  tagBorder: string;
}

function useRiskPalettes(): Record<ApprovalRiskLevel, RiskPalette> {
  const { token } = theme.useToken();
  return useMemo(
    () => ({
      low: {
        accent: `var(--cx-success, var(--acf-color-success, ${token.colorSuccess}))`,
        softBg: `var(--cx-success-soft, var(--acf-color-success-bg, ${token.colorSuccessBg}))`,
        border: `var(--cx-border, var(--acf-color-border, ${token.colorBorderSecondary}))`,
        tagBg: `var(--cx-success-soft, var(--acf-color-success-bg, ${token.colorSuccessBg}))`,
        tagText: `var(--cx-success, var(--acf-color-success-text, ${token.colorSuccessText}))`,
        tagBorder: `var(--cx-success-line, var(--acf-color-success-border, ${token.colorSuccessBorder}))`,
      },
      medium: {
        accent: `var(--cx-info, var(--acf-color-info, ${token.colorInfo}))`,
        softBg: `var(--cx-info-soft, var(--acf-color-info-bg, ${token.colorInfoBg}))`,
        border: `var(--cx-info-line, var(--acf-color-info-border, ${token.colorInfoBorder}))`,
        tagBg: `var(--cx-info-soft, var(--acf-color-info-bg, ${token.colorInfoBg}))`,
        tagText: `var(--cx-info, var(--acf-color-info-text, ${token.colorInfoText}))`,
        tagBorder: `var(--cx-info-line, var(--acf-color-info-border, ${token.colorInfoBorder}))`,
      },
      high: {
        accent: `var(--cx-warn, var(--acf-color-warning, ${token.colorWarning}))`,
        softBg: `var(--cx-warn-soft, var(--acf-color-warning-bg, ${token.colorWarningBg}))`,
        border: `var(--cx-warn-line, var(--acf-color-warning-border, ${token.colorWarningBorder}))`,
        tagBg: `var(--cx-warn-soft, var(--acf-color-warning-bg, ${token.colorWarningBg}))`,
        tagText: `var(--cx-warn, var(--acf-color-warning-text, ${token.colorWarningText}))`,
        tagBorder: `var(--cx-warn-line, var(--acf-color-warning-border, ${token.colorWarningBorder}))`,
      },
      critical: {
        accent: `var(--cx-danger, var(--acf-color-danger, ${token.colorError}))`,
        softBg: `var(--cx-danger-soft, var(--acf-color-danger-bg, ${token.colorErrorBg}))`,
        border: `var(--cx-danger-line, var(--acf-color-danger-border, ${token.colorErrorBorder}))`,
        tagBg: `var(--cx-danger-soft, var(--acf-color-danger-bg, ${token.colorErrorBg}))`,
        tagText: `var(--cx-danger, var(--acf-color-danger-text, ${token.colorErrorText}))`,
        tagBorder: `var(--cx-danger-line, var(--acf-color-danger-border, ${token.colorErrorBorder}))`,
      },
    }),
    [token],
  );
}

function RiskLevelIcon({ level }: { level: ApprovalRiskLevel }) {
  switch (level) {
    case 'critical':
      return <FireOutlined aria-hidden="true" />;
    case 'high':
      return <WarningOutlined aria-hidden="true" />;
    case 'medium':
      return <InfoCircleOutlined aria-hidden="true" />;
    case 'low':
      return <SafetyCertificateOutlined aria-hidden="true" />;
  }
}

/* ── 主组件：ApprovalRiskHighlightCard ───────────────────────────────────── */

export default function ApprovalRiskHighlightCard({
  toolName,
  args,
  command,
  resourceKind,
  resourceId,
  locale,
  reason,
  pending = true,
  acting = false,
  disabled = false,
  defaultAlertExpanded,
  defaultParamsExpanded = true,
  confirmMode = 'auto',
  onConfirmApprove,
  onReject,
  onGuardReadyChange,
  onCopyCommand,
  className,
  style,
}: ApprovalRiskHighlightCardProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const palettes = useRiskPalettes();

  const lang: LocaleKey =
    locale ?? (String(i18n?.language ?? 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en');
  const copy = COPY[lang];

  const analysis = useMemo(
    () => analyzeApprovalRisk({ toolName, args, command, resourceKind, resourceId }),
    [toolName, args, command, resourceKind, resourceId],
  );

  // 用于在待审批目标切换时重置防误点确认态，杜绝跨单误放行
  const identityKey = `${toolName}|${analysis.sanitizedCommand ?? ''}|${resourceKind ?? ''}|${resourceId ?? ''}|${analysis.level}`;

  const [alertExpanded, setAlertExpanded] = useState<boolean>(
    () => defaultAlertExpanded ?? analysis.defaultWarningExpanded,
  );
  const [paramsExpanded, setParamsExpanded] = useState<boolean>(defaultParamsExpanded);
  const [showAllParams, setShowAllParams] = useState<boolean>(false);
  const [guardChecked, setGuardChecked] = useState<boolean>(false);
  const [twoStepArmed, setTwoStepArmed] = useState<boolean>(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setGuardChecked(false);
    setTwoStepArmed(false);
    setAlertExpanded(defaultAlertExpanded ?? analysis.defaultWarningExpanded);
  }, [identityKey, defaultAlertExpanded, analysis.defaultWarningExpanded]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    },
    [],
  );

  const needsGuard =
    confirmMode === 'always'
      ? true
      : confirmMode === 'off'
        ? false
        : confirmMode === 'checkbox' || confirmMode === 'two-step'
          ? true
          : analysis.requiresGuardConfirm;

  const useTwoStep = needsGuard && confirmMode === 'two-step';
  const useCheckboxGuard = needsGuard && !useTwoStep;
  const approveReady = !needsGuard || (useCheckboxGuard ? guardChecked : twoStepArmed);

  useEffect(() => {
    onGuardReadyChange?.(approveReady, analysis);
  }, [approveReady, analysis, onGuardReadyChange]);

  const handleCopyCommand = useCallback(async () => {
    if (!analysis.sanitizedCommand) return;
    const ok = await copyText(analysis.sanitizedCommand);
    setCopyState(ok ? 'copied' : 'failed');
    if (ok) {
      onCopyCommand?.(analysis.sanitizedCommand);
    }
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle');
      copyTimerRef.current = null;
    }, 1800);
  }, [analysis.sanitizedCommand, onCopyCommand]);

  const buildPayload = useCallback(
    (guardConfirmed: boolean): ApprovalRiskConfirmPayload => ({
      level: analysis.level,
      signals: analysis.signals,
      guardConfirmed,
      sanitizedCommand: analysis.sanitizedCommand,
    }),
    [analysis.level, analysis.signals, analysis.sanitizedCommand],
  );

  const handleApproveClick = useCallback(() => {
    if (disabled || acting) return;
    if (useCheckboxGuard && !guardChecked) return;
    if (useTwoStep && !twoStepArmed) {
      setTwoStepArmed(true);
      return;
    }
    const confirmed = needsGuard;
    setTwoStepArmed(false);
    void onConfirmApprove?.(buildPayload(confirmed));
  }, [
    disabled,
    acting,
    useCheckboxGuard,
    guardChecked,
    useTwoStep,
    twoStepArmed,
    needsGuard,
    onConfirmApprove,
    buildPayload,
  ]);

  const handleRejectClick = useCallback(() => {
    if (disabled || acting) return;
    setTwoStepArmed(false);
    void onReject?.(buildPayload(false));
  }, [disabled, acting, onReject, buildPayload]);

  const palette = palettes[analysis.level];
  const isHighOrCritical = analysis.level === 'high' || analysis.level === 'critical';
  const hasActionFooter = pending && Boolean(onConfirmApprove || onReject);
  const showStandaloneGuard =
    pending && !hasActionFooter && useCheckboxGuard && Boolean(onGuardReadyChange);

  const visibleParams = showAllParams
    ? analysis.params
    : analysis.params.slice(0, INITIAL_VISIBLE_PARAMS);
  const hiddenParamsCount = Math.max(0, analysis.params.length - visibleParams.length);

  const safeTransition: CSSProperties = {
    transitionProperty: 'background-color, border-color, color, opacity',
    transitionDuration: '150ms',
    transitionTimingFunction: 'ease',
  };

  const surfaceBg = `var(--cx-surface, var(--acf-color-surface, ${token.colorBgContainer}))`;
  const surfaceRaisedBg = `var(--cx-surface-2, var(--acf-color-surface-raised, ${token.colorFillAlter}))`;
  const borderSubtle = `var(--cx-border, var(--acf-color-border, ${token.colorBorderSecondary}))`;
  const inkPrimary = `var(--cx-ink, var(--acf-color-text, ${token.colorText}))`;
  const inkSecondary = `var(--cx-ink-2, var(--acf-color-text-secondary, ${token.colorTextSecondary}))`;
  const inkMuted = `var(--cx-ink-3, var(--acf-color-text-tertiary, ${token.colorTextTertiary}))`;
  const monoFont = `var(--acf-font-family-mono, ${token.fontFamilyCode})`;

  const approveButtonLabel = useTwoStep && twoStepArmed
    ? copy.approveBtnArming
    : analysis.level === 'critical'
      ? copy.approveBtnCritical
      : analysis.level === 'high'
        ? copy.approveBtnHigh
        : copy.approveBtn;

  const alertHeadline =
    analysis.level === 'critical'
      ? copy.alertTitleCritical
      : analysis.level === 'high'
        ? copy.alertTitleHigh
        : copy.alertTitleMedium;

  return (
    <section
      className={className}
      data-testid="approval-risk-highlight-card"
      data-risk-level={analysis.level}
      data-risk-score={analysis.score}
      data-guard-required={needsGuard ? 'true' : 'false'}
      aria-label={`${toolName} ${copy.levelLabel[analysis.level]}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 12,
        borderRadius: 'var(--cx-radius, 12px)',
        backgroundColor: surfaceBg,
        border: `1px solid ${isHighOrCritical ? palette.border : borderSubtle}`,
        borderInlineStart: `4px solid ${palette.accent}`,
        color: inkPrimary,
        ...safeTransition,
        ...style,
      }}
    >
      {/* 1. 头部 3 秒视觉锚点：风险徽标 + 工具名 + 动作摘要 */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <span
              role="status"
              data-testid="approval-risk-badge"
              data-risk-level={analysis.level}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 9px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                lineHeight: 1.5,
                backgroundColor: palette.tagBg,
                color: palette.tagText,
                border: `1px solid ${palette.tagBorder}`,
                whiteSpace: 'nowrap',
              }}
            >
              <RiskLevelIcon level={analysis.level} />
              <span>{copy.levelLabel[analysis.level]}</span>
            </span>

            <code
              data-testid="approval-risk-tool-name"
              style={{
                fontFamily: monoFont,
                fontSize: 12.5,
                fontWeight: 600,
                padding: '1px 7px',
                borderRadius: 6,
                backgroundColor: surfaceRaisedBg,
                border: `1px solid ${borderSubtle}`,
                color: inkPrimary,
              }}
            >
              {toolName}
            </code>
          </div>

          {analysis.signals.length > 0 ? (
            <span
              data-testid="approval-risk-signal-count"
              style={{
                fontSize: 12,
                fontWeight: 500,
                color: palette.tagText,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {copy.signalCount(analysis.signals.length)}
            </span>
          ) : null}
        </div>

        <div
          data-testid="approval-risk-summary"
          style={{
            fontSize: 13.5,
            fontWeight: 600,
            lineHeight: 1.45,
            color: inkPrimary,
          }}
        >
          {analysis.actionSummary[lang]}
        </div>

        {reason && reason.trim() ? (
          <div
            data-testid="approval-risk-reason"
            style={{
              fontSize: 12.5,
              lineHeight: 1.45,
              color: inkSecondary,
            }}
          >
            <strong style={{ fontWeight: 600, marginInlineEnd: 6 }}>{copy.reasonLabel}</strong>
            <span>{reason.trim()}</span>
          </div>
        ) : null}
      </div>

      {/* 2. 高危/极高危可折叠红橙警示框（中风险含信号时也给轻量可展开提示） */}
      {analysis.signals.length > 0 ? (
        <div
          role={isHighOrCritical ? 'alert' : 'region'}
          data-testid="approval-risk-alert"
          data-alert-severity={analysis.level}
          style={{
            borderRadius: 'var(--cx-radius-sm, 8px)',
            backgroundColor: palette.softBg,
            border: `1px solid ${palette.border}`,
            overflow: 'hidden',
            ...safeTransition,
          }}
        >
          <button
            type="button"
            data-testid="approval-risk-signals-toggle"
            aria-expanded={alertExpanded}
            onClick={() => setAlertExpanded((prev) => !prev)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              width: '100%',
              padding: '8px 10px',
              border: 0,
              background: 'transparent',
              color: palette.tagText,
              cursor: 'pointer',
              textAlign: 'start',
              fontSize: 12.5,
              fontWeight: 600,
              ...safeTransition,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <ExclamationCircleOutlined aria-hidden="true" />
              <span>{alertHeadline}</span>
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11.5,
                fontWeight: 500,
                flexShrink: 0,
              }}
            >
              <span>{alertExpanded ? copy.collapseSignals : copy.expandSignals}</span>
              {alertExpanded ? (
                <DownOutlined style={{ fontSize: 10 }} aria-hidden="true" />
              ) : (
                <RightOutlined style={{ fontSize: 10 }} aria-hidden="true" />
              )}
            </span>
          </button>

          {!alertExpanded ? (
            <div
              data-testid="approval-risk-signals-collapsed-summary"
              style={{
                padding: '0 10px 8px',
                fontSize: 12,
                color: palette.tagText,
                opacity: 0.92,
              }}
            >
              {analysis.signals.map((sig) => sig.label[lang]).join(copy.listSep)}
            </div>
          ) : (
            <ul
              data-testid="approval-risk-signals-list"
              style={{
                listStyle: 'none',
                margin: 0,
                padding: '0 10px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {analysis.signals.map((sig) => {
                const sigPalette = palettes[sig.severity];
                return (
                  <li
                    key={sig.id}
                    data-testid={`approval-risk-signal-${sig.id}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      padding: '6px 8px',
                      borderRadius: 6,
                      backgroundColor: surfaceBg,
                      border: `1px solid ${sigPalette.tagBorder}`,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 6,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: '0 6px',
                          borderRadius: 999,
                          backgroundColor: sigPalette.tagBg,
                          color: sigPalette.tagText,
                          border: `1px solid ${sigPalette.tagBorder}`,
                        }}
                      >
                        {copy.levelLabel[sig.severity]}
                      </span>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: inkPrimary }}>
                        {sig.label[lang]}
                      </span>
                      {sig.evidence ? (
                        <code
                          style={{
                            fontFamily: monoFont,
                            fontSize: 11.5,
                            padding: '0 5px',
                            borderRadius: 4,
                            backgroundColor: surfaceRaisedBg,
                            color: sigPalette.tagText,
                            wordBreak: 'break-all',
                          }}
                        >
                          {sig.evidence}
                        </code>
                      ) : null}
                    </div>
                    <div style={{ fontSize: 12, color: inkSecondary, lineHeight: 1.45 }}>
                      {sig.detail[lang]}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      {/* 3. 目标资源胶囊 */}
      {analysis.resources.length > 0 ? (
        <div
          data-testid="approval-risk-resources"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: inkSecondary,
              marginInlineEnd: 2,
            }}
          >
            {copy.resourcesLabel}
          </span>
          {analysis.resources.map((pill) => {
            const pillPalette = pill.isProduction ? palettes.critical : palettes.medium;
            const kindText = copy.resourceKindLabel[pill.kind.toLowerCase()] ?? pill.kind;
            return (
              <span
                key={`${pill.kind}:${pill.value}`}
                data-testid="approval-risk-resource-pill"
                data-production={pill.isProduction ? 'true' : 'false'}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontSize: 12,
                  lineHeight: 1.4,
                  backgroundColor: pill.isProduction ? pillPalette.tagBg : surfaceRaisedBg,
                  border: `1px solid ${pill.isProduction ? pillPalette.tagBorder : borderSubtle}`,
                  color: pill.isProduction ? pillPalette.tagText : inkPrimary,
                  maxWidth: '100%',
                }}
              >
                <span style={{ fontSize: 11, opacity: 0.85, fontWeight: 500 }}>{kindText}</span>
                <code
                  style={{
                    fontFamily: monoFont,
                    fontSize: 11.5,
                    fontWeight: pill.isProduction ? 600 : 500,
                    wordBreak: 'break-all',
                  }}
                >
                  {pill.value}
                </code>
                {pill.isProduction ? (
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '0 4px',
                      borderRadius: 4,
                      backgroundColor: surfaceBg,
                      border: `1px solid ${pillPalette.accent}`,
                      color: pillPalette.tagText,
                    }}
                  >
                    {copy.prodBadge}
                  </span>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}

      {/* 4. 脱敏高亮命令行框 + 一键复制 */}
      {analysis.sanitizedCommand ? (
        <div
          data-testid="approval-risk-command-box"
          style={{
            borderRadius: 'var(--cx-radius-sm, 8px)',
            border: `1px solid ${borderSubtle}`,
            backgroundColor: surfaceRaisedBg,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '6px 10px',
              borderBottom: `1px solid ${borderSubtle}`,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: inkSecondary }}>
                {copy.commandLabel}
              </span>
              {analysis.hasRedactedSecrets ? (
                <Tag
                  data-testid="approval-risk-redacted-badge"
                  icon={<EyeInvisibleOutlined />}
                  style={{
                    margin: 0,
                    fontSize: 11,
                    lineHeight: '18px',
                    backgroundColor: palettes.medium.tagBg,
                    borderColor: palettes.medium.tagBorder,
                    color: palettes.medium.tagText,
                  }}
                >
                  {copy.secretsRedactedBadge}
                </Tag>
              ) : null}
            </div>

            <Button
              size="small"
              type="text"
              data-testid="approval-risk-copy-command"
              icon={copyState === 'copied' ? <CheckOutlined /> : <CopyOutlined />}
              onClick={() => void handleCopyCommand()}
              style={{
                fontSize: 12,
                color:
                  copyState === 'copied'
                    ? palettes.low.tagText
                    : copyState === 'failed'
                      ? palettes.critical.tagText
                      : inkSecondary,
              }}
            >
              {copyState === 'copied'
                ? copy.copiedCommand
                : copyState === 'failed'
                  ? copy.copyFailed
                  : copy.copyCommand}
            </Button>
          </div>

          <pre
            data-testid="approval-risk-command-text"
            style={{
              margin: 0,
              padding: '9px 10px',
              fontFamily: monoFont,
              fontSize: 12.5,
              lineHeight: 1.55,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              color: inkPrimary,
              overflowX: 'auto',
              userSelect: 'text',
            }}
          >
            {analysis.commandSegments.map((seg, idx) => {
              if (seg.kind === 'plain') {
                return <span key={idx}>{seg.text}</span>;
              }
              if (seg.kind === 'danger') {
                return (
                  <mark
                    key={idx}
                    data-token-kind="danger"
                    style={{
                      backgroundColor: palettes.critical.tagBg,
                      color: palettes.critical.tagText,
                      border: `1px solid ${palettes.critical.tagBorder}`,
                      borderRadius: 4,
                      padding: '0 4px',
                      fontWeight: 700,
                    }}
                  >
                    {seg.text}
                  </mark>
                );
              }
              if (seg.kind === 'redacted') {
                return (
                  <span
                    key={idx}
                    data-token-kind="redacted"
                    style={{
                      display: 'inline-block',
                      backgroundColor: surfaceBg,
                      color: inkSecondary,
                      border: `1px dashed ${palettes.medium.tagBorder}`,
                      borderRadius: 4,
                      padding: '0 5px',
                      fontWeight: 600,
                    }}
                  >
                    {seg.text}
                  </span>
                );
              }
              return (
                <span
                  key={idx}
                  data-token-kind={seg.kind}
                  style={{
                    backgroundColor: palettes.high.tagBg,
                    color: palettes.high.tagText,
                    borderRadius: 4,
                    padding: '0 3px',
                    fontWeight: 600,
                  }}
                >
                  {seg.text}
                </span>
              );
            })}
          </pre>
        </div>
      ) : null}

      {/* 5. 关键参数键值表（token/secret/password/key 键自动视觉脱敏） */}
      {analysis.params.length > 0 ? (
        <div
          data-testid="approval-risk-params-section"
          style={{
            borderRadius: 'var(--cx-radius-sm, 8px)',
            border: `1px solid ${borderSubtle}`,
            backgroundColor: surfaceBg,
            overflow: 'hidden',
          }}
        >
          <button
            type="button"
            data-testid="approval-risk-params-toggle"
            aria-expanded={paramsExpanded}
            onClick={() => setParamsExpanded((prev) => !prev)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              padding: '6px 10px',
              border: 0,
              borderBottom: paramsExpanded ? `1px solid ${borderSubtle}` : 'none',
              backgroundColor: surfaceRaisedBg,
              color: inkSecondary,
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
              ...safeTransition,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span>{copy.paramsLabel}</span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  padding: '0 6px',
                  borderRadius: 999,
                  backgroundColor: surfaceBg,
                  border: `1px solid ${borderSubtle}`,
                  color: inkMuted,
                }}
              >
                {copy.paramsCount(analysis.params.length)}
              </span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}>
              <span>{paramsExpanded ? copy.collapseParams : copy.expandParams}</span>
              {paramsExpanded ? (
                <DownOutlined style={{ fontSize: 10 }} aria-hidden="true" />
              ) : (
                <RightOutlined style={{ fontSize: 10 }} aria-hidden="true" />
              )}
            </span>
          </button>

          {paramsExpanded ? (
            <div style={{ padding: '4px 10px 8px' }}>
              <dl
                data-testid="approval-risk-params-table"
                style={{
                  margin: 0,
                  display: 'grid',
                  gridTemplateColumns: 'minmax(100px, max-content) minmax(0, 1fr)',
                  rowGap: 6,
                  columnGap: 12,
                  fontSize: 12,
                  alignItems: 'baseline',
                }}
              >
                {visibleParams.map((row) => (
                  <div
                    key={row.key}
                    data-testid={`approval-risk-param-${row.key}`}
                    data-sensitive={row.sensitive ? 'true' : 'false'}
                    data-highlighted={row.highlighted ? 'true' : 'false'}
                    style={{ display: 'contents' }}
                  >
                    <dt
                      style={{
                        fontFamily: monoFont,
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: inkSecondary,
                        wordBreak: 'break-word',
                      }}
                    >
                      {row.key}
                    </dt>
                    <dd
                      style={{
                        margin: 0,
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      {row.sensitive ? (
                        <>
                          <code
                            style={{
                              fontFamily: monoFont,
                              fontSize: 12,
                              letterSpacing: '0.12em',
                              color: inkMuted,
                            }}
                          >
                            {copy.maskedValue}
                          </code>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              fontSize: 11,
                              padding: '0 6px',
                              borderRadius: 999,
                              backgroundColor: surfaceRaisedBg,
                              border: `1px solid ${borderSubtle}`,
                              color: inkSecondary,
                            }}
                          >
                            <EyeInvisibleOutlined aria-hidden="true" style={{ fontSize: 10 }} />
                            <span>{copy.maskedBadge}</span>
                          </span>
                        </>
                      ) : (
                        <Text
                          style={{
                            fontFamily: monoFont,
                            fontSize: 12,
                            color: row.highlighted ? palettes.high.tagText : inkPrimary,
                            backgroundColor: row.highlighted ? palettes.high.tagBg : 'transparent',
                            padding: row.highlighted ? '0 5px' : 0,
                            borderRadius: row.highlighted ? 4 : 0,
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-all',
                          }}
                        >
                          {row.displayValue}
                        </Text>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>

              {hiddenParamsCount > 0 ? (
                <div style={{ marginTop: 6 }}>
                  <Button
                    size="small"
                    type="link"
                    data-testid="approval-risk-params-more"
                    onClick={() => setShowAllParams(true)}
                    style={{ padding: 0, height: 'auto', fontSize: 12 }}
                  >
                    {copy.showMoreParams(hiddenParamsCount)}
                  </Button>
                </div>
              ) : showAllParams && analysis.params.length > INITIAL_VISIBLE_PARAMS ? (
                <div style={{ marginTop: 6 }}>
                  <Button
                    size="small"
                    type="link"
                    data-testid="approval-risk-params-less"
                    onClick={() => setShowAllParams(false)}
                    style={{ padding: 0, height: 'auto', fontSize: 12 }}
                  >
                    {copy.showLessParams}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 6. 防误点确认模式区 + 安全操作底栏 */}
      {hasActionFooter || showStandaloneGuard ? (
        <div
          data-testid="approval-risk-action-footer"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            paddingTop: 6,
            borderTop: `1px solid ${borderSubtle}`,
          }}
        >
          {useCheckboxGuard ? (
            <div
              data-testid="approval-risk-guard"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                padding: '8px 10px',
                borderRadius: 'var(--cx-radius-sm, 8px)',
                backgroundColor: palette.softBg,
                border: `1px solid ${palette.border}`,
              }}
            >
              <Checkbox
                checked={guardChecked}
                disabled={disabled || acting}
                data-testid="approval-risk-guard-checkbox"
                onChange={(e) => setGuardChecked(e.target.checked)}
                style={{ fontSize: 12.5, fontWeight: 500, color: inkPrimary }}
              >
                {copy.guardCheckboxLabel}
              </Checkbox>
              {!guardChecked ? (
                <span
                  data-testid="approval-risk-guard-hint"
                  style={{ fontSize: 11.5, color: palette.tagText, paddingInlineStart: 24 }}
                >
                  {analysis.level === 'critical' ? copy.guardHintCritical : copy.guardHintHigh}
                </span>
              ) : null}
            </div>
          ) : null}

          {useTwoStep && twoStepArmed ? (
            <div
              data-testid="approval-risk-guard-armed-banner"
              style={{
                padding: '6px 10px',
                borderRadius: 'var(--cx-radius-sm, 8px)',
                backgroundColor: palette.softBg,
                border: `1px solid ${palette.border}`,
                fontSize: 12,
                fontWeight: 500,
                color: palette.tagText,
              }}
            >
              {copy.guardArmedHint}
            </div>
          ) : null}

          {hasActionFooter ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              {onReject ? (
                <Button
                  size="small"
                  disabled={disabled || acting}
                  data-testid="approval-risk-reject-btn"
                  onClick={handleRejectClick}
                >
                  {copy.rejectBtn}
                </Button>
              ) : null}

              {useTwoStep && twoStepArmed ? (
                <Button
                  size="small"
                  disabled={disabled || acting}
                  data-testid="approval-risk-guard-cancel"
                  onClick={() => setTwoStepArmed(false)}
                >
                  {copy.cancelArmBtn}
                </Button>
              ) : null}

              {onConfirmApprove ? (
                <Tooltip
                  title={
                    useCheckboxGuard && !guardChecked
                      ? analysis.level === 'critical'
                        ? copy.guardHintCritical
                        : copy.guardHintHigh
                      : undefined
                  }
                >
                  <Button
                    size="small"
                    type="primary"
                    danger={isHighOrCritical}
                    loading={acting}
                    disabled={disabled || acting || (useCheckboxGuard && !guardChecked)}
                    icon={useCheckboxGuard && !guardChecked ? <LockOutlined /> : undefined}
                    data-testid="approval-risk-approve-btn"
                    data-guard-armed={useTwoStep && twoStepArmed ? 'true' : 'false'}
                    onClick={handleApproveClick}
                  >
                    {approveButtonLabel}
                  </Button>
                </Tooltip>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
