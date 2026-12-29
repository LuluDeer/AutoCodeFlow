import { useState } from 'react';
import { Card, Form, Input, Switch, Button, Space, Tabs, Tag, Typography, Alert, Checkbox, Popconfirm, Table, Select, InputNumber, Tooltip, Spin, theme, Pagination } from 'antd';
import { message } from '../utils/toast';
import { CheckCircleFilled, CloseCircleFilled, InfoCircleOutlined, BellOutlined } from '@ant-design/icons';
import { useQuery, useMutation } from '@tanstack/react-query';
import type { ColumnsType } from 'antd/es/table';
import { client } from '../api/client';
import { silencesApi, type NotificationSilence, type CreateSilencePayload, type SilenceScope } from '../api/notifications';
import { getErrMsg, showApiError } from '../utils/error';
// D-P2-09（设计审计 2026-09-22）：时间格式化统一走 formatDateTime（与全站同源）。
import { formatDateTime } from '../utils/timeFormat';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../hooks/useIsMobile';
// R30：<1440 收掉剩余时间/创建人（1024 保住说明与删除操作），<1024 再收渠道列。
import { useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
import { useAuthStore, isAdminUser } from '../store/auth';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
import PageHeader from '../components/PageHeader';
import StateError from '../components/StateError';
import { Link, useSearchParams } from 'react-router-dom';
import '../styles/console-lists-v5.css';
import '../styles/system-pages-v5.css';
import './notification-settings.css';

const { TextArea } = Input;
const { Text } = Typography;

interface NotificationChannel {
  key: string;
  name: string;
  enabled: boolean;
  config: Record<string, string>;
  description: string;
}

interface TestResult {
  success: boolean;
  message: string;
}

const notificationApi = {
  // NETOPT-F：与 api/notifications.ts 的 notificationsApi.getChannels 同形——
  // useQuery 的 queryFn 下发 TanStack 的 AbortSignal，页面卸载/重取时取消在途请求。
  getChannels: (signal?: AbortSignal) =>
    signal
      ? client.get('/notification/channels', { signal }) as Promise<NotificationChannel[]>
      : client.get('/notification/channels') as Promise<NotificationChannel[]>,
  updateChannel: (key: string, data: Partial<NotificationChannel>) =>
    client.patch(`/notification/channels/${key}`, data) as Promise<NotificationChannel>,
  testChannel: (key: string, data: Record<string, string>) =>
    client.post(`/notification/channels/${key}/test`, data) as Promise<{ success: boolean; message: string }>,
  sendTestNotification: (data: { channels: string[]; title: string; content: string }) =>
    client.post('/notification/test', data) as Promise<{ success: boolean; message: string }>,
};

const CHANNEL_CONFIG_FIELDS = (t: (k: string) => string): Record<string, Array<{ key: string; label: string; placeholder?: string }>> => ({
  email: [
    { key: 'host', label: t('notif.channel.field.smtpHost'), placeholder: 'smtp.example.com' },
    { key: 'port', label: t('notif.channel.field.smtpPort'), placeholder: '587' },
    { key: 'user', label: t('notif.channel.field.user') },
    { key: 'password', label: t('notif.channel.field.password') },
    { key: 'from', label: t('notif.channel.field.from'), placeholder: 'noreply@example.com' },
    { key: 'to', label: t('notif.channel.field.to'), placeholder: 'admin@example.com' },
  ],
  slack: [
    { key: 'webhookUrl', label: t('notif.channel.field.webhookUrl'), placeholder: 'https://hooks.slack.com/services/...' },
    { key: 'channel', label: t('notif.channel.field.channel'), placeholder: '#alerts' },
  ],
  dingtalk: [
    { key: 'webhookUrl', label: t('notif.channel.field.webhookUrl'), placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...' },
  ],
  wecom: [
    { key: 'webhookUrl', label: t('notif.channel.field.webhookUrl'), placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...' },
  ],
  // NF-05 UI 半场：webhook / feishu 两渠道的 config 形状与后端 channelDefaults
  // 对齐——webhook 存 `{ url }`（N32）；feishu 存 `{ webhookUrl, secret? }`
  // （secret 为可选加签密钥，读面被后端按 secret 类字段掩码为 '***'，与
  // password 同走免必填 + 密文输入，见 ChannelConfigForm 的 secret 豁免）。
  webhook: [
    { key: 'url', label: t('notif.channel.field.url'), placeholder: 'https://example.com/hooks/...' },
  ],
  feishu: [
    { key: 'webhookUrl', label: t('notif.channel.field.webhookUrl'), placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...' },
    { key: 'secret', label: t('notif.channel.field.secret') },
  ],
});

// ─── FEAT-10: 渠道级通知模板 ────────────────────────────────────────────────
// 模板以 titleTemplate / contentTemplate 两个可选 config 键存储（与渠道其它
// 配置同走 PATCH /notification/channels/:key，零迁移）。留空 = 走系统固定
// 拼串（零破坏）。变量占位符 {{var}}，未知变量保留原文，输出上限 8KB。
const TEMPLATE_VAR_DOCS = (t: (k: string) => string): Array<readonly [string, string]> => [
  ['{{task}} / {{taskName}}', t('notif.template.var.taskName')],
  ['{{executionId}}', t('notif.template.var.executionId')],
  ['{{failedReason}}', t('notif.template.var.failedReason')],
  ['{{logs}}', t('notif.template.var.logs')],
  ['{{duration}}', t('notif.template.var.duration')],
  ['{{runbook}}', t('notif.template.var.runbook')],
  ['{{level}}', t('notif.template.var.level')],
];

function TemplateVarsTooltip() {
  const { t } = useTranslation();
  return (
    <div>
      <div>{t('notif.template.varsTooltip')}</div>
      {TEMPLATE_VAR_DOCS(t).map(([v, d]) => (
        <div key={v}>
          <Typography.Text code style={{ fontSize: 12 }}>{v}</Typography.Text>
          {' '}
          <span>{d}</span>
        </div>
      ))}
    </div>
  );
}

/** FEAT-10: 渠道模板编辑区（可折叠，独立于基础连接配置的 Form） */
function ChannelTemplatePanel({
  channelKey,
  config,
  onSaved,
}: {
  channelKey: string;
  config: Record<string, string>;
  onSaved: () => void;
}) {
  const [form] = Form.useForm();
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(
    !config.titleTemplate && !config.contentTemplate,
  );

  // F-16（DEEP_REVIEW 0ef3bbe）：ahooks useRequest → useMutation（主栈统一）。
  const saveTemplateMut = useMutation({
    mutationFn: async (values: { titleTemplate?: string; contentTemplate?: string }) => {
      // 折叠即视为不使用模板：显式提交空串（后端空串=未配置，走固定拼串）
      await notificationApi.updateChannel(channelKey, {
        config: {
          titleTemplate: values.titleTemplate ?? '',
          contentTemplate: values.contentTemplate ?? '',
        },
      });
    },
    onSuccess: () => { message.success(t('notif.template.saved')); onSaved(); },
    onError: (err: unknown) => { showApiError(err, t('notif.template.saveFail')); },
  });
  const saveTemplate = (values: { titleTemplate?: string; contentTemplate?: string }) =>
    saveTemplateMut.mutate(values);
  const saving = saveTemplateMut.isPending;

  if (collapsed) {
    return (
      <Card
        className="sysnotif-template"
        type="inner"
        title={t('notif.template.title')}
        style={{ marginTop: 16 }}
        extra={
          <Button type="link" size="small" aria-expanded={false} onClick={() => setCollapsed(false)}>
            {t('notif.template.expand')}
          </Button>
        }
      >
        <Text type="secondary">{config.titleTemplate || config.contentTemplate
          ? t('notif.template.configured') : t('notif.template.notConfigured')}</Text>
      </Card>
    );
  }

  return (
    <Card
      className="sysnotif-template"
      type="inner"
      title={
        <Space>
          <span>{t('notif.template.title')}</span>
          <Tooltip title={<TemplateVarsTooltip />}>
            <InfoCircleOutlined aria-hidden />
          </Tooltip>
        </Space>
      }
      style={{ marginTop: 16 }}
      extra={
        <Button type="link" size="small" aria-expanded onClick={() => setCollapsed(true)}>
          {t('notif.template.collapse')}
        </Button>
      }
    >
      <Form
        name={`template-${channelKey}`}
        form={form}
        layout="vertical"
        initialValues={{
          titleTemplate: config.titleTemplate ?? '',
          contentTemplate: config.contentTemplate ?? '',
        }}
        onFinish={saveTemplate}
      >
        <Form.Item
          name="titleTemplate"
          label={
            <Space>
              {t('notif.template.titleLabel')}
              <Tooltip title={<TemplateVarsTooltip />}>
                <InfoCircleOutlined aria-hidden />
              </Tooltip>
            </Space>
          }
        >
          <TextArea
            rows={2}
            maxLength={500}
            placeholder={t('notif.template.titlePlaceholder')}
          />
        </Form.Item>
        <Form.Item name="contentTemplate" label={t('notif.template.contentLabel')}>
          <TextArea
            rows={4}
            maxLength={8000}
            placeholder={t('notif.template.contentPlaceholder')}
          />
        </Form.Item>
        <Form.Item style={{ marginBottom: 0 }}>
          <Button type="primary" htmlType="submit" loading={saving}>
            {t('notif.template.save')}
          </Button>
        </Form.Item>
      </Form>
    </Card>
  );
}

// ─── 单渠道配置面板（W1）────────────────────────────────────────────────────
// 每个渠道一个独立组件实例 → Form.useForm() 为该渠道私有，字段同名（如三个渠道的
// webhookUrl）也互不串写。antd Tabs 非激活面板默认保持挂载（removeOnLeave=false），
// 共用单个 form 实例时会发生跨渠道并集合并与 resetFields 串清，这里从根上消除。
function ChannelConfigForm({
  channelKey,
  config,
  onSaved,
}: {
  channelKey: string;
  config: Record<string, string>;
  onSaved: () => void;
}) {
  const [form] = Form.useForm();
  const { t } = useTranslation();
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  // F-15（DEEP_REVIEW 0ef3bbe）：结果图标语义色走 antd token，暗色主题自适应。
  const { token } = theme.useToken();

  // F-16（DEEP_REVIEW 0ef3bbe）：useRequest → useMutation（主栈统一）。
  const updateChannelMut = useMutation({
    mutationFn: async (values: Record<string, string>) => {
      await notificationApi.updateChannel(channelKey, { config: values });
    },
    onSuccess: () => { message.success(t('notif.channel.saved')); onSaved(); },
    onError: (err: unknown) => { showApiError(err, t('notif.channel.saveFail')); },
  });
  const updateChannel = (values: Record<string, string>) => updateChannelMut.mutate(values);
  const updating = updateChannelMut.isPending;

  const testChannelMut = useMutation({
    mutationFn: async (values: Record<string, string>) => {
      const result = await notificationApi.testChannel(channelKey, values);
      setTestResult({ success: result.success, message: result.message });
    },
    onError: (err: unknown) => {
      showApiError(err, t('notif.channel.testFail'));
      setTestResult({ success: false, message: getErrMsg(err, t('notif.channel.testFail')) });
    },
  });
  const testChannel = (values: Record<string, string>) => testChannelMut.mutate(values);
  const testing = testChannelMut.isPending;

  const fields = CHANNEL_CONFIG_FIELDS(t)[channelKey] || [];

  return (
      <Form
        name={`channel-${channelKey}`}
        className="sysnotif-config"
        form={form}
        layout="vertical"
        initialValues={config}
        onFinish={updateChannel}
        onValuesChange={() => setTestResult(null)}
        scrollToFirstError={{ focus: true, block: 'center' }}
      >
        <div className={channelKey === 'email' ? 'sysnotif-fields sysnotif-fields-email' : 'sysnotif-fields'}>
        {fields.map((f) => (
          <Form.Item
            key={f.key}
            name={f.key}
            label={f.label}
            rules={[
              // password 与 feishu secret 同为机密类字段（secret 读面被后端掩
              // 码为 '***' 且后端语义可选）→ 免必填 + Input.Password；其余字段必填。
              ['password', 'secret'].includes(f.key)
                ? { required: false }
                : { required: true, whitespace: true, message: t('notif.channel.requiredValue', { label: f.label }) }
            ]}
          >
            {['password', 'secret'].includes(f.key) ? (
              <Input.Password autoComplete="new-password" placeholder={f.placeholder} />
            ) : (
              <Input inputMode={f.key === 'port' ? 'numeric' : undefined} placeholder={f.placeholder} />
            )}
          </Form.Item>
        ))}
        </div>
        <Form.Item style={{ marginBottom: 0 }}>
          <Space orientation="vertical" style={{ width: '100%' }}>
            <Space wrap>
              <Button type="primary" htmlType="submit" loading={updating}>{t('notif.channel.save')}</Button>
              <Button
                onClick={() => {
                  setTestResult(null);
                  testChannel(form.getFieldsValue());
                }}
                loading={testing}
              >
                {t('notif.channel.test')}
              </Button>
            </Space>
            {testResult && (
              <Alert
                type={testResult.success ? 'success' : 'error'}
                icon={testResult.success
                  ? <CheckCircleFilled aria-hidden style={{ color: token.colorSuccess }} />
                  : <CloseCircleFilled aria-hidden style={{ color: token.colorError }} />}
                showIcon
                title={
                  testResult.success
                    ? t('notif.channel.testSuccess', { channel: CHANNEL_LABELS(t)[channelKey] ?? channelKey })
                    : t('notif.channel.testError', { msg: testResult.message })
                }
                closable
                onClose={() => setTestResult(null)}
              />
            )}
          </Space>
        </Form.Item>
      </Form>
  );
}

// ─── FEAT-01: 静默规则面板 ───────────────────────────────────────────────────
// 后端端点（ADMIN-only，对齐 admin-api notification-config.controller.ts）：
//   GET/POST /notification/silences、DELETE /notification/silences/:id。
// 抑制语义（与后端 NotificationService.isSilenced 逐条对齐）：
//   生效窗口内（startTime<=now<=endTime），命中 taskId（为空=全部任务）与
//   level（为空=全部级别）的告警在发送前即被丢弃——全渠道抑制，不区分渠道；
//   scope=task/application 均以 taskId 判定，channelType 仅作范围记录。
const CHANNEL_LABELS = (t: (k: string) => string): Record<string, string> => ({
  email: t('notif.channel.email'),
  slack: 'Slack',
  dingtalk: t('notif.channel.dingtalk'),
  wecom: t('notif.channel.wecom'),
  webhook: 'Webhook',
  // NF-05: 飞书渠道徽标（静默规则 channelType 列回显用）
  feishu: t('notif.channel.feishu'),
});

function SilenceRulesPanel({ active }: { active: boolean }) {
  const [form] = Form.useForm();
  const { t } = useTranslation();
  const scope: SilenceScope = Form.useWatch('scope', form) ?? 'global';
  const isMobile = useIsMobile();
  const isCompactTable = useListTableCompact();
  const isNarrowTable = useListTableNarrow();
  const [mobilePage, setMobilePage] = useState(1);

  const fmtEndTime = (v: string | null): string =>
    v ? formatDateTime(v) : t('notif.silence.never');

  /** 剩余时间；已过期或无界（endTime 为空）返回 null */
  const fmtRemaining = (endTime: string | null): string | null => {
    if (!endTime) return null;
    const mins = Math.floor((new Date(endTime).getTime() - Date.now()) / 60_000);
    if (mins <= 0) return null;
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    if (d > 0) return t('notif.silence.remain.dayHour', { d, h });
    if (h > 0) return t('notif.silence.remain.hourMin', { h, m });
    return t('notif.silence.remain.min', { m });
  };

  // F-16（DEEP_REVIEW 0ef3bbe）：useRequest(ready) → useQuery({enabled})（主栈统一）。
  // 仅在「静默规则」Tab 激活时拉取，避免进入页面即发 ADMIN-only 请求。
  const { data: silences, isLoading: loading, refetch: refresh, error } = useQuery({
    queryKey: ['notif', 'silences'],
    queryFn: ({ signal }) => silencesApi.list(signal),
    enabled: active,
  });
  const mobileRuleItems = (silences ?? []).slice((mobilePage - 1) * 10, mobilePage * 10);

  // F-16：useRequest → useMutation。
  const createRuleMut = useMutation({
    mutationFn: async (payload: CreateSilencePayload) => {
      await silencesApi.create(payload);
    },
    onSuccess: () => { message.success(t('notif.silence.created')); form.resetFields(); setMobilePage(1); refresh(); },
    onError: (err: unknown) => { showApiError(err, t('notif.silence.createFail')); },
  });
  const createRule = (payload: CreateSilencePayload) => createRuleMut.mutate(payload);
  const creating = createRuleMut.isPending;

  const removeRuleMut = useMutation({
    mutationFn: async (id: string) => {
      await silencesApi.remove(id);
    },
    onSuccess: () => { message.success(t('notif.silence.deleted')); setMobilePage(1); refresh(); },
    onError: (err: unknown) => { showApiError(err, t('notif.silence.deleteFail')); },
  });
  const removeRule = (id: string) => removeRuleMut.mutate(id);

  const onFinish = (values: {
    scope: SilenceScope;
    taskId?: string;
    applicationId?: string;
    durationMinutes: number;
    reason?: string;
  }) => {
    const payload: CreateSilencePayload = {
      scope: values.scope,
      durationMinutes: values.durationMinutes,
    };
    if (values.reason?.trim()) payload.reason = values.reason.trim();
    if (values.scope === 'task') payload.taskId = values.taskId?.trim();
    if (values.scope === 'application') payload.applicationId = values.applicationId?.trim();
    createRule(payload);
  };

  const cols: ColumnsType<NotificationSilence> = [
    { title: t('notif.silence.col.dimension'), dataIndex: 'scope', key: 'dimension', width: 220,
      // UI 打磨：36 位 UUID 在 220px 列内必折行 → 定宽不换行 + 省略号，
      // Tooltip 悬浮看全文（对齐 audit 页 resourceId 列的处理思路）。
      // 注：全文仍保留在文本节点内（notification-silences 用例锚定整串 UUID），
      // 故用 CSS 截断而非字符切片。
      render: (_: unknown, r: NotificationSilence) => {
        const clip = {
          display: 'inline-block' as const,
          maxWidth: 148,
          overflow: 'hidden' as const,
          textOverflow: 'ellipsis' as const,
          whiteSpace: 'nowrap' as const,
          verticalAlign: 'bottom' as const,
        };
        return r.scope === 'global' ? (
          <Tag color="purple">{t('notif.silence.scope.global')}</Tag>
        ) : r.scope === 'task' ? (
          <span>{t('notif.silence.scope.task')} <Tooltip title={r.taskId ?? undefined}><Typography.Text code style={{ ...clip, fontSize: 12 }}>{r.taskId ?? '—'}</Typography.Text></Tooltip></span>
        ) : (
          <span>{t('notif.silence.scope.application')} <Tooltip title={r.applicationId ?? undefined}><Typography.Text code style={{ ...clip, fontSize: 12 }}>{r.applicationId ?? '—'}</Typography.Text></Tooltip></span>
        );
      } },
    { title: t('notif.silence.col.channel'), dataIndex: 'channelType', key: 'channel', width: 100,
      render: (v: string | null) => (v ? CHANNEL_LABELS(t)[v] ?? v : t('notif.silence.channel.all')) },
    { title: t('notif.silence.col.endTime'), dataIndex: 'endTime', key: 'endTime', width: 170, render: fmtEndTime },
    {
      // UI-09 第三轮：剩余时间/创建人是次要列——窄屏（≤768px）由媒体查询隐藏
      // （onHeaderCell/onCell 双端挂类，对齐 AppDeploymentPage 既有模式；断点与
      // index.css ui09 媒体查询同值）。维度/渠道/截止时间/说明/操作保留，scroll.x 兜底。
      title: t('notif.silence.col.remaining'), dataIndex: 'endTime', key: 'remaining', width: 130,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string | null) => {
        const remain = fmtRemaining(v);
        if (remain) return remain;
        return v ? <Tag color="red">{t('notif.silence.expired')}</Tag> : <Typography.Text type="secondary">—</Typography.Text>;
      } },
    { title: t('notif.silence.col.createdBy'), dataIndex: 'createdBy', key: 'createdBy', width: 100,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string | null) => v ?? '—' },
    { title: t('notif.silence.col.reason'), dataIndex: 'reason', key: 'reason', ellipsis: true, minWidth: 80,
      render: (v: string | null) => v ?? '—' },
    { title: '', key: 'actions', width: 80,
      render: (_: unknown, r: NotificationSilence) => (
        // Popconfirm 删除，对齐 settings 页 SystemConfigTab 先例
        <Popconfirm
          title={t('notif.silence.deleteConfirm')}
          description={t('notif.silence.deleteConfirmDesc')}
          okText={t('notif.silence.delete')}
          okButtonProps={{ danger: true }}
          onConfirm={() => removeRule(r.id)}
        >
          <Button size="small" danger>{t('notif.silence.delete')}</Button>
        </Popconfirm>
      ) },
  ];
  // R30：<1440 紧凑列 = 维度/渠道/截止时间/说明/操作（650 ≤ 688 内容宽）；
  // <1024 再收渠道列（550）；≥1440 全列恢复（880）。scroll.x 由可见列现算。
  const visibleCols = isCompactTable
    ? cols.filter((column) => {
        const key = String(column.key);
        if (key === 'remaining' || key === 'createdBy') return false;
        if (key === 'channel') return !isNarrowTable;
        return true;
      })
    : cols;
  const scrollX = visibleCols.reduce(
    (sum, column) =>
      sum +
      (typeof column.width === 'number'
        ? column.width
        : typeof column.minWidth === 'number'
          ? column.minWidth
          : 0),
    0,
  );

  return (
    <div>
      <Alert
        type="info"
        showIcon
        title={t('notif.silence.alertTitle')}
        description={t('notif.silence.alertDesc')}
      />
      <Card type="inner" title={t('notif.silence.createTitle')} style={{ marginTop: 16 }}>
        <Form form={form} layout="vertical" initialValues={{ scope: 'global' }} onFinish={onFinish}>
          <Form.Item name="scope" label={t('notif.silence.scope.label')} rules={[{ required: true, message: t('notif.silence.scope.required') }]}>
            <Select
              options={[
                { value: 'global', label: t('notif.silence.scope.globalOption') },
                { value: 'task', label: t('notif.silence.scope.taskOption') },
                { value: 'application', label: t('notif.silence.scope.applicationOption') },
              ]}
            />
          </Form.Item>
          {scope === 'task' && (
            <Form.Item name="taskId" label={t('notif.silence.taskId')} rules={[{ required: true, whitespace: true, message: t('notif.silence.taskId.required') }]}>
              <Input placeholder={t('notif.silence.taskIdPlaceholder')} />
            </Form.Item>
          )}
          {scope === 'application' && (
            <Form.Item name="applicationId" label={t('notif.silence.applicationId')} rules={[{ required: true, whitespace: true, message: t('notif.silence.applicationId.required') }]}>
              <Input placeholder={t('notif.silence.applicationIdPlaceholder')} />
            </Form.Item>
          )}
          <Form.Item label={t('notif.silence.duration')} required>
            {/* antd 6.6：InputNumber 的 addonAfter 已废弃（官方改用 Space.Compact）。
                注意：**Form.Item 必须在 Space.Compact 内层并加 noStyle**——若把
                Space.Compact 塞进 Form.Item 的 children（即 Form.Item 直接包住
                Compact），antd 拿不到 InputNumber 的 value/onChange 契约，表单值
                会退化成字符串（实测 durationMinutes 提交成 "30" 而非 30）。 */}
            <Space.Compact style={{ width: 220 }}>
              <Form.Item
                name="durationMinutes"
                noStyle
                rules={[{ required: true, message: t('notif.silence.duration.required') }]}
              >
                <InputNumber
                  min={1}
                  precision={0}
                  placeholder={t('notif.silence.durationPlaceholder')}
                  style={{ width: '100%' }}
                />
              </Form.Item>
              <Input
                value={t('notif.silence.minutes')}
                readOnly
                tabIndex={-1}
                style={{ width: 'auto', pointerEvents: 'none' }}
              />
            </Space.Compact>
          </Form.Item>
          <Form.Item name="reason" label={t('notif.silence.reason')}>
            <TextArea rows={2} maxLength={255} placeholder={t('notif.silence.reasonPlaceholder')} />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" loading={creating}>{t('notif.silence.create')}</Button>
          </Form.Item>
        </Form>
      </Card>
      <Card type="inner" title={t('notif.silence.listTitle')} style={{ marginTop: 16 }}>
        {/* UI-16：列表请求失败 → 页内错误块（重试=refresh），不落「暂无静默规则」误导空态 */}
        {error ? (
          <StateError error={error} title={t('notif.silence.loadFail')} onRetry={refresh} />
        ) : isMobile ? (
          <div data-testid="silence-mobile-list" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {loading && (silences ?? []).length === 0 ? <Spin /> : null}
            {!loading && (silences ?? []).length === 0 ? (
              <div className="cx-empty"><p className="cx-empty-title">{t('notif.silence.empty')}</p></div>
            ) : null}
            {mobileRuleItems.map((rule) => {
              const remaining = fmtRemaining(rule.endTime);
              const channel = rule.channelType
                ? CHANNEL_LABELS(t)[rule.channelType] ?? rule.channelType
                : t('notif.silence.channel.all');
              const scopeText = rule.scope === 'global'
                ? t('notif.silence.scope.global')
                : rule.scope === 'task'
                  ? `${t('notif.silence.scope.task')} ${rule.taskId ?? '—'}`
                  : `${t('notif.silence.scope.application')} ${rule.applicationId ?? '—'}`;
              return (
                <Card key={rule.id} size="small">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{scopeText}</span>
                    <Tag color={remaining ? 'blue' : rule.endTime ? 'red' : 'default'} style={{ marginInlineEnd: 0 }}>
                      {remaining ?? (rule.endTime ? t('notif.silence.expired') : '—')}
                    </Tag>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 12, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px' }}>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('notif.silence.col.channel')}</span>
                    <span>{channel}</span>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('notif.silence.col.endTime')}</span>
                    <span>{fmtEndTime(rule.endTime)}</span>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('notif.silence.col.createdBy')}</span>
                    <span>{rule.createdBy ?? '—'}</span>
                    {rule.reason ? (
                      <>
                        <span style={{ color: 'var(--chart-axis-text)' }}>{t('notif.silence.col.reason')}</span>
                        <span style={{ overflowWrap: 'anywhere' }}>{rule.reason}</span>
                      </>
                    ) : null}
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <Popconfirm
                      title={t('notif.silence.deleteConfirm')}
                      description={t('notif.silence.deleteConfirmDesc')}
                      okText={t('notif.silence.delete')}
                      okButtonProps={{ danger: true }}
                      onConfirm={() => removeRule(rule.id)}
                    >
                      <Button size="small" danger>{t('notif.silence.delete')}</Button>
                    </Popconfirm>
                  </div>
                </Card>
              );
            })}
            {(silences ?? []).length > 10 ? (
              <Pagination size="small" current={mobilePage} pageSize={10} total={(silences ?? []).length} showSizeChanger={false} onChange={setMobilePage} />
            ) : null}
          </div>
        ) : (
          <Table
            rootClassName="cx-table-scroll"
            loading={loading}
            dataSource={silences ?? []}
            rowKey="id"
            columns={visibleCols}
            size="small"
            // UI 打磨：定宽列合计 800 + 说明弹性列 → 900；R30 紧凑档由可见列现算
            // （650 / 550），1024 下说明与删除操作首屏可达，≥1440 恢复全列 880。
            scroll={{ x: scrollX }}
            pagination={{ pageSize: 10, showTotal: (n) => t('notif.silence.count', { count: n }) }}
            locale={{ emptyText: t('notif.silence.empty') }}
          />
        )}
      </Card>
    </div>
  );
}

export default function NotificationSettingsPage() {
  // D-P2-14（设计审计 2026-09-22）：Tab 选择此前只在本地 useState 里——刷新/深链/
  // 浏览器前进后退都丢 Tab，永远回到第一渠道。改走 ?tab=（与 ExecutionDetailPage
  // 同源范式）：渠道 key 动态（来自后端），故按「当前可用 key 集合」归一，非法/缺失
  // 回退到默认渠道 email。
  const [searchParams, setSearchParams] = useSearchParams();
  const [globalTestResult, setGlobalTestResult] = useState<TestResult | null>(null);
  const { t } = useTranslation();
  // FEAT-01: 静默规则 CRUD 端点为 ADMIN-only，非管理员不渲染 Tab（零入口，
  // 对齐 settings 页 useIsAdmin 先例——不做无谓的 403 请求）
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  // F-15（DEEP_REVIEW 0ef3bbe）：结果图标语义色走 antd token，暗色主题自适应。
  const { token } = theme.useToken();

  // F-16（DEEP_REVIEW 0ef3bbe）：useRequest → useQuery / useMutation（主栈统一）。
  const { data: channels, isLoading: loading, refetch: refresh, error: channelsError } = useQuery({
    queryKey: ['notif', 'channels'],
    queryFn: ({ signal }) => notificationApi.getChannels(signal),
  });

  // D-P2-14：可用 Tab key = 后端渠道 key ∪ (admin 时的 silences)。?tab= 命中其中
  // 之一才采用，否则回退默认渠道 email（渠道异步加载前 availableKeys 为空，会先
  // 落 email，数据到达后 ?tab= 命中即自动切到目标渠道）。
  const availableTabKeys = [
    ...(channels ?? []).map((c) => c.key),
    ...(isAdmin ? ['silences'] : []),
  ];
  const rawTab = searchParams.get('tab');
  const defaultTab = availableTabKeys.includes('email') ? 'email' : channels?.[0]?.key ?? 'email';
  const activeTab = rawTab && availableTabKeys.includes(rawTab) ? rawTab : defaultTab;
  const labels = CHANNEL_LABELS(t);
  const hints: Record<string, string> = {
    email: t('notif.channel.hint.email'),
    slack: t('notif.channel.hint.slack'),
    dingtalk: t('notif.channel.hint.dingtalk'),
    wecom: t('notif.channel.hint.wecom'),
    webhook: t('notif.channel.hint.webhook'),
    feishu: t('notif.channel.hint.feishu'),
  };

  const sendTestMut = useMutation({
    mutationFn: async (data: { channels: string[]; title: string; content: string }) => {
      const result = await notificationApi.sendTestNotification(data);
      setGlobalTestResult({ success: result.success, message: result.message });
    },
    onError: (err: unknown) => {
      setGlobalTestResult({ success: false, message: getErrMsg(err, t('notif.test.fail')) });
    },
  });
  const sendTest = (data: { channels: string[]; title: string; content: string }) => {
    // P3-④（审计）：后端对「所选渠道全部禁用/未知」回 200 + success:false +
    // **英文 message**（notification-config.service sendTest 的 no-enabled-channels
    // 分支不带 errorCode，getErrMsg 的三级本地化降级走不到），用户会看到裸英文。
    // 发送前预判：渠道列表已加载且所选渠道一个都没启用时，直接给本地化提示，
    // 不发注定零投递的请求（部分禁用/部分启用仍放行——后端会投递启用的那些）。
    if (channels) {
      const enabledKeys = new Set(channels.filter((c) => c.enabled).map((c) => c.key));
      if (data.channels.every((ch) => !enabledKeys.has(ch))) {
        setGlobalTestResult({ success: false, message: t('notif.test.noEnabledChannels') });
        return;
      }
    }
    sendTestMut.mutate(data);
  };
  const sending = sendTestMut.isPending;

  // 排查清单 #2：渠道启停 Switch 此前无 in-flight 标记——受控 Switch 在 PATCH
  // 在途期间仍可连点，连点的两次 PATCH 乱序返回时最终状态可能与视觉相反
  // （对齐 EventSubscriptionsSettings 的 Switch loading 先例）。
  const [togglingChannel, setTogglingChannel] = useState<string | null>(null);
  const handleEnableChange = async (channel: NotificationChannel, enabled: boolean) => {
    if (togglingChannel) return;
    setTogglingChannel(channel.key);
    try {
      await notificationApi.updateChannel(channel.key, { enabled });
      await refresh();
    } catch (err: unknown) {
      // UI-15：渠道启停失败反馈（此前失败静默，Switch 视觉状态与后端不一致且无提示）
      showApiError(err, t('notif.channel.updateFail'));
      return;
    } finally {
      setTogglingChannel(null);
    }
    const name = labels[channel.key] ?? channel.name;
    message.success(
      enabled
        ? t('notif.channel.enabled', { name })
        : t('notif.channel.disabled', { name }),
    );
  };

  const tabItems = channels?.map((c: NotificationChannel) => ({
    key: c.key,
    label: (
      <span className="sysnotif-label">
        {labels[c.key] ?? c.name}
        <span className="sysnotif-status" data-enabled={c.enabled}>
          {c.enabled ? t('notif.status.enabled') : t('notif.status.disabled')}
        </span>
      </span>
    ),
    children: (
      <div>
        <div className="sysnotif-heading">
          <h3>{labels[c.key] ?? c.name}</h3>
          <label className="sysnotif-toggle">
            <span>{t('notif.channel.enablePrompt')}</span>
            <Switch
              aria-label={t('notif.channel.switchLabel', { name: labels[c.key] ?? c.name })}
              checked={c.enabled}
              loading={togglingChannel === c.key}
              disabled={togglingChannel !== null && togglingChannel !== c.key}
              onChange={(enabled) => handleEnableChange(c, enabled)}
            />
          </label>
        </div>
        {c.enabled ? (
          // W1：渠道级独立组件——每渠道私有 form 实例，面板间字段与保存互不影响
          <>
            <p className="sysnotif-desc">{hints[c.key] ?? c.description}</p>
            <ChannelConfigForm
              key={c.key}
              channelKey={c.key}
              config={c.config || {}}
              onSaved={refresh}
            />
            {/* FEAT-10: 渠道级消息模板（titleTemplate/contentTemplate，可折叠） */}
            <ChannelTemplatePanel
              key={`${c.key}-template`}
              channelKey={c.key}
              config={c.config || {}}
              onSaved={refresh}
            />
          </>
        ) : (
          <div
            className="notif-disabled-box"
            style={{
              padding: '10px 14px',
              borderRadius: 6,
              border: `1px dashed ${token.colorBorder}`,
              background: token.colorFillAlter,
              color: token.colorTextSecondary,
              fontSize: 13,
            }}
          >
            {t('notif.channel.disabledAlert')}
          </div>
        )}
      </div>
    ),
  })) ?? [];

  // FEAT-01: 增量追加「静默规则」Tab（不影响既有渠道 Tab 的组织方式）；
  // P2-6（UX 审计）：路由层已用 RequireAdmin 整页门控（router.tsx），组件内
  // isAdmin 在生产路径恒为 true——此三元分支属 defense-in-depth，且被组件测试以
  // "绕过 RequireAdmin 直渲组件、非管理员不渲染静默 Tab"锁定，故保留不删。
  // 面板仅在激活时拉取列表（ready: active）。
  const tabItems2 = [
    ...tabItems,
    ...(isAdmin
      ? [{
          key: 'silences',
          label: <span className="sysnotif-silence-label" style={{ whiteSpace: 'nowrap' }}><BellOutlined aria-hidden />{t('notif.silence.tabLabel')}</span>,
          children: <SilenceRulesPanel active={activeTab === 'silences'} />,
        }]
      : []),
  ];

  return (
    <div className="cx-page cx-list-page sys-page notif-page">
      {/* UI-03/UI-08：页头标准化，将顶部 alarmNotice（含 /tasks 跳转）收敛进 description 降噪三层 Alert 堆叠 */}
      <PageHeader
        title={t('notif.title')}
        description={
          <span className="sysnotif-intro">
            <span>{t('notif.alarmNotice.title')}</span>
            <Link
              to="/tasks"
              title={t('notif.alarmNotice.description')}
              style={{ display: 'inline-flex', alignItems: 'center', minHeight: 24 }}
            >{t('notif.alarmNotice.link')} →</Link>
          </span>
        }
      />
      {/* UI-16：渠道列表请求失败且无任何缓存数据 → 页内错误块（重试=refresh）；
          此前失败会停在 Card loading 后的空白，用户既看不到原因也无重试入口。
          已有缓存时（如刷新失败）保持展示旧数据，不打断阅读。 */}
      {channelsError && !channels ? (
        <StateError error={channelsError} title={t('notif.channel.loadFail')} onRetry={refresh} />
      ) : (
        <section className="cx-card">
          <div className="cx-card-body">
            <div className="sysnotif-heading">
              <h2 className="cx-card-title">{t('notif.channel.title')}</h2>
              {channels && <span className="sysnotif-count">{t('notif.channel.summary', {
                enabled: channels.filter((c) => c.enabled).length, total: channels.length,
              })}</span>}
            </div>
            {/* 2026-10-23：**全部渠道禁用 = 平台不会发出任何告警**，这是最该被看见
                的状态，而此前页面上只有一排灰色「已禁用」标签——运维很容易以为
                "通知配好了"，直到出事才发现一条都没发出去。此处升为顶部告警条。
                只在渠道已加载且**确实一个都没启用**时出现（加载中不闪）。 */}
            {!loading && channels && channels.length > 0 && channels.every((c) => !c.enabled) && (
              <Alert
                type="warning"
                showIcon
                data-testid="notif-all-disabled"
                style={{ marginBottom: 16 }}
                title={t('notif.allDisabled.title')}
                description={t('notif.allDisabled.desc')}
              />
            )}
            {/* W1：ChannelConfigForm 自带渠道私有 form 与测试状态，切 Tab 无需 resetFields。
                六个渠道共用一个卡片壳（此前面板各自成篇），字段说明统一在
                system-pages-v5.css 的 .sysnotif-desc 里定行高与宽度。 */}
            <Spin spinning={loading}>
              {!loading && channels?.length === 0 && <p className="sysnotif-desc">{t('notif.channel.empty')}</p>}
              <Tabs
                className="sysnotif-tabs"
                tabBarGutter={0}
                activeKey={activeTab}
                onChange={(k) => {
                  // D-P2-14：Tab 选择写进 URL ?tab=，刷新/深链/前进后退均保留。
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    next.set('tab', k);
                    return next;
                  });
                }}
                items={tabItems2}
              />
            </Spin>
          </div>
        </section>
      )}

      <section className="cx-card">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('notif.test.title')}</h2>
          </div>
        </div>
        <div className="cx-card-body">
          <Form
            name="notification-test"
            className="sysnotif-test"
            layout="vertical"
            scrollToFirstError={{ focus: true, block: 'center' }}
            onValuesChange={() => setGlobalTestResult(null)}
            onFinish={(values) => { setGlobalTestResult(null); sendTest(values); }}
          >
          <Form.Item name="channels" label={t('notif.test.channels')} extra={t('notif.test.hint')} rules={[{ required: true, message: t('notif.test.channelsRequired') }]}>
            <Checkbox.Group className="sysnotif-choices">
              {Object.entries(labels).map(([key, label]) => <Checkbox key={key} value={key}>{label}</Checkbox>)}
            </Checkbox.Group>
          </Form.Item>
          <Form.Item name="title" label={t('notif.test.titleLabel')} rules={[{ required: true, whitespace: true, message: t('notif.test.titleRequired') }]}>
            <Input placeholder={t('notif.test.titlePlaceholder')} />
          </Form.Item>
          <Form.Item name="content" label={t('notif.test.contentLabel')} rules={[{ required: true, whitespace: true, message: t('notif.test.contentRequired') }]}>
            <TextArea rows={3} placeholder={t('notif.test.contentPlaceholder')} />
          </Form.Item>
          <Form.Item style={{ marginBottom: 0 }}>
            <Space orientation="vertical" style={{ width: '100%' }}>
              <Button type="primary" htmlType="submit" loading={sending}>{t('notif.test.send')}</Button>
              {globalTestResult && (
                <Alert
                  type={globalTestResult.success ? 'success' : 'error'}
                  icon={globalTestResult.success
                    ? <CheckCircleFilled aria-hidden style={{ color: token.colorSuccess }} />
                    : <CloseCircleFilled aria-hidden style={{ color: token.colorError }} />}
                  showIcon
                  title={
                    globalTestResult.success
                      ? t('notif.test.sent')
                      : t('notif.test.error', { msg: globalTestResult.message })
                  }
                  closable
                  onClose={() => setGlobalTestResult(null)}
                />
              )}
            </Space>
          </Form.Item>
        </Form>
        </div>
      </section>
    </div>
  );
}
