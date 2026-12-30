/**
 * Wave 51 跨会话跟进待办（Follow-Up Todos）与有界会话自唤醒（Self-Wakes）工作台抽屉。
 *
 * 页签 1：待办跟进（按巡检/分组展示、勾选完成、30d 去重忽略、内联新增与一键交接数字员工至 `/workbench?starter=...`）；
 * 页签 2：定时自唤醒（计划列表、连续接力水位 `relayCount / 24`、1m..30d 调度表单、取消计划与接力复位）。
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Alert, Badge, Button, Checkbox, Drawer, Empty, Input, InputNumber,
  Popconfirm, Progress, Segmented, Select, Space, Spin, Tabs, Tag, Tooltip, Typography,
} from 'antd';
import {
  BellOutlined, CheckSquareOutlined, ClockCircleOutlined, CopyOutlined, DeleteOutlined,
  LinkOutlined, PlusOutlined, ReloadOutlined, RobotOutlined, SendOutlined,
  StopOutlined, SyncOutlined, UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate, type NavigateFunction } from 'react-router-dom';
import {
  cancelSessionWake, createFollowupTodo, dismissFollowupTodo, handoverFollowupTodo,
  listFollowupTodos, listSessionWakes, resetSessionWakeRelay, scheduleSessionWake,
  updateFollowupTodoStatus,
  type AgentFollowupAssigneeKind, type AgentFollowupSkipReason,
  type AgentFollowupTodoListResponse, type AgentFollowupTodoStatus, type AgentFollowupTodoView,
  type AgentSessionWakeListResponse, type AgentSessionWakeStatus, type AgentSessionWakeView,
  type HandoverAgentFollowupTodoResponse,
} from '../../api/agentFollowups';
import { useIsMobile } from '../../hooks/useIsMobile';
import { employeeWorkbenchHash } from '../../routes/workbench-employee-link';
import { copyText } from '../../utils/clipboard';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;
type BiFn = (zh: string, en: string) => string;
type DrawerTabKey = 'todos' | 'wakes';
type DelayUnit = 'm' | 'h' | 'd';

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_WAKE_MINUTES = 30 * 24 * 60;
const UNIT_MUL: Record<DelayUnit, number> = { m: 1, h: 60, d: 1440 };
const WAKE_PRESETS = [
  { label: '1m', min: 1 }, { label: '15m', min: 15 }, { label: '1h', min: 60 },
  { label: '6h', min: 360 }, { label: '1d', min: 1440 }, { label: '7d', min: 10080 }, { label: '30d', min: 43200 },
] as const;

const TODO_COLOR: Record<AgentFollowupTodoStatus, string> = { open: 'blue', handed_over: 'purple', done: 'green', dismissed: 'default' };
const WAKE_COLOR: Record<AgentSessionWakeStatus, string> = { scheduled: 'processing', fired: 'success', cancelled: 'default', blocked_cap: 'warning', failed: 'error' };
const CARD: CSSProperties = { borderRadius: 'var(--acf-radius-md)', border: '1px solid var(--acf-color-border)', background: 'var(--acf-color-surface)', padding: '12px 14px' };
const PANEL: CSSProperties = { borderRadius: 'var(--acf-radius-md)', border: '1px solid var(--acf-color-border)', background: 'var(--acf-color-surface-raised)', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 };
const MONO: CSSProperties = { fontFamily: 'var(--acf-font-family-mono)' };
const TAG_TIGHT: CSSProperties = { marginInlineEnd: 0 };
const INFO_COUNT_BADGE_STYLE: CSSProperties = {
  backgroundColor: 'var(--acf-color-info-bg)',
  color: 'var(--acf-color-info-text)',
  boxShadow: '0 0 0 1px var(--acf-color-info-border) inset',
};

export interface FollowUpTodosDrawerProps {
  open: boolean;
  onClose: () => void;
  sessionId?: string | null;
  employeeId?: string | null;
  defaultTab?: DrawerTabKey;
  onHandover?: (result: HandoverAgentFollowupTodoResponse) => void;
}

function isSafeHttpsUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try { const u = new URL(raw); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; }
}

const shortId = (v: string | null | undefined) => (!v ? '—' : v.length > 13 ? `${v.slice(0, 8)}…${v.slice(-4)}` : v);

function skipReasonText(reason: AgentFollowupSkipReason | undefined, bi: BiFn): string {
  const map: Record<AgentFollowupSkipReason, [string, string]> = {
    already_open: ['已存在同去重键的打开态待办', 'An open todo with this dedupe key already exists'],
    suppressed_handed_over: ['命中 14 天交接去重抑制窗口', 'Suppressed by active 14d handover dedup window'],
    suppressed_dismissed: ['命中 30 天忽略去重抑制窗口', 'Suppressed by active 30d dismiss dedup window'],
    suppressed_completed: ['命中近期完成去重抑制窗口', 'Suppressed by recent completion dedup window'],
  };
  const pair = reason ? map[reason] : undefined;
  return pair ? bi(pair[0], pair[1]) : bi('命中去重策略，未重复创建', 'Skipped by deduplication policy');
}

function wakeCountdown(wakeAt: string, bi: BiFn): string {
  const mins = Math.round((new Date(wakeAt).getTime() - Date.now()) / 60000);
  if (Number.isNaN(mins)) return '';
  if (mins <= 0) return bi('已到点', 'Due');
  if (mins < 60) return bi(`${mins} 分钟后`, `in ${mins}m`);
  if (mins < 1440) return bi(`${Math.round(mins / 60)} 小时后`, `in ${Math.round(mins / 60)}h`);
  return bi(`${Math.round(mins / 1440)} 天后`, `in ${Math.round(mins / 1440)}d`);
}

function handoverUrl(res: HandoverAgentFollowupTodoResponse): string {
  const p = new URLSearchParams({ starter: res.prefillPrompt });
  const employeeId = res.employeeId?.trim();
  if (employeeId) {
    return `/workbench?${p.toString()}${employeeWorkbenchHash(employeeId)}`;
  }
  const sessionId = res.sessionId?.trim();
  if (sessionId) p.set('session', sessionId);
  return `/workbench?${p.toString()}`;
}

// ── Tab 1 Subcomponents ──────────────────────────────────────────────────────

function AddTodoInlineForm({ bi, sessionId, employeeId, onCreated, onCancel }: {
  bi: BiFn; sessionId?: string | null; employeeId?: string | null; onCreated: () => void; onCancel: () => void;
}) {
  const [title, setTitle] = useState('');
  const [groupTitle, setGroupTitle] = useState('General');
  const [assigneeKind, setAssigneeKind] = useState<AgentFollowupAssigneeKind>(employeeId ? 'employee' : 'user');
  const [detail, setDetail] = useState('');
  const [dedupeKey, setDedupeKey] = useState('');
  const [handoverPrompt, setHandoverPrompt] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle) { message.warning(bi('请输入待办标题', 'Please enter a todo title')); return; }
    const cleanLink = linkUrl.trim();
    if (cleanLink && !isSafeHttpsUrl(cleanLink)) {
      message.warning(bi('外链仅支持 https:// 协议且不得含凭据', 'Link URL must be https:// without credentials'));
      return;
    }
    setSubmitting(true);
    try {
      const res = await createFollowupTodo({
        title: cleanTitle, groupTitle: groupTitle.trim() || 'General', assigneeKind,
        employeeId: employeeId?.trim() || undefined, sessionId: sessionId?.trim() || undefined,
        detail: detail.trim() || undefined, dedupeKey: dedupeKey.trim() || undefined,
        handoverPrompt: handoverPrompt.trim() || undefined, linkUrl: cleanLink || undefined,
      });
      if (!res.created) {
        const until = res.suppressUntil ? ` (${formatDateTime(res.suppressUntil)})` : '';
        message.info(`${skipReasonText(res.skippedReason, bi)}${until}`);
      } else {
        message.success(bi('已新增跟进待办', 'Follow-up todo created'));
        onCreated();
      }
    } catch (err) {
      showApiError(err, bi('新增待办失败', 'Failed to create follow-up todo'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={PANEL} data-testid="add-followup-todo-form">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text strong style={{ fontSize: 13 }}>{bi('新增跨会话跟进待办', 'New Cross-Session Follow-Up Todo')}</Text>
        <Button size="small" type="text" onClick={onCancel}>{bi('收起', 'Hide')}</Button>
      </div>
      <Input placeholder={bi('待办标题（如：12 天内续签预发 TLS 证书）', 'Todo title (e.g. Renew staging TLS cert in 12d)')} value={title} maxLength={240} onChange={(e) => setTitle(e.target.value)} data-testid="followup-todo-title-input" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 8 }}>
        <Input placeholder={bi('巡检/分组名称（默认 General）', 'Patrol / group title (default General)')} value={groupTitle} maxLength={160} onChange={(e) => setGroupTitle(e.target.value)} />
        <Select<AgentFollowupAssigneeKind> value={assigneeKind} onChange={setAssigneeKind} options={[{ value: 'employee', label: bi('数字员工', 'Employee') }, { value: 'user', label: bi('人工跟进', 'User') }]} />
      </div>
      <Input.TextArea rows={2} placeholder={bi('补充细节与证据（可选）', 'Additional detail & evidence context (optional)')} value={detail} onChange={(e) => setDetail(e.target.value)} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Input placeholder={bi('去重键 dedupeKey（可选）', 'Dedupe key (optional)')} value={dedupeKey} maxLength={180} onChange={(e) => setDedupeKey(e.target.value)} />
        <Input placeholder="https://... (optional)" value={linkUrl} maxLength={512} onChange={(e) => setLinkUrl(e.target.value)} />
      </div>
      <Input.TextArea rows={2} placeholder={bi('交接预填提示词 handoverPrompt（仅预填，绝不自动发送）', 'Handover prefill prompt (prefilled only, never auto-sent)')} value={handoverPrompt} onChange={(e) => setHandoverPrompt(e.target.value)} />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <Button size="small" onClick={onCancel}>{bi('取消', 'Cancel')}</Button>
        <Button size="small" type="primary" loading={submitting} onClick={() => void handleSubmit()} data-testid="followup-todo-submit-btn">{bi('创建待办', 'Create Todo')}</Button>
      </div>
    </div>
  );
}

function TodoItemCard({ item, bi, busyId, dismissedUntil, onToggleDone, onHandover, onDismiss }: {
  item: AgentFollowupTodoView; bi: BiFn; busyId: string | null; dismissedUntil?: string | null;
  onToggleDone: (i: AgentFollowupTodoView) => void; onHandover: (i: AgentFollowupTodoView) => void; onDismiss: (i: AgentFollowupTodoView) => void;
}) {
  const isBusy = busyId === item.id;
  const isDone = item.status === 'done';
  const isDismissed = item.status === 'dismissed';
  const labels: Record<AgentFollowupTodoStatus, string> = {
    open: bi('待处理', 'Open'), handed_over: bi('已交接', 'Handed Over'), done: bi('已完成', 'Done'), dismissed: bi('已忽略', 'Dismissed'),
  };

  return (
    <div style={{ ...CARD, opacity: isDismissed ? 0.78 : 1 }} data-testid={`followup-todo-card-${item.id}`}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <Checkbox checked={isDone} disabled={isBusy || isDismissed} onChange={() => onToggleDone(item)} aria-label={bi(`切换待办完成状态：${item.title}`, `Toggle done: ${item.title}`)} style={{ marginTop: 2 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <Text strong delete={isDone || isDismissed} style={{ color: isDone || isDismissed ? 'var(--acf-color-text-secondary)' : 'var(--acf-color-text)' }}>{item.title}</Text>
            <Tag color={TODO_COLOR[item.status]} style={TAG_TIGHT}>{labels[item.status]}</Tag>
            <Tag icon={item.assigneeKind === 'employee' ? <RobotOutlined /> : <UserOutlined />} style={TAG_TIGHT}>
              {item.assigneeKind === 'employee' ? bi('数字员工', 'Employee') : bi('人工', 'User')}
            </Tag>
            {isDismissed && (
              <Tooltip title={dismissedUntil ? bi(`抑制截止：${formatDateTime(dismissedUntil)}`, `Suppressed until ${formatDateTime(dismissedUntil)}`) : bi('相同去重键在 30 天内不会重复提报', 'Same dedupe key suppressed for 30 days')}>
                <Tag color="volcano" data-testid="todo-dedup-30d-badge" style={TAG_TIGHT}>{bi('30d 去重抑制', '30d Dedup')}</Tag>
              </Tooltip>
            )}
            {item.status === 'handed_over' && <Tag color="geekblue" style={TAG_TIGHT}>{bi('14d 去重抑制', '14d Dedup')}</Tag>}
          </div>
          {item.detail && <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12, whiteSpace: 'pre-wrap' }}>{item.detail}</Text>}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 8 }}>
            {item.dedupeKey && <Text code style={{ fontSize: 11 }}>{item.dedupeKey}</Text>}
            {isSafeHttpsUrl(item.linkUrl) && (
              <a href={item.linkUrl!} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, color: 'var(--acf-color-link)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <LinkOutlined />{bi('查看链接', 'Open Link')}
              </a>
            )}
            <Text type="secondary" style={{ fontSize: 11 }}>{formatDateTime(item.createdAt)}</Text>
          </div>
          {!isDismissed && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
              <Button size="small" type="primary" ghost icon={<SendOutlined />} loading={isBusy} data-testid={`followup-handover-btn-${item.id}`} onClick={() => onHandover(item)}>
                {bi('交接给数字员工', 'Hand Over')}
              </Button>
              <Button
                size="small"
                danger
                type="text"
                icon={<DeleteOutlined />}
                disabled={isBusy}
                data-testid={`followup-dismiss-btn-${item.id}`}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: bi('忽略此待办？', 'Dismiss this todo?'),
                    description: bi('标记为已忽略并写入 30 天去重抑制窗口，避免巡检重复打扰。', 'Marks as dismissed with a 30-day dedup suppression window.'),
                    okText: bi('确认忽略 (30d)', 'Dismiss (30d)'),
                    cancelText: bi('取消', 'Cancel'),
                    event,
                  }).then((ok) => {
                    if (ok) onDismiss(item);
                  });
                }}
              >
                {bi('忽略 (30d 去重)', 'Dismiss (30d)')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TodosTabPane({
  bi, data, loading, statusFilter, assigneeFilter, onStatusFilterChange, onAssigneeFilterChange,
  sessionId, employeeId, onReload, onHandoverNavigate,
}: {
  bi: BiFn; data: AgentFollowupTodoListResponse | null; loading: boolean;
  statusFilter: AgentFollowupTodoStatus | 'all'; assigneeFilter: AgentFollowupAssigneeKind | 'all';
  onStatusFilterChange: (next: AgentFollowupTodoStatus | 'all') => void;
  onAssigneeFilterChange: (next: AgentFollowupAssigneeKind | 'all') => void;
  sessionId?: string | null; employeeId?: string | null; onReload: () => void;
  onHandoverNavigate: (res: HandoverAgentFollowupTodoResponse) => void;
}) {
  const [showAdd, setShowAdd] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dismissUntilById, setDismissUntilById] = useState<Record<string, string>>({});
  const c = data?.counts ?? { open: 0, done: 0, handed_over: 0, dismissed: 0 };
  const groups = data?.groups ?? [];

  const handleToggleDone = useCallback(async (item: AgentFollowupTodoView) => {
    setBusyId(item.id);
    try {
      const next: AgentFollowupTodoStatus = item.status === 'done' ? 'open' : 'done';
      await updateFollowupTodoStatus(item.id, { status: next });
      message.success(next === 'done' ? bi('已勾选完成', 'Marked as done') : bi('已恢复为待处理', 'Reopened todo'));
      onReload();
    } catch (err) { showApiError(err, bi('更新待办状态失败', 'Failed to update todo status')); } finally { setBusyId(null); }
  }, [bi, onReload]);

  const handleHandover = useCallback(async (item: AgentFollowupTodoView) => {
    setBusyId(item.id);
    try {
      const res = await handoverFollowupTodo(item.id, { employeeId: item.employeeId ?? employeeId ?? undefined });
      message.success(bi('已预填至工作台（未自动发送，已写入 14d 去重窗口）', 'Prefilled in Workbench (not auto-sent; 14d dedup window set)'));
      onReload();
      onHandoverNavigate(res);
    } catch (err) { showApiError(err, bi('交接待办失败', 'Failed to hand over todo')); } finally { setBusyId(null); }
  }, [bi, employeeId, onHandoverNavigate, onReload]);

  const handleDismiss = useCallback(async (item: AgentFollowupTodoView) => {
    setBusyId(item.id);
    try {
      const res = await dismissFollowupTodo(item.id);
      if (res.suppressUntil) setDismissUntilById((prev) => ({ ...prev, [item.id]: res.suppressUntil! }));
      const until = res.suppressUntil ? ` (${formatDateTime(res.suppressUntil)})` : '';
      message.success(bi(`已忽略待办并启用 30d 去重抑制${until}`, `Todo dismissed with 30d dedup suppression${until}`));
      onReload();
    } catch (err) { showApiError(err, bi('忽略待办失败', 'Failed to dismiss todo')); } finally { setBusyId(null); }
  }, [bi, onReload]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Segmented
          size="small"
          value={statusFilter}
          onChange={(v) => onStatusFilterChange(v as AgentFollowupTodoStatus | 'all')}
          options={[
            { value: 'all', label: `${bi('全部', 'All')} (${c.open + c.handed_over + c.done + c.dismissed})` },
            { value: 'open', label: `${bi('待处理', 'Open')} (${c.open})` },
            { value: 'handed_over', label: `${bi('已交接', 'Handed')} (${c.handed_over})` },
            { value: 'done', label: `${bi('已完成', 'Done')} (${c.done})` },
            { value: 'dismissed', label: `${bi('已忽略', 'Dismissed')} (${c.dismissed})` },
          ]}
        />
        <Space size={6}>
          <Select<AgentFollowupAssigneeKind | 'all'> size="small" style={{ width: 112 }} value={assigneeFilter} onChange={onAssigneeFilterChange} options={[{ value: 'all', label: bi('全部负责方', 'All Owners') }, { value: 'employee', label: bi('数字员工', 'Employee') }, { value: 'user', label: bi('人工跟进', 'User') }]} />
          <Button size="small" type="primary" icon={<PlusOutlined />} data-testid="toggle-add-todo-btn" onClick={() => setShowAdd((v) => !v)}>{bi('新增待办', 'Add Todo')}</Button>
        </Space>
      </div>
      {showAdd && <AddTodoInlineForm bi={bi} sessionId={sessionId} employeeId={employeeId} onCancel={() => setShowAdd(false)} onCreated={() => { setShowAdd(false); onReload(); }} />}
      {loading && !data ? <div style={{ textAlign: 'center', padding: '32px 0' }}><Spin /></div> : groups.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={bi('暂无符合条件的跨会话跟进待办', 'No follow-up todos matching current filters')} />
      ) : groups.map((group) => (
        <div key={group.groupTitle} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 2px 0' }}>
            <Text strong style={{ fontSize: 12, color: 'var(--acf-color-text-secondary)' }}>{group.groupTitle}</Text>
            <Badge count={group.count} style={INFO_COUNT_BADGE_STYLE} />
          </div>
          {group.items.map((item) => (
            <TodoItemCard key={item.id} item={item} bi={bi} busyId={busyId} dismissedUntil={dismissUntilById[item.id] ?? null} onToggleDone={(t) => void handleToggleDone(t)} onHandover={(t) => void handleHandover(t)} onDismiss={(t) => void handleDismiss(t)} />
          ))}
        </div>
      ))}
    </div>
  );
}

// ── Tab 2 Subcomponents: Self-Wakes ──────────────────────────────────────────

function ScheduleWakeForm({ bi, defaultSessionId, employeeId, onScheduled }: {
  bi: BiFn; defaultSessionId?: string | null; employeeId?: string | null; onScheduled: () => void;
}) {
  const [targetSessionId, setTargetSessionId] = useState(defaultSessionId ?? '');
  const [amount, setAmount] = useState<number>(15);
  const [unit, setUnit] = useState<DelayUnit>('m');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => { if (defaultSessionId) setTargetSessionId(defaultSessionId); }, [defaultSessionId]);

  const totalMinutes = Math.round((amount || 0) * UNIT_MUL[unit]);
  const outOfRange = totalMinutes < 1 || totalMinutes > MAX_WAKE_MINUTES;

  const applyPreset = (min: number) => {
    if (min % 1440 === 0) { setUnit('d'); setAmount(min / 1440); }
    else if (min % 60 === 0) { setUnit('h'); setAmount(min / 60); }
    else { setUnit('m'); setAmount(min); }
  };

  const handleSubmit = async () => {
    const sid = targetSessionId.trim();
    if (!UUID_RE.test(sid)) { message.warning(bi('请填写有效的目标会话 UUID', 'Please provide a valid target session UUID')); return; }
    if (outOfRange) { message.warning(bi('唤醒延迟必须落在 1 分钟至 30 天之间', 'Wake delay must be between 1m and 30d')); return; }
    const cleanNote = note.trim();
    if (!cleanNote) { message.warning(bi('请填写唤醒检查备忘', 'Please enter a wake check note')); return; }
    setSubmitting(true);
    try {
      await scheduleSessionWake({ sessionId: sid, employeeId: employeeId?.trim() || undefined, delayMinutes: totalMinutes, note: cleanNote });
      message.success(bi('已调度会话定时自唤醒', 'Session self-wake scheduled'));
      setNote('');
      onScheduled();
    } catch (err) { showApiError(err, bi('调度定时自唤醒失败', 'Failed to schedule session wake')); } finally { setSubmitting(false); }
  };

  return (
    <div style={PANEL} data-testid="schedule-wake-form">
      <Text strong style={{ fontSize: 13 }}>{bi('调度定时自唤醒（1 分钟 .. 30 天）', 'Schedule Self-Wake (1m .. 30d)')}</Text>
      <Input placeholder={bi('目标 Agent 会话 UUID', 'Target Agent Session UUID')} value={targetSessionId} onChange={(e) => setTargetSessionId(e.target.value)} style={{ ...MONO, fontSize: 12 }} data-testid="wake-session-id-input" />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {WAKE_PRESETS.map((p) => (
          <Button key={p.label} size="small" type={totalMinutes === p.min ? 'primary' : 'default'} ghost={totalMinutes === p.min} onClick={() => applyPreset(p.min)}>{p.label}</Button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <InputNumber min={1} max={unit === 'd' ? 30 : unit === 'h' ? 720 : MAX_WAKE_MINUTES} value={amount} onChange={(v) => setAmount(typeof v === 'number' ? v : 1)} style={{ width: 120 }} data-testid="wake-delay-amount-input" />
        <Select<DelayUnit> value={unit} onChange={setUnit} style={{ width: 110 }} options={[{ value: 'm', label: bi('分钟 (m)', 'Minutes') }, { value: 'h', label: bi('小时 (h)', 'Hours') }, { value: 'd', label: bi('天 (d)', 'Days') }]} />
        <Text type={outOfRange ? 'danger' : 'secondary'} style={{ fontSize: 12 }}>{outOfRange ? bi('超出 1m..30d 上下限', 'Must be within 1m..30d') : bi(`总计 ${totalMinutes} 分钟`, `Total ${totalMinutes}m`)}</Text>
      </div>
      <Input.TextArea rows={2} maxLength={2000} placeholder={bi('唤醒后需要检查的事项（如：核验预发发布是否零 5xx 告警）', 'What to check when woken up (e.g. verify zero 5xx after deploy)')} value={note} onChange={(e) => setNote(e.target.value)} data-testid="wake-note-input" />
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button size="small" type="primary" icon={<BellOutlined />} loading={submitting} disabled={outOfRange} onClick={() => void handleSubmit()} data-testid="schedule-wake-submit-btn">{bi('创建定时自唤醒', 'Schedule Wake')}</Button>
      </div>
    </div>
  );
}

function WakesTabPane({
  bi, data, loading, sessionId, employeeId, statusFilter, onlyCurrentSession,
  onStatusFilterChange, onOnlyCurrentSessionChange, onReload,
}: {
  bi: BiFn; data: AgentSessionWakeListResponse | null; loading: boolean;
  sessionId?: string | null; employeeId?: string | null;
  statusFilter: AgentSessionWakeStatus | 'all'; onlyCurrentSession: boolean;
  onStatusFilterChange: (next: AgentSessionWakeStatus | 'all') => void;
  onOnlyCurrentSessionChange: (next: boolean) => void; onReload: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const maxRelays = data?.maxWakeRelays ?? 24;
  const maxOpen = data?.maxOpenPerSession ?? 5;

  const scoped = useMemo(() => (sessionId ? items.filter((w) => w.sessionId === sessionId) : items), [items, sessionId]);
  const relayCount = useMemo(() => scoped.reduce((m, w) => Math.max(m, w.relayCount), 0), [scoped]);
  const scheduledCount = useMemo(() => scoped.filter((w) => w.status === 'scheduled').length, [scoped]);
  const relayPct = Math.min(100, Math.round((relayCount / Math.max(1, maxRelays)) * 100));
  const relayStroke = relayCount >= Math.floor(maxRelays * 0.85) ? 'var(--acf-color-danger)' : relayCount >= Math.floor(maxRelays * 0.65) ? 'var(--acf-color-warning)' : 'var(--acf-color-success)';

  const handleCancel = useCallback(async (wake: AgentSessionWakeView) => {
    setBusyId(wake.id);
    try { await cancelSessionWake(wake.id); message.success(bi('已取消定时自唤醒计划', 'Self-wake cancelled')); onReload(); }
    catch (err) { showApiError(err, bi('取消自唤醒失败', 'Failed to cancel wake')); } finally { setBusyId(null); }
  }, [bi, onReload]);

  const handleResetRelay = useCallback(async () => {
    if (!sessionId) return;
    setResetting(true);
    try { await resetSessionWakeRelay(sessionId); message.success(bi('已复位当前会话连续自唤醒接力计数', 'Relay streak reset')); onReload(); }
    catch (err) { showApiError(err, bi('复位接力计数失败', 'Failed to reset relay streak')); } finally { setResetting(false); }
  }, [bi, onReload, sessionId]);

  const labels: Record<AgentSessionWakeStatus, string> = {
    scheduled: bi('已排程', 'Scheduled'), fired: bi('已触发', 'Fired'), cancelled: bi('已取消', 'Cancelled'), blocked_cap: bi('达上限拦截', 'Capped'), failed: bi('失败', 'Failed'),
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={CARD} data-testid="wake-relay-cap-gauge">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <Space size={6}><SyncOutlined style={{ color: relayStroke }} /><Text strong style={{ fontSize: 13 }}>{bi('连续自唤醒接力水位', 'Self-Wake Relay Cap Gauge')}</Text></Space>
          <Space size={8}>
            <Tag color={relayCount >= maxRelays ? 'error' : 'blue'} style={{ ...TAG_TIGHT, ...MONO }}>{relayCount} / {maxRelays}</Tag>
            <Tag style={TAG_TIGHT}>{bi(`打开态 ${scheduledCount}/${maxOpen}`, `Open ${scheduledCount}/${maxOpen}`)}</Tag>
            {sessionId && relayCount > 0 && <Button size="small" loading={resetting} onClick={() => void handleResetRelay()} data-testid="reset-wake-relay-btn">{bi('复位接力', 'Reset Relay')}</Button>}
          </Space>
        </div>
        <Progress percent={relayPct} showInfo={false} strokeColor={relayStroke} size="small" />
        <Text type="secondary" style={{ fontSize: 11 }}>{bi(`单会话最多 ${maxOpen} 条待触发计划，连续自唤醒硬上限 ${maxRelays} 次；人工发送消息后复位。`, `Up to ${maxOpen} open wakes per session and hard cap of ${maxRelays} relays; resets on human reply.`)}</Text>
      </div>

      <ScheduleWakeForm bi={bi} defaultSessionId={sessionId} employeeId={employeeId} onScheduled={onReload} />

      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Segmented size="small" value={statusFilter} onChange={(v) => onStatusFilterChange(v as AgentSessionWakeStatus | 'all')} options={[{ value: 'all', label: bi('全部', 'All') }, { value: 'scheduled', label: bi('已排程', 'Scheduled') }, { value: 'fired', label: bi('已触发', 'Fired') }, { value: 'cancelled', label: bi('已取消', 'Cancelled') }, { value: 'blocked_cap', label: bi('达上限', 'Capped') }]} />
        {sessionId && <Checkbox checked={onlyCurrentSession} onChange={(e) => onOnlyCurrentSessionChange(e.target.checked)}><Text style={{ fontSize: 12 }}>{bi('仅当前会话', 'Current session only')}</Text></Checkbox>}
      </div>

      {loading && !data ? <div style={{ textAlign: 'center', padding: '28px 0' }}><Spin /></div> : items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={bi('暂无定时自唤醒计划', 'No scheduled self-wakes')} />
      ) : items.map((w) => (
        <div key={w.id} style={CARD} data-testid={`wake-card-${w.id}`}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
            <Space wrap size={6}>
              <Tag color={WAKE_COLOR[w.status]} style={TAG_TIGHT}>{labels[w.status]}</Tag>
              <Tag icon={<ClockCircleOutlined />} style={TAG_TIGHT}>{formatDateTime(w.wakeAt)}{w.status === 'scheduled' ? ` · ${wakeCountdown(w.wakeAt, bi)}` : ''}</Tag>
              <Tag style={{ ...TAG_TIGHT, ...MONO }}>{bi('接力', 'Relay')} {w.relayCount}/{maxRelays}</Tag>
            </Space>
            {w.status === 'scheduled' && (
              <Popconfirm title={bi('取消此自唤醒计划？', 'Cancel this scheduled wake?')} okText={bi('取消计划', 'Cancel Wake')} cancelText={bi('保留', 'Keep')} onConfirm={() => void handleCancel(w)}>
                <Button size="small" danger type="text" icon={<StopOutlined />} loading={busyId === w.id} data-testid={`cancel-wake-btn-${w.id}`}>{bi('取消', 'Cancel')}</Button>
              </Popconfirm>
            )}
          </div>
          <Text style={{ display: 'block', marginTop: 8, whiteSpace: 'pre-wrap', fontSize: 13 }}>{w.note}</Text>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 8 }}>
            <Tooltip title={bi('复制会话 ID', 'Copy session ID')}>
              <Button size="small" type="text" icon={<CopyOutlined />} style={{ ...MONO, paddingInline: 4, fontSize: 11 }} onClick={() => { void copyText(w.sessionId); message.success(bi('已复制会话 ID', 'Session ID copied')); }}>{shortId(w.sessionId)}</Button>
            </Tooltip>
            {w.firedAt && <Text type="secondary" style={{ fontSize: 11 }}>{bi('触发于', 'Fired')} {formatDateTime(w.firedAt)}</Text>}
          </div>
          {w.errorMessage && <Alert type="warning" showIcon title={w.errorMessage} style={{ marginTop: 8 }} />}
        </div>
      ))}
    </div>
  );
}

// ── Main Drawer + Router Bridge ──────────────────────────────────────────────

function FollowUpRouterBridge({ children }: { children: (navigate: NavigateFunction) => ReactNode }) {
  const navigate = useNavigate();
  return <>{children(navigate)}</>;
}

function FollowUpTodosDrawerInner({
  open, onClose, sessionId = null, employeeId = null, defaultTab = 'todos', onHandover, navigate,
}: FollowUpTodosDrawerProps & { navigate: NavigateFunction | null }) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const bi: BiFn = useCallback((zh, en) => (isEn ? en : zh), [isEn]);
  const isMobile = useIsMobile();

  const [activeTab, setActiveTab] = useState<DrawerTabKey>(defaultTab);
  const [todoStatusFilter, setTodoStatusFilter] = useState<AgentFollowupTodoStatus | 'all'>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<AgentFollowupAssigneeKind | 'all'>('all');
  const [wakeStatusFilter, setWakeStatusFilter] = useState<AgentSessionWakeStatus | 'all'>('all');
  const [onlyCurrentSession, setOnlyCurrentSession] = useState<boolean>(Boolean(sessionId));
  const [todosData, setTodosData] = useState<AgentFollowupTodoListResponse | null>(null);
  const [todosLoading, setTodosLoading] = useState(false);
  const [wakesData, setWakesData] = useState<AgentSessionWakeListResponse | null>(null);
  const [wakesLoading, setWakesLoading] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => { if (open) setActiveTab(defaultTab); }, [defaultTab, open]);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    setTodosLoading(true);
    void listFollowupTodos({ grouped: true, status: todoStatusFilter === 'all' ? undefined : todoStatusFilter, assigneeKind: assigneeFilter === 'all' ? undefined : assigneeFilter, limit: 100 }, ctrl.signal)
      .then((res) => { if (!ctrl.signal.aborted) setTodosData(res); })
      .catch((err) => { if (!ctrl.signal.aborted) showApiError(err, bi('加载跟进待办失败', 'Failed to load follow-up todos')); })
      .finally(() => { if (!ctrl.signal.aborted) setTodosLoading(false); });
    return () => ctrl.abort();
  }, [assigneeFilter, bi, open, reloadSeq, todoStatusFilter]);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    setWakesLoading(true);
    void listSessionWakes({ sessionId: onlyCurrentSession && sessionId ? sessionId : undefined, status: wakeStatusFilter === 'all' ? undefined : wakeStatusFilter, limit: 100 }, ctrl.signal)
      .then((res) => { if (!ctrl.signal.aborted) setWakesData(res); })
      .catch((err) => { if (!ctrl.signal.aborted) showApiError(err, bi('加载定时自唤醒失败', 'Failed to load session wakes')); })
      .finally(() => { if (!ctrl.signal.aborted) setWakesLoading(false); });
    return () => ctrl.abort();
  }, [bi, onlyCurrentSession, open, reloadSeq, sessionId, wakeStatusFilter]);

  const handleReload = useCallback(() => setReloadSeq((n) => n + 1), []);
  const handleHandoverNavigate = useCallback((res: HandoverAgentFollowupTodoResponse) => {
    onHandover?.(res);
    onClose();
    const url = handoverUrl(res);
    if (navigate) navigate(url); else if (typeof window !== 'undefined') window.location.assign(url);
  }, [navigate, onClose, onHandover]);

  const openTodoCount = todosData?.counts.open ?? 0;
  const scheduledWakeCount = (wakesData?.items ?? []).filter((w) => w.status === 'scheduled').length;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? '100%' : 620}
      destroyOnHidden={false}
      title={<Space size={8}><CheckSquareOutlined style={{ color: 'var(--acf-color-primary)' }} /><span>{bi('跨会话待办跟进与定时自唤醒', 'Follow-Up Todos & Session Self-Wakes')}</span></Space>}
      extra={<Button size="small" icon={<ReloadOutlined />} onClick={handleReload} loading={todosLoading || wakesLoading}>{bi('刷新', 'Refresh')}</Button>}
      styles={{ body: { paddingTop: 8 } }}
    >
      <Tabs
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as DrawerTabKey)}
        items={[
          {
            key: 'todos',
            label: <Space size={6}><CheckSquareOutlined /><span>{bi('待办跟进', 'Follow-Up Todos')}</span>{openTodoCount > 0 && <Badge count={openTodoCount} size="small" style={INFO_COUNT_BADGE_STYLE} />}</Space>,
            children: <TodosTabPane bi={bi} data={todosData} loading={todosLoading} statusFilter={todoStatusFilter} assigneeFilter={assigneeFilter} onStatusFilterChange={setTodoStatusFilter} onAssigneeFilterChange={setAssigneeFilter} sessionId={sessionId} employeeId={employeeId} onReload={handleReload} onHandoverNavigate={handleHandoverNavigate} />,
          },
          {
            key: 'wakes',
            label: <Space size={6}><BellOutlined /><span>{bi('定时自唤醒', 'Self-Wakes')}</span>{scheduledWakeCount > 0 && <Badge count={scheduledWakeCount} size="small" style={INFO_COUNT_BADGE_STYLE} />}</Space>,
            children: <WakesTabPane bi={bi} data={wakesData} loading={wakesLoading} sessionId={sessionId} employeeId={employeeId} statusFilter={wakeStatusFilter} onlyCurrentSession={onlyCurrentSession} onStatusFilterChange={setWakeStatusFilter} onOnlyCurrentSessionChange={setOnlyCurrentSession} onReload={handleReload} />,
          },
        ]}
      />
    </Drawer>
  );
}

export default function FollowUpTodosDrawer(props: FollowUpTodosDrawerProps) {
  const inRouter = useInRouterContext();
  return inRouter
    ? <FollowUpRouterBridge>{(navigate) => <FollowUpTodosDrawerInner {...props} navigate={navigate} />}</FollowUpRouterBridge>
    : <FollowUpTodosDrawerInner {...props} navigate={null} />;
}
