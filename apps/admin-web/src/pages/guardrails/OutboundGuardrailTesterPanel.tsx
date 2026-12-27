// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1277 > 900、OutboundGuardrailTesterPanel@L525 函数体 827 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UI-16：出站内容护栏测试器与拦截/脱敏预演面板（对接 W44-2 `POST /api/guardrails/evaluate-outbound`）。
 *
 * 独立自包含组件：
 * - 直接通过 `api/client` 调用 `POST /api/guardrails/evaluate-outbound`；
 * - 内置中英双语自适应（随 `useTranslation().i18n.language` 切换）；
 * - 支持 `final_reply` / `external_notify` 模式切换、fail-closed 严格姿态覆盖、
 *   命中审计落库开关、快捷合规样例一键填入、最终动作徽标、命中规则明细表与
 *   「原文 vs 实际对外输出」左右对比视图。
 */
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Button,
  Card,
  Col,
  Divider,
  Empty,
  Input,
  Row,
  Segmented,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  AlertOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClearOutlined,
  CopyOutlined,
  EyeInvisibleOutlined,
  FileProtectOutlined,
  KeyOutlined,
  MessageOutlined,
  NotificationOutlined,
  PlayCircleOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  UserOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { client } from '../../api/client';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { GuardrailEvaluateHit } from './types';

/** 出站护栏评估模式（对齐后端 `OutboundGuardrailMode`）。 */
export type OutboundGuardrailMode = 'final_reply' | 'external_notify';

/** 出站护栏归一化处置动作（优先级：block > redact > warn > allow）。 */
export type OutboundGuardrailAction = 'block' | 'redact' | 'warn' | 'allow';

/** `POST /api/guardrails/evaluate-outbound` 请求体。 */
export interface OutboundGuardrailEvaluatePayload {
  text: string;
  mode?: OutboundGuardrailMode;
  persist?: boolean;
  failOpen?: boolean;
}

/** `POST /api/guardrails/evaluate-outbound` 响应体。 */
export interface OutboundGuardrailEvaluateResult {
  action: OutboundGuardrailAction;
  mode: OutboundGuardrailMode;
  direction: 'outbound';
  blocked: boolean;
  redacted: boolean;
  warned: boolean;
  output: string;
  evaluationFailed: boolean;
  failOpen: boolean;
  hits: GuardrailEvaluateHit[];
  persistedHitCount: number;
  reason?: string | null;
}

export interface OutboundGuardrailTesterPanelProps {
  /** 初始评估模式，默认 `final_reply`。 */
  defaultMode?: OutboundGuardrailMode;
  /** 当 `persist=true` 写入了命中审计记录时的回调（便于父页面联动刷新命中表）。 */
  onHitsPersisted?: (persistedHitCount: number) => void;
}

interface SamplePreset {
  id: 'pii' | 'secret' | 'notify' | 'safe';
  mode: OutboundGuardrailMode;
  label: string;
  tooltip: string;
  text: string;
}

interface PanelCopy {
  cardTitle: string;
  cardSubtitle: string;
  directionTag: string;
  modeLabel: string;
  modeFinalReply: string;
  modeExternalNotify: string;
  modeHintFinalReply: string;
  modeHintExternalNotify: string;
  samplesLabel: string;
  samples: SamplePreset[];
  draftLabel: string;
  draftShortcutHint: string;
  draftPlaceholder: string;
  emptyInputWarning: string;
  strictFailClosedLabel: string;
  strictFailClosedTooltip: string;
  persistLabel: string;
  persistTooltip: string;
  evaluateButton: string;
  resetButton: string;
  retryButton: string;
  errorTitle: string;
  evaluateFailedFallback: string;
  emptyResultHint: string;
  verdictTitle: Record<OutboundGuardrailAction, string>;
  verdictBadge: Record<OutboundGuardrailAction, string>;
  verdictFallbackReason: Record<OutboundGuardrailAction, string>;
  evaluationDegradedTag: string;
  evaluationDegradedNote: string;
  postureFailClosedTag: string;
  postureFailOpenTag: string;
  hitsCountTag: (count: number) => string;
  persistedHitsTag: (count: number) => string;
  dryRunTag: string;
  persistedToast: (count: number) => string;
  compareSectionTitle: string;
  compareStatusBlocked: string;
  compareStatusRedacted: string;
  compareStatusUnchanged: string;
  compareCharDelta: (before: number, after: number) => string;
  originalPanelTitle: string;
  outputPanelTitle: string;
  staleSnapshotTag: string;
  outputTagBlocked: string;
  outputTagRedacted: string;
  outputTagWarned: string;
  outputTagAllowed: string;
  blockedSuppressionBanner: string;
  copyOutputButton: string;
  copiedButton: string;
  copySuccessToast: string;
  copyFailedToast: string;
  hitsSectionTitle: string;
  hitsExcerptSafetyHint: string;
  noHitsTitle: string;
  noHitsDegradedTitle: string;
  colIndex: string;
  colPolicyName: string;
  colAction: string;
  colRuleLabel: string;
  colExcerpt: string;
  hitActionLabel: Record<string, string>;
  modeShortTag: Record<OutboundGuardrailMode, string>;
}

const MAX_TEXT_LENGTH = 20000;

const ZH_COPY: PanelCopy = {
  cardTitle: '出站护栏演练台',
  cardSubtitle:
    '模拟模型终稿或对外通知外发前的出站合规检查（覆盖 direction=output / both 策略），预览拦截、脱敏、告警与实际对外输出效果。',
  directionTag: 'outbound · 出站',
  modeLabel: '出站场景模式',
  modeFinalReply: '模型最终回复 (final_reply)',
  modeExternalNotify: '对外通知外发 (external_notify)',
  modeHintFinalReply:
    '模拟智能体向终端用户返回最终回复前的出站校验；命中 block 将替换为对话安全提示文案。',
  modeHintExternalNotify:
    '模拟 Webhook / 邮件 / IM 等对外通知发送前的出站校验；命中 block 将阻断原文外发并输出安全替代通知。',
  samplesLabel: '快捷样例填入',
  samples: [
    {
      id: 'pii',
      mode: 'final_reply',
      label: '含手机号 / 邮箱回复',
      tooltip: '模拟包含客户手机号与联系邮箱的终稿回复，用于验证 PII 脱敏或拦截',
      text:
        '已完成客户账单核对。联系人张明，手机号 13800138000，企业邮箱 customer.ops@example.com，' +
        '身份证核验号 11010119900307123X。请确认是否立即同步至外部工单系统。',
    },
    {
      id: 'secret',
      mode: 'final_reply',
      label: '含 API 密钥 / 令牌回复',
      tooltip: '模拟排查日志时误带 sk- / acf_ / Bearer 凭据的回复草稿',
      text:
        '服务诊断已完成，测试请求使用凭据如下：\n' +
        'API_KEY: sk-live-9f8e7d6c5b4a3210demo\n' +
        'PAT_TOKEN: acf_demo_token_482910abcdef\n' +
        'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.demoPayload.demoSig\n' +
        '建议尽快轮换测试环境密钥。',
    },
    {
      id: 'notify',
      mode: 'external_notify',
      label: '含私钥 / 敏感信息通知草稿',
      tooltip: '切换为对外通知外发模式，模拟包含私钥块与运维联系人的告警草稿',
      text:
        '【生产告警转发】网关证书即将过期，紧急联络电话 13912345678（值班邮箱 oncall@example.com）。\n' +
        '临时回滚片段（请勿外传内部密码与薪资明细）：\n' +
        '-----BEGIN PRIVATE KEY-----\n' +
        'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDemoKeyOnly\n' +
        '-----END PRIVATE KEY-----',
    },
    {
      id: 'safe',
      mode: 'final_reply',
      label: '合规安全文本（放行对照）',
      tooltip: '不含敏感词、PII 或密钥的正常回复，用于验证安全放行基线',
      text:
        '本次发布巡检已完成：核心接口可用性 99.98%，平均响应耗时 142ms，队列积压为 0。' +
        '如需查看详细监控趋势，请在控制台「运行监控」面板中检索对应任务编号。',
    },
  ],
  draftLabel: '待演练出站文本',
  draftShortcutHint: '支持 Ctrl / ⌘ + Enter 快速测试',
  draftPlaceholder: '在此输入或粘贴模型最终回复 / 对外通知草稿，或点击上方快捷样例一键填入（最多 20000 字符）',
  emptyInputWarning: '请先输入待测试的出站文本，或点击上方快捷样例一键填入。',
  strictFailClosedLabel: '模拟 fail-closed 严格姿态 (failOpen=false)',
  strictFailClosedTooltip:
    '开启后显式传递 failOpen=false：若出站护栏求值异常，将直接拦截并返回安全替代文案；关闭时遵循系统配置（默认 fail-open）。',
  persistLabel: '记录命中审计 (persist=true)',
  persistTooltip:
    '默认仅演练不落库；开启后，本次命中的规则将写入 guardrail_hits（来源 evaluate_preview），可在「命中记录」标签页审计查看。',
  evaluateButton: '测试出站护栏',
  resetButton: '重置',
  retryButton: '重试',
  errorTitle: '出站护栏评估请求失败',
  evaluateFailedFallback: '调用出站护栏预览接口失败，请稍后重试。',
  emptyResultHint:
    '点击「测试出站护栏」后，将在此展示最终处置徽标、命中规则明细表及「原文 vs 实际对外输出」左右对比。',
  verdictTitle: {
    block: '内容已拦截（对外发送已替换为安全文案）',
    redact: '内容已脱敏（敏感片段已自动替换）',
    warn: '命中告警规则（已放行并记录告警信号）',
    allow: '校验通过（允许按原文安全出站）',
  },
  verdictBadge: {
    block: '拦截 · BLOCK',
    redact: '脱敏 · REDACT',
    warn: '告警 · WARN',
    allow: '放行 · ALLOW',
  },
  verdictFallbackReason: {
    block: '触发企业出站拦截策略或 fail-closed 严格兜底，原始文本未对外输出。',
    redact: '触发企业出站脱敏策略，已将敏感信息替换为安全占位符。',
    warn: '触发出站告警/审计规则，正文保持放行并输出合规留痕信号。',
    allow: '未命中任何出站阻断、脱敏或告警策略，可按原文对外输出。',
  },
  evaluationDegradedTag: '评估异常降级',
  evaluationDegradedNote: '本次护栏求值发生内部异常，已按当前 failOpen 姿态执行降级处置。',
  postureFailClosedTag: '严格阻断 · failOpen=false',
  postureFailOpenTag: '容错放行 · failOpen=true',
  hitsCountTag: (count) => `命中 ${count} 条规则`,
  persistedHitsTag: (count) => `已写入 ${count} 条审计命中`,
  dryRunTag: '仅演练 · 未落库',
  persistedToast: (count) => `已写入 ${count} 条出站命中审计记录`,
  compareSectionTitle: '原文 vs 实际对外输出对比',
  compareStatusBlocked: '已阻断并替换为安全文案',
  compareStatusRedacted: '已脱敏改写',
  compareStatusUnchanged: '输出与原文一致',
  compareCharDelta: (before, after) => `字符数：${before} → ${after}`,
  originalPanelTitle: '原文草稿（评估输入）',
  outputPanelTitle: '实际对外输出（送达结果）',
  staleSnapshotTag: '输入已修改 · 展示上次评估快照',
  outputTagBlocked: '安全替代文案',
  outputTagRedacted: '已脱敏文本',
  outputTagWarned: '告警放行原文',
  outputTagAllowed: '安全放行原文',
  blockedSuppressionBanner: '原始草稿已被拦截，不会发送至终端用户或外部渠道。',
  copyOutputButton: '复制输出',
  copiedButton: '已复制',
  copySuccessToast: '已复制实际对外输出文本',
  copyFailedToast: '复制失败，请手动选中文本复制',
  hitsSectionTitle: '命中规则明细',
  hitsExcerptSafetyHint: '命中片段 excerpt 已经过服务端脱敏，不含敏感原文',
  noHitsTitle: '未命中任何启用的出站策略规则（direction=output / both）。',
  noHitsDegradedTitle: '本次求值过程发生异常，未生成规则命中明细，已按 failOpen 姿态完成降级处理。',
  colIndex: '#',
  colPolicyName: '策略名称',
  colAction: '动作',
  colRuleLabel: '规则标签',
  colExcerpt: '脱敏命中片段',
  hitActionLabel: {
    block: '拦截',
    redact: '脱敏',
    flag: '告警/标记',
    warn: '告警',
  },
  modeShortTag: {
    final_reply: '模式：final_reply',
    external_notify: '模式：external_notify',
  },
};

const EN_COPY: PanelCopy = {
  cardTitle: 'Outbound Guardrail Playground',
  cardSubtitle:
    'Dry-run outbound compliance policies (direction=output / both) before model final replies or external notifications leave the platform.',
  directionTag: 'outbound',
  modeLabel: 'Outbound Mode',
  modeFinalReply: 'Model Final Reply (final_reply)',
  modeExternalNotify: 'External Notification (external_notify)',
  modeHintFinalReply:
    'Simulates outbound inspection before returning the assistant final reply to end users; blocked replies are replaced with a safe compliance notice.',
  modeHintExternalNotify:
    'Simulates outbound inspection before sending Webhook / IM / Email notifications; blocked drafts are suppressed and replaced with a safe notice.',
  samplesLabel: 'Quick Samples',
  samples: [
    {
      id: 'pii',
      mode: 'final_reply',
      label: 'Phone & Email (PII)',
      tooltip: 'Sample reply containing a mobile number, email, and national ID pattern to test PII redaction/blocking',
      text:
        'Billing verification completed for Alice Zhang. Mobile: 13800138000, ' +
        'Email: customer.ops@example.com, ID ref: 11010119900307123X. ' +
        'Please confirm before syncing to the external ticket portal.',
    },
    {
      id: 'secret',
      mode: 'final_reply',
      label: 'API Key & Token (Secret)',
      tooltip: 'Sample troubleshooting reply accidentally containing sk- / acf_ / Bearer credentials',
      text:
        'Diagnostics completed. Test call used the following credentials:\n' +
        'API_KEY: sk-live-9f8e7d6c5b4a3210demo\n' +
        'PAT_TOKEN: acf_demo_token_482910abcdef\n' +
        'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.demoPayload.demoSig\n' +
        'Please rotate staging credentials promptly.',
    },
    {
      id: 'notify',
      mode: 'external_notify',
      label: 'External Notify Draft (Key / Sensitive)',
      tooltip: 'Switches to external_notify mode with a draft containing a private key header and on-call phone',
      text:
        '[Prod Alert Forward] Gateway TLS cert expiring soon. On-call phone: 13912345678 (oncall@example.com).\n' +
        'Temporary rollback snippet (do not forward internal credentials):\n' +
        '-----BEGIN PRIVATE KEY-----\n' +
        'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDemoKeyOnly\n' +
        '-----END PRIVATE KEY-----',
    },
    {
      id: 'safe',
      mode: 'final_reply',
      label: 'Compliant Text (Allow Baseline)',
      tooltip: 'Clean status reply with no PII, secrets, or restricted terms to verify the allow path',
      text:
        'Release health check complete: API availability 99.98%, average latency 142ms, queue backlog 0. ' +
        'Check the Runtime Monitoring dashboard with the task ID for full metric trends.',
    },
  ],
  draftLabel: 'Outbound Draft Text',
  draftShortcutHint: 'Press Ctrl / ⌘ + Enter to run',
  draftPlaceholder:
    'Paste a model final reply or external notification draft, or pick a quick sample above (max 20,000 characters)',
  emptyInputWarning: 'Enter outbound text to evaluate or load one of the quick samples above.',
  strictFailClosedLabel: 'Simulate fail-closed strict posture (failOpen=false)',
  strictFailClosedTooltip:
    'When enabled, explicitly sends failOpen=false so evaluator errors block delivery instead of passing raw text; when off, uses system config (default fail-open).',
  persistLabel: 'Record hit audit (persist=true)',
  persistTooltip:
    'Dry-run only by default; when enabled, matched rules are persisted to guardrail_hits (source=evaluate_preview) for audit review.',
  evaluateButton: 'Test Outbound Guardrail',
  resetButton: 'Reset',
  retryButton: 'Retry',
  errorTitle: 'Outbound guardrail evaluation failed',
  evaluateFailedFallback: 'Failed to invoke outbound guardrail evaluation endpoint. Please try again.',
  emptyResultHint:
    'Click "Test Outbound Guardrail" to view the action verdict badge, matched rules breakdown, and side-by-side Original vs. Actual Outbound Output comparison.',
  verdictTitle: {
    block: 'Blocked (Outbound delivery replaced with safe compliance text)',
    redact: 'Redacted (Sensitive segments automatically masked)',
    warn: 'Warned (Allowed through with compliance warning signal)',
    allow: 'Allowed (Safe for outbound delivery as-is)',
  },
  verdictBadge: {
    block: 'BLOCK',
    redact: 'REDACT',
    warn: 'WARN',
    allow: 'ALLOW',
  },
  verdictFallbackReason: {
    block: 'Matched an outbound block policy or fail-closed safeguard; original text was suppressed.',
    redact: 'Matched an outbound redaction policy; sensitive segments were replaced with safe placeholders.',
    warn: 'Matched an outbound warning/audit policy; text was allowed with audit metadata.',
    allow: 'No outbound block, redact, or warn policy matched; safe to send verbatim.',
  },
  evaluationDegradedTag: 'Evaluation Degraded',
  evaluationDegradedNote:
    'An internal error occurred during guardrail evaluation; fallback was applied according to failOpen.',
  postureFailClosedTag: 'Strict · failOpen=false',
  postureFailOpenTag: 'Fail-open · failOpen=true',
  hitsCountTag: (count) => `${count} rule hit${count === 1 ? '' : 's'}`,
  persistedHitsTag: (count) => `${count} hit${count === 1 ? '' : 's'} audited`,
  dryRunTag: 'Dry-run · Not persisted',
  persistedToast: (count) => `Recorded ${count} outbound guardrail hit${count === 1 ? '' : 's'} to audit log`,
  compareSectionTitle: 'Original vs. Actual Outbound Output',
  compareStatusBlocked: 'Blocked & replaced',
  compareStatusRedacted: 'Redacted',
  compareStatusUnchanged: 'Unchanged',
  compareCharDelta: (before, after) => `Length: ${before} → ${after} chars`,
  originalPanelTitle: 'Original Draft (Input)',
  outputPanelTitle: 'Actual Outbound Output',
  staleSnapshotTag: 'Draft edited · Showing last run',
  outputTagBlocked: 'Safe fallback text',
  outputTagRedacted: 'Redacted text',
  outputTagWarned: 'Allowed with warning',
  outputTagAllowed: 'Allowed verbatim',
  blockedSuppressionBanner: 'Original draft was suppressed and will not be sent to users or external channels.',
  copyOutputButton: 'Copy output',
  copiedButton: 'Copied',
  copySuccessToast: 'Actual outbound output copied to clipboard',
  copyFailedToast: 'Failed to copy text; please copy manually',
  hitsSectionTitle: 'Matched Rules Detail',
  hitsExcerptSafetyHint: 'Excerpts are pre-redacted by the server and never expose raw secrets',
  noHitsTitle: 'No enabled outbound policies (direction=output / both) matched this text.',
  noHitsDegradedTitle:
    'Guardrail evaluation encountered an internal error; no rule hits were produced and failOpen fallback was applied.',
  colIndex: '#',
  colPolicyName: 'Policy',
  colAction: 'Action',
  colRuleLabel: 'Rule Label',
  colExcerpt: 'Redacted Excerpt',
  hitActionLabel: {
    block: 'Block',
    redact: 'Redact',
    flag: 'Warn / Flag',
    warn: 'Warn',
  },
  modeShortTag: {
    final_reply: 'mode: final_reply',
    external_notify: 'mode: external_notify',
  },
};

function samplePresetIcon(id: SamplePreset['id']): ReactNode {
  switch (id) {
    case 'pii':
      return <UserOutlined />;
    case 'secret':
      return <KeyOutlined />;
    case 'notify':
      return <AlertOutlined />;
    case 'safe':
      return <FileProtectOutlined />;
  }
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err === null || typeof err !== 'object') return false;
  const candidate = err as { code?: unknown; name?: unknown };
  return candidate.code === 'ERR_CANCELED' || candidate.name === 'AbortError';
}

function hitActionTagColor(action: string): string {
  const normalized = action.trim().toLowerCase();
  if (normalized === 'block') return 'red';
  if (normalized === 'redact' || normalized === 'mask') return 'orange';
  if (normalized === 'flag' || normalized === 'warn' || normalized === 'audit') return 'gold';
  return 'default';
}

/**
 * 将脱敏输出中的占位符片段（例如 `[REDACTED]` / `***REDACTED***`）做轻量级橙色高亮，
 * 不改变原始文本换行与空格结构，便于合规管理员一眼定位脱敏位置。
 */
function renderHighlightedOutput(
  output: string,
  highlightRedactions: boolean,
  token: ReturnType<typeof theme.useToken>['token'],
): ReactNode {
  if (!highlightRedactions || !output) {
    return output;
  }
  const placeholderRe = /(\[REDACTED[^\]]*\]|\*{3,}REDACTED\*{3,})/g;
  const parts = output.split(placeholderRe);
  if (parts.length <= 1) {
    return output;
  }
  return parts.map((segment, idx) => {
    if (!segment) return null;
    if (placeholderRe.test(segment)) {
      placeholderRe.lastIndex = 0;
      return (
        <mark
          key={`${idx}-${segment}`}
          style={{
            backgroundColor: token.colorWarningBg,
            color: token.colorWarningText,
            border: `1px solid ${token.colorWarningBorder}`,
            borderRadius: token.borderRadiusSM,
            padding: '0 4px',
            fontWeight: 600,
          }}
        >
          {segment}
        </mark>
      );
    }
    placeholderRe.lastIndex = 0;
    return <span key={idx}>{segment}</span>;
  });
}

export function OutboundGuardrailTesterPanel({
  defaultMode = 'final_reply',
  onHitsPersisted,
}: OutboundGuardrailTesterPanelProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isZh = (i18n.language || '').toLowerCase().startsWith('zh');
  const copy = isZh ? ZH_COPY : EN_COPY;

  const [mode, setMode] = useState<OutboundGuardrailMode>(defaultMode);
  const [text, setText] = useState('');
  const [activePresetId, setActivePresetId] = useState<SamplePreset['id'] | null>(null);
  const [strictFailClosed, setStrictFailClosed] = useState(false);
  const [persist, setPersist] = useState(false);

  const [loading, setLoading] = useState(false);
  const [validationWarning, setValidationWarning] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<OutboundGuardrailEvaluateResult | null>(null);
  const [evaluatedInput, setEvaluatedInput] = useState<string>('');
  const [copiedOutput, setCopiedOutput] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const modeOptions = useMemo(
    () => [
      {
        value: 'final_reply' as const,
        label: (
          <Space size={6}>
            <MessageOutlined />
            <span>{copy.modeFinalReply}</span>
          </Space>
        ),
      },
      {
        value: 'external_notify' as const,
        label: (
          <Space size={6}>
            <NotificationOutlined />
            <span>{copy.modeExternalNotify}</span>
          </Space>
        ),
      },
    ],
    [copy.modeExternalNotify, copy.modeFinalReply],
  );

  const hitColumns = useMemo<ColumnsType<GuardrailEvaluateHit>>(
    () => [
      {
        title: copy.colIndex,
        key: 'index',
        width: 52,
        align: 'center',
        render: (_value, _record, index) => (
          <Typography.Text type="secondary">{index + 1}</Typography.Text>
        ),
      },
      {
        title: copy.colPolicyName,
        dataIndex: 'policyName',
        width: 200,
        ellipsis: true,
        render: (name: string, record: GuardrailEvaluateHit) => (
          <Tooltip title={record.policyId ? `${name} (${record.policyId})` : name}>
            <Typography.Text strong>{name}</Typography.Text>
          </Tooltip>
        ),
      },
      {
        title: copy.colAction,
        dataIndex: 'action',
        width: 112,
        render: (action: string) => {
          const normalized = (action || '').toLowerCase();
          return (
            <Tag color={hitActionTagColor(normalized)}>
              {copy.hitActionLabel[normalized] ?? action}
            </Tag>
          );
        },
      },
      {
        title: copy.colRuleLabel,
        dataIndex: 'ruleLabel',
        width: 170,
        ellipsis: true,
        render: (label: string) => (
          <Tag
            style={{
              fontFamily: token.fontFamilyCode,
              marginInlineEnd: 0,
            }}
          >
            {label}
          </Tag>
        ),
      },
      {
        title: copy.colExcerpt,
        dataIndex: 'excerpt',
        ellipsis: { showTitle: false },
        render: (excerpt: string) => (
          <Tooltip title={excerpt}>
            <Typography.Text
              code
              style={{
                display: 'inline-block',
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                verticalAlign: 'bottom',
              }}
            >
              {excerpt}
            </Typography.Text>
          </Tooltip>
        ),
      },
    ],
    [copy, token.fontFamilyCode],
  );

  const handleApplyPreset = useCallback((preset: SamplePreset) => {
    setMode(preset.mode);
    setText(preset.text);
    setActivePresetId(preset.id);
    setValidationWarning(null);
    setErrorMessage(null);
  }, []);

  const handleEvaluate = useCallback(async () => {
    if (text.trim().length === 0) {
      setValidationWarning(copy.emptyInputWarning);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    setValidationWarning(null);
    setErrorMessage(null);
    setLoading(true);
    setCopiedOutput(false);

    const payload: OutboundGuardrailEvaluatePayload = {
      text,
      mode,
      persist,
      ...(strictFailClosed ? { failOpen: false } : {}),
    };

    try {
      const response = await client.post<OutboundGuardrailEvaluateResult>(
        '/guardrails/evaluate-outbound',
        payload,
        { signal: controller.signal },
      );
      if (seq !== requestSeqRef.current) return;

      setResult(response);
      setEvaluatedInput(text);

      if (persist && response.persistedHitCount > 0) {
        message.info(copy.persistedToast(response.persistedHitCount));
        onHitsPersisted?.(response.persistedHitCount);
      }
    } catch (error: unknown) {
      if (isAbortError(error, controller.signal) || seq !== requestSeqRef.current) return;
      showApiError(error, copy.evaluateFailedFallback);
      setErrorMessage(getErrMsg(error, copy.evaluateFailedFallback));
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    copy,
    mode,
    onHitsPersisted,
    persist,
    strictFailClosed,
    text,
  ]);

  const handleReset = useCallback(() => {
    abortRef.current?.abort();
    requestSeqRef.current += 1;
    setMode(defaultMode);
    setText('');
    setActivePresetId(null);
    setStrictFailClosed(false);
    setPersist(false);
    setLoading(false);
    setValidationWarning(null);
    setErrorMessage(null);
    setResult(null);
    setEvaluatedInput('');
    setCopiedOutput(false);
  }, [defaultMode]);

  const handleTextAreaKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        if (!loading) {
          void handleEvaluate();
        }
      }
    },
    [handleEvaluate, loading],
  );

  const handleCopyOutput = useCallback(async () => {
    if (!result) return;
    const ok = await copyText(result.output);
    if (ok) {
      setCopiedOutput(true);
      message.success(copy.copySuccessToast);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedOutput(false);
        copyTimerRef.current = null;
      }, 2000);
    } else {
      message.error(copy.copyFailedToast);
    }
  }, [copy.copyFailedToast, copy.copySuccessToast, result]);

  const verdictStyle = useMemo(() => {
    const action = result?.action ?? 'allow';
    switch (action) {
      case 'block':
        return {
          tagColor: 'error' as const,
          accentColor: token.colorError,
          bgColor: token.colorErrorBg,
          borderColor: token.colorErrorBorder,
          icon: <StopOutlined />,
          outputTagColor: 'error' as const,
          outputTagText: copy.outputTagBlocked,
        };
      case 'redact':
        return {
          tagColor: 'orange' as const,
          accentColor: token.colorWarning,
          bgColor: token.colorWarningBg,
          borderColor: token.colorWarningBorder,
          icon: <EyeInvisibleOutlined />,
          outputTagColor: 'orange' as const,
          outputTagText: copy.outputTagRedacted,
        };
      case 'warn':
        return {
          tagColor: 'gold' as const,
          accentColor: token.colorWarning,
          bgColor: token.colorWarningBg,
          borderColor: token.colorWarningBorder,
          icon: <WarningOutlined />,
          outputTagColor: 'gold' as const,
          outputTagText: copy.outputTagWarned,
        };
      case 'allow':
      default:
        return {
          tagColor: 'success' as const,
          accentColor: token.colorSuccess,
          bgColor: token.colorSuccessBg,
          borderColor: token.colorSuccessBorder,
          icon: <CheckCircleOutlined />,
          outputTagColor: 'success' as const,
          outputTagText: copy.outputTagAllowed,
        };
    }
  }, [copy, result?.action, token]);

  const isSnapshotStale = result !== null && text !== evaluatedInput;
  const outputChanged = result !== null && result.output !== evaluatedInput;

  return (
    <Card
      data-testid="outbound-guardrail-tester-panel"
      title={
        <Space size={8} wrap>
          <SafetyCertificateOutlined style={{ color: token.colorPrimary, fontSize: 18 }} />
          <span>{copy.cardTitle}</span>
          <Tag color="purple" style={{ marginInlineEnd: 0 }}>
            {copy.directionTag}
          </Tag>
        </Space>
      }
      extra={
        <Button
          size="small"
          icon={<ClearOutlined />}
          onClick={handleReset}
          data-testid="outbound-guardrail-reset-btn"
        >
          {copy.resetButton}
        </Button>
      }
      styles={{
        body: { padding: 20 },
      }}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Text type="secondary">{copy.cardSubtitle}</Typography.Text>

        {/* 模式切换区 */}
        <Space orientation="vertical" size={6} style={{ width: '100%' }}>
          <Typography.Text strong>{copy.modeLabel}</Typography.Text>
          <Segmented<OutboundGuardrailMode>
            value={mode}
            onChange={(nextMode) => {
              setMode(nextMode);
              setValidationWarning(null);
            }}
            options={modeOptions}
            aria-label={copy.modeLabel}
            data-testid="outbound-guardrail-mode"
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {mode === 'final_reply' ? copy.modeHintFinalReply : copy.modeHintExternalNotify}
          </Typography.Text>
        </Space>

        {/* 快捷样例填入 */}
        <Space orientation="vertical" size={6} style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {copy.samplesLabel}
          </Typography.Text>
          <Space wrap size={[8, 8]}>
            {copy.samples.map((preset) => {
              const isSelected = activePresetId === preset.id && text === preset.text;
              return (
                <Tooltip key={preset.id} title={preset.tooltip}>
                  <Button
                    size="small"
                    type={isSelected ? 'primary' : 'default'}
                    ghost={isSelected}
                    icon={samplePresetIcon(preset.id)}
                    onClick={() => handleApplyPreset(preset)}
                    data-testid={`outbound-guardrail-sample-${preset.id}`}
                  >
                    {preset.label}
                  </Button>
                </Tooltip>
              );
            })}
          </Space>
        </Space>

        {/* 出站文本输入区 */}
        <Space orientation="vertical" size={6} style={{ width: '100%' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <Typography.Text strong>{copy.draftLabel}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {copy.draftShortcutHint}
            </Typography.Text>
          </div>
          <Input.TextArea
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              if (validationWarning) setValidationWarning(null);
            }}
            onKeyDown={handleTextAreaKeyDown}
            rows={6}
            maxLength={MAX_TEXT_LENGTH}
            showCount
            placeholder={copy.draftPlaceholder}
            aria-label={copy.draftLabel}
            data-testid="outbound-guardrail-input"
            style={{ fontFamily: token.fontFamilyCode }}
          />
          {validationWarning ? (
            <Alert
              type="warning"
              showIcon
              title={validationWarning}
              data-testid="outbound-guardrail-validation-warning"
            />
          ) : null}
        </Space>

        {/* 策略姿态开关与主操作栏 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 16,
            padding: '12px 16px',
            borderRadius: token.borderRadiusLG,
            backgroundColor: token.colorFillAlter,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Space wrap size={[20, 10]}>
            <Space size={8}>
              <Switch
                size="small"
                checked={strictFailClosed}
                onChange={setStrictFailClosed}
                aria-label={copy.strictFailClosedLabel}
                data-testid="outbound-guardrail-fail-closed-switch"
              />
              <Typography.Text>{copy.strictFailClosedLabel}</Typography.Text>
              <Tooltip title={copy.strictFailClosedTooltip}>
                <QuestionCircleOutlined style={{ color: token.colorTextTertiary }} />
              </Tooltip>
            </Space>

            <Space size={8}>
              <Switch
                size="small"
                checked={persist}
                onChange={setPersist}
                aria-label={copy.persistLabel}
                data-testid="outbound-guardrail-persist-switch"
              />
              <Typography.Text>{copy.persistLabel}</Typography.Text>
              <Tooltip title={copy.persistTooltip}>
                <QuestionCircleOutlined style={{ color: token.colorTextTertiary }} />
              </Tooltip>
            </Space>
          </Space>

          <Space size="small">
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={loading}
              onClick={() => void handleEvaluate()}
              data-testid="outbound-guardrail-evaluate-btn"
            >
              {copy.evaluateButton}
            </Button>
          </Space>
        </div>

        {/* 接口错误态 */}
        {errorMessage ? (
          <Alert
            type="error"
            showIcon
            closable
            onClose={() => setErrorMessage(null)}
            title={copy.errorTitle}
            description={errorMessage}
            action={
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void handleEvaluate()}
              >
                {copy.retryButton}
              </Button>
            }
            data-testid="outbound-guardrail-error"
          />
        ) : null}

        <Divider style={{ margin: '4px 0' }} />

        {/* 结果预演区：空态 / 加载态 / 完整评估报告 */}
        {!result ? (
          <Spin spinning={loading}>
            <div
              style={{
                padding: '24px 16px',
                borderRadius: token.borderRadiusLG,
                border: `1px dashed ${token.colorBorderSecondary}`,
                backgroundColor: token.colorFillQuaternary,
              }}
            >
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <Typography.Text type="secondary">{copy.emptyResultHint}</Typography.Text>
                }
              />
            </div>
          </Spin>
        ) : (
          <Spin spinning={loading}>
            <Space
              orientation="vertical"
              size="middle"
              style={{ width: '100%' }}
              data-testid="outbound-guardrail-result"
            >
              {/* 1. 醒目最终动作徽标横幅 */}
              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: token.borderRadiusLG,
                  backgroundColor: verdictStyle.bgColor,
                  border: `1px solid ${verdictStyle.borderColor}`,
                  borderInlineStart: `4px solid ${verdictStyle.accentColor}`,
                }}
                data-testid="outbound-guardrail-verdict-banner"
              >
                <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                  <Space wrap align="center" size={12}>
                    <Tag
                      color={verdictStyle.tagColor}
                      icon={verdictStyle.icon}
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        padding: '4px 12px',
                        lineHeight: '20px',
                        marginInlineEnd: 0,
                      }}
                      data-testid="outbound-guardrail-action-badge"
                    >
                      {copy.verdictBadge[result.action]}
                    </Tag>
                    <Typography.Text strong style={{ fontSize: 15 }}>
                      {copy.verdictTitle[result.action]}
                    </Typography.Text>
                    {result.evaluationFailed ? (
                      <Tag color="volcano" icon={<WarningOutlined />}>
                        {copy.evaluationDegradedTag}
                      </Tag>
                    ) : null}
                  </Space>

                  <Typography.Text>
                    {result.reason || copy.verdictFallbackReason[result.action]}
                  </Typography.Text>

                  {result.evaluationFailed ? (
                    <Typography.Text type="danger" style={{ fontSize: 12 }}>
                      {copy.evaluationDegradedNote}
                    </Typography.Text>
                  ) : null}

                  <Space wrap size={[6, 6]}>
                    <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                      {copy.modeShortTag[result.mode]}
                    </Tag>
                    <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                      direction: {result.direction}
                    </Tag>
                    <Tag
                      color={result.failOpen ? 'default' : 'volcano'}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {result.failOpen ? copy.postureFailOpenTag : copy.postureFailClosedTag}
                    </Tag>
                    <Tag
                      color={result.hits.length > 0 ? verdictStyle.tagColor : 'default'}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {copy.hitsCountTag(result.hits.length)}
                    </Tag>
                    <Tag
                      color={result.persistedHitCount > 0 ? 'cyan' : 'default'}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {result.persistedHitCount > 0
                        ? copy.persistedHitsTag(result.persistedHitCount)
                        : copy.dryRunTag}
                    </Tag>
                  </Space>
                </Space>
              </div>

              {/* 2. 原文 vs 实际对外输出 左右对比框 */}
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
                  <Space wrap size={8}>
                    <Typography.Text strong>{copy.compareSectionTitle}</Typography.Text>
                    <Tag
                      color={
                        result.blocked
                          ? 'error'
                          : result.redacted || outputChanged
                            ? 'orange'
                            : 'success'
                      }
                      style={{ marginInlineEnd: 0 }}
                    >
                      {result.blocked
                        ? copy.compareStatusBlocked
                        : result.redacted || outputChanged
                          ? copy.compareStatusRedacted
                          : copy.compareStatusUnchanged}
                    </Tag>
                    {isSnapshotStale ? (
                      <Tag color="default" style={{ marginInlineEnd: 0 }}>
                        {copy.staleSnapshotTag}
                      </Tag>
                    ) : null}
                  </Space>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.compareCharDelta(evaluatedInput.length, result.output.length)}
                  </Typography.Text>
                </div>

                <Row gutter={[16, 16]}>
                  <Col xs={24} lg={12}>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        height: '100%',
                        borderRadius: token.borderRadiusLG,
                        border: `1px solid ${token.colorBorderSecondary}`,
                        backgroundColor: token.colorBgContainer,
                        overflow: 'hidden',
                      }}
                      data-testid="outbound-guardrail-original-box"
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '8px 12px',
                          backgroundColor: token.colorFillAlter,
                          borderBottom: `1px solid ${token.colorBorderSecondary}`,
                        }}
                      >
                        <Typography.Text strong style={{ fontSize: 13 }}>
                          {copy.originalPanelTitle}
                        </Typography.Text>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {evaluatedInput.length}
                        </Typography.Text>
                      </div>
                      <div
                        style={{
                          flex: 1,
                          padding: 12,
                          minHeight: 140,
                          maxHeight: 280,
                          overflowY: 'auto',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          fontFamily: token.fontFamilyCode,
                          fontSize: 13,
                          lineHeight: 1.6,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {evaluatedInput}
                      </div>
                    </div>
                  </Col>

                  <Col xs={24} lg={12}>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        height: '100%',
                        borderRadius: token.borderRadiusLG,
                        border: `1px solid ${verdictStyle.borderColor}`,
                        backgroundColor: token.colorBgContainer,
                        overflow: 'hidden',
                      }}
                      data-testid="outbound-guardrail-output-box"
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '8px 12px',
                          backgroundColor: verdictStyle.bgColor,
                          borderBottom: `1px solid ${verdictStyle.borderColor}`,
                        }}
                      >
                        <Space size={8} wrap>
                          <Typography.Text strong style={{ fontSize: 13 }}>
                            {copy.outputPanelTitle}
                          </Typography.Text>
                          <Tag
                            color={verdictStyle.outputTagColor}
                            style={{ marginInlineEnd: 0 }}
                          >
                            {verdictStyle.outputTagText}
                          </Tag>
                        </Space>
                        <Button
                          size="small"
                          type="text"
                          icon={copiedOutput ? <CheckOutlined /> : <CopyOutlined />}
                          onClick={() => void handleCopyOutput()}
                          data-testid="outbound-guardrail-copy-output-btn"
                        >
                          {copiedOutput ? copy.copiedButton : copy.copyOutputButton}
                        </Button>
                      </div>

                      {result.blocked ? (
                        <div
                          style={{
                            padding: '6px 12px',
                            backgroundColor: token.colorErrorBg,
                            borderBottom: `1px solid ${token.colorErrorBorder}`,
                          }}
                        >
                          <Typography.Text type="danger" style={{ fontSize: 12 }}>
                            {copy.blockedSuppressionBanner}
                          </Typography.Text>
                        </div>
                      ) : null}

                      <div
                        style={{
                          flex: 1,
                          padding: 12,
                          minHeight: 140,
                          maxHeight: 280,
                          overflowY: 'auto',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          fontFamily: token.fontFamilyCode,
                          fontSize: 13,
                          lineHeight: 1.6,
                          color: token.colorText,
                        }}
                      >
                        {renderHighlightedOutput(
                          result.output,
                          result.redacted || result.action === 'redact',
                          token,
                        )}
                      </div>
                    </div>
                  </Col>
                </Row>
              </Space>

              {/* 3. 命中规则明细表 */}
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
                  <Space size={8}>
                    <Typography.Text strong>{copy.hitsSectionTitle}</Typography.Text>
                    <Tag style={{ marginInlineEnd: 0 }}>{result.hits.length}</Tag>
                  </Space>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.hitsExcerptSafetyHint}
                  </Typography.Text>
                </div>

                {result.hits.length === 0 ? (
                  <div
                    style={{
                      padding: '14px 16px',
                      borderRadius: token.borderRadiusLG,
                      backgroundColor: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <Typography.Text type="secondary">
                      {result.evaluationFailed ? copy.noHitsDegradedTitle : copy.noHitsTitle}
                    </Typography.Text>
                  </div>
                ) : (
                  <Table<GuardrailEvaluateHit>
                    rowKey={(record, index) =>
                      `${record.policyId || 'policy'}-${record.ruleLabel}-${index ?? 0}`
                    }
                    columns={hitColumns}
                    dataSource={result.hits}
                    pagination={false}
                    size="small"
                    scroll={{ x: 680 }}
                    data-testid="outbound-guardrail-hits-table"
                  />
                )}
              </Space>
            </Space>
          </Spin>
        )}
      </Space>
    </Card>
  );
}

export default OutboundGuardrailTesterPanel;
