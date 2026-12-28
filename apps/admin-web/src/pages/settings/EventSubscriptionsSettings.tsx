import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { Card,
  Button,
  Space,
  Tag,
  Modal,
  Form,
  Input,
  Select,
  Switch,
  Typography,
  Alert,
  Popconfirm,
  Divider,
  Tooltip,
  Skeleton,
  Tabs } from 'antd';
import { message } from '../../utils/toast';
// MODAL-01：命令式 Modal.* 从 utils/modal 取（吃暗色主题 + i18n locale）；<Modal> JSX 仍用 antd。
import { Modal as confirmModal } from '../../utils/modal';
import {
  PlusOutlined, BellOutlined, DeleteOutlined, ThunderboltOutlined,
  EditOutlined,
} from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  eventSubscriptionsApi,
  EVENT_TYPE_OPTIONS,
  EventSubscription,
  EventSubscriptionCreateResult,
  EventSubscriptionDeadLetter,
} from '../../api/event-subscriptions';
import type { ColumnsType } from 'antd/es/table';
import { showApiError, isFormValidationError } from '../../utils/error';
// UX-04：统一剪贴板封装（返回是否**真正**复制成功）。
import { copyText } from '../../utils/clipboard';
// D-P2-09（设计审计 2026-09-22）：时间格式化统一走 formatDateTime（与全站同源）。
import { formatDateTime } from '../../utils/timeFormat';
import { useTranslation } from 'react-i18next';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../../i18n';
import PageSkeleton from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
// SUB-SCOPE-01：新建订阅收紧为 ADMIN-only（后端 @Roles）。前端据此隐藏入口，
// 避免非管理员点了才吃 403（与 ApiKeysSettings / 设置页其他 Tab 同款「不可见或禁用」先例）。
import { useAuthStore, isAdminUser } from '../../store/auth';
import { SubscriptionsTable, DeadLetterTable } from './EventSubscriptionsMobileList';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useListTableCompact } from '../task-list/useListTableCompact';
import { omitColumns } from './tableColumns';

const { Text, Paragraph } = Typography;

const SubscriptionHealthPanel = lazy(() => import('./SubscriptionHealthPanel'));

/**
 * FEAT-15: 设置区「事件订阅」Tab——webhook 出站事件订阅管理（FEAT-07）。
 * 订阅列表（事件类型/URL/enabled 开关/失败统计）+ 新建/编辑 Modal（URL 校验、
 * secret 说明：留空=服务端代生成、创建响应一次性回显展示）+ 删除确认；
 * 死信列表段（只读，按订阅展开）+ replay 按钮（确认后调 replay，成功删行、
 * 失败保留并展示 error）。
 * 形态对齐 ApiKeysSettings（AUTH-03 先例：React Query + 创建 Modal + 一次性回显弹窗）。
 */

const URL_PATTERN = /^https?:\/\/[^\s]+$/;

/** 事件订阅回调 URL 的长度上限（对齐后端 CreateEventSubscriptionDto 的 @MaxLength(2048)）。 */
export const WEBHOOK_URL_MAX_LENGTH = 2048;

/**
 * F-9（UIAUDIT P3-2）：回调 URL 前端校验对齐后端 @IsUrl。
 *
 * 旧规则只有 `URL_PATTERN`（`/^https?:\/\/[^\s]+$/`），放行 `https://!!!` 这类
 * @IsUrl 必拒的串 → 提交后裸 400。这里补一层 WHATWG 解析（`new URL()` 抛错即拒，
 * 拦住 host 缺失/结构垃圾），再加 host 至少含一个字母/数字的形状检查
 * （`https://!!!` 能过 new URL——`!` 是合法 host 码点，但不是合法域名）。
 * SSRF 深校验仍由后端 assertSafeHttpUrl 承担，前端只做「别让明显非法的串
 * 走到网络」的形状闸门。
 * 导出供测试（subscriptionFailureStats 同款约定）。
 */
export function isValidWebhookUrl(value: string | undefined | null): boolean {
  if (!value || !URL_PATTERN.test(value)) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    // host 非空且至少含一个字母/数字（排除 `!!!`、`..` 这类纯符号 host）
    return parsed.hostname.length > 0 && /[a-zA-Z0-9]/.test(parsed.hostname);
  } catch {
    return false;
  }
}

/** 失败统计列纯函数（导出供测试）：连续失败 >0 展示红色统计，否则健康。 */
export function subscriptionFailureStats(
  sub: EventSubscription,
  t: import('i18next').TFunction = ((k) => k) as import('i18next').TFunction,
): {
  label: string;
  color: string;
  detail: string | null;
} {
  if (sub.consecutiveFailures > 0) {
    return {
      label: t('eventSub.stats.failures', { count: sub.consecutiveFailures }),
      color: 'red',
      detail: sub.lastFailureError ?? sub.lastFailureAt ?? null,
    };
  }
  return { label: t('eventSub.stats.healthy'), color: 'green', detail: null };
}

/** 事件类型值 → 短标签（未知事件名原样展示——契约只增不改，容忍新事件）。 */
function eventTypeLabel(v: string): string {
  const found = EVENT_TYPE_OPTIONS.find((o) => o.value === v);
  return found ? found.value : v;
}

/**
 * 死信订阅切换按钮的 host 文案：列表来自后端，系统级订阅可能由配置/迁移写入，
 * url 未必经过前端/后端 @IsUrl 校验。无条件 new URL() 在畸形 url 上抛
 * Invalid URL ⇒ 整页挂载失败；解析失败原样回显，便于用户识别并编辑。
 */
function subscriptionHostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** 事件目录 i18n key：Select 选项 label 走翻译，未知值原样兜底。 */
const EVENT_TYPE_T_KEY: Record<string, string> = {
  'execution.completed': 'eventSub.eventType.executionCompleted',
  'execution.failed': 'eventSub.eventType.executionFailed',
  'execution.killed': 'eventSub.eventType.executionKilled',
  'executor.offline': 'eventSub.eventType.executorOffline',
  'executor.online': 'eventSub.eventType.executorOnline',
  'deployment.completed': 'eventSub.eventType.deploymentCompleted',
  'agent.session.finished': 'eventSub.eventType.agentSessionFinished',
  'agent.session.escalated': 'eventSub.eventType.agentSessionEscalated',
  'orchestration.node.run.completed':
    'eventSub.eventType.orchestrationNodeRunCompleted',
  'orchestration.run.finished': 'eventSub.eventType.orchestrationRunFinished',
  'orchestration.gate.decided': 'eventSub.eventType.orchestrationGateDecided',
  'orchestration.merge.decided': 'eventSub.eventType.orchestrationMergeDecided',
  'orchestration.task.completed':
    'eventSub.eventType.orchestrationTaskCompleted',
};

function eventTypeLabelKey(v: string): string {
  return EVENT_TYPE_T_KEY[v] ?? v;
}

function CreateResultModal(props: {
  result: EventSubscriptionCreateResult | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const { t } = useTranslation();
  if (!props.result) return null;
  const secret = props.result.generatedSecret;
  return (
    <Modal
      open
      title={t('eventSub.createResult.title')}
      onCancel={props.onClose}
      footer={[
        <Button key="copy" icon={undefined} onClick={async () => {
          if (secret) {
            // UX-04（本轮体验审查）：此前无 await/无 catch，**无条件**置
            // 「已复制」——webhook secret 同样只在此弹窗展示一次，假成功会
            // 让用户带着空剪贴板离开。
            const ok = await copyText(secret);
            if (ok) {
              setCopied(true);
            } else {
              message.error(t('eventSub.createResult.copyFail'));
            }
          }
        }}>
          {copied ? t('eventSub.createResult.copied') : t('eventSub.apiKey.copy')}
        </Button>,
        <Button key="ok" type="primary" onClick={props.onClose}>{t('eventSub.createResult.saved')}</Button>,
      ]}
    >
      {secret ? (
        <>
          <Alert
            type="warning"
            showIcon
            title={t('eventSub.createResult.alertTitle')}
            description={t('eventSub.createResult.alertDesc')}
            style={{ marginBottom: 16 }}
          />
          <Paragraph code copyable={false} style={{ wordBreak: 'break-all' }} data-testid="generated-secret">
            {secret}
          </Paragraph>
        </>
      ) : (
        <Alert type="success" showIcon title={t('eventSub.createResult.title')} style={{ marginBottom: 16 }} />
      )}
      <Space>
        <Text type="secondary">{t('eventSub.createResult.urlLabel')}</Text>
        <Text code>{props.result.subscription.url}</Text>
      </Space>
    </Modal>
  );
}

/** 死信列表段：按订阅逐个拉取（属主/ADMIN 契约），只读 + replay。 */
function DeadLetterSection({
  subscriptions,
  canManage,
}: {
  subscriptions: EventSubscription[];
  canManage: (sub: EventSubscription) => boolean;
}) {
  const qc = useQueryClient();
  const { t } = useTranslation();
  // AR-389-01：<1440 死信表收掉尝试次数/时间两列（860→610），移动端卡片用全列。
  const isMobile = useIsMobile();
  const isCompactTable = useListTableCompact() && !isMobile;
  // 默认展开第一个订阅；订阅列表异步到达前用兜底 effect 补设（useState 初值
  // 只在首渲染求值一次，列表后到时恒 null → 查询 enabled=false 永不拉取）。
  const [expandedId, setExpandedId] = useState<string | null>(null);
  useEffect(() => {
    if (!expandedId && subscriptions.length > 0) setExpandedId(subscriptions[0].id);
  }, [expandedId, subscriptions]);
  const [replayingId, setReplayingId] = useState<string | null>(null);

  const { data: deadLetters, isLoading, error: deadLettersError, refetch: refetchDeadLetters } = useQuery({
    queryKey: ['event-dead-letters', expandedId],
    queryFn: ({ signal }) => eventSubscriptionsApi.listDeadLetters(expandedId as string, 1, 20, signal),
    enabled: !!expandedId,
  });

  const replayMut = useMutation({
    mutationFn: ({ subId, dlId }: { subId: string; dlId: string }) =>
      eventSubscriptionsApi.replayDeadLetter(subId, dlId),
    onSuccess: (res) => {
      if (res.ok) {
        message.success(t('eventSub.deadLetter.replaySuccess'));
      } else {
        message.error(t('eventSub.deadLetter.replayFail', { error: res.error ?? t('eventSub.unknownError') }));
      }
      qc.invalidateQueries({ queryKey: ['event-dead-letters'] });
      qc.invalidateQueries({ queryKey: ['event-subscriptions'] });
    },
    // UI-15：mutateAsync 的 rejection 已被 Modal.confirm onOk 消费（Promise 返回
    // 给确认弹窗），但为不依赖消费方形态，这里兜底 toast（双路径都有反馈）。
    onError: (err: unknown) => {
      showApiError(err, t('eventSub.deadLetter.replayReqFail'));
    },
  });

  const handleReplay = (subId: string, dl: EventSubscriptionDeadLetter) => {
    confirmModal.confirm({
      title: t('eventSub.deadLetter.replayConfirm'),
      content: t('eventSub.deadLetter.replayConfirmDesc'),
      okText: t('eventSub.deadLetter.replay'),
      cancelText: t('eventSub.cancel'),
      onOk: async () => {
        setReplayingId(dl.id);
        // UI-15：Modal.confirm onOk 返回的 Promise 会被确认弹层 await，
        // rejection 需有终点（onError 已 toast，这里吞掉防 unhandled rejection）。
        try {
          await replayMut.mutateAsync({ subId, dlId: dl.id });
        } catch {
          /* toast 已由 onError 呈现 */
        } finally {
          setReplayingId(null);
        }
      },
    });
  };

  const expandedSub = subscriptions.find((s) => s.id === expandedId) ?? null;
  const canReplayExpanded = expandedSub ? canManage(expandedSub) : false;

  const cols: ColumnsType<EventSubscriptionDeadLetter> = [
    { title: t('eventSub.deadLetter.col.event'), dataIndex: 'eventType', width: 180, render: (v: string) => <Tag>{eventTypeLabel(v)}</Tag> },
    {
      // 安全决策（audit-truncation）：payload **故意**保持 80 字截断，不加
      // ellipsis.tooltip 全文。后端 listDeadLetters 直返原始实体行、未脱敏，
      // data 可含 taskName / errorMessage / logHead / aiAnalysis 等用户与任务
      // 内容；且本组件没有死信详情入口可复用。全文 tooltip 会把这些内容挂到
      // 任意悬停上。反证测试见 event-subscriptions-settings.test.tsx。
      title: t('eventSub.deadLetter.col.payload'), dataIndex: 'payload', ellipsis: true, minWidth: 180,
      render: (v: Record<string, unknown>) => (
        // v 可能缺失（后端 JSON 序列化丢弃 undefined 字段）：旧写法
        // JSON.stringify(undefined) → undefined，紧接 .slice 抛 TypeError ⇒
        // 整页被路由错误边界替换。缺失时落安全占位，与下方时间列的 '—' 同口径。
        <Text code style={{ fontSize: 12 }}>{JSON.stringify(v)?.slice(0, 80) ?? '—'}</Text>
      ),
    },
    { title: t('eventSub.deadLetter.col.error'), dataIndex: 'error', ellipsis: true, minWidth: 160 },
    {
      // UI-09 第三轮：尝试次数/时间是次要列——窄屏隐藏（双端挂类，同上；
      // 事件/载荷/错误/重放操作保留，scroll.x 兜底）。
      title: t('eventSub.deadLetter.col.attempts'), dataIndex: 'attempts', width: 90,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
    },
    {
      title: t('eventSub.deadLetter.col.time'), dataIndex: 'createdAt', width: 160,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => (v ? formatDateTime(v) : '—'),
    },
    {
      title: t('eventSub.deadLetter.col.action'), key: 'action', width: 90, fixed: 'right' as const,
      render: (_: unknown, record: EventSubscriptionDeadLetter) => (
        <Button
          size="small"
          icon={<ThunderboltOutlined aria-hidden />}
          data-testid={`dead-letter-replay-${record.id}`}
          disabled={!canReplayExpanded}
          loading={replayingId === record.id}
          aria-busy={replayingId === record.id}
          onClick={() => expandedId && handleReplay(expandedId, record)}
        >
          {t('eventSub.deadLetter.replay')}
        </Button>
      ),
    },
  ];
  const visibleCols = isCompactTable ? omitColumns(cols, ['attempts', 'createdAt']) : cols;

  if (subscriptions.length === 0) return null;

  return (
    <>
      <Divider style={{ margin: '8px 0 16px' }} />
      <div style={{ marginBottom: 8 }}>
        <Space>
          <Text strong>{t('eventSub.deadLetter.sectionTitle')}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('eventSub.deadLetter.sectionDesc')}
          </Text>
        </Space>
      </div>
      <Space style={{ marginBottom: 8 }} wrap>
        {subscriptions.map((sub) => (
          <Button
            key={sub.id}
            size="small"
            type={expandedId === sub.id ? 'primary' : 'default'}
            onClick={() => setExpandedId(sub.id)}
          >
            {subscriptionHostLabel(sub.url)}
          </Button>
        ))}
      </Space>
      {/* UI-08 收尾：死信列表加载从裸 Spin 换成骨架行（与全站加载形态统一） */}
      {isLoading ? (
        <Skeleton active title={false} paragraph={{ rows: 3 }} />
      ) : deadLettersError ? (
        // UI-16：死信读请求失败 → 页内错误块（重试=refetch），不落「暂无死信」误导空态
        <StateError
          error={deadLettersError}
          title={t('eventSub.deadLetter.loadFail')}
          onRetry={() => { void refetchDeadLetters(); }}
        />
      ) : (
        <DeadLetterTable
          rows={deadLetters?.data ?? []}
          columns={visibleCols}
          loading={isLoading}
          emptyText={t('eventSub.deadLetter.empty')}
          scrollX={isCompactTable ? 610 : 860}
        />
      )}
    </>
  );
}

function SubscriptionFormModal(props: {
  open: boolean;
  editing: EventSubscription | null;
  onClose: () => void;
}) {
  const { open, editing, onClose } = props;
  const { t } = useTranslation();
  const [form] = Form.useForm<{
    url: string;
    eventTypes: string[];
    secret?: string;
    enabled: boolean;
  }>();

  const qc = useQueryClient();
  const createMut = useMutation({
    mutationFn: (values: { url: string; eventTypes: string[]; secret?: string }) =>
      eventSubscriptionsApi.create({
        url: values.url,
        eventTypes: values.eventTypes,
        ...(values.secret ? { secret: values.secret } : {}),
      }),
    onSuccess: (result) => {
      onClose();
      setCreated(result);
      qc.invalidateQueries({ queryKey: ['event-subscriptions'] });
    },
    // UI-15：创建失败反馈（Modal 保持打开由 handleOk 的 await 链路承担，
    // 这里补 toast 保证文案可见且不依赖调用形态）。
    onError: (err: unknown) => {
      showApiError(err, t('eventSub.createFail'));
    },
  });
  const [created, setCreated] = useState<EventSubscriptionCreateResult | null>(null);

  const updateMut = useMutation({
    mutationFn: ({ id, values }: { id: string; values: { url?: string; eventTypes?: string[]; secret?: string; enabled?: boolean } }) =>
      eventSubscriptionsApi.update(id, {
        ...(values.url ? { url: values.url } : {}),
        ...(values.eventTypes ? { eventTypes: values.eventTypes } : {}),
        ...(values.secret ? { secret: values.secret } : {}),
        ...(values.enabled !== undefined ? { enabled: values.enabled } : {}),
      }),
    onSuccess: () => {
      message.success(t('eventSub.updated'));
      onClose();
      qc.invalidateQueries({ queryKey: ['event-subscriptions'] });
    },
    // UI-15：更新失败反馈（SSRF 深校验 400 等后端文案经 getErrMsg 透出）
    onError: (err: unknown) => {
      showApiError(err, t('eventSub.updateFail'));
    },
  });

  // FORM-IDEM（audit-form-validate-race 残留）：confirmLoading={createMut.isPending}
  // 要到 await validateFields() 之后才置位 ⇒ 校验在途连点会各建一个订阅（一次性
  // secret 回显也跟着发两次）。同步 ref 锁在入口判定，外层 try/finally 覆盖
  // 「校验失败静默 return」与 mutateAsync 失败等所有提前 return。
  const submitLockRef = useRef(false);

  const handleOk = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    try {
      // 表单校验的 reject 不是请求错误（带 errorFields，antd 已自行标红）——
      // 裸 await 会让它变成**浮空 rejection**。与全仓既有写法一致
      // （TaskFormPage:620 / settings/index.tsx:655）：校验错误静默返回。
      let values: {
        url: string;
        eventTypes: string[];
        secret?: string;
        enabled: boolean;
      };
      try {
        values = await form.validateFields();
      } catch (err) {
        if (isFormValidationError(err)) return;
        throw err;
      }
      if (editing) {
        await updateMut.mutateAsync({ id: editing.id, values });
      } else {
        await createMut.mutateAsync(values);
        form.resetFields();
      }
    } finally {
      submitLockRef.current = false;
    }
  };

  return (
    <>
      <Modal
        open={open}
        title={editing ? t('eventSub.modal.edit') : t('eventSub.modal.createTitle')}
        okText={editing ? t('eventSub.modal.save') : t('eventSub.modal.createOk')}
        confirmLoading={createMut.isPending || updateMut.isPending}
        onCancel={onClose}
        onOk={handleOk}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          preserve={false}
          initialValues={editing
            ? { url: editing.url, eventTypes: editing.eventTypes, enabled: editing.enabled, secret: undefined }
            : { enabled: true }}
        >
          <Form.Item
            name="url"
            label={t('eventSub.field.url')}
            rules={[
              { required: true, message: t('eventSub.field.urlRequired') },
              // F-9：形状闸门对齐后端 @IsUrl（URL_PATTERN + WHATWG 解析 + host
              // 形状），`https://!!!` 这类串在提交前就被拦下而非裸 400。
              { validator: (_rule, value: string) =>
                  isValidWebhookUrl(value)
                    ? Promise.resolve()
                    : Promise.reject(new Error(t('eventSub.field.urlPattern'))) },
              // F-9：镜像后端 @MaxLength(2048)——此前前端无上限，超长串提交后裸 400。
              { max: WEBHOOK_URL_MAX_LENGTH, message: t('eventSub.field.urlMax') },
            ]}
            tooltip={t('eventSub.field.urlTooltip')}
          >
            <Input
              placeholder="https://ci.example.com/hooks"
              data-testid="sub-url-input"
              maxLength={WEBHOOK_URL_MAX_LENGTH}
              showCount={false}
            />
          </Form.Item>
          <Form.Item
            name="eventTypes"
            label={t('eventSub.field.eventTypes')}
            rules={[{ required: true, message: t('eventSub.field.eventTypesRequired') }]}
          >
            <Select
              mode="multiple"
              placeholder={t('eventSub.field.eventTypesPlaceholder')}
              options={EVENT_TYPE_OPTIONS.map((o) => ({ value: o.value, label: t(eventTypeLabelKey(o.value)) }))}
            />
          </Form.Item>
          <Form.Item
            name="secret"
            label={<>{t('eventSub.field.secret')} <Text type="secondary" style={{ fontSize: 12 }}>{t('eventSub.field.secretOptional')}</Text></>}
            rules={[{ min: 16, message: t('eventSub.field.secretMin') }]}
            tooltip={t('eventSub.field.secretTooltip')}
            extra={t('eventSub.field.secretExtra')}
          >
            <Input.Password
              placeholder={editing ? t('eventSub.field.secretEditPlaceholder') : t('eventSub.field.secretCreatePlaceholder')}
              autoComplete="new-password"
              data-testid="sub-secret-input"
            />
          </Form.Item>
          <Form.Item name="enabled" label={t('eventSub.field.enabled')} valuePropName="checked">
            <Switch data-testid="sub-enabled-switch" />
          </Form.Item>
        </Form>
      </Modal>
      <CreateResultModal result={created} onClose={() => setCreated(null)} />
    </>
  );
}

export default function EventSubscriptionsSettings() {
  const qc = useQueryClient();
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<EventSubscription | null>(null);
  // SUB-SCOPE-01：新建仅 ADMIN；已有行按后端 assertCanManage（ADMIN 或属主）
  // 收敛写控件。系统级订阅 userId=null 只有 ADMIN 可管理——普通用户保留只读展示，
  // 不再渲染必吃 403 的启停/编辑/删除/replay 操作。
  const currentUser = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(currentUser);
  const canManageSub = (sub: EventSubscription) =>
    isAdmin || (sub.userId != null && sub.userId === currentUser?.id);

  // UI-16：读请求失败要页内可见（此前失败只留空表，与「尚无订阅」不可区分）
  const { data: subscriptions = [], isLoading, error: subsError, refetch: refetchSubs } = useQuery({
    queryKey: ['event-subscriptions'],
    queryFn: ({ signal }) => eventSubscriptionsApi.list(signal),
  });

  const toggleMut = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      eventSubscriptionsApi.update(id, { enabled }),
    onSuccess: (_res, vars) => {
      message.success(vars.enabled ? t('eventSub.enabled') : t('eventSub.disabled'));
      qc.invalidateQueries({ queryKey: ['event-subscriptions'] });
    },
    // UI-15：开关切换失败反馈（Switch 会自动回弹，但失败原因仍需可见）
    onError: (err: unknown) => {
      showApiError(err, t('eventSub.updateStatusFail'));
    },
  });

  const removeMut = useMutation({
    mutationFn: (id: string) => eventSubscriptionsApi.remove(id),
    onSuccess: () => {
      message.success(t('eventSub.deleted'));
      qc.invalidateQueries({ queryKey: ['event-subscriptions'] });
    },
    // UI-15：删除失败反馈
    onError: (err: unknown) => {
      showApiError(err, t('eventSub.deleteFail'));
    },
  });

  const columns: ColumnsType<EventSubscription> = [
    {
      title: t('eventSub.col.eventTypes'), dataIndex: 'eventTypes', key: 'eventTypes',
      // UI 打磨：事件类型 Tag 群整排渲染在窄列会挤爆一行——折叠为前 3 个 + `+N`，
      // 其余项收进 Tooltip（值域目前 ≤6 个事件，N 随订阅而定；后端契约可增，故不写死）。
      render: (v: string[]) => {
        const list = v ?? [];
        const shown = list.slice(0, 3);
        const rest = list.slice(3);
        return (
          <Space size={4} wrap>
            {shown.map((et) => <Tag key={et} data-testid="sub-event-type">{eventTypeLabel(et)}</Tag>)}
            {rest.length > 0 && (
              <Tooltip title={rest.map((et) => eventTypeLabel(et)).join(t('common.listSep.comma'))}>
                <Tag data-testid="sub-event-type-more">+{rest.length}</Tag>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    { title: t('eventSub.col.url'), dataIndex: 'url', key: 'url', ellipsis: true, render: (v: string) => <Text code>{v}</Text> },
    {
      title: t('eventSub.col.enabled'), dataIndex: 'enabled', key: 'enabled', width: 80,
      render: (v: boolean, record: EventSubscription) => (
        <Switch
          checked={v}
          size="small"
          data-testid={`sub-enabled-${record.id}`}
          disabled={!canManageSub(record)}
          loading={toggleMut.isPending && toggleMut.variables?.id === record.id}
          onChange={(checked) => toggleMut.mutate({ id: record.id, enabled: checked })}
        />
      ),
    },
    {
      title: t('eventSub.col.deliveryStatus'), key: 'stats', width: 140,
      // UI-09 第三轮：投递状态是次要列——窄屏（≤768px）由媒体查询隐藏
      // （onHeaderCell/onCell 双端挂类，对齐 AppDeploymentPage 既有模式；断点与
      // index.css ui09 媒体查询同值）。事件类型/URL/开关/操作保留。
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
        render: (_: unknown, record: EventSubscription) => {
          const s = subscriptionFailureStats(record, t);
          return (
            <Tooltip title={s.detail ?? undefined}>
              <Tag color={s.color}>{s.label}</Tag>
            </Tooltip>
          );
        },
    },
    {
      title: t('eventSub.col.action'), key: 'action', width: 130,
      render: (_: unknown, record: EventSubscription) => (
        <Space size={4}>
          <Button
            size="small"
            icon={<EditOutlined aria-hidden />}
            data-testid={`sub-edit-${record.id}`}
            disabled={!canManageSub(record)}
            onClick={() => { setEditing(record); setFormOpen(true); }}
          >
            {t('eventSub.edit')}
          </Button>
          <Popconfirm
            title={t('eventSub.deleteConfirm')}
            description={t('eventSub.deleteConfirmDesc')}
            okText={t('eventSub.delete')}
            okButtonProps={{ danger: true }}
            onConfirm={() => removeMut.mutate(record.id)}
          >
            <Button size="small" danger icon={<DeleteOutlined aria-hidden />} data-testid={`sub-delete-${record.id}`} aria-label={t('eventSub.deleteAria')} disabled={!canManageSub(record)} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const subscriptionsContent = (
    <Card
      title={<Space><BellOutlined aria-hidden /> {t('eventSub.title')}</Space>}
      extra={
        // SUB-SCOPE-01：非管理员不渲染「新建」入口（后端 403），改为说明性提示。
        isAdmin ? (
          <Button
            type="primary"
            icon={<PlusOutlined aria-hidden />}
            onClick={() => { setEditing(null); setFormOpen(true); }}
            data-testid="sub-create"
          >
            {t('eventSub.create')}
          </Button>
        ) : (
          <Tooltip title={t('eventSub.createAdminOnly')}>
            <Button type="primary" icon={<PlusOutlined aria-hidden />} disabled data-testid="sub-create-disabled">
              {t('eventSub.create')}
            </Button>
          </Tooltip>
        )
      }
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        title={t('eventSub.alertMessage')}
        description={
          <Text type="secondary">
            {t('eventSub.alertDesc')}
          </Text>
        }
      />
      {subsError ? (
        <StateError
          error={subsError}
          title={t('eventSub.loadFail')}
          onRetry={() => { void refetchSubs(); }}
        />
      ) : (
        <SubscriptionsTable
          rows={subscriptions}
          columns={columns}
          loading={isLoading}
        />
      )}

      <SubscriptionFormModal open={formOpen} editing={editing} onClose={() => setFormOpen(false)} />

      <DeadLetterSection subscriptions={subscriptions} canManage={canManageSub} />
    </Card>
  );

  return (
    <Tabs
      defaultActiveKey="subscriptions"
      items={[
        {
          key: 'subscriptions',
          label: isEn ? 'Subscriptions' : '订阅配置',
          children: subscriptionsContent,
        },
        {
          key: 'health',
          label: isEn ? 'Health & Dead-Letter Replay' : '健康与死信回放',
          children: (
            <Suspense fallback={<PageSkeleton />}>
              <SubscriptionHealthPanel />
            </Suspense>
          ),
        },
      ]}
    />
  );
}
