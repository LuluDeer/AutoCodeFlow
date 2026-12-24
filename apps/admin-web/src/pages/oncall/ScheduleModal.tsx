import { useEffect, useState } from 'react';
import {
  DatePicker,
  Input,
  Modal,
  Select,
  Space,
  Switch,
} from 'antd';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { createSchedule, updateSchedule } from './api';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { useScheduleUsers } from './users';
import type { OncallSchedule, RotationPeriod } from './types';

/**
 * 值班表新建 / 编辑弹窗。字段口径对齐后端 CreateOncallScheduleDto：
 * name ≤100；members 为内部用户 id 有序数组；anchorAt ISO 8601。
 */
export function ScheduleModal({
  open,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  initial: OncallSchedule | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const users = useScheduleUsers();
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('Asia/Shanghai');
  const [rotationPeriod, setRotationPeriod] = useState<RotationPeriod>('daily');
  const [anchorAt, setAnchorAt] = useState<Dayjs | null>(null);
  const [members, setMembers] = useState<number[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setName(initial.name);
      setTimezone(initial.timezone || 'Asia/Shanghai');
      setRotationPeriod(initial.rotationPeriod as RotationPeriod);
      setAnchorAt(dayjs(initial.anchorAt));
      setMembers(initial.members.map((m) => m.userId));
      setEnabled(initial.enabled);
    } else {
      setName('');
      setTimezone('Asia/Shanghai');
      setRotationPeriod('daily');
      setAnchorAt(null);
      setMembers([]);
      setEnabled(true);
    }
  }, [open, initial]);

  const periodOptions: Array<{ value: RotationPeriod; label: string }> = [
    { value: 'daily', label: t('oncall.schedule.rotation.daily') },
    { value: 'weekly', label: t('oncall.schedule.rotation.weekly') },
  ];

  const submit = async () => {
    if (!name.trim() || !anchorAt || members.length === 0) {
      message.warning(t('oncall.schedule.form.membersHint'));
      return;
    }
    setSubmitting(true);
    try {
      const body = {
        name: name.trim(),
        timezone: timezone.trim() || 'Asia/Shanghai',
        rotationPeriod,
        anchorAt: anchorAt.toISOString(),
        members,
        enabled,
      };
      if (initial) {
        await updateSchedule(initial.id, body);
      } else {
        await createSchedule(body);
      }
      message.success(t('oncall.common.submit'));
      onSaved();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const userOptions = users.map((u) => ({
    value: u.id,
    label: `${u.username} (${u.id})`,
  }));

  return (
    <Modal
      title={initial ? t('oncall.schedule.edit') : t('oncall.schedule.add')}
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('oncall.common.submit')}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div>
          <div>{t('oncall.schedule.form.name')}</div>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
          />
        </div>
        <Space size="middle">
          <div>
            <div>{t('oncall.schedule.form.timezone')}</div>
            <Input
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              maxLength={64}
              style={{ width: 180 }}
            />
          </div>
          <div>
            <div>{t('oncall.schedule.form.rotationPeriod')}</div>
            <Select
              value={rotationPeriod}
              style={{ width: 140 }}
              onChange={(v) => setRotationPeriod(v)}
              options={periodOptions}
            />
          </div>
          <div>
            <div>{t('oncall.schedule.form.anchorAt')}</div>
            <DatePicker
              showTime
              value={anchorAt}
              onChange={(v) => setAnchorAt(v)}
            />
          </div>
        </Space>
        <div>
          <div>{t('oncall.schedule.form.members')}</div>
          <Select
            mode="multiple"
            value={members}
            style={{ width: '100%' }}
            onChange={(v) => setMembers(v)}
            options={userOptions}
            placeholder={t('oncall.schedule.form.membersHint')}
          />
        </div>
        <Space>
          <Switch checked={enabled} onChange={setEnabled} />
          <span>{t('oncall.schedule.form.enabled')}</span>
        </Space>
      </Space>
    </Modal>
  );
}
