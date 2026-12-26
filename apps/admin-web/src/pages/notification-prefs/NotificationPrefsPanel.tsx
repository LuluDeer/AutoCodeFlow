/**
 * 个人通知免打扰 / 每日摘要偏好面板。
 *
 * 对接后端 `notification-prefs` 端点：GET 读取默认偏好；PATCH 局部保存；
 * POST clear-manual-dnd 清除手动临时免打扰。面板只读写当前用户偏好，不接受
 * 他人 userId。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  DatePicker,
  Form,
  Select,
  Space,
  Switch,
  Tag,
  TimePicker,
} from 'antd';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  clearManualDnd,
  getMyPrefs,
  patchMyPrefs,
  type NotificationPrefsView,
  type UpdatePrefsPayload,
} from './api';
import { MutedKindsEditor } from './MutedKindsEditor';

/** 常用时区（Select 可搜索；后端接受任意 IANA 时区字符串）。 */
const TIMEZONE_OPTIONS = [
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Berlin',
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
].map((value) => ({ value, label: value }));

const HH_MM_FORMAT = 'HH:mm';

/** 面板可选 props：`compact` 紧凑模式（窄间距），无必填 props。 */
export interface NotificationPrefsPanelProps {
  compact?: boolean;
}

function toHHmm(value: Dayjs | null): string | null {
  return value ? value.format(HH_MM_FORMAT) : null;
}

export function NotificationPrefsPanel({ compact = false }: NotificationPrefsPanelProps) {
  const { t } = useTranslation();
  const [view, setView] = useState<NotificationPrefsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [form, setForm] = useState<UpdatePrefsPayload>({
    dndEnabled: false,
    dndStart: null,
    dndEnd: null,
    timezone: 'Asia/Shanghai',
    dndUntil: null,
    allowCritical: true,
    digestEnabled: false,
    digestTime: '09:00',
    mutedKinds: [],
  });

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    getMyPrefs()
      .then((prefs) => {
        if (!mounted) return;
        setView(prefs);
        setForm({
          dndEnabled: prefs.dndEnabled,
          dndStart: prefs.dndStart,
          dndEnd: prefs.dndEnd,
          timezone: prefs.timezone,
          dndUntil: prefs.dndUntil,
          allowCritical: prefs.allowCritical,
          digestEnabled: prefs.digestEnabled,
          digestTime: prefs.digestTime,
          mutedKinds: Array.isArray(prefs.mutedKinds) ? prefs.mutedKinds : [],
        });
      })
      .catch((err: unknown) => {
        if (mounted) showApiError(err);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  function set<K extends keyof UpdatePrefsPayload>(key: K, value: UpdatePrefsPayload[K]): void {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function onSave(): Promise<void> {
    setSaving(true);
    try {
      const saved = await patchMyPrefs({
        dndEnabled: form.dndEnabled,
        dndStart: form.dndStart,
        dndEnd: form.dndEnd,
        timezone: form.timezone,
        allowCritical: form.allowCritical,
        digestEnabled: form.digestEnabled,
        digestTime: form.digestTime,
        mutedKinds: form.mutedKinds ?? [],
      });
      setView(saved);
      message.success(t('notificationPrefs.saved'));
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  }

  async function onClearManualDnd(): Promise<void> {
    setClearing(true);
    try {
      const saved = await clearManualDnd();
      setView(saved);
      setForm((prev) => ({ ...prev, dndUntil: saved.dndUntil }));
      message.success(t('notificationPrefs.manualCleared'));
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setClearing(false);
    }
  }

  const manualDndActive = !!form.dndUntil;
  const startDayjs = form.dndStart ? dayjs(form.dndStart, HH_MM_FORMAT) : null;
  const endDayjs = form.dndEnd ? dayjs(form.dndEnd, HH_MM_FORMAT) : null;
  const digestDayjs = form.digestTime ? dayjs(form.digestTime, HH_MM_FORMAT) : null;
  const manualDndDayjs = form.dndUntil ? dayjs(form.dndUntil) : null;

  return (
    <Card
      title={t('notificationPrefs.title')}
      data-testid="notification-prefs-panel"
      size={compact ? 'small' : undefined}
      loading={loading}
    >
      <Form layout="vertical" size={compact ? 'small' : 'middle'}>
        <Form.Item label={t('notificationPrefs.dndEnabled')}>
          <Space align="center">
            <Switch
              checked={!!form.dndEnabled}
              onChange={(checked) => set('dndEnabled', checked)}
              data-testid="notification-prefs-dnd-switch"
            />
            <span>{t('notificationPrefs.dndEnabledHint')}</span>
          </Space>
        </Form.Item>

        {form.dndEnabled ? (
          <>
            <Space size="middle" wrap>
              <Form.Item label={t('notificationPrefs.dndStart')}>
                <TimePicker
                  value={startDayjs}
                  format={HH_MM_FORMAT}
                  onChange={(value: Dayjs | null) => set('dndStart', toHHmm(value))}
                  minuteStep={30}
                  data-testid="notification-prefs-dnd-start"
                />
              </Form.Item>
              <Form.Item label={t('notificationPrefs.dndEnd')}>
                <TimePicker
                  value={endDayjs}
                  format={HH_MM_FORMAT}
                  onChange={(value: Dayjs | null) => set('dndEnd', toHHmm(value))}
                  minuteStep={30}
                  data-testid="notification-prefs-dnd-end"
                />
              </Form.Item>
              <Form.Item label={t('notificationPrefs.timezone')}>
                <Select
                  showSearch
                  style={{ minWidth: 180 }}
                  value={form.timezone}
                  options={TIMEZONE_OPTIONS}
                  onChange={(value: string) => set('timezone', value)}
                  data-testid="notification-prefs-timezone"
                />
              </Form.Item>
            </Space>
          </>
        ) : null}

        <Form.Item label={t('notificationPrefs.manualDnd')}>
          <Space align="center" wrap>
            <DatePicker
              showTime
              value={manualDndDayjs}
              onChange={(value: Dayjs | null) =>
                set('dndUntil', value ? value.toISOString() : null)
              }
              placeholder={t('notificationPrefs.manualDndPlaceholder')}
              data-testid="notification-prefs-manual-dnd-picker"
            />
            {manualDndActive ? (
              <>
                <Tag color="orange" data-testid="notification-prefs-manual-tag">
                  {t('notificationPrefs.manualActive')}
                </Tag>
                <Button
                  size="small"
                  danger
                  loading={clearing}
                  onClick={onClearManualDnd}
                  data-testid="notification-prefs-clear-manual"
                >
                  {t('notificationPrefs.clearManual')}
                </Button>
              </>
            ) : null}
          </Space>
        </Form.Item>

        <Form.Item label={t('notificationPrefs.allowCritical')}>
          <Space align="center">
            <Switch
              checked={!!form.allowCritical}
              onChange={(checked) => set('allowCritical', checked)}
              data-testid="notification-prefs-allow-critical"
            />
            <span>{t('notificationPrefs.allowCriticalHint')}</span>
          </Space>
        </Form.Item>

        <Form.Item label={t('notificationPrefs.digestEnabled')}>
          <Space align="center" wrap>
            <Switch
              checked={!!form.digestEnabled}
              onChange={(checked) => set('digestEnabled', checked)}
              data-testid="notification-prefs-digest-switch"
            />
            {form.digestEnabled ? (
              <TimePicker
                value={digestDayjs}
                format={HH_MM_FORMAT}
                onChange={(value: Dayjs | null) =>
                  set('digestTime', toHHmm(value) ?? '09:00')
                }
                minuteStep={30}
                data-testid="notification-prefs-digest-time"
              />
            ) : null}
          </Space>
        </Form.Item>

        <Form.Item label={t('notificationPrefs.mutedKinds.label')}>
          <MutedKindsEditor
            value={form.mutedKinds ?? []}
            onChange={(next) => set('mutedKinds', next)}
          />
        </Form.Item>

        <Button
          type="primary"
          loading={saving}
          onClick={onSave}
          data-testid="notification-prefs-save"
        >
          {t('notificationPrefs.save')}
        </Button>
      </Form>
      {view?.lastDigestAt ? (
        <div data-testid="notification-prefs-last-digest">
          {t('notificationPrefs.lastDigestAt', { time: view.lastDigestAt })}
        </div>
      ) : null}
    </Card>
  );
}

export default NotificationPrefsPanel;
