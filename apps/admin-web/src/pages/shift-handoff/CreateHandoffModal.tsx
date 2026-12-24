/**
 * W6-2 新建交接单弹窗。
 *
 * 打开即拉一次快照预览（与建单同一采集口径），让交班人在落库前就知道这班到底
 * 有多少未结任务 / 待审批 / 活跃会话 —— 而不是先建单再看详情。预览失败只提示，
 * 不阻断创建：建单时后端会重新采集。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, Modal, Space, Spin, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { shiftHandoffsApi } from '../../api/shiftHandoff';
import type { ShiftHandoffContext } from './types';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import HandoffContextSections from './HandoffContextSections';

const { Text } = Typography;

export interface CreateHandoffModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

export default function CreateHandoffModal({ open, onClose, onCreated }: CreateHandoffModalProps) {
  const { t } = useTranslation();

  const [shiftLabel, setShiftLabel] = useState('');
  const [teamKey, setTeamKey] = useState('');
  const [toUserId, setToUserId] = useState('');
  const [summary, setSummary] = useState('');
  const [context, setContext] = useState<ShiftHandoffContext | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [validation, setValidation] = useState('');

  const loadPreview = useCallback(async () => {
    setPreviewing(true);
    setPreviewError(null);
    try {
      setContext(await shiftHandoffsApi.preview());
    } catch (error: unknown) {
      setPreviewError(error);
      setContext(null);
    } finally {
      setPreviewing(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadPreview();
  }, [open, loadPreview]);

  const reset = () => {
    setShiftLabel('');
    setTeamKey('');
    setToUserId('');
    setSummary('');
    setValidation('');
  };

  const submit = async () => {
    if (submitting) return;
    if (!shiftLabel.trim()) {
      setValidation(t('shiftHandoff.form.shiftLabelRequired'));
      return;
    }
    setValidation('');
    setSubmitting(true);
    try {
      await shiftHandoffsApi.create({
        shiftLabel: shiftLabel.trim(),
        teamKey: teamKey.trim() || undefined,
        toUserId: toUserId.trim() || undefined,
        summary: summary.trim() || undefined,
      });
      message.success(t('shiftHandoff.form.created'));
      reset();
      onClose();
      onCreated();
    } catch (error: unknown) {
      showApiError(error, t('shiftHandoff.form.createFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('shiftHandoff.form.createTitle')}
      okText={t('shiftHandoff.form.submit')}
      cancelText={t('shiftHandoff.form.cancel')}
      confirmLoading={submitting}
      destroyOnHidden
      width={640}
      onCancel={onClose}
      onOk={() => void submit()}
    >
      <Form layout="vertical">
        <Form.Item label={t('shiftHandoff.form.shiftLabel')} required>
          <Input
            value={shiftLabel}
            maxLength={64}
            placeholder={t('shiftHandoff.form.shiftLabelPlaceholder')}
            onChange={(event) => {
              setShiftLabel(event.target.value);
              setValidation('');
            }}
          />
          {validation && (
            <Text type="danger" style={{ fontSize: 12 }}>
              {validation}
            </Text>
          )}
        </Form.Item>
        <Form.Item label={t('shiftHandoff.form.teamKey')}>
          <Input
            value={teamKey}
            maxLength={64}
            placeholder={t('shiftHandoff.form.teamKeyPlaceholder')}
            onChange={(event) => setTeamKey(event.target.value)}
          />
        </Form.Item>
        <Form.Item
          label={t('shiftHandoff.form.toUserId')}
          extra={t('shiftHandoff.form.toUserIdHint')}
        >
          <Input
            value={toUserId}
            maxLength={64}
            placeholder={t('shiftHandoff.form.toUserIdPlaceholder')}
            onChange={(event) => setToUserId(event.target.value)}
          />
        </Form.Item>
        <Form.Item label={t('shiftHandoff.form.summary')}>
          <Input.TextArea
            rows={3}
            maxLength={4000}
            showCount
            value={summary}
            placeholder={t('shiftHandoff.form.summaryPlaceholder')}
            onChange={(event) => setSummary(event.target.value)}
          />
        </Form.Item>

        <Form.Item
          label={
            <Space size={8}>
              <span>{t('shiftHandoff.form.preview')}</span>
              <Button size="small" loading={previewing} onClick={() => void loadPreview()}>
                {t('shiftHandoff.form.previewRefresh')}
              </Button>
            </Space>
          }
        >
          {previewing ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 16 }}>
              <Spin />
            </div>
          ) : previewError ? (
            <Text type="secondary">{t('shiftHandoff.form.previewFailed')}</Text>
          ) : context ? (
            <HandoffContextSections context={context} />
          ) : null}
        </Form.Item>
      </Form>
    </Modal>
  );
}
