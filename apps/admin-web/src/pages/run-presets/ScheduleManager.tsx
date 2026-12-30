/**
 * W5-7：某条预设下的定时计划管理弹窗。
 *
 * 列出选中预设的计划、新建计划（常用 cron 预设下拉 + cron 输入 + 启停开关）、
 * 启停翻转与删除；状态 / 下次 / 上次触发时刻回显。权限跟随预设，非属主不可写。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
} from 'antd';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';
import { runPresetsApi } from './api';
import { showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import type { RunPreset, RunPresetSchedule, ScheduleLastStatus } from './types';

interface ScheduleManagerProps {
  open: boolean;
  /** 当前选中的预设；null 表示未选中。 */
  preset: RunPreset | null;
  onClose: () => void;
}

const STATUS_COLOR: Record<ScheduleLastStatus, string> = {
  triggered: 'green',
  failed: 'red',
  skipped: 'orange',
};

function formatTime(iso: string | null): string {
  return iso ? dayjs(iso).format('MM-DD HH:mm') : '—';
}

export default function ScheduleManager({ open, preset, onClose }: ScheduleManagerProps) {
  const { t } = useTranslation();
  const [schedules, setSchedules] = useState<RunPresetSchedule[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cron, setCron] = useState('');
  const [enabled, setEnabled] = useState(true);

  const load = useCallback(async () => {
    if (!preset) return;
    setLoading(true);
    try {
      const res = await runPresetsApi.listSchedules(preset.id);
      setSchedules(res.items);
    } catch (err) {
      showApiError(err);
    } finally {
      setLoading(false);
    }
  }, [preset]);

  useEffect(() => {
    if (open) {
      setCron('');
      setEnabled(true);
      void load();
    }
  }, [open, load]);

  const handleCreate = async () => {
    if (!preset || !cron.trim()) return;
    setBusy(true);
    try {
      await runPresetsApi.createSchedule({
        presetId: preset.id,
        cronExpression: cron.trim(),
        enabled,
      });
      setCron('');
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (schedule: RunPresetSchedule) => {
    try {
      await runPresetsApi.toggleSchedule(schedule.id);
      await load();
    } catch (err) {
      showApiError(err);
    }
  };

  const handleRemove = async (schedule: RunPresetSchedule) => {
    try {
      await runPresetsApi.removeSchedule(schedule.id);
      await load();
    } catch (err) {
      showApiError(err);
    }
  };

  const statusLabel = (status: ScheduleLastStatus | null) => {
    switch (status) {
      case 'triggered':
        return t('runPresets.schedule.status.triggered');
      case 'failed':
        return t('runPresets.schedule.status.failed');
      case 'skipped':
        return t('runPresets.schedule.status.skipped');
      default:
        return t('runPresets.schedule.status.none');
    }
  };

  return (
    <Modal
      open={open}
      title={t('runPresets.schedule.title')}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{t('runPresets.common.cancel')}</Button>
        </Space>
      }
    >
      <Form layout="vertical">
        <Form.Item label={t('runPresets.schedule.cronLabel')}>
          <Space wrap>
            <Select
              style={{ width: 160 }}
              placeholder={t('runPresets.schedule.presetPlaceholder')}
              options={[
                { label: t('runPresets.schedule.preset.every5m'), value: '*/5 * * * *' },
                { label: t('runPresets.schedule.preset.every15m'), value: '*/15 * * * *' },
                { label: t('runPresets.schedule.preset.everyHour'), value: '0 * * * *' },
                { label: t('runPresets.schedule.preset.daily9'), value: '0 9 * * *' },
                { label: t('runPresets.schedule.preset.daily18'), value: '0 18 * * *' },
              ]}
              onChange={(value: string) => setCron(value)}
              value={undefined}
              allowClear
            />
            <Input
              style={{ width: 220 }}
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder={t('runPresets.schedule.cronPlaceholder')}
              maxLength={64}
            />
          </Space>
        </Form.Item>
        <Form.Item label={t('runPresets.schedule.enabledLabel')}>
          <Switch checked={enabled} onChange={setEnabled} />
        </Form.Item>
        <Button type="primary" loading={busy} disabled={!cron.trim()} onClick={handleCreate}>
          {t('runPresets.schedule.addButton')}
        </Button>
      </Form>

      <Spin spinning={loading}>
        {schedules.length === 0 ? (
          <Empty description={t('runPresets.schedule.empty')} />
        ) : (
          <Space orientation="vertical" style={{ width: '100%' }}>
            {schedules.map((schedule) => (
              <Space key={schedule.id} wrap align="center">
                <Tag color={schedule.lastStatus ? STATUS_COLOR[schedule.lastStatus] : 'default'}>
                  {statusLabel(schedule.lastStatus)}
                </Tag>
                <strong>{schedule.cronExpression}</strong>
                <span>{t('runPresets.schedule.nextRunAt')}: {formatTime(schedule.nextRunAt)}</span>
                <span>{t('runPresets.schedule.lastRunAt')}: {formatTime(schedule.lastRunAt)}</span>
                <Switch checked={schedule.enabled} onChange={() => handleToggle(schedule)} />
                <Button
                  size="small"
                  danger
                  onClick={(event) => {
                    void dangerPopconfirm({
                      title: t('runPresets.schedule.deleteConfirm'),
                      event,
                    }).then((confirmed) => {
                      if (confirmed) handleRemove(schedule);
                    });
                  }}
                >
                  {t('runPresets.common.delete')}
                </Button>
              </Space>
            ))}
          </Space>
        )}
      </Spin>
    </Modal>
  );
}
