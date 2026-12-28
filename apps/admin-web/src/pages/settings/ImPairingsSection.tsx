import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Alert, Badge, Button, Empty, Form, Input, InputNumber, Modal, Popconfirm,
  Select, Space, Table, Tag, Tooltip, Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined, ClockCircleOutlined, CloseCircleOutlined, CopyOutlined,
  DisconnectOutlined, KeyOutlined, PlusOutlined, ReloadOutlined,
  SafetyCertificateOutlined, UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import '../../i18n';
import {
  IM_PAIRING_LIST_DEFAULT_LIMIT, IM_PAIRING_LIST_STATUS_FILTERS, IM_PAIRING_PLATFORMS,
  approveImPairing, denyImPairing, issueImPairing, listImBindings, listImPairings, revokeImBinding,
  type ImIdentityBindingView, type ImPairingListStatusFilter, type ImPairingPlatform,
  type ImPairingRequestView, type ImPairingStatus, type IssueImPairingResponse,
} from '../../api/imPairings';
import { projectsApi, type ProjectRole, type ProjectViewRow } from '../../api/projects';
import { usersApi, type User } from '../../api/users';
import StateError from '../../components/StateError';
import { copyText } from '../../utils/clipboard';
import { isFormValidationError, showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;
const PROJECT_ROLES: readonly ProjectRole[] = ['viewer', 'editor', 'admin'];
const EXPIRING_SOON_SEC = 120;

const PLATFORM_COLORS: Record<ImPairingPlatform, string> = {
  feishu: 'blue', wecom: 'cyan', dingtalk: 'geekblue', slack: 'purple',
};
const STATUS_COLORS: Record<ImPairingStatus, string> = {
  pending: 'processing', approved: 'success', denied: 'error', expired: 'default',
};
const TONE_TOKEN: Record<'normal' | 'soon' | 'expired', string> = {
  normal: 'info', soon: 'warning', expired: 'danger',
};

const CARD_STYLE: CSSProperties = {
  padding: '14px 16px', borderRadius: 'var(--acf-radius-md)',
  background: 'var(--acf-color-surface)', border: '1px solid var(--acf-color-border)',
};
const SUBTLE_STYLE: CSSProperties = {
  padding: '12px 16px', borderRadius: 'var(--acf-radius-md)',
  background: 'var(--acf-color-surface-raised)', border: '1px solid var(--acf-color-border)',
};
const CODE_PILL_STYLE: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px',
  borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface-raised)',
  border: '1px solid var(--acf-color-border-strong)', fontFamily: 'var(--acf-font-family-mono)',
  fontSize: 'var(--acf-font-md)', fontWeight: 700, letterSpacing: '0.08em', color: 'var(--acf-color-text)',
};
const PILL_TRANSITION =
  'border-color var(--acf-dur-fast) var(--acf-ease), background-color var(--acf-dur-fast) var(--acf-ease), color var(--acf-dur-fast) var(--acf-ease)';
const FLEX_BETWEEN: CSSProperties = {
  display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10,
};

function countdownStyle(tone: 'normal' | 'soon' | 'expired'): CSSProperties {
  const k = TONE_TOKEN[tone];
  return {
    display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px',
    borderRadius: 'var(--acf-radius-sm)', fontFamily: 'var(--acf-font-family-mono)',
    fontSize: 'var(--acf-font-xs)', fontWeight: 600,
    background: `var(--acf-color-${k}-bg)`, border: `1px solid var(--acf-color-${k}-border)`,
    color: `var(--acf-color-${k}-text)`,
  };
}

function pillStyle(active: boolean): CSSProperties {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 12px',
    borderRadius: 999, fontSize: 'var(--acf-font-sm)', cursor: 'pointer', transition: PILL_TRANSITION,
    fontWeight: active ? 600 : 500,
    border: active ? '1px solid var(--acf-color-accent-line)' : '1px solid var(--acf-color-border)',
    background: active ? 'var(--acf-color-accent-soft)' : 'var(--acf-color-surface)',
    color: active ? 'var(--acf-color-primary)' : 'var(--acf-color-text-secondary)',
  };
}

/** 中英双语文案元组表（单源维护，保证中英齐平且无需改动集中词典）。 */
const DICT = {
  headerTitle: ['IM 身份自服务配对审批与即时撤销', 'IM Self-Service Pairing Approval & Instant Revocation'],
  headerDesc: [
    '审核未绑定 IM 发送方提交的 10 分钟一次性配对码，一键原子绑定平台账号，或随时即时撤销已有绑定。',
    'Review 10-minute one-time pairing codes from unbound IM senders, bind to a platform account in one click, or instantly revoke existing bindings.',
  ],
  issueBtn: ['签发测试配对码', 'Issue Pairing Code'],
  refresh: ['刷新', 'Refresh'],
  allPlatforms: ['全部平台', 'All Platforms'],
  status_pending: ['待审批', 'Pending'],
  status_approved: ['已通过', 'Approved'],
  status_denied: ['已拒绝', 'Denied'],
  status_expired: ['已过期', 'Expired'],
  status_all: ['全部', 'All'],
  plat_feishu: ['飞书', 'Feishu'],
  plat_wecom: ['企业微信', 'WeCom'],
  plat_dingtalk: ['钉钉', 'DingTalk'],
  plat_slack: ['Slack', 'Slack'],
  role_viewer: ['只读 viewer', 'Viewer'],
  role_editor: ['编辑 editor', 'Editor'],
  role_admin: ['管理 admin', 'Admin'],
  countdownPrefix: ['剩余', 'Expires in'],
  expiredNow: ['已超时', 'Expired'],
  channelPrefix: ['通道', 'Channel'],
  createdPrefix: ['提交于', 'Requested'],
  userPh: ['选择要绑定的平台用户', 'Select platform user to bind'],
  userIdPh: ['输入目标用户 ID（正整数）', 'Target user ID (integer)'],
  userDisabled: ['（已停用）', ' (Disabled)'],
  projectPh: ['可选项目（默认平台级）', 'Optional project (platform-wide)'],
  rolePh: ['可选项目角色', 'Optional project role'],
  notePh: ['可选审批/拒绝备注（≤ 500 字）', 'Optional note (max 500 chars)'],
  approveBtn: ['一键通过绑定', 'Approve & Bind'],
  denyBtn: ['拒绝', 'Deny'],
  denyConfirmTitle: ['确认拒绝该配对请求？', 'Deny this pairing request?'],
  denyConfirmDesc: ['拒绝后该配对码立即失效，发送方需重新申请配对码。', 'This code becomes invalid immediately and the sender must request a new one.'],
  denyConfirmOk: ['确认拒绝', 'Deny Request'],
  cancel: ['取消', 'Cancel'],
  needUser: ['请先选择要绑定的平台用户', 'Please select a target platform user first'],
  toastApproved: ['已通过并完成 IM 身份绑定', 'Pairing approved and IM identity bound'],
  toastDenied: ['已拒绝该配对请求', 'Pairing request denied'],
  toastRevoked: ['已即时撤销该 IM 身份绑定', 'IM identity binding revoked immediately'],
  toastCopied: ['已复制到剪贴板', 'Copied to clipboard'],
  toastCopyFailed: ['复制失败，请手动复制', 'Copy failed, please copy manually'],
  toastIssued: ['配对码已签发', 'Pairing code issued'],
  toastIssuedReused: ['已复用同发送方未过期的有效配对码', 'Reused active unexpired pairing code for this sender'],
  errLoadPairings: ['加载 IM 配对请求失败', 'Failed to load IM pairing requests'],
  errLoadBindings: ['加载已绑定 IM 身份失败', 'Failed to load active IM identity bindings'],
  errApprove: ['审批绑定失败', 'Failed to approve pairing'],
  errDeny: ['拒绝配对失败', 'Failed to deny pairing'],
  errRevoke: ['撤销绑定失败', 'Failed to revoke IM binding'],
  errIssue: ['签发配对码失败', 'Failed to issue pairing code'],
  emptyPending: ['当前没有待审批的 IM 配对请求。', 'No pending IM pairing requests right now.'],
  emptyHistory: ['当前筛选条件下暂无配对记录。', 'No pairing records match the current filter.'],
  switchAll: ['查看全部记录', 'View All Records'],
  colCode: ['配对码', 'Code'],
  colPlatform: ['平台', 'Platform'],
  colSender: ['IM 发送方', 'IM Sender'],
  colStatus: ['状态', 'Status'],
  colTargetUser: ['绑定用户', 'Bound User'],
  colReview: ['审批备注 / 时间', 'Note / Reviewed At'],
  colAction: ['操作', 'Action'],
  bindingsTitle: ['已生效 IM 身份绑定 · 即时撤销', 'Active IM Identity Bindings · Instant Revocation'],
  bindingsDesc: ['撤销后该外部发送方立即失去入站身份映射，下次需重新配对。', 'Revocation takes effect immediately; the sender must re-pair to regain access.'],
  bindingsEmpty: ['当前平台筛选下暂无已绑定的 IM 身份。', 'No active IM identity bindings under this platform filter.'],
  colScope: ['项目归属与角色', 'Project Scope & Role'],
  colVerified: ['校验状态', 'Verified'],
  colBoundAt: ['绑定时间', 'Bound At'],
  platformWide: ['平台级绑定', 'Platform-wide'],
  verifiedYes: ['已验证', 'Verified'],
  verifiedNo: ['未验证', 'Unverified'],
  revokeBtn: ['即时撤销', 'Revoke'],
  revokeTitle: ['确认立即撤销此 IM 身份绑定？', 'Revoke this IM identity binding now?'],
  revokeDesc: ['撤销后立即生效，该 IM 发送方将无法继续以绑定身份执行操作。', 'Access is revoked immediately and this external sender must pair again.'],
  revokeOk: ['立即撤销', 'Revoke Now'],
  issueTitle: ['签发 IM 测试配对码', 'Issue Test IM Pairing Code'],
  issueSubmit: ['生成配对码', 'Issue Code'],
  issueClose: ['关闭', 'Close'],
  fieldPlatform: ['IM 平台', 'IM Platform'],
  fieldSenderId: ['外部发送方 ID', 'External Sender ID'],
  fieldSenderIdPh: ['例如：ou_a1b2c3d4e5', 'e.g. ou_a1b2c3d4e5'],
  fieldSenderIdReq: ['请输入外部发送方 ID', 'Please enter an external sender ID'],
  fieldDisplay: ['发送方展示名（可选）', 'Sender Display Name (Optional)'],
  fieldDisplayPh: ['例如：张三（财务部）', 'e.g. Alice (Finance)'],
  fieldChannel: ['来源群聊 / 通道 ID（可选）', 'Channel / Chat ID (Optional)'],
  fieldChannelPh: ['例如：oc_finance_team', 'e.g. oc_finance_team'],
  issuedCodeLabel: ['一次性配对码', 'One-Time Pairing Code'],
  issuedReused: ['幂等复用', 'Reused'],
  issuedFresh: ['新签发', 'New Code'],
  issuedReplyLabel: ['零 LLM 成本回复文案（可直接发给发送方）', 'Zero-LLM Reply Text (ready to send back to IM sender)'],
  copyReply: ['复制回复文案', 'Copy Reply'],
} as const;

type DictKey = keyof typeof DICT;
type Picker = (k: DictKey) => string;

function makePicker(isEn: boolean): Picker {
  const idx = isEn ? 1 : 0;
  return (k) => DICT[k][idx];
}

function formatRemaining(expiresAt: string, nowMs: number) {
  const sec = Math.max(0, Math.floor((Date.parse(expiresAt) - nowMs) / 1000));
  const mins = String(Math.floor(sec / 60)).padStart(2, '0');
  const rem = String(sec % 60).padStart(2, '0');
  const tone: 'normal' | 'soon' | 'expired' =
    sec === 0 ? 'expired' : sec <= EXPIRING_SOON_SEC ? 'soon' : 'normal';
  return { sec, label: `${mins}:${rem}`, tone };
}

function bindingKey(platform: ImPairingPlatform, senderId: string): string {
  return `${platform}::${senderId}`;
}

function renderUserText(userId: number | null, userMap: Map<number, User>) {
  if (userId === null) return <Text type="secondary">—</Text>;
  const found = userMap.get(userId);
  return found ? <Text>{`${found.username} (#${userId})`}</Text> : <Text code>{`#${userId}`}</Text>;
}

function renderCopyableText(value: string, onCopy: (text: string) => void, bold = false) {
  return (
    <Space size={4}>
      <Text code style={{ fontFamily: 'var(--acf-font-family-mono)', fontWeight: bold ? 600 : 400 }}>
        {value}
      </Text>
      <Button type="text" size="small" icon={<CopyOutlined />} onClick={() => onCopy(value)} aria-label={value} />
    </Space>
  );
}

function renderRevokeAction(
  binding: ImIdentityBindingView,
  pick: Picker,
  revokingId: string | null,
  onRevoke: (binding: ImIdentityBindingView) => Promise<void>,
) {
  return (
    <Popconfirm
      title={pick('revokeTitle')} description={pick('revokeDesc')}
      okText={pick('revokeOk')} cancelText={pick('cancel')}
      okButtonProps={{ danger: true, loading: revokingId === binding.id }}
      onConfirm={() => onRevoke(binding)}
    >
      <Button type="link" size="small" danger icon={<DisconnectOutlined />} loading={revokingId === binding.id}>
        {pick('revokeBtn')}
      </Button>
    </Popconfirm>
  );
}

interface PendingCardProps {
  item: ImPairingRequestView;
  nowMs: number;
  pick: Picker;
  users: User[];
  projects: ProjectViewRow[];
  onCopy: (text: string) => void;
  onApprove: (
    item: ImPairingRequestView,
    payload: { targetUserId: number; projectId?: string; projectRole?: ProjectRole; note?: string },
  ) => Promise<void>;
  onDeny: (item: ImPairingRequestView, note?: string) => Promise<void>;
}

function PendingPairingCard({
  item, nowMs, pick, users, projects, onCopy, onApprove, onDeny,
}: PendingCardProps) {
  const [targetUserId, setTargetUserId] = useState<number | undefined>();
  const [projectId, setProjectId] = useState<string | undefined>();
  const [projectRole, setProjectRole] = useState<ProjectRole | undefined>();
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState<'approve' | 'deny' | null>(null);

  const countdown = formatRemaining(item.expiresAt, nowMs);
  const expired = countdown.sec === 0;
  const locked = expired || submitting !== null;

  const userOptions = useMemo(
    () => users.map((u) => ({
      value: u.id,
      disabled: u.isActive === false,
      label: `${u.username} (#${u.id}) · ${u.email}${u.isActive === false ? pick('userDisabled') : ''}`,
    })),
    [pick, users],
  );
  const projectOptions = useMemo(() => projects.map((p) => ({ value: p.id, label: p.name })), [projects]);

  const handleApproveClick = async () => {
    if (!targetUserId || targetUserId < 1) {
      message.warning(pick('needUser'));
      return;
    }
    setSubmitting('approve');
    try { await onApprove(item, { targetUserId, projectId, projectRole, note }); } finally { setSubmitting(null); }
  };

  const handleDenyClick = async () => {
    setSubmitting('deny');
    try { await onDeny(item, note); } finally { setSubmitting(null); }
  };

  return (
    <div style={CARD_STYLE} data-testid={`im-pairing-card-${item.code}`}>
      <Space orientation="vertical" size={10} style={{ width: '100%' }}>
        <div style={FLEX_BETWEEN}>
          <Space wrap size={8}>
            <span style={CODE_PILL_STYLE}>
              <span>{item.code}</span>
              <Button
                type="text" size="small" icon={<CopyOutlined />} onClick={() => onCopy(item.code)}
                aria-label={item.code} style={{ padding: 0, width: 20, height: 20 }}
              />
            </span>
            <Tag color={PLATFORM_COLORS[item.platform]}>{pick(`plat_${item.platform}`)}</Tag>
            <span style={countdownStyle(countdown.tone)}>
              <ClockCircleOutlined />
              <span>{expired ? pick('expiredNow') : `${pick('countdownPrefix')} ${countdown.label}`}</span>
            </span>
          </Space>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
            {pick('createdPrefix')} {formatDateTime(item.createdAt)}
          </Text>
        </div>

        <Space wrap size={12} style={{ fontSize: 'var(--acf-font-sm)' }}>
          <Space size={6}>
            <UserOutlined style={{ color: 'var(--acf-color-text-secondary)' }} />
            <Text strong>{item.senderDisplay || item.externalSenderId}</Text>
            <Tooltip title={item.externalSenderId}>
              <Text code style={{ fontSize: 'var(--acf-font-xs)' }}>{item.externalSenderId}</Text>
            </Tooltip>
            <Button
              type="text" size="small" icon={<CopyOutlined />}
              onClick={() => onCopy(item.externalSenderId)} aria-label={item.externalSenderId}
            />
          </Space>
          {item.channelId ? (
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
              {pick('channelPrefix')}: <Text code>{item.channelId}</Text>
            </Text>
          ) : null}
        </Space>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 2 }}>
          {users.length > 0 ? (
            <Select<number>
              showSearch allowClear value={targetUserId} onChange={setTargetUserId}
              options={userOptions} optionFilterProp="label" placeholder={pick('userPh')}
              disabled={locked} style={{ minWidth: 230, flex: '1 1 230px' }}
            />
          ) : (
            <InputNumber
              min={1} precision={0} value={targetUserId} placeholder={pick('userIdPh')}
              onChange={(v) => setTargetUserId(typeof v === 'number' ? v : undefined)}
              disabled={locked} style={{ width: 200 }}
            />
          )}
          <Select<string>
            showSearch allowClear value={projectId} onChange={setProjectId}
            options={projectOptions} optionFilterProp="label" placeholder={pick('projectPh')}
            disabled={locked} style={{ width: 175 }}
          />
          <Select<ProjectRole>
            allowClear value={projectRole} onChange={setProjectRole}
            options={PROJECT_ROLES.map((r) => ({ value: r, label: pick(`role_${r}`) }))}
            placeholder={pick('rolePh')} disabled={locked} style={{ width: 135 }}
          />
          <Input
            value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} allowClear
            placeholder={pick('notePh')} disabled={locked} style={{ minWidth: 175, flex: '1 1 175px' }}
          />
          <Space size={8}>
            <Button
              type="primary" icon={<CheckCircleOutlined />}
              disabled={expired || !targetUserId} loading={submitting === 'approve'}
              onClick={() => void handleApproveClick()}
            >
              {pick('approveBtn')}
            </Button>
            <Popconfirm
              title={pick('denyConfirmTitle')} description={pick('denyConfirmDesc')}
              okText={pick('denyConfirmOk')} cancelText={pick('cancel')}
              okButtonProps={{ danger: true, loading: submitting === 'deny' }}
              onConfirm={() => handleDenyClick()}
            >
              <Button danger icon={<CloseCircleOutlined />} disabled={expired} loading={submitting === 'deny'}>
                {pick('denyBtn')}
              </Button>
            </Popconfirm>
          </Space>
        </div>
      </Space>
    </div>
  );
}

interface IssueFormValues {
  platform: ImPairingPlatform;
  externalSenderId: string;
  senderDisplay?: string;
  channelId?: string;
}

function IssuePairingModal({
  open, pick, defaultPlatform, onClose, onIssued, onCopy,
}: {
  open: boolean; pick: Picker; defaultPlatform: ImPairingPlatform;
  onClose: () => void; onIssued: () => void; onCopy: (text: string) => void;
}) {
  const [form] = Form.useForm<IssueFormValues>();
  const [issuing, setIssuing] = useState(false);
  const [result, setResult] = useState<IssueImPairingResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    form.setFieldsValue({ platform: defaultPlatform, externalSenderId: '', senderDisplay: '', channelId: '' });
  }, [defaultPlatform, form, open]);

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      setIssuing(true);
      const res = await issueImPairing(values);
      setResult(res);
      message.success(pick(res.reused ? 'toastIssuedReused' : 'toastIssued'));
      onIssued();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, pick('errIssue'));
    } finally {
      setIssuing(false);
    }
  };

  return (
    <Modal
      open={open} title={pick('issueTitle')} destroyOnHidden width={520} onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{pick('issueClose')}</Button>
          <Button type="primary" loading={issuing} onClick={() => void handleSubmit()}>{pick('issueSubmit')}</Button>
        </Space>
      }
    >
      <Form<IssueFormValues> form={form} layout="vertical">
        <Form.Item name="platform" label={pick('fieldPlatform')} rules={[{ required: true }]}>
          <Select options={IM_PAIRING_PLATFORMS.map((p) => ({ value: p, label: pick(`plat_${p}`) }))} />
        </Form.Item>
        <Form.Item
          name="externalSenderId" label={pick('fieldSenderId')}
          rules={[{ required: true, whitespace: true, message: pick('fieldSenderIdReq') }, { max: 128 }]}
        >
          <Input placeholder={pick('fieldSenderIdPh')} maxLength={128} />
        </Form.Item>
        <Form.Item name="senderDisplay" label={pick('fieldDisplay')} rules={[{ max: 255 }]}>
          <Input placeholder={pick('fieldDisplayPh')} maxLength={255} />
        </Form.Item>
        <Form.Item name="channelId" label={pick('fieldChannel')} rules={[{ max: 255 }]}>
          <Input placeholder={pick('fieldChannelPh')} maxLength={255} />
        </Form.Item>
      </Form>
      {result ? (
        <div style={SUBTLE_STYLE} data-testid="im-pairing-issued-result">
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <Space wrap size={8}>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{pick('issuedCodeLabel')}:</Text>
              <span style={CODE_PILL_STYLE}>
                <span>{result.pairing.code}</span>
                <Button
                  type="text" size="small" icon={<CopyOutlined />} onClick={() => onCopy(result.pairing.code)}
                  aria-label={result.pairing.code} style={{ padding: 0, width: 20, height: 20 }}
                />
              </span>
              <Tag color={result.reused ? 'gold' : 'success'}>{pick(result.reused ? 'issuedReused' : 'issuedFresh')}</Tag>
            </Space>
            <div>
              <div style={FLEX_BETWEEN}>
                <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{pick('issuedReplyLabel')}</Text>
                <Button type="link" size="small" icon={<CopyOutlined />} onClick={() => onCopy(result.replyText)}>
                  {pick('copyReply')}
                </Button>
              </div>
              <Text style={{ display: 'block', marginTop: 4, fontSize: 'var(--acf-font-xs)', color: 'var(--acf-color-text)' }}>
                {result.replyText}
              </Text>
            </div>
          </Space>
        </div>
      ) : null}
    </Modal>
  );
}

function buildHistoryColumns(
  pick: Picker, userMap: Map<number, User>, activeBindingMap: Map<string, ImIdentityBindingView>,
  revokingId: string | null, onCopy: (text: string) => void, onRevoke: (b: ImIdentityBindingView) => Promise<void>,
): ColumnsType<ImPairingRequestView> {
  return [
    { title: pick('colCode'), dataIndex: 'code', key: 'code', width: 150, render: (c: string) => renderCopyableText(c, onCopy, true) },
    { title: pick('colPlatform'), dataIndex: 'platform', key: 'platform', width: 105, render: (p: ImPairingPlatform) => <Tag color={PLATFORM_COLORS[p]}>{pick(`plat_${p}`)}</Tag> },
    {
      title: pick('colSender'), key: 'sender', width: 220,
      render: (_, r) => (
        <Space orientation="vertical" size={0}>
          <Text strong>{r.senderDisplay || r.externalSenderId}</Text>
          <Text type="secondary" code style={{ fontSize: 'var(--acf-font-xs)' }}>{r.externalSenderId}</Text>
        </Space>
      ),
    },
    { title: pick('colStatus'), dataIndex: 'status', key: 'status', width: 100, render: (s: ImPairingStatus) => <Tag color={STATUS_COLORS[s]}>{pick(`status_${s}`)}</Tag> },
    { title: pick('colTargetUser'), dataIndex: 'targetUserId', key: 'targetUserId', width: 160, render: (uid: number | null) => renderUserText(uid, userMap) },
    {
      title: pick('colReview'), key: 'review', width: 220,
      render: (_, r) => (
        <Space orientation="vertical" size={0}>
          <Text>{r.reviewNote || '—'}</Text>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{formatDateTime(r.reviewedAt || r.expiresAt)}</Text>
        </Space>
      ),
    },
    {
      title: pick('colAction'), key: 'action', width: 110,
      render: (_, r) => {
        const active = activeBindingMap.get(bindingKey(r.platform, r.externalSenderId));
        return r.status === 'approved' && active ? renderRevokeAction(active, pick, revokingId, onRevoke) : <Text type="secondary">—</Text>;
      },
    },
  ];
}

function buildBindingColumns(
  pick: Picker, userMap: Map<number, User>, projectNameMap: Map<string, string>,
  revokingId: string | null, onCopy: (text: string) => void, onRevoke: (b: ImIdentityBindingView) => Promise<void>,
): ColumnsType<ImIdentityBindingView> {
  return [
    { title: pick('colPlatform'), dataIndex: 'platform', key: 'platform', width: 105, render: (p: ImPairingPlatform) => <Tag color={PLATFORM_COLORS[p]}>{pick(`plat_${p}`)}</Tag> },
    { title: pick('colSender'), dataIndex: 'imSenderId', key: 'imSenderId', width: 210, render: (s: string) => renderCopyableText(s, onCopy) },
    { title: pick('colTargetUser'), dataIndex: 'platformUserId', key: 'platformUserId', width: 170, render: (uid: number | null) => renderUserText(uid, userMap) },
    {
      title: pick('colScope'), key: 'scope', width: 210,
      render: (_, b) => {
        const projectName = b.projectId ? projectNameMap.get(b.projectId) || b.projectId : null;
        return (
          <Space wrap size={4}>
            <Tag>{projectName || pick('platformWide')}</Tag>
            {b.projectRole ? <Tag color="blue">{pick(`role_${b.projectRole}`)}</Tag> : null}
          </Space>
        );
      },
    },
    { title: pick('colVerified'), dataIndex: 'verified', key: 'verified', width: 100, render: (v: boolean) => <Tag color={v ? 'success' : 'default'}>{pick(v ? 'verifiedYes' : 'verifiedNo')}</Tag> },
    { title: pick('colBoundAt'), dataIndex: 'updatedAt', key: 'updatedAt', width: 175, render: (ts: string) => <Text type="secondary">{formatDateTime(ts)}</Text> },
    { title: pick('colAction'), key: 'revoke', width: 120, fixed: 'right', render: (_, b) => renderRevokeAction(b, pick, revokingId, onRevoke) },
  ];
}

function ActiveBindingsPanel({
  pick, totalLabel, loading, error, bindings, columns, onRetry,
}: {
  pick: Picker; totalLabel: (n: number) => string; loading: boolean; error: unknown;
  bindings: ImIdentityBindingView[]; columns: ColumnsType<ImIdentityBindingView>; onRetry: () => void;
}) {
  return (
    <div style={CARD_STYLE} data-testid="im-active-bindings-panel">
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <div style={FLEX_BETWEEN}>
          <Space orientation="vertical" size={0}>
            <Text strong>{pick('bindingsTitle')}</Text>
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{pick('bindingsDesc')}</Text>
          </Space>
          <Tag>{totalLabel(bindings.length)}</Tag>
        </div>
        {error ? (
          <StateError error={error} title={pick('errLoadBindings')} onRetry={onRetry} />
        ) : (
          <Table<ImIdentityBindingView>
            rowKey="id" size="small" loading={loading} columns={columns} dataSource={bindings}
            scroll={{ x: 940 }} pagination={{ pageSize: 8, showTotal: totalLabel }}
            locale={{ emptyText: <Empty description={pick('bindingsEmpty')} /> }}
          />
        )}
      </Space>
    </div>
  );
}

export interface ImPairingsSectionProps {
  onPendingCountChange?: (count: number) => void;
}

export function ImPairingsSection({ onPendingCountChange }: ImPairingsSectionProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const pick = useMemo(() => makePicker(isEn), [isEn]);

  const [statusFilter, setStatusFilter] = useState<ImPairingListStatusFilter>('pending');
  const [platformFilter, setPlatformFilter] = useState<ImPairingPlatform | 'all'>('all');
  const [pairings, setPairings] = useState<ImPairingRequestView[]>([]);
  const [expiredMarked, setExpiredMarked] = useState(0);
  const [pairingsLoading, setPairingsLoading] = useState(false);
  const [pairingsError, setPairingsError] = useState<unknown>(null);

  const [bindings, setBindings] = useState<ImIdentityBindingView[]>([]);
  const [bindingsLoading, setBindingsLoading] = useState(false);
  const [bindingsError, setBindingsError] = useState<unknown>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [users, setUsers] = useState<User[]>([]);
  const [projects, setProjects] = useState<ProjectViewRow[]>([]);
  const [issueOpen, setIssueOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const totalLabel = useCallback((n: number) => (isEn ? `${n} total` : `共 ${n} 条`), [isEn]);

  const handleCopy = useCallback(
    (value: string) => {
      void copyText(value).then((ok) => {
        if (ok) message.success(pick('toastCopied'));
        else message.error(pick('toastCopyFailed'));
      });
    },
    [pick],
  );

  const fetchPairings = useCallback(
    async (signal?: AbortSignal) => {
      setPairingsLoading(true);
      setPairingsError(null);
      try {
        const res = await listImPairings(
          { status: statusFilter, platform: platformFilter === 'all' ? undefined : platformFilter, limit: IM_PAIRING_LIST_DEFAULT_LIMIT },
          signal,
        );
        if (signal?.aborted) return;
        const items = res.items ?? [];
        setPairings(items);
        setExpiredMarked(res.expiredMarked ?? 0);
        setNowMs(Date.now());
        if (statusFilter === 'pending' && platformFilter === 'all') onPendingCountChange?.(res.total ?? items.length);
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setPairingsError(err);
          showApiError(err, pick('errLoadPairings'));
        }
      } finally {
        if (!signal?.aborted) setPairingsLoading(false);
      }
    },
    [onPendingCountChange, pick, platformFilter, statusFilter],
  );

  const fetchBindings = useCallback(
    async (signal?: AbortSignal) => {
      setBindingsLoading(true);
      setBindingsError(null);
      try {
        const rows = await listImBindings(signal);
        if (!signal?.aborted) setBindings(Array.isArray(rows) ? rows : []);
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setBindingsError(err);
          showApiError(err, pick('errLoadBindings'));
        }
      } finally {
        if (!signal?.aborted) setBindingsLoading(false);
      }
    },
    [pick],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchPairings(controller.signal);
    return () => controller.abort();
  }, [fetchPairings]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchBindings(controller.signal);
    usersApi.listAll(controller.signal).then((rows) => { if (!controller.signal.aborted) setUsers(rows); }).catch(() => undefined);
    projectsApi.list(controller.signal).then((rows) => { if (!controller.signal.aborted) setProjects(Array.isArray(rows) ? rows : []); }).catch(() => undefined);
    return () => controller.abort();
  }, [fetchBindings]);

  const hasLivePending = useMemo(
    () => pairings.some((p) => p.status === 'pending' && Date.parse(p.expiresAt) > nowMs),
    [nowMs, pairings],
  );

  useEffect(() => {
    if (!hasLivePending) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLivePending]);

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const projectNameMap = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const activeBindingMap = useMemo(() => new Map(bindings.map((b) => [bindingKey(b.platform, b.imSenderId), b])), [bindings]);
  const filteredBindings = useMemo(() => (platformFilter === 'all' ? bindings : bindings.filter((b) => b.platform === platformFilter)), [bindings, platformFilter]);
  const pendingItems = useMemo(() => pairings.filter((p) => p.status === 'pending'), [pairings]);
  const historyItems = useMemo(() => pairings.filter((p) => p.status !== 'pending'), [pairings]);

  const refreshAll = useCallback(() => { void fetchPairings(); void fetchBindings(); }, [fetchBindings, fetchPairings]);

  const handleApprove = async (
    item: ImPairingRequestView,
    payload: { targetUserId: number; projectId?: string; projectRole?: ProjectRole; note?: string },
  ) => {
    try {
      await approveImPairing(item.code, payload);
      message.success(pick('toastApproved'));
      refreshAll();
    } catch (err: unknown) {
      showApiError(err, pick('errApprove'));
    }
  };

  const handleDeny = async (item: ImPairingRequestView, note?: string) => {
    try {
      await denyImPairing(item.code, { note });
      message.success(pick('toastDenied'));
      void fetchPairings();
    } catch (err: unknown) {
      showApiError(err, pick('errDeny'));
    }
  };

  const handleRevoke = useCallback(
    async (binding: ImIdentityBindingView) => {
      setRevokingId(binding.id);
      try {
        await revokeImBinding(binding.id);
        message.success(pick('toastRevoked'));
        setBindings((prev) => prev.filter((row) => row.id !== binding.id));
      } catch (err: unknown) {
        showApiError(err, pick('errRevoke'));
      } finally {
        setRevokingId(null);
      }
    },
    [pick],
  );

  const historyColumns = useMemo(
    () => buildHistoryColumns(pick, userMap, activeBindingMap, revokingId, handleCopy, handleRevoke),
    [activeBindingMap, handleCopy, handleRevoke, pick, revokingId, userMap],
  );
  const bindingColumns = useMemo(
    () => buildBindingColumns(pick, userMap, projectNameMap, revokingId, handleCopy, handleRevoke),
    [handleCopy, handleRevoke, pick, projectNameMap, revokingId, userMap],
  );

  const expiredAlertText = isEn
    ? `Auto-marked ${expiredMarked} timed-out pending request(s) as expired`
    : `本次已自动将 ${expiredMarked} 条超时待审批记录收敛为已过期`;

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="im-pairings-section">
      <div style={SUBTLE_STYLE}>
        <div style={FLEX_BETWEEN}>
          <Space orientation="vertical" size={2}>
            <Space size={6}>
              <SafetyCertificateOutlined style={{ color: 'var(--acf-color-primary)' }} />
              <Text strong>{pick('headerTitle')}</Text>
            </Space>
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{pick('headerDesc')}</Text>
          </Space>
          <Space wrap size={8}>
            <Button icon={<ReloadOutlined />} loading={pairingsLoading || bindingsLoading} onClick={refreshAll}>
              {pick('refresh')}
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setIssueOpen(true)}>
              {pick('issueBtn')}
            </Button>
          </Space>
        </div>
      </div>

      <div style={FLEX_BETWEEN}>
        <Space wrap size={6} role="tablist" aria-label={pick('colStatus')}>
          {IM_PAIRING_LIST_STATUS_FILTERS.map((status) => {
            const active = statusFilter === status;
            return (
              <button
                key={status} type="button" role="tab" aria-selected={active}
                onClick={() => setStatusFilter(status)} style={pillStyle(active)}
              >
                <span>{pick(`status_${status}`)}</span>
                {status === 'pending' && active && pendingItems.length > 0 ? <Badge count={pendingItems.length} size="small" /> : null}
              </button>
            );
          })}
        </Space>
        <Select<ImPairingPlatform | 'all'>
          value={platformFilter} onChange={setPlatformFilter} style={{ width: 150 }}
          options={[
            { value: 'all', label: pick('allPlatforms') },
            ...IM_PAIRING_PLATFORMS.map((p) => ({ value: p, label: pick(`plat_${p}`) })),
          ]}
        />
      </div>

      {expiredMarked > 0 ? <Alert type="info" showIcon title={expiredAlertText} /> : null}
      {pairingsError ? <StateError error={pairingsError} title={pick('errLoadPairings')} onRetry={() => void fetchPairings()} /> : null}

      {!pairingsError && pendingItems.length > 0 ? (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {pendingItems.map((item) => (
            <PendingPairingCard
              key={item.id} item={item} nowMs={nowMs} pick={pick} users={users} projects={projects}
              onCopy={handleCopy} onApprove={handleApprove} onDeny={handleDeny}
            />
          ))}
        </Space>
      ) : null}

      {!pairingsLoading && !pairingsError && statusFilter === 'pending' && pendingItems.length === 0 ? (
        <div style={CARD_STYLE}>
          <Empty description={pick('emptyPending')}>
            <Space>
              <Button icon={<KeyOutlined />} type="primary" onClick={() => setIssueOpen(true)}>{pick('issueBtn')}</Button>
              <Button onClick={() => setStatusFilter('all')}>{pick('switchAll')}</Button>
            </Space>
          </Empty>
        </div>
      ) : null}

      {!pairingsError && (statusFilter !== 'pending' || historyItems.length > 0) ? (
        <Table<ImPairingRequestView>
          rowKey="id" size="middle" loading={pairingsLoading} columns={historyColumns}
          dataSource={historyItems} scroll={{ x: 960 }}
          pagination={{ pageSize: 10, showSizeChanger: true, showTotal: totalLabel }}
          locale={{ emptyText: <Empty description={pick('emptyHistory')} /> }}
        />
      ) : null}

      <ActiveBindingsPanel
        pick={pick} totalLabel={totalLabel} loading={bindingsLoading} error={bindingsError}
        bindings={filteredBindings} columns={bindingColumns} onRetry={() => void fetchBindings()}
      />

      <IssuePairingModal
        open={issueOpen} pick={pick}
        defaultPlatform={platformFilter === 'all' ? IM_PAIRING_PLATFORMS[0] : platformFilter}
        onClose={() => setIssueOpen(false)} onIssued={() => void fetchPairings()} onCopy={handleCopy}
      />
    </Space>
  );
}

export default ImPairingsSection;
