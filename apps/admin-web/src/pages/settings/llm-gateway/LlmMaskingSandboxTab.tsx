// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 926 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * LLM 网关企业级可逆 PII / 密钥脱敏策略配置与实时 Try Masking 沙箱 Tab。
 *
 * 对接端点：
 * - `GET  /api/ai/llm-gateway/masking-policy`
 * - `PUT  /api/ai/llm-gateway/masking-policy`
 * - `POST /api/ai/llm-gateway/masking-policy/preview`
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Input,
  InputNumber,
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
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CopyOutlined,
  DeleteOutlined,
  ExperimentOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  StopOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';

import {
  MASKING_CATEGORIES,
  MASKING_CATEGORY_ACTIONS,
  MASKING_GLOSSARY_ACTIONS,
  MASKING_MODES,
  MASKING_STAT_BUCKETS,
  getLlmMaskingPolicy,
  previewLlmMasking,
  updateLlmMaskingPolicy,
  type MaskingCategory,
  type MaskingCategoryAction,
  type MaskingGlossaryAction,
  type MaskingMode,
  type MaskingStatBucket,
} from '../../../api/llmMasking';
import StateError from '../../../components/StateError';
import { copyText } from '../../../utils/clipboard';
import { showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';

export interface MaskingCategoryPolicy {
  secret: MaskingCategoryAction;
  email: MaskingCategoryAction;
  phone: MaskingCategoryAction;
  cnId: MaskingCategoryAction;
  bankCard: MaskingCategoryAction;
  privateIp: MaskingCategoryAction;
}

export type PartialMaskingCategoryPolicy = Partial<MaskingCategoryPolicy>;

export interface MaskingGlossaryEntry {
  term: string;
  replacementPrefix?: string;
  action: MaskingGlossaryAction;
}

export interface MaskingPolicyView {
  enabled: boolean;
  mode: MaskingMode;
  categories: MaskingCategoryPolicy;
  customGlossary: MaskingGlossaryEntry[];
  allowlistPatterns: string[];
  maxReplacementsPerRequest: number;
  policyFingerprint: string;
}

export interface UpdateMaskingPolicyPayload {
  enabled: boolean;
  mode: MaskingMode;
  categories: MaskingCategoryPolicy;
  customGlossary?: MaskingGlossaryEntry[];
  allowlistPatterns?: string[];
  maxReplacementsPerRequest?: number;
}

export interface MaskingPolicyOverride {
  enabled?: boolean;
  mode?: MaskingMode;
  categories?: PartialMaskingCategoryPolicy;
  customGlossary?: MaskingGlossaryEntry[];
  allowlistPatterns?: string[];
  maxReplacementsPerRequest?: number;
}

export interface MaskingPreviewRequest {
  sampleText: string;
  sampleAssistantReply?: string;
  policyOverride?: MaskingPolicyOverride;
}

export interface MaskingStats {
  hitsByCategory: Record<MaskingStatBucket, number>;
  maskedByCategory: Record<MaskingStatBucket, number>;
  warnedByCategory: Record<MaskingStatBucket, number>;
  blockedByCategory: Record<MaskingStatBucket, number>;
  uniqueTokenCount: number;
  totalHits: number;
  totalMasked: number;
  totalWarned: number;
  totalBlocked: number;
  limitReached: boolean;
  policyFingerprint: string;
}

export interface MaskingPreviewResponse {
  maskedOutbound: string;
  restoredInbound: string;
  stats: MaskingStats;
  blocked: boolean;
  blockedReason?: string;
  policyFingerprint: string;
}

const PREFIX_RE = /^[A-Za-z0-9_-]*$/;

const CATEGORY_TOKEN_HINT: Record<MaskingCategory, string> = {
  secret: '[ACF_SECRET_1]',
  email: '[ACF_PII_EMAIL_1]',
  phone: '[ACF_PII_PHONE_1]',
  cnId: '[ACF_PII_CNID_1]',
  bankCard: '[ACF_PII_CARD_1]',
  privateIp: '[ACF_NET_IP_1]',
};

const ACTION_COLOR: Record<MaskingCategoryAction, string> = {
  mask: 'blue',
  warn: 'gold',
  block: 'red',
  off: 'default',
};

const FINGERPRINT_PILL_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 'var(--acf-space-2)',
  padding: '2px var(--acf-space-2)',
  borderRadius: 'var(--acf-radius-sm)',
  border: '1px solid var(--acf-color-border)',
  background: 'var(--acf-color-surface-raised)',
  color: 'var(--acf-color-text-secondary)',
  fontFamily: 'var(--acf-font-family-mono)',
  fontSize: 'var(--acf-font-xs)',
};

const CODE_BOX_STYLE: CSSProperties = {
  margin: 0,
  padding: 'var(--acf-space-3)',
  borderRadius: 'var(--acf-radius-sm)',
  border: '1px solid var(--acf-color-border)',
  background: 'var(--acf-color-surface-raised)',
  color: 'var(--acf-color-text)',
  fontFamily: 'var(--acf-font-family-mono)',
  fontSize: 'var(--acf-font-xs)',
  lineHeight: 1.55,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  minHeight: 108,
  maxHeight: 260,
  overflowY: 'auto',
};

const SAMPLE_PROMPT = [
  '请排查生产故障：联系 ops-lead@corp-internal.example 或 13800138000，',
  '节点内网地址 10.24.8.15，鉴权密钥 sk-proj-9f8e7d6c5b4a32109876543210abcdef，',
  '客户证件号 11010519491231002X。',
].join('\n');

const COPY = {
  zh: {
    policyTitle: '可逆 PII 与密钥脱敏策略',
    policySubtitle: '出站前确定性替换为短暂占位符，入站透明还原；全链路仅记类别计数与 SHA-256 指纹，不落盘明文。',
    enabledLabel: '网关脱敏总开关',
    enabledOn: '已启用',
    enabledOff: '已关闭',
    modeLabel: '全局默认模式',
    maxReplLabel: '单次请求最大占位符数',
    fingerprintLabel: '策略指纹 (SHA-256)',
    unsaved: '有未保存变更',
    saveBtn: '保存策略',
    resetBtn: '撤销修改',
    reloadBtn: '刷新',
    savedToast: '脱敏策略已保存',
    copiedToast: '已复制到剪贴板',
    copyFailedToast: '复制失败',
    loadFailed: '读取脱敏策略失败',
    modeLabels: { mask: '可逆脱敏 (mask)', warn: '仅告警观测 (warn)', block: '零信任阻断 (block)' } as Record<MaskingMode, string>,
    actionLabels: { mask: '脱敏', warn: '告警', block: '阻断', off: '关闭' } as Record<MaskingCategoryAction, string>,
    glossaryActionLabels: { mask: '可逆替换 (mask)', block: '阻断请求 (block)' } as Record<MaskingGlossaryAction, string>,
    modeWarnHint: '全局模式为 warn 时，所有已开启类别仅做观测统计，不会改写或阻断流量。',
    modeBlockHint: '全局模式为 block 时，命中任意未关闭类别将直接阻断出站请求。',
    catCardTitle: '内置敏感类别规则（6 类）',
    catColName: '敏感类别',
    catColToken: '占位符示例',
    catColDesc: '检测范围',
    catColAction: '执行动作',
    categories: {
      secret: { name: '密钥与凭据', desc: 'API Key、JWT、PEM 私钥、数据库连接串、Bearer Token' },
      email: { name: '电子邮箱', desc: '标准电子邮箱地址' },
      phone: { name: '电话号码', desc: '中国大陆手机号与国际 E.164 电话' },
      cnId: { name: '中国大陆身份证', desc: '18 位身份证号（含 GB 11643-1999 校验码核验）' },
      bankCard: { name: '银行卡号', desc: '常见卡 BIN 前缀 + Luhn 校验' },
      privateIp: { name: '私有内网 IP / CIDR', desc: 'RFC 1918 / CGNAT / 链路本地地址与网段' },
    } as Record<MaskingCategory, { name: string; desc: string }>,
    bucketLabels: {
      secret: '密钥与凭据',
      email: '电子邮箱',
      phone: '电话号码',
      cnId: '中国大陆身份证',
      bankCard: '银行卡号',
      privateIp: '私有内网 IP',
      customGlossary: '企业术语表',
    } as Record<MaskingStatBucket, string>,
    glossaryTitle: '企业自定义敏感术语表',
    glossaryHint: '保护项目代号、机密客户名或内部系统名（术语 2–120 字符；可选前缀仅字母/数字/下划线/连字符）。',
    glossaryTermPh: '敏感术语（如 ProjectPhoenix）',
    glossaryPrefixPh: '前缀（默认 TERM）',
    glossaryAdd: '添加术语',
    glossaryEmpty: '尚未配置自定义企业术语',
    glossaryInvalidTerm: '每条企业术语长度需在 2–120 字符之间',
    glossaryInvalidPrefix: '占位符前缀仅允许字母、数字、下划线或连字符（最长 24 字符）',
    allowlistTitle: '白名单放行模式',
    allowlistHint: '匹配字面量、通配符（如 *@example.com、10.0.*）或安全正则（/.../i），单条上限 200 字符。',
    allowlistPh: '输入放行模式后点击添加，例如 *@example.com',
    allowlistAdd: '添加白名单',
    allowlistEmpty: '尚未配置白名单放行规则',
    sandboxTitle: '实时试跑脱敏沙箱',
    sandboxSubtitle: '零上游调用 · 零落库 · 零明文日志，即时验证出站脱敏与入站还原保真度。',
    sandboxLoadSample: '填充综合示例',
    sandboxUseDraft: '使用当前页面草稿策略试跑（不落库）',
    sandboxDisabledNote: '当前草稿策略总开关处于关闭状态，试跑将原样透传；开启总开关后可预览脱敏效果。',
    sandboxPromptLabel: '出站 Prompt 样本文本',
    sandboxPromptPh: '粘贴包含 API Key、邮箱、手机号、内网 IP 或企业术语的测试文本...',
    sandboxReplyLabel: '模拟上游回复文本（可选）',
    sandboxReplyPh: '留空时自动将出站脱敏结果回环还原；也可手动输入含 [ACF_...] 占位符的模拟回复以测试还原效果。',
    sandboxRunBtn: '运行脱敏试跑',
    sandboxPromptRequired: '请先输入出站 Prompt 样本文本',
    sandboxBlockedTitle: '本次演练触发策略阻断（请求不会发往上游 LLM）',
    sandboxOutboundTitle: '出站脱敏结果（发往上游 LLM）',
    sandboxInboundTitle: '入站还原结果（返回给用户）',
    sandboxCopyBtn: '复制',
    sandboxStatTotal: '总命中',
    sandboxStatMasked: '已替换',
    sandboxStatWarned: '仅告警',
    sandboxStatBlocked: '已阻断',
    sandboxStatTokens: '唯一占位符',
    sandboxLimitWarn: '已触及单次请求最大占位符上限',
    sandboxBucketCol: '敏感类别',
    sandboxHitsCol: '命中',
    sandboxMaskedCol: '替换',
    sandboxWarnedCol: '告警',
    sandboxBlockedCol: '阻断',
  },
  en: {
    policyTitle: 'Reversible PII & Secret Masking Policy',
    policySubtitle: 'Deterministically replaces sensitive spans with ephemeral tokens outbound and restores them inbound; only category counts & SHA-256 fingerprints are logged.',
    enabledLabel: 'Policy Master Switch',
    enabledOn: 'Enabled',
    enabledOff: 'Disabled',
    modeLabel: 'Default Mode',
    maxReplLabel: 'Max Tokens / Request',
    fingerprintLabel: 'Policy Fingerprint (SHA-256)',
    unsaved: 'Unsaved Changes',
    saveBtn: 'Save Policy',
    resetBtn: 'Reset',
    reloadBtn: 'Reload',
    savedToast: 'Masking policy saved',
    copiedToast: 'Copied to clipboard',
    copyFailedToast: 'Copy failed',
    loadFailed: 'Failed to load masking policy',
    modeLabels: { mask: 'Mask (mask)', warn: 'Warn Only (warn)', block: 'Zero-Trust Block (block)' } as Record<MaskingMode, string>,
    actionLabels: { mask: 'Mask', warn: 'Warn', block: 'Block', off: 'Off' } as Record<MaskingCategoryAction, string>,
    glossaryActionLabels: { mask: 'Mask (reversible)', block: 'Block request' } as Record<MaskingGlossaryAction, string>,
    modeWarnHint: 'When default mode is warn, active categories are counted for telemetry without rewriting or blocking traffic.',
    modeBlockHint: 'When default mode is block, any hit in a non-off category immediately blocks the outbound request.',
    catCardTitle: 'Built-in Category Rules (6)',
    catColName: 'Category',
    catColToken: 'Placeholder',
    catColDesc: 'Detection Scope',
    catColAction: 'Action',
    categories: {
      secret: { name: 'Secrets & Credentials', desc: 'API Keys, JWTs, PEM keys, DSN passwords, Bearer tokens' },
      email: { name: 'Email Addresses', desc: 'Standard email addresses' },
      phone: { name: 'Phone Numbers', desc: 'CN mobile & international E.164 phone numbers' },
      cnId: { name: 'CN Resident ID', desc: '18-digit CN ID with GB 11643-1999 checksum verification' },
      bankCard: { name: 'Bank Cards', desc: 'Major IIN prefixes with Luhn checksum' },
      privateIp: { name: 'Private IP / CIDR', desc: 'RFC 1918 / CGNAT / link-local IPv4 & CIDR blocks' },
    } as Record<MaskingCategory, { name: string; desc: string }>,
    bucketLabels: {
      secret: 'Secrets',
      email: 'Email',
      phone: 'Phone',
      cnId: 'CN ID',
      bankCard: 'Bank Card',
      privateIp: 'Private IP',
      customGlossary: 'Org Glossary',
    } as Record<MaskingStatBucket, string>,
    glossaryTitle: 'Custom Org Glossary',
    glossaryHint: 'Protect internal codenames, confidential clients, or systems (2–120 chars; optional prefix allows [A-Za-z0-9_-], max 24).',
    glossaryTermPh: 'Sensitive term (e.g. ProjectPhoenix)',
    glossaryPrefixPh: 'Prefix (default TERM)',
    glossaryAdd: 'Add Term',
    glossaryEmpty: 'No custom glossary terms configured',
    glossaryInvalidTerm: 'Each glossary term must be 2–120 characters long',
    glossaryInvalidPrefix: 'Replacement prefix may only use letters, digits, "_" or "-" (max 24 chars)',
    allowlistTitle: 'Allowlist Patterns',
    allowlistHint: 'Exact literal, wildcard (e.g. *@example.com, 10.0.*), or safe regex (/.../i), up to 200 chars each.',
    allowlistPh: 'Enter pattern and add, e.g. *@example.com',
    allowlistAdd: 'Add Pattern',
    allowlistEmpty: 'No allowlist patterns configured',
    sandboxTitle: 'Try Masking Sandbox',
    sandboxSubtitle: 'Zero upstream calls · Zero persistence · Zero plaintext logging. Test outbound masking & inbound restoration live.',
    sandboxLoadSample: 'Load Sample Prompt',
    sandboxUseDraft: 'Test with current unsaved draft policy',
    sandboxDisabledNote: 'Draft master switch is currently OFF, so sandbox passes text through unchanged. Turn it ON to preview masking.',
    sandboxPromptLabel: 'Sample Outbound Prompt',
    sandboxPromptPh: 'Paste sample text containing API keys, emails, phones, private IPs, or glossary terms...',
    sandboxReplyLabel: 'Simulated Assistant Reply (Optional)',
    sandboxReplyPh: 'Leave blank to round-trip masked outbound text, or paste a reply containing [ACF_...] tokens to test restoration.',
    sandboxRunBtn: 'Run Try Masking',
    sandboxPromptRequired: 'Please enter a sample outbound prompt first',
    sandboxBlockedTitle: 'Request Blocked by Policy (Would Not Reach Upstream LLM)',
    sandboxOutboundTitle: 'Masked Outbound Text (Sent to LLM)',
    sandboxInboundTitle: 'Restored Inbound Text (Returned to User)',
    sandboxCopyBtn: 'Copy',
    sandboxStatTotal: 'Total Hits',
    sandboxStatMasked: 'Masked',
    sandboxStatWarned: 'Warned',
    sandboxStatBlocked: 'Blocked',
    sandboxStatTokens: 'Unique Tokens',
    sandboxLimitWarn: 'Max replacements per request limit reached',
    sandboxBucketCol: 'Category',
    sandboxHitsCol: 'Hits',
    sandboxMaskedCol: 'Masked',
    sandboxWarnedCol: 'Warned',
    sandboxBlockedCol: 'Blocked',
  },
} as const;

type MaskingCopy = (typeof COPY)['zh'] | (typeof COPY)['en'];

function toPayload(policy: MaskingPolicyView): UpdateMaskingPolicyPayload {
  return {
    enabled: policy.enabled,
    mode: policy.mode,
    categories: { ...policy.categories },
    customGlossary: policy.customGlossary.map((g) => ({ ...g })),
    allowlistPatterns: [...policy.allowlistPatterns],
    maxReplacementsPerRequest: policy.maxReplacementsPerRequest,
  };
}

function validateGlossary(entries: MaskingGlossaryEntry[], c: MaskingCopy): string | null {
  for (const item of entries) {
    const term = item.term.trim();
    if (term.length < 2 || term.length > 120) return c.glossaryInvalidTerm;
    const prefix = (item.replacementPrefix ?? '').trim();
    if (prefix.length > 24 || !PREFIX_RE.test(prefix)) return c.glossaryInvalidPrefix;
  }
  return null;
}

function FingerprintPill({
  fingerprint,
  label,
  onCopy,
}: {
  fingerprint: string;
  label: string;
  onCopy: (text: string) => void;
}) {
  const shortHash = fingerprint ? `${fingerprint.slice(0, 12)}…${fingerprint.slice(-6)}` : '—';
  return (
    <Tooltip title={`${label}: ${fingerprint}`}>
      <span style={FINGERPRINT_PILL_STYLE} data-testid="masking-policy-fingerprint">
        <span>SHA-256: {shortHash}</span>
        <Button
          type="text"
          size="small"
          icon={<CopyOutlined />}
          onClick={() => onCopy(fingerprint)}
          style={{ padding: 0, height: 18, minWidth: 18 }}
          aria-label={label}
        />
      </span>
    </Tooltip>
  );
}

function GlossaryAndAllowlistSection({
  draft,
  c,
  onChange,
}: {
  draft: UpdateMaskingPolicyPayload;
  c: MaskingCopy;
  onChange: (next: UpdateMaskingPolicyPayload) => void;
}) {
  const [newPattern, setNewPattern] = useState('');
  const glossary = draft.customGlossary ?? [];
  const patterns = draft.allowlistPatterns ?? [];

  const updateRow = (idx: number, patch: Partial<MaskingGlossaryEntry>) => {
    const next = glossary.map((item, i) => (i === idx ? { ...item, ...patch } : item));
    onChange({ ...draft, customGlossary: next });
  };

  const addPattern = () => {
    const trimmed = newPattern.trim();
    if (!trimmed || patterns.includes(trimmed)) return;
    onChange({ ...draft, allowlistPatterns: [...patterns, trimmed] });
    setNewPattern('');
  };

  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} lg={14}>
        <Card
          size="small"
          title={c.glossaryTitle}
          extra={
            <Button
              size="small"
              icon={<PlusOutlined />}
              onClick={() =>
                onChange({ ...draft, customGlossary: [...glossary, { term: '', replacementPrefix: '', action: 'mask' }] })
              }
            >
              {c.glossaryAdd}
            </Button>
          }
        >
          <Typography.Paragraph type="secondary" style={{ fontSize: 'var(--acf-font-xs)', marginBottom: 12 }}>
            {c.glossaryHint}
          </Typography.Paragraph>
          {glossary.length === 0 ? (
            <Typography.Text type="secondary">{c.glossaryEmpty}</Typography.Text>
          ) : (
            <Space orientation="vertical" size="small" style={{ width: '100%' }}>
              {glossary.map((row, idx) => (
                <Row key={`glossary-${idx}`} gutter={[8, 8]} align="middle">
                  <Col xs={24} sm={10}>
                    <Input
                      value={row.term}
                      maxLength={120}
                      placeholder={c.glossaryTermPh}
                      onChange={(e) => updateRow(idx, { term: e.target.value })}
                    />
                  </Col>
                  <Col xs={12} sm={6}>
                    <Input
                      value={row.replacementPrefix ?? ''}
                      maxLength={24}
                      placeholder={c.glossaryPrefixPh}
                      onChange={(e) => updateRow(idx, { replacementPrefix: e.target.value })}
                    />
                  </Col>
                  <Col xs={9} sm={6}>
                    <Select<MaskingGlossaryAction>
                      style={{ width: '100%' }}
                      value={row.action}
                      options={MASKING_GLOSSARY_ACTIONS.map((a) => ({ value: a, label: c.glossaryActionLabels[a] }))}
                      onChange={(action) => updateRow(idx, { action })}
                    />
                  </Col>
                  <Col xs={3} sm={2} style={{ textAlign: 'right' }}>
                    <Button
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => onChange({ ...draft, customGlossary: glossary.filter((_, i) => i !== idx) })}
                    />
                  </Col>
                </Row>
              ))}
            </Space>
          )}
        </Card>
      </Col>
      <Col xs={24} lg={10}>
        <Card size="small" title={c.allowlistTitle}>
          <Typography.Paragraph type="secondary" style={{ fontSize: 'var(--acf-font-xs)', marginBottom: 12 }}>
            {c.allowlistHint}
          </Typography.Paragraph>
          <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
            <Input
              value={newPattern}
              maxLength={200}
              placeholder={c.allowlistPh}
              onChange={(e) => setNewPattern(e.target.value)}
              onPressEnter={addPattern}
            />
            <Button icon={<PlusOutlined />} onClick={addPattern}>
              {c.allowlistAdd}
            </Button>
          </Space.Compact>
          {patterns.length === 0 ? (
            <Typography.Text type="secondary">{c.allowlistEmpty}</Typography.Text>
          ) : (
            <Space wrap size={[6, 6]}>
              {patterns.map((pat) => (
                <Tag
                  key={pat}
                  closable
                  onClose={() => onChange({ ...draft, allowlistPatterns: patterns.filter((p) => p !== pat) })}
                  style={{ fontFamily: 'var(--acf-font-family-mono)', marginInlineEnd: 0 }}
                >
                  {pat}
                </Tag>
              ))}
            </Space>
          )}
        </Card>
      </Col>
    </Row>
  );
}

function MaskingSandboxCard({
  draft,
  c,
  onCopy,
}: {
  draft: UpdateMaskingPolicyPayload;
  c: MaskingCopy;
  onCopy: (text: string) => void;
}) {
  const [sampleText, setSampleText] = useState(SAMPLE_PROMPT);
  const [sampleReply, setSampleReply] = useState('');
  const [useDraftOverride, setUseDraftOverride] = useState(true);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<MaskingPreviewResponse | null>(null);

  const runPreview = async () => {
    if (!sampleText.trim()) {
      message.warning(c.sandboxPromptRequired);
      return;
    }
    if (useDraftOverride) {
      const err = validateGlossary(draft.customGlossary ?? [], c);
      if (err) {
        message.error(err);
        return;
      }
    }
    setRunning(true);
    try {
      const res = await previewLlmMasking({
        sampleText,
        sampleAssistantReply: sampleReply,
        policyOverride: useDraftOverride ? draft : undefined,
      });
      setResult(res);
    } catch (err) {
      showApiError(err);
    } finally {
      setRunning(false);
    }
  };

  const statRows = useMemo(
    () =>
      MASKING_STAT_BUCKETS.map((bucket) => ({
        key: bucket,
        label: c.bucketLabels[bucket],
        hits: result?.stats.hitsByCategory[bucket] ?? 0,
        masked: result?.stats.maskedByCategory[bucket] ?? 0,
        warned: result?.stats.warnedByCategory[bucket] ?? 0,
        blocked: result?.stats.blockedByCategory[bucket] ?? 0,
      })),
    [c.bucketLabels, result],
  );

  const statCols: ColumnsType<(typeof statRows)[number]> = [
    { title: c.sandboxBucketCol, dataIndex: 'label', key: 'label' },
    { title: c.sandboxHitsCol, dataIndex: 'hits', key: 'hits', width: 80, align: 'right' },
    {
      title: c.sandboxMaskedCol,
      dataIndex: 'masked',
      key: 'masked',
      width: 90,
      align: 'right',
      render: (n: number) => <Tag color={n > 0 ? 'blue' : 'default'}>{n}</Tag>,
    },
    {
      title: c.sandboxWarnedCol,
      dataIndex: 'warned',
      key: 'warned',
      width: 90,
      align: 'right',
      render: (n: number) => <Tag color={n > 0 ? 'gold' : 'default'}>{n}</Tag>,
    },
    {
      title: c.sandboxBlockedCol,
      dataIndex: 'blocked',
      key: 'blocked',
      width: 90,
      align: 'right',
      render: (n: number) => <Tag color={n > 0 ? 'red' : 'default'}>{n}</Tag>,
    },
  ];

  return (
    <Card
      size="small"
      data-testid="llm-masking-sandbox-card"
      title={
        <Space>
          <ExperimentOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{c.sandboxTitle}</span>
        </Space>
      }
      extra={
        <Button size="small" onClick={() => setSampleText(SAMPLE_PROMPT)}>
          {c.sandboxLoadSample}
        </Button>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Text type="secondary">{c.sandboxSubtitle}</Typography.Text>
        <Row gutter={[16, 12]}>
          <Col xs={24} lg={12}>
            <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
              {c.sandboxPromptLabel}
            </Typography.Text>
            <Input.TextArea
              rows={5}
              value={sampleText}
              placeholder={c.sandboxPromptPh}
              onChange={(e) => setSampleText(e.target.value)}
              data-testid="masking-sandbox-prompt"
            />
          </Col>
          <Col xs={24} lg={12}>
            <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
              {c.sandboxReplyLabel}
            </Typography.Text>
            <Input.TextArea
              rows={5}
              value={sampleReply}
              placeholder={c.sandboxReplyPh}
              onChange={(e) => setSampleReply(e.target.value)}
              data-testid="masking-sandbox-reply"
            />
          </Col>
        </Row>
        <Space wrap align="center" style={{ justifyContent: 'space-between', width: '100%' }}>
          <Checkbox checked={useDraftOverride} onChange={(e) => setUseDraftOverride(e.target.checked)}>
            {c.sandboxUseDraft}
          </Checkbox>
          <Button
            type="primary"
            icon={<PlayCircleOutlined />}
            loading={running}
            onClick={runPreview}
            data-testid="masking-sandbox-run"
          >
            {c.sandboxRunBtn}
          </Button>
        </Space>
        {useDraftOverride && !draft.enabled && (
          <Alert type="info" showIcon title={c.sandboxDisabledNote} />
        )}
        {result && (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Divider style={{ margin: '4px 0' }} />
            {result.blocked && (
              <Alert
                type="error"
                showIcon
                icon={<StopOutlined />}
                title={c.sandboxBlockedTitle}
                description={result.blockedReason}
                data-testid="masking-sandbox-blocked-banner"
              />
            )}
            <Space wrap align="center" style={{ justifyContent: 'space-between', width: '100%' }}>
              <Space wrap size="small">
                <Tag>{c.sandboxStatTotal}: {result.stats.totalHits}</Tag>
                <Tag color="blue">{c.sandboxStatMasked}: {result.stats.totalMasked}</Tag>
                <Tag color="gold">{c.sandboxStatWarned}: {result.stats.totalWarned}</Tag>
                <Tag color="red">{c.sandboxStatBlocked}: {result.stats.totalBlocked}</Tag>
                <Tag color="purple">{c.sandboxStatTokens}: {result.stats.uniqueTokenCount}</Tag>
                {result.stats.limitReached && <Tag color="warning">{c.sandboxLimitWarn}</Tag>}
              </Space>
              <FingerprintPill fingerprint={result.policyFingerprint} label={c.fingerprintLabel} onCopy={onCopy} />
            </Space>
            <Row gutter={[16, 12]}>
              <Col xs={24} lg={12}>
                <Space style={{ justifyContent: 'space-between', width: '100%', marginBottom: 6 }}>
                  <Typography.Text strong>{c.sandboxOutboundTitle}</Typography.Text>
                  <Button size="small" type="text" icon={<CopyOutlined />} onClick={() => onCopy(result.maskedOutbound)}>
                    {c.sandboxCopyBtn}
                  </Button>
                </Space>
                <pre style={CODE_BOX_STYLE} data-testid="masking-sandbox-outbound">
                  {result.maskedOutbound || '—'}
                </pre>
              </Col>
              <Col xs={24} lg={12}>
                <Space style={{ justifyContent: 'space-between', width: '100%', marginBottom: 6 }}>
                  <Typography.Text strong>{c.sandboxInboundTitle}</Typography.Text>
                  <Button size="small" type="text" icon={<CopyOutlined />} onClick={() => onCopy(result.restoredInbound)}>
                    {c.sandboxCopyBtn}
                  </Button>
                </Space>
                <pre style={CODE_BOX_STYLE} data-testid="masking-sandbox-inbound">
                  {result.restoredInbound || '—'}
                </pre>
              </Col>
            </Row>
            <Table
              size="small"
              pagination={false}
              columns={statCols}
              dataSource={statRows}
              scroll={{ x: 460 }}
            />
          </Space>
        )}
      </Space>
    </Card>
  );
}

export default function LlmMaskingSandboxTab({ compact = false }: { compact?: boolean } = {}) {
  const { i18n } = useTranslation();
  const c = COPY[i18n.language?.toLowerCase().startsWith('en') ? 'en' : 'zh'];

  const [saved, setSaved] = useState<MaskingPolicyView | null>(null);
  const [draft, setDraft] = useState<UpdateMaskingPolicyPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  const loadPolicy = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await getLlmMaskingPolicy(signal);
      setSaved(data);
      setDraft(toPayload(data));
    } catch (err) {
      if (!isCancel(err)) setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void loadPolicy(ac.signal);
    return () => ac.abort();
  }, [loadPolicy]);

  const handleCopy = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (ok) message.success(c.copiedToast);
      else message.error(c.copyFailedToast);
    },
    [c.copiedToast, c.copyFailedToast],
  );

  const isDirty = useMemo(
    () => (saved && draft ? JSON.stringify(toPayload(saved)) !== JSON.stringify(draft) : false),
    [saved, draft],
  );

  const handleSave = async () => {
    if (!draft) return;
    const err = validateGlossary(draft.customGlossary ?? [], c);
    if (err) {
      message.error(err);
      return;
    }
    setSaving(true);
    try {
      const updated = await updateLlmMaskingPolicy(draft);
      setSaved(updated);
      setDraft(toPayload(updated));
      message.success(c.savedToast);
    } catch (e) {
      showApiError(e);
    } finally {
      setSaving(false);
    }
  };

  if (loading && !draft) return <Skeleton active paragraph={{ rows: 8 }} />;
  if (loadError && !draft) {
    return <StateError error={loadError} title={c.loadFailed} onRetry={() => void loadPolicy()} />;
  }
  if (!draft || !saved) return null;

  const categoryRows = MASKING_CATEGORIES.map((cat) => ({
    key: cat,
    name: c.categories[cat].name,
    desc: c.categories[cat].desc,
    token: CATEGORY_TOKEN_HINT[cat],
    action: draft.categories[cat],
  }));

  const categoryCols: ColumnsType<(typeof categoryRows)[number]> = [
    {
      title: c.catColName,
      dataIndex: 'name',
      key: 'name',
      width: 170,
      render: (name: string, row) => (
        <Space size={6}>
          <Typography.Text strong>{name}</Typography.Text>
          <Tag color={ACTION_COLOR[row.action]} style={{ marginInlineEnd: 0 }}>
            {row.action}
          </Tag>
        </Space>
      ),
    },
    {
      title: c.catColToken,
      dataIndex: 'token',
      key: 'token',
      width: 165,
      render: (token: string) => (
        <Typography.Text code style={{ fontSize: 'var(--acf-font-xs)' }}>
          {token}
        </Typography.Text>
      ),
    },
    { title: c.catColDesc, dataIndex: 'desc', key: 'desc' },
    {
      title: c.catColAction,
      key: 'action',
      width: 260,
      render: (_, row) => (
        <Segmented<MaskingCategoryAction>
          size="small"
          value={row.action}
          options={MASKING_CATEGORY_ACTIONS.map((a) => ({ value: a, label: c.actionLabels[a] }))}
          onChange={(action) =>
            setDraft({ ...draft, categories: { ...draft.categories, [row.key]: action } })
          }
        />
      ),
    },
  ];

  const modeHint = draft.mode === 'warn' ? c.modeWarnHint : draft.mode === 'block' ? c.modeBlockHint : null;

  return (
    <Space
      orientation="vertical"
      size={compact ? 'small' : 'middle'}
      style={{ width: '100%' }}
      data-testid="llm-masking-policy-tab"
    >
      <Card
        size="small"
        title={
          <Space wrap>
            <SafetyCertificateOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <span>{c.policyTitle}</span>
            <Tag color={draft.enabled ? 'success' : 'default'}>
              {draft.enabled ? c.enabledOn : c.enabledOff}
            </Tag>
            {isDirty && <Tag color="warning">{c.unsaved}</Tag>}
          </Space>
        }
        extra={
          <Space wrap size="small">
            <FingerprintPill fingerprint={saved.policyFingerprint} label={c.fingerprintLabel} onCopy={handleCopy} />
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadPolicy()} loading={loading}>
              {c.reloadBtn}
            </Button>
            <Button
              size="small"
              icon={<UndoOutlined />}
              disabled={!isDirty}
              onClick={() => setDraft(toPayload(saved))}
            >
              {c.resetBtn}
            </Button>
            <Button
              type="primary"
              size="small"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={!isDirty}
              onClick={handleSave}
              data-testid="masking-policy-save"
            >
              {c.saveBtn}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text type="secondary">{c.policySubtitle}</Typography.Text>
          <Row gutter={[16, 12]} align="middle">
            <Col xs={24} sm={8} md={6}>
              <Space>
                <Typography.Text strong>{c.enabledLabel}</Typography.Text>
                <Switch
                  checked={draft.enabled}
                  onChange={(enabled) => setDraft({ ...draft, enabled })}
                  data-testid="masking-master-switch"
                />
              </Space>
            </Col>
            <Col xs={24} sm={16} md={12}>
              <Space wrap>
                <Typography.Text strong>{c.modeLabel}</Typography.Text>
                <Segmented<MaskingMode>
                  value={draft.mode}
                  options={MASKING_MODES.map((m) => ({ value: m, label: c.modeLabels[m] }))}
                  onChange={(mode) => setDraft({ ...draft, mode })}
                />
              </Space>
            </Col>
            <Col xs={24} md={6}>
              <Space>
                <Typography.Text strong>{c.maxReplLabel}</Typography.Text>
                <InputNumber
                  min={1}
                  max={2000}
                  value={draft.maxReplacementsPerRequest}
                  onChange={(val) =>
                    setDraft({ ...draft, maxReplacementsPerRequest: typeof val === 'number' ? val : 200 })
                  }
                  style={{ width: 96 }}
                />
              </Space>
            </Col>
          </Row>
          {modeHint && <Alert type="warning" showIcon title={modeHint} />}
        </Space>
      </Card>

      <Card size="small" title={c.catCardTitle}>
        <Table
          size="small"
          pagination={false}
          columns={categoryCols}
          dataSource={categoryRows}
          scroll={{ x: 760 }}
        />
      </Card>

      <GlossaryAndAllowlistSection draft={draft} c={c} onChange={setDraft} />
      <MaskingSandboxCard draft={draft} c={c} onCopy={handleCopy} />
    </Space>
  );
}
