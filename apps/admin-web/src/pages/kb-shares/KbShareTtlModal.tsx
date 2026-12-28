import { useEffect, useState } from 'react';
import { Form, InputNumber, Modal } from 'antd';
import { useTranslation } from 'react-i18next';

import { updateKbShareTtl } from '../../api/kbShares';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { KbShareItem } from './types';

interface Props {
  record: KbShareItem | null;
  onClose: () => void;
  onUpdated: () => void;
}

export default function KbShareTtlModal({ record, onClose, onUpdated }: Props) {
  const { t } = useTranslation();
  const [ttlDays, setTtlDays] = useState(7);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (record) setTtlDays(record.ttlDays);
  }, [record]);

  const submit = async () => {
    if (!record || submitting) return;
    if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 90) {
      message.error(t('kbShares.create.ttlInvalid'));
      return;
    }
    setSubmitting(true);
    try {
      await updateKbShareTtl(record.id, ttlDays);
      message.success(t('kbShares.actionSuccess'));
      onUpdated();
      onClose();
    } catch (error: unknown) {
      showApiError(error, t('kbShares.actionFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t('kbShares.ttl.title')}
      open={record !== null}
      onCancel={onClose}
      onOk={() => void submit()}
      confirmLoading={submitting}
      okText={t('kbShares.action.submit')}
      cancelText={t('kbShares.action.cancel')}
      destroyOnHidden
    >
      <Form layout="vertical">
        <Form.Item label={t('kbShares.ttl.label')}>
          <InputNumber
            min={1}
            max={90}
            precision={0}
            value={ttlDays}
            onChange={(v) => setTtlDays(v ?? 7)}
            style={{ width: '100%' }}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
