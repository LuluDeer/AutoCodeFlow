// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1754 > 900、DurableApprovalsPanel@L1047 函数体 830 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UI-31：持久化同类放行授权（Scoped Allow-Always）管理与一键撤销面板（对接 W45-7）。
 *
 * 能力闭环：
 * - 顶部安全治理说明 + 按作用域（会话 / 数字员工 / 项目）、状态（有效 / 已用尽 / 已过期 / 已撤销）、
 *   工具名与作用域 UUID 的组合筛选栏 + 「签发有界同类放行」弹窗入口；
 * - 授权台账表：工具名、作用域与目标 ID（支持一键复制）、脱敏模式摘要 `patternPreview` 与 SHA-256 短码、
 *   策略指纹短码、已用/上限进度条（`usedCount / maxUses`）、实时剩余有效期倒计时、状态 Tag、
 *   一键「撤销授权」Popconfirm（支持可选审计原因）；
 * - 「签发有界同类放行」弹窗：作用域单选、目标 UUID、工具名、归一化参数 JSON（含前端安全预检与格式化）、
 *   最大使用次数（默认 20，硬上限 100）、TTL 快捷选（30 分钟 / 2 小时 / 8 小时 / 24 小时，实时预计失效时间）
 *   与原因说明，并醒目提示拒绝危险工具跨会话放行与含 shell 元字符/代码源参数。
 *
 * 自包含中英双语自适应（跟随全局 `i18n.language` 实时切换），无需修改共享 locale 文件即可接入。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Radio,
  Result,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  FolderOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  StopOutlined,
  TeamOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  DURABLE_APPROVAL_DEFAULT_MAX_USES,
  DURABLE_APPROVAL_MAX_USES_LIMIT,
  DURABLE_APPROVAL_TTL_PRESETS,
  durableApprovalsApi,
} from '../../api/durableApprovals';
import PageSkeleton from '../../components/PageSkeleton';
import { useVisibleNow } from '../../hooks/useVisibleNow';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text, Paragraph } = Typography;

// ── W45-7 后端契约类型（与 durable-approval.dto.ts 逐字段对齐） ────────────────

export type DurableApprovalScopeType = 'session' | 'employee' | 'project';

export type DurableApprovalStatus =
  | 'active'
  | 'revoked'
  | 'expired'
  | 'exhausted';

export type DurableApprovalToolTier = 'read' | 'write' | 'dangerous';

export interface DurableApprovalView {
  id: string;
  scopeType: DurableApprovalScopeType;
  scopeId: string;
  toolName: string;
  patternDigest: string;
  patternPreview: string;
  policyFingerprint: string | null;
  maxUses: number;
  usedCount: number;
  remainingUses: number;
  status: DurableApprovalStatus;
  expiresAt: string;
  grantedBy: number;
  revokedAt: string | null;
  revokedBy: number | null;
  reason: string | null;
  createdAt: string;
}

export interface DurableApprovalListQuery {
  page?: number;
  pageSize?: number;
  scopeType?: DurableApprovalScopeType;
  scopeId?: string;
  toolName?: string;
  status?: DurableApprovalStatus;
  grantedBy?: number;
}

export interface DurableApprovalListResponse {
  items: DurableApprovalView[];
  total: number;
  page: number;
  pageSize: number;
}

export interface GrantDurableApprovalPayload {
  scopeType: DurableApprovalScopeType;
  scopeId: string;
  toolName: string;
  args?: Record<string, unknown>;
  maxUses?: number;
  ttlSeconds?: number;
  expiresAt?: string;
  policyFingerprint?: string | null;
  toolTier?: DurableApprovalToolTier;
  reason?: string;
}

export interface RevokeDurableApprovalPayload {
  reason?: string;
}

export interface RevokeDurableApprovalResponse {
  revoked: boolean;
  alreadyRevoked: boolean;
  approval: DurableApprovalView;
}

export interface DurableApprovalsPanelProps {
  /** 可选默认作用域类型（例如嵌入会话/员工/项目详情页时预过滤）。 */
  defaultScopeType?: DurableApprovalScopeType;
  /** 可选默认作用域目标 UUID。 */
  defaultScopeId?: string;
  /** 签发或撤销成功后的可选回调。 */
  onChanged?: () => void;
}

// ── 内部常量与纯函数辅助（不导出，保持 react-refresh 边界洁净） ────────────────

type ScopeFilterValue = 'all' | DurableApprovalScopeType;
type StatusFilterValue = 'all' | DurableApprovalStatus;

const DEFAULT_PAGE_SIZE = 20;
const URGENT_REMAINING_MS = 15 * 60 * 1000;
const MAX_ARGS_DEPTH = 32;
const QUICK_MAX_USES_PRESETS = [5, 20, 50, 100] as const;

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_TOOL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EXECUTABLE_SOURCE_KEYS = new Set([
  'glueSource',
  'glueLanguage',
  'gitRepo',
  'gitBranch',
  'gitCommit',
  'codeSource',
  'entrypoint',
  'runtimeVersion',
]);

const UNSAFE_ARG_PATTERNS: ReadonlyArray<{
  re: RegExp;
  zh: string;
  en: string;
}> = [
  {
    re: /\$\(|\$\{|`|<\(|>\(/,
    zh: '参数包含命令替换或进程替换语法（$(...) / ${...} / `...`），禁止签发持久化放行',
    en: 'Arguments contain command or process substitution syntax ($(...) / ${...} / `...`), which is forbidden.',
  },
  {
    re: /[<>]/,
    zh: '参数包含 shell 重定向符号（< / >），禁止签发持久化放行',
    en: 'Arguments contain shell redirection characters (< / >), which are forbidden.',
  },
  {
    re: /\|\||&&|[|;&]/,
    zh: '参数包含管道或命令链接元字符（| / ; / &），禁止签发持久化放行',
    en: 'Arguments contain shell pipeline or chaining metacharacters (| / ; / &), which are forbidden.',
  },
  {
    re: /\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/,
    zh: '参数包含 shell 环境变量展开语法（$VAR），禁止签发持久化放行',
    en: 'Arguments contain shell variable expansion ($VAR), which is forbidden.',
  },
  {
    re: /(?:^|[\s/\\])(?:sh|bash|zsh|dash|ksh|csh|tcsh|fish|ash)\s+(?:-[a-zA-Z]*[ce]|--command)\b/i,
    zh: '参数包含 shell 包装执行指令（如 sh -c / bash -c），禁止签发持久化放行',
    en: 'Arguments contain a shell wrapper invocation (e.g. sh -c / bash -c), which is forbidden.',
  },
  {
    re: /(?:^|[\s/\\])cmd(?:\.exe)?\s+\/[ck]\b/i,
    zh: '参数包含 cmd 包装执行指令（cmd /c），禁止签发持久化放行',
    en: 'Arguments contain a cmd wrapper invocation (cmd /c), which is forbidden.',
  },
  {
    re: /(?:^|[\s/\\])(?:powershell(?:\.exe)?|pwsh)\s+(?:-[a-zA-Z]*[ce]|-enc(?:odedcommand)?|-command)\b/i,
    zh: '参数包含 PowerShell 包装执行指令，禁止签发持久化放行',
    en: 'Arguments contain a PowerShell wrapper invocation, which is forbidden.',
  },
  {
    re: /(?:^|[\s/\\])(?:python\d*(?:\.\d+)?|node|nodejs|perl|ruby|php|lua)\s+(?:-[a-zA-Z]*[ce]|--eval)\b/i,
    zh: '参数包含解释器内联执行包装（如 python -c / node -e），禁止签发持久化放行',
    en: 'Arguments contain an inline interpreter execution wrapper (e.g. python -c / node -e), which is forbidden.',
  },
  {
    re: /(?:^|\s)(?:eval|exec|sudo|su|xargs|nohup)\s+/i,
    zh: '参数包含特权或二次执行包装命令（eval/exec/sudo/xargs），禁止签发持久化放行',
    en: 'Arguments contain privileged or wrapper commands (eval/exec/sudo/xargs), which are forbidden.',
  },
  {
    re: /(?:^|[\\/])\.\.(?:[\\/]|$)/,
    zh: '参数包含路径穿越片段（..），禁止签发持久化放行',
    en: 'Arguments contain a path traversal segment (..), which is forbidden.',
  },
  {
    re: /^(?:\/etc\/|\/proc\/|\/sys\/|\/root\/|\/dev\/|~[\\/])/,
    zh: '参数指向敏感系统路径或宿主目录展开，禁止签发持久化放行',
    en: 'Arguments reference a sensitive system path or home expansion, which is forbidden.',
  },
];

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function inspectNestedValue(
  value: unknown,
  depth: number,
  isEn: boolean,
): string | null {
  if (depth > MAX_ARGS_DEPTH) {
    return isEn
      ? `Arguments nesting exceeds max depth (${MAX_ARGS_DEPTH}).`
      : `参数嵌套深度超过上限（${MAX_ARGS_DEPTH} 层）`;
  }
  if (typeof value === 'string') {
    if (hasControlCharacter(value)) {
      return isEn
        ? 'Arguments contain line breaks or control characters, which are forbidden.'
        : '参数包含换行或控制字符，禁止签发持久化放行';
    }
    for (const rule of UNSAFE_ARG_PATTERNS) {
      if (rule.re.test(value)) {
        return isEn ? rule.en : rule.zh;
      }
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = inspectNestedValue(item, depth + 1, isEn);
      if (err) return err;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        return isEn
          ? `Forbidden object key detected: ${key}.`
          : `检测到危险对象键名：${key}`;
      }
      if (EXECUTABLE_SOURCE_KEYS.has(key)) {
        return isEn
          ? `Executable code source key "${key}" cannot be included in a durable approval.`
          : `可执行代码源字段「${key}」禁止纳入持久化放行，必须走显式审批链`;
      }
      const err = inspectNestedValue(nested, depth + 1, isEn);
      if (err) return err;
    }
  }
  return null;
}

interface ParsedArgsResult {
  ok: boolean;
  args?: Record<string, unknown>;
  error?: string;
}

function parseAndValidateArgsJson(raw: string | undefined, isEn: boolean): ParsedArgsResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { ok: true, args: undefined };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error: isEn
        ? 'Must be valid JSON object syntax, e.g. {"env":"staging"}.'
        : '请输入合法的 JSON 对象格式，例如 {"env":"staging"}',
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: isEn
        ? 'Arguments must be a JSON object ({ ... }), not an array or primitive.'
        : '归一化参数必须是 JSON 对象（{ ... }），不能为数组或基本类型',
    };
  }
  const safetyErr = inspectNestedValue(parsed, 0, isEn);
  if (safetyErr) {
    return { ok: false, error: safetyErr };
  }
  return { ok: true, args: parsed as Record<string, unknown> };
}

function shortenUuid(id: string): string {
  if (id.length <= 15) return id;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

function shortenHash(hash: string, prefixLen = 12): string {
  if (hash.length <= prefixLen + 2) return hash;
  return `${hash.slice(0, prefixLen)}…`;
}

function formatTtlLabel(seconds: number, isEn: boolean): string {
  if (seconds < 3600) {
    const mins = Math.round(seconds / 60);
    return isEn ? `${mins} min` : `${mins} 分钟`;
  }
  const hours = Math.round(seconds / 3600);
  return isEn ? `${hours}h` : `${hours} 小时`;
}

interface CountdownDisplay {
  expired: boolean;
  urgent: boolean;
  label: string;
}

function formatRemainingCountdown(
  expiresAtIso: string,
  nowMs: number,
  isEn: boolean,
): CountdownDisplay {
  const targetMs = Date.parse(expiresAtIso);
  if (Number.isNaN(targetMs)) {
    return { expired: false, urgent: false, label: '—' };
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return {
      expired: true,
      urgent: true,
      label: isEn ? 'Expired (refresh)' : '已到期（待刷新）',
    };
  }
  const totalSec = Math.floor(diffMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  let label: string;
  if (hours > 0) {
    label = isEn
      ? `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`
      : `${hours}时 ${String(mins).padStart(2, '0')}分 ${String(secs).padStart(2, '0')}秒`;
  } else if (mins > 0) {
    label = isEn
      ? `${mins}m ${String(secs).padStart(2, '0')}s`
      : `${mins}分 ${String(secs).padStart(2, '0')}秒`;
  } else {
    label = isEn ? `${secs}s` : `${secs}秒`;
  }
  return {
    expired: false,
    urgent: diffMs <= URGENT_REMAINING_MS,
    label,
  };
}

function getScopeMeta(scopeType: DurableApprovalScopeType, isEn: boolean) {
  if (scopeType === 'session') {
    return {
      color: 'purple',
      icon: <RobotOutlined aria-hidden />,
      label: isEn ? 'Session' : '会话',
      targetPlaceholder: isEn
        ? 'Session UUID (e.g. 550e8400-e29b-41d4-a716-446655440000)'
        : '会话 UUID（如 550e8400-e29b-41d4-a716-446655440000）',
      hint: isEn
        ? 'Valid only inside this single agent session. Narrowest & safest scope.'
        : '仅在当前单次会话内有效，作用域最窄、风险最低。',
    };
  }
  if (scopeType === 'employee') {
    return {
      color: 'blue',
      icon: <TeamOutlined aria-hidden />,
      label: isEn ? 'Employee' : '数字员工',
      targetPlaceholder: isEn
        ? 'Digital Employee UUID (e.g. 550e8400-e29b-41d4-a716-446655440000)'
        : '数字员工 UUID（如 550e8400-e29b-41d4-a716-446655440000）',
      hint: isEn
        ? 'Cross-session for this digital employee. Dangerous tools and subagent consumption are strictly blocked.'
        : '该数字员工跨会话有效；严禁对 dangerous 级别工具签发，且子代理永不消费跨会话票据。',
    };
  }
  return {
    color: 'cyan',
    icon: <FolderOutlined aria-hidden />,
    label: isEn ? 'Project' : '项目',
    targetPlaceholder: isEn
      ? 'Project UUID (e.g. 550e8400-e29b-41d4-a716-446655440000)'
      : '项目 UUID（如 550e8400-e29b-41d4-a716-446655440000）',
    hint: isEn
      ? 'Cross-session across this project. Dangerous tools and subagent consumption are strictly blocked.'
      : '该项目内跨会话有效；严禁对 dangerous 级别工具签发，且子代理永不消费跨会话票据。',
  };
}

function getStatusMeta(status: DurableApprovalStatus, isEn: boolean) {
  if (status === 'active') {
    return {
      color: 'green',
      icon: <CheckCircleOutlined aria-hidden />,
      label: isEn ? 'Active' : '有效',
    };
  }
  if (status === 'exhausted') {
    return {
      color: 'orange',
      icon: <ExclamationCircleOutlined aria-hidden />,
      label: isEn ? 'Exhausted' : '已用尽',
    };
  }
  if (status === 'expired') {
    return {
      color: 'volcano',
      icon: <ClockCircleOutlined aria-hidden />,
      label: isEn ? 'Expired' : '已过期',
    };
  }
  return {
    color: 'default',
    icon: <StopOutlined aria-hidden />,
    label: isEn ? 'Revoked' : '已撤销',
  };
}

// ── 子组件：行内一键「撤销授权」Popconfirm ────────────────────────────────────

interface RevokeApprovalActionProps {
  row: DurableApprovalView;
  revoking: boolean;
  isEn: boolean;
  onRevoke: (row: DurableApprovalView, reason?: string) => Promise<void>;
}

function RevokeApprovalAction({
  row,
  revoking,
  isEn,
  onRevoke,
}: RevokeApprovalActionProps) {
  const [open, setOpen] = useState(false);
  const [reasonDraft, setReasonDraft] = useState('');

  if (row.status !== 'active') {
    const disabledTip =
      row.status === 'revoked'
        ? isEn
          ? 'Already revoked'
          : '该授权已撤销'
        : row.status === 'expired'
          ? isEn
            ? 'Already expired'
            : '该授权已过期，无需撤销'
          : isEn
            ? 'Quota already exhausted'
            : '放行额度已用尽，无需撤销';
    return (
      <Tooltip title={disabledTip}>
        <Button
          size="small"
          disabled
          icon={<StopOutlined />}
          data-testid={`durable-approval-revoke-${row.id}`}
        >
          {isEn ? 'Revoke' : '撤销授权'}
        </Button>
      </Tooltip>
    );
  }

  const scopeMeta = getScopeMeta(row.scopeType, isEn);

  const handleOpenChange = (nextOpen: boolean) => {
    if (revoking) return;
    setOpen(nextOpen);
    if (!nextOpen) {
      setReasonDraft('');
    }
  };

  const handleConfirm = async () => {
    try {
      await onRevoke(row, reasonDraft.trim() || undefined);
      setOpen(false);
      setReasonDraft('');
    } catch {
      // 错误已由父组件通过内联告警与 toast 提示，此处保持关闭避免 Popconfirm 悬空。
      setOpen(false);
    }
  };

  return (
    <Popconfirm
      open={open}
      onOpenChange={handleOpenChange}
      placement="topRight"
      title={isEn ? 'Revoke this durable approval?' : '确认立即撤销该持久化放行授权？'}
      description={
        <div style={{ maxWidth: 300 }}>
          <div style={{ marginBottom: 8 }}>
            {isEn
              ? `Tool "${row.toolName}" (${scopeMeta.label}) will immediately require explicit approval again.`
              : `撤销后，工具「${row.toolName}」（${scopeMeta.label}级）后续同类调用将立即恢复显式审批，不可恢复。`}
          </div>
          <Input
            size="small"
            maxLength={300}
            value={reasonDraft}
            onChange={(e) => setReasonDraft(e.target.value)}
            placeholder={
              isEn
                ? 'Optional audit reason (max 300 chars)'
                : '可选：填写撤销原因（写入审计日志）'
            }
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      }
      okText={isEn ? 'Confirm Revoke' : '确认撤销'}
      cancelText={isEn ? 'Cancel' : '取消'}
      okButtonProps={{ danger: true, loading: revoking }}
      cancelButtonProps={{ disabled: revoking }}
      onConfirm={handleConfirm}
    >
      <Button
        size="small"
        danger
        loading={revoking}
        disabled={revoking}
        icon={<StopOutlined />}
        data-testid={`durable-approval-revoke-${row.id}`}
      >
        {isEn ? 'Revoke' : '撤销授权'}
      </Button>
    </Popconfirm>
  );
}

// ── 子组件：「签发有界同类放行」弹窗 ──────────────────────────────────────────

interface GrantFormValues {
  scopeType: DurableApprovalScopeType;
  scopeId: string;
  toolName: string;
  argsText?: string;
  maxUses: number;
  ttlSeconds: number;
  reason?: string;
}

interface GrantDurableApprovalModalProps {
  open: boolean;
  isEn: boolean;
  defaultScopeType?: DurableApprovalScopeType;
  defaultScopeId?: string;
  onClose: () => void;
  onGranted: (created: DurableApprovalView) => void;
}

function GrantDurableApprovalModal({
  open,
  isEn,
  defaultScopeType,
  defaultScopeId,
  onClose,
  onGranted,
}: GrantDurableApprovalModalProps) {
  const { token } = theme.useToken();
  const [form] = Form.useForm<GrantFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const watchedScopeType = Form.useWatch('scopeType', form) ?? defaultScopeType ?? 'session';
  const watchedTtlSeconds = Form.useWatch('ttlSeconds', form) ?? DURABLE_APPROVAL_TTL_PRESETS[0];
  const watchedMaxUses = Form.useWatch('maxUses', form) ?? DURABLE_APPROVAL_DEFAULT_MAX_USES;

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    form.setFieldsValue({
      scopeType: defaultScopeType ?? 'session',
      scopeId: defaultScopeId ?? '',
      toolName: '',
      argsText: '',
      maxUses: DURABLE_APPROVAL_DEFAULT_MAX_USES,
      ttlSeconds: DURABLE_APPROVAL_TTL_PRESETS[0],
      reason: '',
    });
  }, [open, defaultScopeType, defaultScopeId, form]);

  const predictedExpiryLabel = useMemo(() => {
    const secs =
      typeof watchedTtlSeconds === 'number' && Number.isFinite(watchedTtlSeconds)
        ? watchedTtlSeconds
        : DURABLE_APPROVAL_TTL_PRESETS[0];
    return formatDateTime(new Date(Date.now() + secs * 1000));
  }, [watchedTtlSeconds]);

  const scopeMeta = getScopeMeta(watchedScopeType, isEn);

  const handleFormatArgsJson = () => {
    const raw = (form.getFieldValue('argsText') as string | undefined) ?? '';
    if (!raw.trim()) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      form.setFieldValue('argsText', JSON.stringify(parsed, null, 2));
      void form.validateFields(['argsText']).catch(() => undefined);
    } catch {
      void form.validateFields(['argsText']).catch(() => undefined);
    }
  };

  const handleSubmit = async () => {
    let values: GrantFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const parsedArgs = parseAndValidateArgsJson(values.argsText, isEn);
    if (!parsedArgs.ok) {
      setSubmitError(parsedArgs.error ?? null);
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await durableApprovalsApi.grant({
        scopeType: values.scopeType,
        scopeId: values.scopeId.trim(),
        toolName: values.toolName.trim(),
        ...(parsedArgs.args !== undefined ? { args: parsedArgs.args } : {}),
        maxUses: values.maxUses,
        ttlSeconds: values.ttlSeconds,
        ...(values.reason?.trim() ? { reason: values.reason.trim() } : {}),
      });
      message.success(
        isEn
          ? `Durable approval issued for "${created.toolName}" (max ${created.maxUses} uses).`
          : `已签发「${created.toolName}」持久化放行授权（上限 ${created.maxUses} 次）`,
      );
      onGranted(created);
    } catch (err: unknown) {
      const fallback = isEn
        ? 'Failed to issue durable approval. Please check inputs and permissions.'
        : '签发持久化放行授权失败，请检查参数与作用域权限';
      setSubmitError(getErrMsg(err, fallback));
      showApiError(err, fallback);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      width={660}
      destroyOnHidden
      closable={!submitting}
      maskClosable={!submitting}
      title={
        <Space size={8}>
          <SafetyCertificateOutlined style={{ color: token.colorPrimary }} />
          <span>
            {isEn
              ? 'Grant Bounded Scoped Allow-Always'
              : '签发有界同类放行授权（Scoped Allow-Always）'}
          </span>
        </Space>
      }
      okText={isEn ? 'Issue Durable Approval' : '确认签发授权'}
      cancelText={isEn ? 'Cancel' : '取消'}
      confirmLoading={submitting}
      cancelButtonProps={{ disabled: submitting }}
      onOk={() => void handleSubmit()}
      onCancel={() => {
        if (!submitting) onClose();
      }}
    >
      <Space orientation="vertical" size={14} style={{ width: '100%', marginTop: 8 }}>
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          title={
            isEn
              ? 'Strict Security Guardrails Enforced by Server'
              : '安全红线提示：服务端强制拦截高危放行'
          }
          description={
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              <li>
                {isEn
                  ? 'Dangerous-tier tools are strictly blocked from cross-session (Employee / Project) grants, and subagents never consume cross-session tickets.'
                  : '拒绝危险（dangerous）工具跨会话（数字员工 / 项目级）放行授权，且子代理永不消费跨会话票据。'}
              </li>
              <li>
                {isEn
                  ? 'Arguments containing shell metacharacters (| ; & < > $() `` $VAR), command wrappers, path traversal, or executable code source keys (glueSource / gitRepo, etc.) are rejected.'
                  : '严禁参数包含 shell 元字符（| / ; / & / < / > / $() / 反引号 / $VAR / 换行）、解释器包装指令、路径穿越或可执行代码源字段（glueSource / gitRepo 等）。'}
              </li>
              <li>
                {isEn
                  ? 'Bounded by max 100 uses, max 24h TTL, SHA-256 normalized pattern digest, and current approval policy fingerprint (auto-invalidated on policy drift).'
                  : '单票硬上限 100 次与最长 24 小时，自动按归一化参数摘要匹配并绑定当前审批策略指纹（策略变更后旧票据自动失效）。'}
              </li>
            </ul>
          }
        />

        {submitError && (
          <Alert
            type="error"
            showIcon
            closable
            onClose={() => setSubmitError(null)}
            title={isEn ? 'Grant Rejected' : '签发被拒绝'}
            description={submitError}
          />
        )}

        <Form<GrantFormValues>
          form={form}
          layout="vertical"
          requiredMark="optional"
          onValuesChange={() => {
            if (submitError) setSubmitError(null);
          }}
        >
          <Form.Item
            name="scopeType"
            label={isEn ? 'Authorization Scope' : '放行作用域'}
            rules={[
              {
                required: true,
                message: isEn ? 'Please select a scope' : '请选择放行作用域',
              },
            ]}
            extra={
              <Text
                type={watchedScopeType === 'session' ? 'secondary' : 'warning'}
                style={{ fontSize: 12 }}
              >
                {scopeMeta.hint}
              </Text>
            }
          >
            <Radio.Group optionType="button" buttonStyle="solid">
              <Radio.Button value="session">
                <Space size={4}>
                  <RobotOutlined />
                  <span>{isEn ? 'Session' : '会话（Session）'}</span>
                </Space>
              </Radio.Button>
              <Radio.Button value="employee">
                <Space size={4}>
                  <TeamOutlined />
                  <span>{isEn ? 'Employee' : '数字员工（Employee）'}</span>
                </Space>
              </Radio.Button>
              <Radio.Button value="project">
                <Space size={4}>
                  <FolderOutlined />
                  <span>{isEn ? 'Project' : '项目（Project）'}</span>
                </Space>
              </Radio.Button>
            </Radio.Group>
          </Form.Item>

          <Form.Item
            name="scopeId"
            label={isEn ? 'Scope Target UUID' : '作用域目标 UUID'}
            rules={[
              {
                required: true,
                whitespace: true,
                message: isEn
                  ? 'Please enter the target UUID'
                  : '请填写作用域目标 UUID',
              },
              {
                validator: (_, val: string | undefined) => {
                  const trimmed = (val ?? '').trim();
                  if (!trimmed || UUID_SHAPE_RE.test(trimmed)) {
                    return Promise.resolve();
                  }
                  return Promise.reject(
                    new Error(
                      isEn
                        ? 'Must be a valid UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)'
                        : 'scopeId 必须为合法 UUID 格式（xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx）',
                    ),
                  );
                },
              },
            ]}
          >
            <Input
              allowClear
              placeholder={scopeMeta.targetPlaceholder}
              style={{ fontFamily: 'monospace' }}
            />
          </Form.Item>

          <Form.Item
            name="toolName"
            label={isEn ? 'Tool Name' : '工具名称'}
            rules={[
              {
                required: true,
                whitespace: true,
                message: isEn ? 'Please enter a tool name' : '请填写工具名称',
              },
              {
                max: 120,
                message: isEn ? 'Max 120 characters' : '最长 120 个字符',
              },
              {
                validator: (_, val: string | undefined) => {
                  const trimmed = (val ?? '').trim();
                  if (!trimmed || SAFE_TOOL_NAME_RE.test(trimmed)) {
                    return Promise.resolve();
                  }
                  return Promise.reject(
                    new Error(
                      isEn
                        ? 'Only alphanumeric characters and . _ : - are allowed (must start with alphanumeric).'
                        : '仅支持字母/数字开头，且只能包含字母、数字及 . _ : -',
                    ),
                  );
                },
              },
            ]}
          >
            <Input
              allowClear
              maxLength={120}
              placeholder={
                isEn
                  ? 'e.g. trigger_task, update_task'
                  : '例如：trigger_task、update_task（最长 120 字符）'
              }
              style={{ fontFamily: 'monospace' }}
            />
          </Form.Item>

          <Form.Item
            name="argsText"
            label={
              <Space size={8}>
                <span>
                  {isEn
                    ? 'Normalized Arguments JSON (Optional)'
                    : '归一化参数 JSON（可选）'}
                </span>
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, height: 'auto' }}
                  onClick={handleFormatArgsJson}
                >
                  {isEn ? 'Format JSON' : '格式化 JSON'}
                </Button>
              </Space>
            }
            extra={
              <Text type="secondary" style={{ fontSize: 12 }}>
                {isEn
                  ? 'Leave empty to match empty arguments ({}). Sensitive key values are automatically redacted in patternPreview.'
                  : '留空则匹配空参数对象（{}）；服务端会自动规范化键顺序、计算 SHA-256 摘要并对敏感字段脱敏。'}
              </Text>
            }
            rules={[
              {
                validator: (_, val: string | undefined) => {
                  const res = parseAndValidateArgsJson(val, isEn);
                  if (res.ok) return Promise.resolve();
                  return Promise.reject(new Error(res.error));
                },
              },
            ]}
          >
            <Input.TextArea
              rows={4}
              placeholder={'{\n  "env": "staging",\n  "taskId": "550e8400-e29b-41d4-a716-446655440001"\n}'}
              style={{ fontFamily: 'monospace', fontSize: 12 }}
            />
          </Form.Item>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: 16,
            }}
          >
            <Form.Item
              name="maxUses"
              label={isEn ? 'Max Uses (1–100)' : '最大使用次数（1–100）'}
              rules={[
                {
                  required: true,
                  message: isEn ? 'Required' : '请填写最大使用次数',
                },
                {
                  type: 'number',
                  min: 1,
                  max: DURABLE_APPROVAL_MAX_USES_LIMIT,
                  message: isEn
                    ? `Must be between 1 and ${DURABLE_APPROVAL_MAX_USES_LIMIT}`
                    : `范围必须为 1–${DURABLE_APPROVAL_MAX_USES_LIMIT} 次`,
                },
              ]}
              extra={
                <Space size={4} wrap style={{ marginTop: 4 }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {isEn ? 'Quick:' : '快选：'}
                  </Text>
                  {QUICK_MAX_USES_PRESETS.map((preset) => (
                    <Tag
                      key={preset}
                      color={watchedMaxUses === preset ? 'blue' : undefined}
                      style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                      onClick={() => form.setFieldValue('maxUses', preset)}
                    >
                      {preset}
                    </Tag>
                  ))}
                </Space>
              }
            >
              <InputNumber
                min={1}
                max={DURABLE_APPROVAL_MAX_USES_LIMIT}
                precision={0}
                style={{ width: '100%' }}
                suffix={isEn ? 'uses' : '次'}
              />
            </Form.Item>

            <Form.Item
              name="ttlSeconds"
              label={isEn ? 'Validity TTL (Quick Select)' : '有效期 TTL 快捷选'}
              rules={[
                {
                  required: true,
                  message: isEn ? 'Please select TTL' : '请选择有效期',
                },
              ]}
              extra={
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {isEn
                    ? `Estimated expiry: ${predictedExpiryLabel}`
                    : `预计失效时间：${predictedExpiryLabel}`}
                </Text>
              }
            >
              <Radio.Group optionType="button" buttonStyle="solid" style={{ width: '100%' }}>
                {DURABLE_APPROVAL_TTL_PRESETS.map((sec) => (
                  <Radio.Button key={sec} value={sec}>
                    {formatTtlLabel(sec, isEn)}
                  </Radio.Button>
                ))}
              </Radio.Group>
            </Form.Item>
          </div>

          <Form.Item
            name="reason"
            label={isEn ? 'Reason / Governance Note (Optional)' : '签发原因说明（可选）'}
            rules={[
              {
                max: 300,
                message: isEn ? 'Max 300 characters' : '最多 300 个字符',
              },
            ]}
            style={{ marginBottom: 0 }}
          >
            <Input.TextArea
              rows={2}
              maxLength={300}
              showCount
              placeholder={
                isEn
                  ? 'e.g. Batch staging inspection run (automatically redacted & logged to audit)'
                  : '例如：批量触发预发环境巡检任务（自动脱敏并写入审计日志）'
              }
            />
          </Form.Item>
        </Form>
      </Space>
    </Modal>
  );
}

// ── 主面板组件：DurableApprovalsPanel ────────────────────────────────────────

export default function DurableApprovalsPanel({
  defaultScopeType,
  defaultScopeId,
  onChanged,
}: DurableApprovalsPanelProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const { token } = theme.useToken();
  const raceGuard = useRaceGuard();

  // ── 筛选与分页状态 ──
  const [scopeType, setScopeType] = useState<ScopeFilterValue>(defaultScopeType ?? 'all');
  const [status, setStatus] = useState<StatusFilterValue>('all');
  const [toolNameDraft, setToolNameDraft] = useState('');
  const [toolName, setToolName] = useState('');
  const [scopeIdDraft, setScopeIdDraft] = useState(defaultScopeId ?? '');
  const [scopeId, setScopeId] = useState(defaultScopeId ?? '');
  const [scopeIdFilterError, setScopeIdFilterError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [reloadToken, setReloadToken] = useState(0);

  // ── 数据与请求三态 ──
  const [data, setData] = useState<DurableApprovalListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // ── 签发弹窗 & 逐行撤销防重 ──
  const [grantModalOpen, setGrantModalOpen] = useState(false);
  const [revokingIds, setRevokingIds] = useState<ReadonlySet<string>>(() => new Set());
  const revokingRef = useRef<Set<string>>(new Set());
  const [revokeError, setRevokeError] = useState<{
    toolName: string;
    message: string;
  } | null>(null);

  // ── 实时剩余有效期倒计时心跳（后台暂停，回前台立即刷新） ──
  const hasActiveRows = useMemo(
    () => (data?.items ?? []).some((item) => item.status === 'active'),
    [data],
  );
  const nowMs = useVisibleNow(hasActiveRows);

  // ── 拉取台账列表（带竞态守卫与 AbortController） ──
  useEffect(() => {
    const controller = new AbortController();
    const seq = raceGuard.next();

    const fetchList = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await durableApprovalsApi.list(
          {
            page,
            pageSize,
            ...(scopeType !== 'all' ? { scopeType } : {}),
            ...(status !== 'all' ? { status } : {}),
            ...(toolName ? { toolName } : {}),
            ...(scopeId ? { scopeId } : {}),
          },
          controller.signal,
        );
        if (!raceGuard.isLatest(seq)) return;
        setData(res);
      } catch (err: unknown) {
        if (isCancel(err) || controller.signal.aborted || !raceGuard.isLatest(seq)) {
          return;
        }
        const fallback = isEn
          ? 'Failed to load durable approvals.'
          : '加载持久化放行授权台账失败';
        setLoadError(getErrMsg(err, fallback));
      } finally {
        if (raceGuard.isLatest(seq)) {
          setLoading(false);
        }
      }
    };

    void fetchList();
    return () => controller.abort();
  }, [raceGuard, page, pageSize, scopeType, status, toolName, scopeId, reloadToken, isEn]);

  // ── 筛选操作 ──
  const handleApplyTextFilters = useCallback(() => {
    const nextTool = toolNameDraft.trim();
    const nextScopeId = scopeIdDraft.trim();
    if (nextScopeId && !UUID_SHAPE_RE.test(nextScopeId)) {
      setScopeIdFilterError(
        isEn
          ? 'Scope ID filter must be a valid UUID.'
          : '目标 ID 筛选必须为合法 UUID 格式',
      );
      return;
    }
    setScopeIdFilterError(null);
    setToolName(nextTool);
    setScopeId(nextScopeId);
    setPage(1);
  }, [toolNameDraft, scopeIdDraft, isEn]);

  const handleResetFilters = useCallback(() => {
    const resetScopeType: ScopeFilterValue = defaultScopeType ?? 'all';
    const resetScopeId = defaultScopeId ?? '';
    setScopeType(resetScopeType);
    setStatus('all');
    setToolNameDraft('');
    setToolName('');
    setScopeIdDraft(resetScopeId);
    setScopeId(resetScopeId);
    setScopeIdFilterError(null);
    setPage(1);
    setReloadToken((n) => n + 1);
  }, [defaultScopeType, defaultScopeId]);

  const handleCopy = useCallback(
    async (value: string, label: string) => {
      const ok = await copyText(value);
      if (ok) {
        message.success(isEn ? `${label} copied` : `已复制${label}`);
      } else {
        message.error(isEn ? 'Copy failed' : '复制失败，请手动选中复制');
      }
    },
    [isEn],
  );

  // ── 撤销操作（单行并发锁 + 幂等提示 + 列表刷新） ──
  const handleRevoke = useCallback(
    async (row: DurableApprovalView, reason?: string) => {
      if (revokingRef.current.has(row.id)) return;
      revokingRef.current.add(row.id);
      setRevokingIds(new Set(revokingRef.current));
      setRevokeError(null);

      try {
        const res = await durableApprovalsApi.revoke(
          row.id,
          reason ? { reason } : undefined,
        );
        if (res.alreadyRevoked) {
          message.info(
            isEn
              ? `Approval for "${row.toolName}" was already revoked.`
              : `「${row.toolName}」的持久化放行授权此前已撤销`,
          );
        } else {
          message.success(
            isEn
              ? `Revoked durable approval for "${row.toolName}".`
              : `已撤销「${row.toolName}」的持久化放行授权`,
          );
        }
        if (res.approval) {
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  items: prev.items.map((item) =>
                    item.id === row.id ? res.approval : item,
                  ),
                }
              : prev,
          );
        }
        setReloadToken((n) => n + 1);
        onChanged?.();
      } catch (err: unknown) {
        const fallback = isEn
          ? 'Failed to revoke durable approval.'
          : '撤销持久化放行授权失败';
        setRevokeError({
          toolName: row.toolName,
          message: getErrMsg(err, fallback),
        });
        showApiError(err, fallback);
        throw err;
      } finally {
        revokingRef.current.delete(row.id);
        setRevokingIds(new Set(revokingRef.current));
      }
    },
    [isEn, onChanged],
  );

  const handleGranted = useCallback(() => {
    setGrantModalOpen(false);
    setPage(1);
    setReloadToken((n) => n + 1);
    onChanged?.();
  }, [onChanged]);

  const hasFilter =
    scopeType !== 'all' ||
    status !== 'all' ||
    Boolean(toolName) ||
    Boolean(scopeId);

  // ── 表格列定义 ──
  const columns = useMemo<ColumnsType<DurableApprovalView>>(
    () => [
      {
        title: isEn ? 'Tool & Reason' : '工具名',
        dataIndex: 'toolName',
        key: 'toolName',
        width: 210,
        render: (_: string, row) => (
          <Space orientation="vertical" size={2} style={{ maxWidth: 200 }}>
            <Tooltip title={row.toolName}>
              <Text code style={{ whiteSpace: 'nowrap' }}>
                {row.toolName}
              </Text>
            </Tooltip>
            {row.reason ? (
              <Tooltip title={row.reason}>
                <Text
                  type="secondary"
                  ellipsis
                  style={{ fontSize: 12, maxWidth: 196, display: 'block' }}
                >
                  {row.reason}
                </Text>
              </Tooltip>
            ) : (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {isEn ? `Granted by #${row.grantedBy}` : `签发人 #${row.grantedBy}`}
              </Text>
            )}
          </Space>
        ),
      },
      {
        title: isEn ? 'Scope & Target ID' : '作用域与目标 ID',
        key: 'scope',
        width: 205,
        render: (_, row) => {
          const meta = getScopeMeta(row.scopeType, isEn);
          return (
            <Space orientation="vertical" size={4}>
              <Tag color={meta.color} icon={meta.icon} style={{ marginInlineEnd: 0 }}>
                {meta.label}
              </Tag>
              <Space size={4}>
                <Tooltip title={row.scopeId}>
                  <Text
                    type="secondary"
                    style={{ fontFamily: 'monospace', fontSize: 12 }}
                  >
                    {shortenUuid(row.scopeId)}
                  </Text>
                </Tooltip>
                <Tooltip title={isEn ? 'Copy Scope UUID' : '复制目标 UUID'}>
                  <Button
                    type="text"
                    size="small"
                    icon={<CopyOutlined />}
                    aria-label={isEn ? 'Copy Scope UUID' : '复制目标 UUID'}
                    style={{ padding: '0 4px', height: 20 }}
                    onClick={() =>
                      void handleCopy(
                        row.scopeId,
                        isEn ? 'Scope UUID' : '目标 UUID',
                      )
                    }
                  />
                </Tooltip>
              </Space>
            </Space>
          );
        },
      },
      {
        title: isEn ? 'Redacted Pattern Preview' : '脱敏模式摘要',
        dataIndex: 'patternPreview',
        key: 'patternPreview',
        width: 260,
        render: (_: string, row) => (
          <Space orientation="vertical" size={2} style={{ width: '100%' }}>
            <Tooltip
              title={
                <div style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
                  {row.patternPreview}
                </div>
              }
            >
              <Paragraph
                ellipsis={{ rows: 2 }}
                style={{
                  marginBottom: 0,
                  fontFamily: 'monospace',
                  fontSize: 12,
                  padding: '2px 6px',
                  borderRadius: token.borderRadiusSM,
                  background: token.colorFillQuaternary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {row.patternPreview}
              </Paragraph>
            </Tooltip>
            <Space size={4}>
              <Tooltip title={`SHA-256: ${row.patternDigest}`}>
                <Text
                  type="secondary"
                  style={{ fontFamily: 'monospace', fontSize: 11 }}
                >
                  {isEn ? 'digest:' : '摘要:'} {shortenHash(row.patternDigest, 10)}
                </Text>
              </Tooltip>
              <Tooltip title={isEn ? 'Copy pattern SHA-256' : '复制模式 SHA-256'}>
                <Button
                  type="text"
                  size="small"
                  icon={<CopyOutlined />}
                  aria-label={isEn ? 'Copy pattern SHA-256' : '复制模式 SHA-256'}
                  style={{ padding: '0 4px', height: 18 }}
                  onClick={() =>
                    void handleCopy(
                      row.patternDigest,
                      isEn ? 'Pattern Digest' : '模式摘要',
                    )
                  }
                />
              </Tooltip>
            </Space>
          </Space>
        ),
      },
      {
        title: isEn ? 'Policy Fingerprint' : '策略指纹',
        dataIndex: 'policyFingerprint',
        key: 'policyFingerprint',
        width: 155,
        render: (fp: string | null) => {
          if (!fp) {
            return (
              <Tooltip
                title={
                  isEn
                    ? 'Not pinned to a policy snapshot'
                    : '未绑定策略快照指纹'
                }
              >
                <Tag>{isEn ? 'Unbound' : '未绑定'}</Tag>
              </Tooltip>
            );
          }
          return (
            <Space size={4}>
              <Tooltip
                title={
                  <div style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
                    <div>
                      {isEn
                        ? 'Pinned policy SHA-256 (ticket auto-invalidates if approval policy drifts):'
                        : '已绑定审批策略指纹（策略变更后本票据自动失效）：'}
                    </div>
                    <div>{fp}</div>
                  </div>
                }
              >
                <Tag
                  icon={<KeyOutlined />}
                  style={{ fontFamily: 'monospace', marginInlineEnd: 0 }}
                >
                  {shortenHash(fp, 10)}
                </Tag>
              </Tooltip>
              <Tooltip title={isEn ? 'Copy Policy Fingerprint' : '复制策略指纹'}>
                <Button
                  type="text"
                  size="small"
                  icon={<CopyOutlined />}
                  aria-label={isEn ? 'Copy Policy Fingerprint' : '复制策略指纹'}
                  style={{ padding: '0 4px', height: 20 }}
                  onClick={() =>
                    void handleCopy(
                      fp,
                      isEn ? 'Policy Fingerprint' : '策略指纹',
                    )
                  }
                />
              </Tooltip>
            </Space>
          );
        },
      },
      {
        title: isEn ? 'Usage / Limit' : '已用 / 上限',
        key: 'usage',
        width: 150,
        render: (_, row) => {
          const safeMax = Math.max(1, row.maxUses);
          const percent = Math.min(100, Math.round((row.usedCount / safeMax) * 100));
          const isExhausted = row.usedCount >= row.maxUses || row.status === 'exhausted';
          const isHigh = row.status === 'active' && percent >= 80 && !isExhausted;
          const strokeColor =
            row.status === 'revoked' || row.status === 'expired'
              ? token.colorTextQuaternary
              : isExhausted
                ? token.colorError
                : isHigh
                  ? token.colorWarning
                  : token.colorPrimary;

          return (
            <Tooltip
              title={
                isEn
                  ? `Used ${row.usedCount} of ${row.maxUses} (${row.remainingUses} remaining)`
                  : `已放行 ${row.usedCount} 次 / 上限 ${row.maxUses} 次（剩余 ${row.remainingUses} 次）`
              }
            >
              <div style={{ minWidth: 112 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    fontSize: 12,
                    marginBottom: 2,
                  }}
                >
                  <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {row.usedCount} / {row.maxUses}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {percent}%
                  </Text>
                </div>
                <Progress
                  percent={percent}
                  size="small"
                  showInfo={false}
                  strokeColor={strokeColor}
                  style={{ marginBottom: 0 }}
                />
              </div>
            </Tooltip>
          );
        },
      },
      {
        title: isEn ? 'Remaining TTL' : '剩余有效期',
        dataIndex: 'expiresAt',
        key: 'expiresAt',
        width: 170,
        render: (_: string, row) => {
          const absExpiry = formatDateTime(row.expiresAt);
          const absCreated = formatDateTime(row.createdAt);

          if (row.status === 'active') {
            const countdown = formatRemainingCountdown(row.expiresAt, nowMs, isEn);
            return (
              <Tooltip
                title={
                  <div>
                    <div>
                      {isEn ? 'Expires at: ' : '到期时间：'}
                      {absExpiry}
                    </div>
                    <div>
                      {isEn ? 'Issued at: ' : '签发时间：'}
                      {absCreated}
                    </div>
                  </div>
                }
              >
                <Space orientation="vertical" size={0}>
                  <Space size={4}>
                    <ClockCircleOutlined
                      style={{
                        color: countdown.expired
                          ? token.colorError
                          : countdown.urgent
                            ? token.colorWarning
                            : token.colorPrimary,
                      }}
                    />
                    <Text
                      strong={countdown.urgent}
                      type={
                        countdown.expired
                          ? 'danger'
                          : countdown.urgent
                            ? 'warning'
                            : undefined
                      }
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                      {countdown.label}
                    </Text>
                  </Space>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {absExpiry}
                  </Text>
                </Space>
              </Tooltip>
            );
          }

          if (row.status === 'revoked') {
            return (
              <Space orientation="vertical" size={0}>
                <Text type="secondary">{isEn ? 'Revoked at' : '撤销于'}</Text>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {row.revokedAt ? formatDateTime(row.revokedAt) : '—'}
                </Text>
              </Space>
            );
          }

          return (
            <Tooltip
              title={
                <div>
                  <div>
                    {isEn ? 'Expires at: ' : '到期时间：'}
                    {absExpiry}
                  </div>
                  <div>
                    {isEn ? 'Issued at: ' : '签发时间：'}
                    {absCreated}
                  </div>
                </div>
              }
            >
              <Space orientation="vertical" size={0}>
                <Text type="secondary">
                  {row.status === 'expired'
                    ? isEn
                      ? 'Expired'
                      : '已到期'
                    : isEn
                      ? 'Quota used up'
                      : '额度耗尽'}
                </Text>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {absExpiry}
                </Text>
              </Space>
            </Tooltip>
          );
        },
      },
      {
        title: isEn ? 'Status' : '状态',
        dataIndex: 'status',
        key: 'status',
        width: 105,
        render: (st: DurableApprovalStatus) => {
          const meta = getStatusMeta(st, isEn);
          return (
            <Tag color={meta.color} icon={meta.icon} style={{ marginInlineEnd: 0 }}>
              {meta.label}
            </Tag>
          );
        },
      },
      {
        title: isEn ? 'Action' : '操作',
        key: 'action',
        width: 120,
        render: (_, row) => (
          <RevokeApprovalAction
            row={row}
            revoking={revokingIds.has(row.id)}
            isEn={isEn}
            onRevoke={handleRevoke}
          />
        ),
      },
    ],
    [isEn, nowMs, revokingIds, handleRevoke, handleCopy, token],
  );

  return (
    <Space
      orientation="vertical"
      size={16}
      style={{ width: '100%' }}
      data-testid="durable-approvals-panel"
    >
      {/* 1. 顶部安全治理说明 */}
      <Alert
        type="info"
        showIcon
        icon={<SafetyCertificateOutlined />}
        title={
          isEn
            ? 'Scoped Allow-Always Governance (Bounded Durable Approvals)'
            : '持久化同类放行治理说明（Scoped Allow-Always）'
        }
        description={
          isEn
            ? 'Each durable approval is strictly bounded by scope (Session / Digital Employee / Project), max uses (≤100), TTL (≤24h), redacted argument SHA-256 digest, and approval policy fingerprint. Dangerous tools cannot be granted across sessions, subagents never consume cross-session tickets, and any ticket can be revoked immediately below.'
            : '每张持久化同类放行票据均受「作用域（会话 / 数字员工 / 项目）+ 次数上限（≤100 次）+ 最长 24 小时有效期 + 脱敏参数 SHA-256 摘要 + 审批策略指纹」五重边界约束。危险工具严禁跨会话放行、子代理绝不继承跨会话授权、审批策略变更后旧票据自动失效，且随时支持一键撤销。'
        }
      />

      {/* 2. 筛选栏与主操作栏 */}
      <Card size="small" styles={{ body: { padding: '12px 16px' } }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <Space wrap size={[8, 8]}>
            <Select<ScopeFilterValue>
              value={scopeType}
              style={{ width: 150 }}
              aria-label={isEn ? 'Filter by scope' : '按作用域筛选'}
              onChange={(val) => {
                setScopeType(val);
                setPage(1);
              }}
              options={[
                { value: 'all', label: isEn ? 'All Scopes' : '全部作用域' },
                { value: 'session', label: isEn ? 'Session' : '会话（Session）' },
                { value: 'employee', label: isEn ? 'Digital Employee' : '数字员工' },
                { value: 'project', label: isEn ? 'Project' : '项目（Project）' },
              ]}
            />

            <Select<StatusFilterValue>
              value={status}
              style={{ width: 138 }}
              aria-label={isEn ? 'Filter by status' : '按状态筛选'}
              onChange={(val) => {
                setStatus(val);
                setPage(1);
              }}
              options={[
                { value: 'all', label: isEn ? 'All Statuses' : '全部状态' },
                { value: 'active', label: isEn ? 'Active' : '有效' },
                { value: 'exhausted', label: isEn ? 'Exhausted' : '已用尽' },
                { value: 'expired', label: isEn ? 'Expired' : '已过期' },
                { value: 'revoked', label: isEn ? 'Revoked' : '已撤销' },
              ]}
            />

            <Input
              allowClear
              value={toolNameDraft}
              style={{ width: 185 }}
              prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
              placeholder={isEn ? 'Exact tool name' : '工具名（精确匹配）'}
              onChange={(e) => {
                const next = e.target.value;
                setToolNameDraft(next);
                if (!next.trim() && toolName) {
                  setToolName('');
                  setPage(1);
                }
              }}
              onPressEnter={handleApplyTextFilters}
            />

            <Input
              allowClear
              value={scopeIdDraft}
              status={scopeIdFilterError ? 'error' : undefined}
              style={{ width: 230, fontFamily: 'monospace' }}
              placeholder={isEn ? 'Scope target UUID' : '作用域目标 UUID'}
              onChange={(e) => {
                const next = e.target.value;
                setScopeIdDraft(next);
                if (scopeIdFilterError) setScopeIdFilterError(null);
                if (!next.trim() && scopeId) {
                  setScopeId('');
                  setPage(1);
                }
              }}
              onPressEnter={handleApplyTextFilters}
            />

            <Button onClick={handleApplyTextFilters}>
              {isEn ? 'Search' : '查询'}
            </Button>

            {hasFilter && (
              <Button onClick={handleResetFilters}>
                {isEn ? 'Reset' : '重置'}
              </Button>
            )}
          </Space>

          <Space wrap size={8}>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => setReloadToken((n) => n + 1)}
            >
              {isEn ? 'Refresh' : '刷新'}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              data-testid="durable-approval-grant-btn"
              onClick={() => setGrantModalOpen(true)}
            >
              {isEn ? 'Grant Scoped Allow-Always' : '签发有界同类放行'}
            </Button>
          </Space>
        </div>

        {scopeIdFilterError && (
          <Text type="danger" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
            {scopeIdFilterError}
          </Text>
        )}
      </Card>

      {/* 3. 行撤销错误内联告警 */}
      {revokeError && (
        <Alert
          type="error"
          showIcon
          closable
          onClose={() => setRevokeError(null)}
          title={
            isEn
              ? `Failed to revoke "${revokeError.toolName}"`
              : `撤销「${revokeError.toolName}」失败`
          }
          description={revokeError.message}
        />
      )}

      {/* 4. 授权台账表（首屏骨架 / 加载失败 / 表格与空态） */}
      <Card
        size="small"
        styles={{ body: { padding: loadError && !loading ? 24 : 0 } }}
      >
        {loading && !data && !loadError ? (
          <div style={{ padding: 16 }}>
            <PageSkeleton variant="table" rows={5} />
          </div>
        ) : loadError && !loading ? (
          <Result
            status="error"
            title={
              isEn
                ? 'Failed to load durable approvals'
                : '加载持久化放行授权失败'
            }
            subTitle={loadError}
            extra={
              <Button
                type="primary"
                onClick={() => setReloadToken((n) => n + 1)}
              >
                {isEn ? 'Retry' : '重试'}
              </Button>
            }
          />
        ) : (
          <Table<DurableApprovalView>
            rowKey="id"
            size="middle"
            loading={loading}
            dataSource={data?.items ?? []}
            columns={columns}
            scroll={{ x: 1240 }}
            pagination={{
              current: page,
              pageSize,
              total: data?.total ?? 0,
              showSizeChanger: true,
              pageSizeOptions: [10, 20, 50, 100],
              showTotal: (total) =>
                isEn
                  ? `${total} durable approval(s)`
                  : `共 ${total} 条持久化放行票据`,
              onChange: (nextPage, nextPageSize) => {
                if (nextPageSize !== pageSize) {
                  setPageSize(nextPageSize);
                  setPage(1);
                } else {
                  setPage(nextPage);
                }
              },
            }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    hasFilter
                      ? isEn
                        ? 'No durable approvals match the current filters.'
                        : '当前筛选条件下暂无持久化放行票据'
                      : isEn
                        ? 'No durable approvals yet. Issue a bounded scoped allow-always ticket when needed.'
                        : '暂无持久化同类放行票据，可按需签发有界放行授权'
                  }
                >
                  {hasFilter ? (
                    <Button onClick={handleResetFilters}>
                      {isEn ? 'Clear Filters' : '清空筛选'}
                    </Button>
                  ) : (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => setGrantModalOpen(true)}
                    >
                      {isEn ? 'Grant Scoped Allow-Always' : '签发有界同类放行'}
                    </Button>
                  )}
                </Empty>
              ),
            }}
          />
        )}
      </Card>

      {/* 5. 「签发有界同类放行」弹窗 */}
      <GrantDurableApprovalModal
        open={grantModalOpen}
        isEn={isEn}
        defaultScopeType={defaultScopeType}
        defaultScopeId={defaultScopeId}
        onClose={() => setGrantModalOpen(false)}
        onGranted={handleGranted}
      />
    </Space>
  );
}
