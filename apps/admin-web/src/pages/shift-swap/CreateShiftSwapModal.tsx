/**
 * W7-5 发起换班申请弹窗。
 *
 * 表单字段：值班表 ID、接班同事用户 ID（数字）、起止时间、原因。客户端先做
 * 必填与窗口校验；服务端仍会复核窗口、值班表与目标用户存在性。
 */
import { useState } from 'react';
import type { Dayjs } from 'dayjs';
import { DatePicker, Form, Input, InputNumber, Modal, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { createShiftSwap } from '../../api/shiftSwap';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

export interface CreateShiftSwapModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

export default function CreateShiftSwapModal({
  open,
  onClose,
  onCreated,
}: CreateShiftSwapModalProps) {
  const { t } = useTranslation();

  const [scheduleId, setScheduleId] = useState('');
  const [targetUserId, setTargetUserId] = useState<number | null>(null);
  const [startsAt, setStartsAt] = useState<Dayjs | null>(null);
  const [endsAt, setEndsAt] = useState<Dayjs | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [validation, setValidation] = useState('');

  const reset = () => {
    setScheduleId('');
    setTargetUserId(null);
    setStartsAt(null);
    setEndsAt(null);
    setReason('');
    setValidation('');
  };

  const submit = async () => {
    if (submitting) return;
    if (!scheduleId.trim()) {
      setValidation(t('shiftSwap.form.scheduleIdRequired'));
      return;
    }
    if (targetUserId == null || !Number.isInteger(targetUserId) || targetUserId < 1) {
      setValidation(t('shiftSwap.form.targetUserIdRequired'));
      return;
    }
    if (!startsAt) {
      setValidation(t('shiftSwap.form.startsAtRequired'));
      return;
    }
    if (!endsAt) {
      setValidation(t('shiftSwap.form.endsAtRequired'));
      return;
    }
    if (!endsAt.isAfter(startsAt)) {
      setValidation(t('shiftSwap.form.endsAtAfterStartsAt'));
      return;
    }

    setValidation('');
    setSubmitting(true);
    try {
      await createShiftSwap({
        scheduleId: scheduleId.trim(),
        targetUserId,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        reason: reason.trim() || undefined,
      });
      message.success(t('shiftSwap.createSuccess'));
      reset();
      onClose();
      onCreated();
    } catch (error: unknown) {
      showApiError(error, t('shiftSwap.createFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('shiftSwap.createTitle')}
      okText={t('shiftSwap.form.submit')}
      cancelText={t('shiftSwap.form.cancel')}
      confirmLoading={submitting}
      destroyOnHidden
      onCancel={onClose}
      onOk={() => void submit()}
    >
      <Form layout="vertical">
        <Form.Item label={t('shiftSwap.form.scheduleId')} required>
          <Input
            value={scheduleId}
            maxLength={64}
            placeholder={t('shiftSwap.form.scheduleIdPlaceholder')}
            onChange={(event) => {
              setScheduleId(event.target.value);
              setValidation('');
            }}
          />
        </Form.Item>
        <Form.Item label={t('shiftSwap.form.targetUserId')} required>
          <InputNumber
            value={targetUserId}
            min={1}
            precision={0}
            style={{ width: '100%' }}
            placeholder={t('shiftSwap.form.targetUserIdPlaceholder')}
            onChange={(value) => {
              setTargetUserId(typeof value === 'number' ? value : null);
              setValidation('');
            }}
          />
        </Form.Item>
        <Form.Item label={t('shiftSwap.form.startsAt')} required>
          <DatePicker
            showTime
            style={{ width: '100%' }}
            value={startsAt}
            onChange={(value) => {
              setStartsAt(value);
              setValidation('');
            }}
          />
        </Form.Item>
        <Form.Item label={t('shiftSwap.form.endsAt')} required>
          <DatePicker
            showTime
            style={{ width: '100%' }}
            value={endsAt}
            onChange={(value) => {
              setEndsAt(value);
              setValidation('');
            }}
          />
        </Form.Item>
        <Form.Item label={t('shiftSwap.form.reason')}>
          <Input.TextArea
            rows={3}
            maxLength={500}
            showCount
            value={reason}
            placeholder={t('shiftSwap.form.reasonPlaceholder')}
            onChange={(event) => setReason(event.target.value)}
          />
        </Form.Item>
        {validation ? (
          <Typography.Text type="danger">{validation}</Typography.Text>
        ) : null}
      </Form>
    </Modal>
  );
}
