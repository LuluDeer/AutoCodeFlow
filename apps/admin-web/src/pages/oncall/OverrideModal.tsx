import { useEffect, useState } from 'react';
import { DatePicker, Input, Modal, Select, Space } from 'antd';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import { createOverride } from './api';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { useScheduleUsers, userLabel } from './users';
import type { OncallSchedule } from './types';

/**
 * 覆盖窗口新建弹窗。字段口径对齐后端 CreateOverrideDto：
 * startsAt / endsAt 为 ISO 8601 半开区间；userId 为内部用户 id。
 */
export function OverrideModal({
  open,
  schedules,
  onClose,
  onSaved,
}: {
  open: boolean;
  schedules: OncallSchedule[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const users = useScheduleUsers();
  const [scheduleId, setScheduleId] = useState<string | undefined>();
  const [userId, setUserId] = useState<number | undefined>();
  const [startsAt, setStartsAt] = useState<Dayjs | null>(null);
  const [endsAt, setEndsAt] = useState<Dayjs | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setScheduleId(schedules[0]?.id);
    setUserId(undefined);
    setStartsAt(null);
    setEndsAt(null);
    setReason('');
  }, [open, schedules]);

  const submit = async () => {
    if (!scheduleId || userId == null || !startsAt || !endsAt) {
      message.warning(t('oncall.schedule.override.add'));
      return;
    }
    if (!endsAt.isAfter(startsAt)) {
      message.warning(t('oncall.schedule.override.endsAt'));
      return;
    }
    setSubmitting(true);
    try {
      await createOverride({
        scheduleId,
        userId,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        reason: reason.trim() || undefined,
      });
      message.success(t('oncall.common.submit'));
      onSaved();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const scheduleOptions = schedules.map((s) => ({
    value: s.id,
    label: s.name,
  }));
  const userOptions = users.map((u) => ({
    value: u.id,
    label: userLabel(users, u.id),
  }));

  return (
    <Modal
      title={t('oncall.schedule.override.add')}
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('oncall.common.submit')}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div>
          <div>{t('oncall.schedule.override.schedule')}</div>
          <Select
            value={scheduleId}
            style={{ width: '100%' }}
            onChange={(v) => setScheduleId(v)}
            options={scheduleOptions}
          />
        </div>
        <div>
          <div>{t('oncall.schedule.override.user')}</div>
          <Select
            value={userId}
            style={{ width: '100%' }}
            onChange={(v) => setUserId(v)}
            options={userOptions}
          />
        </div>
        <Space size="middle">
          <div>
            <div>{t('oncall.schedule.override.startsAt')}</div>
            <DatePicker
              showTime
              value={startsAt}
              onChange={(v) => setStartsAt(v)}
            />
          </div>
          <div>
            <div>{t('oncall.schedule.override.endsAt')}</div>
            <DatePicker
              showTime
              value={endsAt}
              onChange={(v) => setEndsAt(v)}
            />
          </div>
        </Space>
        <div>
          <div>{t('oncall.schedule.override.reason')}</div>
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={255}
          />
        </div>
      </Space>
    </Modal>
  );
}
