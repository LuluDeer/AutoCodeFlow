// ALLOW: Wave 44–58 功能与测试集中本文件（BriefingScheduleModal@L100 函数体 477 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Create / Edit Scheduled Proactive Briefing modal with 1-click Cron quick presets,
 * IANA timezone selection, channel-aware target guidance, and quiet-mode toggle.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import {
  BellOutlined,
  ClockCircleOutlined,
  LockOutlined,
  SendOutlined,
} from '@ant-design/icons';

import {
  BRIEFING_CRON_PRESETS,
  BRIEFING_DEFAULT_TIMEZONE,
  BRIEFING_DEFAULT_WINDOW_HOURS,
  BRIEFING_DELIVERY_CHANNELS,
  BRIEFING_DIGEST_KINDS,
  BRIEFING_MAX_WINDOW_HOURS,
  BRIEFING_MIN_WINDOW_HOURS,
  BRIEFING_WINDOW_HOUR_PRESETS,
  COMMON_BRIEFING_TIMEZONES,
  createBriefingSchedule,
  updateBriefingSchedule,
  type BriefingDeliveryChannel,
  type BriefingDigestKind,
  type BriefingScheduleView,
  type CreateBriefingSchedulePayload,
  type UpdateBriefingSchedulePayload,
} from '../../api/briefingSchedules';
import { FONT_STACKS } from '../../theme/tokens';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  deliveryChannelLabel,
  deliveryTargetHint,
  deliveryTargetPlaceholder,
  digestKindDescription,
  digestKindLabel,
  isBasicCron5Field,
  type BiFn,
  type ProjectOption,
} from './types';

const { Text } = Typography;

interface ScheduleFormValues {
  name: string;
  digestKind: BriefingDigestKind;
  enabled: boolean;
  cronExpr: string;
  timezone: string;
  windowHours: number;
  projectId?: string;
  deliveryChannel: BriefingDeliveryChannel;
  deliveryTarget: string;
  onlyIfAnomalies: boolean;
}

export interface BriefingScheduleModalProps {
  open: boolean;
  editing: BriefingScheduleView | null;
  projects: ProjectOption[];
  onClose: () => void;
  onSaved: () => void;
  bi: BiFn;
}

function getBrowserTimeZoneSafe(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.trim().length > 0 ? tz.trim() : null;
  } catch {
    return null;
  }
}

export default function BriefingScheduleModal({
  open,
  editing,
  projects,
  onClose,
  onSaved,
  bi,
}: BriefingScheduleModalProps) {
  const [form] = Form.useForm<ScheduleFormValues>();
  const [saving, setSaving] = useState(false);

  const watchedChannel = Form.useWatch('deliveryChannel', form) ?? 'inbox';
  const watchedCron = Form.useWatch('cronExpr', form) ?? '';
  const watchedWindow = Form.useWatch('windowHours', form) ?? BRIEFING_DEFAULT_WINDOW_HOURS;

  const timezoneOptions = useMemo(() => {
    const list = new Set<string>(COMMON_BRIEFING_TIMEZONES);
    const localTz = getBrowserTimeZoneSafe();
    if (localTz) list.add(localTz);
    if (editing?.timezone) list.add(editing.timezone);
    return Array.from(list).map((tz) => ({ value: tz, label: tz }));
  }, [editing?.timezone]);

  const projectOptions = useMemo(
    () =>
      projects.map((p) => ({
        value: p.id,
        label: p.name,
      })),
    [projects],
  );

  useEffect(() => {
    if (!open) return;
    if (editing) {
      form.setFieldsValue({
        name: editing.name,
        digestKind: editing.digestKind,
        enabled: editing.enabled,
        cronExpr: editing.cronExpr,
        timezone: editing.timezone || BRIEFING_DEFAULT_TIMEZONE,
        windowHours: editing.windowHours,
        projectId: editing.projectId ?? undefined,
        deliveryChannel: editing.deliveryChannel,
        deliveryTarget: editing.deliveryTarget,
        onlyIfAnomalies: editing.onlyIfAnomalies,
      });
    } else {
      form.resetFields();
      form.setFieldsValue({
        name: '',
        digestKind: 'ops_briefing',
        enabled: true,
        cronExpr: '0 9 * * *',
        timezone: BRIEFING_DEFAULT_TIMEZONE,
        windowHours: BRIEFING_DEFAULT_WINDOW_HOURS,
        projectId: undefined,
        deliveryChannel: 'inbox',
        deliveryTarget: 'admins',
        onlyIfAnomalies: false,
      });
    }
  }, [open, editing, form]);

  const handleSubmit = async () => {
    let values: ScheduleFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        const channelChanged = values.deliveryChannel !== editing.deliveryChannel;
        const targetUnchangedMasked =
          editing.deliveryTargetMasked &&
          !channelChanged &&
          values.deliveryTarget.trim() === editing.deliveryTarget.trim();

        const payload: UpdateBriefingSchedulePayload = {
          name: values.name.trim(),
          digestKind: values.digestKind,
          enabled: values.enabled,
          cronExpr: values.cronExpr.trim(),
          timezone: values.timezone.trim() || BRIEFING_DEFAULT_TIMEZONE,
          windowHours: values.windowHours,
          projectId: values.projectId ? values.projectId : null,
          deliveryChannel: values.deliveryChannel,
          onlyIfAnomalies: values.onlyIfAnomalies,
        };
        if (!targetUnchangedMasked) {
          payload.deliveryTarget = values.deliveryTarget.trim();
        }
        await updateBriefingSchedule(editing.id, payload);
        message.success(
          bi('简报订阅计划已更新', 'Briefing schedule updated'),
        );
      } else {
        const payload: CreateBriefingSchedulePayload = {
          name: values.name.trim(),
          digestKind: values.digestKind,
          enabled: values.enabled,
          cronExpr: values.cronExpr.trim(),
          timezone: values.timezone.trim() || BRIEFING_DEFAULT_TIMEZONE,
          windowHours: values.windowHours,
          projectId: values.projectId ? values.projectId : null,
          deliveryChannel: values.deliveryChannel,
          deliveryTarget: values.deliveryTarget.trim(),
          onlyIfAnomalies: values.onlyIfAnomalies,
        };
        await createBriefingSchedule(payload);
        message.success(
          bi('简报订阅计划已创建', 'Briefing schedule created'),
        );
      }
      onSaved();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      width={680}
      destroyOnHidden
      confirmLoading={saving}
      onCancel={onClose}
      onOk={() => void handleSubmit()}
      okText={editing ? bi('保存修改', 'Save Changes') : bi('创建计划', 'Create Schedule')}
      cancelText={bi('取消', 'Cancel')}
      title={
        <Space size={8}>
          <ClockCircleOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>
            {editing
              ? bi('编辑定时简报订阅', 'Edit Proactive Briefing Schedule')
              : bi('新建定时简报订阅', 'New Proactive Briefing Schedule')}
          </span>
        </Space>
      }
      data-testid="briefing-schedule-modal"
    >
      <Form
        form={form}
        layout="vertical"
        requiredMark="optional"
        style={{ marginTop: 12 }}
      >
        <Row gutter={12}>
          <Col xs={24} sm={14}>
            <Form.Item
              name="name"
              label={bi('计划名称', 'Schedule Name')}
              rules={[
                {
                  required: true,
                  whitespace: true,
                  message: bi('请输入订阅计划名称', 'Please enter a schedule name'),
                },
                {
                  max: 120,
                  message: bi('名称最长 120 个字符', 'Name cannot exceed 120 characters'),
                },
              ]}
            >
              <Input
                maxLength={120}
                placeholder={bi(
                  '例如: 每日 09:00 平台运维早报',
                  'e.g. Daily 09:00 Platform Ops Briefing',
                )}
                data-testid="briefing-form-name"
              />
            </Form.Item>
          </Col>

          <Col xs={24} sm={10}>
            <Form.Item
              name="digestKind"
              label={bi('简报类型', 'Digest Kind')}
              rules={[{ required: true }]}
            >
              <Select
                data-testid="briefing-form-digest-kind"
                options={BRIEFING_DIGEST_KINDS.map((kind) => ({
                  value: kind,
                  label: digestKindLabel(kind, bi),
                }))}
                optionRender={(opt) => {
                  const kind = opt.value as BriefingDigestKind;
                  return (
                    <div>
                      <div style={{ fontWeight: 500 }}>
                        {digestKindLabel(kind, bi)}
                      </div>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {digestKindDescription(kind, bi)}
                      </Text>
                    </div>
                  );
                }}
              />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item
          name="cronExpr"
          label={
            <Space size={6}>
              <span>{bi('Cron 调度表达式 (5 字段)', 'Cron Expression (5-Field)')}</span>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('分 时 日 月 周', 'min hour dom month dow')}
              </Text>
            </Space>
          }
          rules={[
            {
              required: true,
              whitespace: true,
              message: bi('请输入 5 字段 Cron 表达式', 'Please enter a 5-field cron expression'),
            },
            {
              validator: async (_, value: string | undefined) => {
                if (!value || !value.trim()) return;
                if (!isBasicCron5Field(value)) {
                  throw new Error(
                    bi(
                      '需为标准 5 字段纯数字 Cron (如 0 9 * * *)',
                      'Must be a standard 5-field numeric cron expression (e.g. 0 9 * * *)',
                    ),
                  );
                }
              },
            },
          ]}
          extra={
            <div style={{ marginTop: 8 }}>
              <Text
                type="secondary"
                style={{ fontSize: 12, display: 'block', marginBottom: 6 }}
              >
                {bi('常用排程快捷预设', 'Quick Cron Presets')}
              </Text>
              <Space size={[6, 6]} wrap>
                {BRIEFING_CRON_PRESETS.map((preset) => {
                  const active = watchedCron.trim() === preset.cronExpr;
                  return (
                    <Button
                      key={preset.key}
                      size="small"
                      type={active ? 'primary' : 'default'}
                      onClick={() =>
                        form.setFieldValue('cronExpr', preset.cronExpr)
                      }
                      data-testid={`cron-preset-${preset.key}`}
                    >
                      <span>{bi(preset.labelZh, preset.labelEn)}</span>
                      <span
                        style={{
                          marginLeft: 6,
                          fontFamily: FONT_STACKS.mono,
                          fontSize: 11,
                          opacity: active ? 0.92 : 0.72,
                        }}
                      >
                        {preset.cronExpr}
                      </span>
                    </Button>
                  );
                })}
              </Space>
            </div>
          }
        >
          <Input
            maxLength={80}
            style={{ fontFamily: FONT_STACKS.mono }}
            placeholder="0 9 * * *"
            data-testid="briefing-form-cron"
          />
        </Form.Item>

        <Row gutter={12}>
          <Col xs={24} sm={10}>
            <Form.Item
              name="timezone"
              label={bi('时区 (IANA)', 'Timezone (IANA)')}
              rules={[
                {
                  required: true,
                  message: bi('请选择时区', 'Please select a timezone'),
                },
              ]}
            >
              <Select
                showSearch
                options={timezoneOptions}
                data-testid="briefing-form-timezone"
              />
            </Form.Item>
          </Col>

          <Col xs={24} sm={7}>
            <Form.Item
              name="windowHours"
              label={bi('统计窗口 (小时)', 'Lookback Window (hrs)')}
              rules={[
                {
                  required: true,
                  type: 'number',
                  min: BRIEFING_MIN_WINDOW_HOURS,
                  max: BRIEFING_MAX_WINDOW_HOURS,
                  message: bi('范围 1 到 168 小时', 'Range: 1 to 168 hours'),
                },
              ]}
              extra={
                <Space size={4} wrap style={{ marginTop: 6 }}>
                  {BRIEFING_WINDOW_HOUR_PRESETS.map((hrs) => (
                    <Tag
                      key={hrs}
                      color={watchedWindow === hrs ? 'blue' : 'default'}
                      style={{ cursor: 'pointer', margin: 0 }}
                      onClick={() => form.setFieldValue('windowHours', hrs)}
                    >
                      {hrs === 168 ? '7d' : `${hrs}h`}
                    </Tag>
                  ))}
                </Space>
              }
            >
              <InputNumber
                min={BRIEFING_MIN_WINDOW_HOURS}
                max={BRIEFING_MAX_WINDOW_HOURS}
                style={{ width: '100%' }}
                data-testid="briefing-form-window"
              />
            </Form.Item>
          </Col>

          <Col xs={24} sm={7}>
            <Form.Item
              name="projectId"
              label={bi('归属项目范围', 'Project Scope')}
            >
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder={bi('全平台视角', 'All Platform')}
                options={projectOptions}
                data-testid="briefing-form-project"
              />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={12}>
          <Col xs={24} sm={9}>
            <Form.Item
              name="deliveryChannel"
              label={
                <Space size={4}>
                  <SendOutlined />
                  <span>{bi('投递渠道', 'Delivery Channel')}</span>
                </Space>
              }
              rules={[{ required: true }]}
            >
              <Select
                data-testid="briefing-form-channel"
                options={BRIEFING_DELIVERY_CHANNELS.map((ch) => ({
                  value: ch,
                  label: deliveryChannelLabel(ch, bi),
                }))}
              />
            </Form.Item>
          </Col>

          <Col xs={24} sm={15}>
            <Form.Item
              name="deliveryTarget"
              label={bi('投递目标', 'Delivery Target')}
              extra={
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {deliveryTargetHint(watchedChannel, bi)}
                </Text>
              }
              rules={[
                {
                  required: true,
                  whitespace: true,
                  message: bi('请输入投递目标', 'Please enter a delivery target'),
                },
                {
                  max: 512,
                  message: bi('最长 512 个字符', 'Maximum 512 characters'),
                },
              ]}
            >
              <Input
                maxLength={512}
                style={{ fontFamily: FONT_STACKS.mono }}
                placeholder={deliveryTargetPlaceholder(watchedChannel, bi)}
                data-testid="briefing-form-target"
              />
            </Form.Item>
          </Col>
        </Row>

        {editing?.deliveryTargetMasked && (
          <Alert
            type="info"
            showIcon
            icon={<LockOutlined />}
            style={{ marginBottom: 16 }}
            title={bi(
              '当前投递目标已脱敏显示；若不修改目标字段，保存时将保留服务端原始凭据。',
              'The saved target is redacted. Leave it unchanged to preserve the existing server credential.',
            )}
          />
        )}

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 16,
            justifyContent: 'space-between',
            padding: '12px 14px',
            borderRadius: 'var(--acf-radius-sm)',
            background: 'var(--acf-color-surface-raised)',
            border: '1px solid var(--acf-color-border)',
          }}
        >
          <Form.Item
            name="onlyIfAnomalies"
            valuePropName="checked"
            style={{ marginBottom: 0 }}
          >
            <Space size={10} align="start">
              <Switch data-testid="briefing-form-only-anomalies" />
              <div>
                <Space size={6}>
                  <BellOutlined style={{ color: 'var(--acf-color-warning)' }} />
                  <Text strong style={{ fontSize: 13 }}>
                    {bi('仅存在异常时发送 (静默降噪)', 'Only Deliver on Anomalies (Quiet Mode)')}
                  </Text>
                </Space>
                <div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi(
                      '开启后，若统计窗口内无异常将自动记为 skipped_quiet，避免健康时段打扰值守人员',
                      'When enabled, healthy windows record skipped_quiet instead of sending noisy alerts',
                    )}
                  </Text>
                </div>
              </div>
            </Space>
          </Form.Item>

          <Form.Item
            name="enabled"
            valuePropName="checked"
            style={{ marginBottom: 0 }}
          >
            <Space size={8}>
              <Text strong style={{ fontSize: 13 }}>
                {bi('启用调度', 'Schedule Active')}
              </Text>
              <Switch data-testid="briefing-form-enabled" />
            </Space>
          </Form.Item>
        </div>
      </Form>
    </Modal>
  );
}
