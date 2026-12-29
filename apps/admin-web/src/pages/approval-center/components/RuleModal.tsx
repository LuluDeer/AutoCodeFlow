import { useEffect, useState } from 'react';
import { Input, InputNumber, Modal, Select, Space, Switch } from 'antd';
import { useTranslation } from 'react-i18next';
import { createSlaRule, updateSlaRule } from '../api';
import { showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';
import type { SlaRule, SlaRuleSource } from '../types';

/**
 * SLA 规则新建 / 编辑弹窗。字段口径与后端 DTO 一致：
 * name ≤100；minAgeMinutes 1..10080；remindAgainMinutes 0..43200（0 = 只催一次）。
 */
export function RuleModal({
  open,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  initial: SlaRule | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [source, setSource] = useState<SlaRuleSource>('all');
  const [minAgeMinutes, setMinAgeMinutes] = useState(60);
  const [remindAgainMinutes, setRemindAgainMinutes] = useState(240);
  const [enabled, setEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setName(initial.name);
      setSource(initial.source);
      setMinAgeMinutes(initial.minAgeMinutes);
      setRemindAgainMinutes(initial.remindAgainMinutes);
      setEnabled(initial.enabled);
    } else {
      setName('');
      setSource('all');
      setMinAgeMinutes(60);
      setRemindAgainMinutes(240);
      setEnabled(true);
    }
  }, [open, initial]);

  const sourceOptions: Array<{ value: SlaRuleSource; label: string }> = [
    { value: 'all', label: t('approvalCenter.source.all') },
    {
      value: 'agent_approval',
      label: t('approvalCenter.source.agent_approval'),
    },
    {
      value: 'employee_grant_request',
      label: t('approvalCenter.source.employee_grant_request'),
    },
    {
      value: 'employee_decision',
      label: t('approvalCenter.source.employee_decision'),
    },
    {
      value: 'app_deployment',
      label: t('approvalCenter.source.app_deployment'),
    },
  ];

  const submit = async () => {
    if (!name.trim()) {
      message.warning(t('approvalCenter.rules.formNameRequired'));
      return;
    }
    setSubmitting(true);
    try {
      const body = {
        name: name.trim(),
        source,
        minAgeMinutes,
        remindAgainMinutes,
        enabled,
      };
      if (initial) {
        await updateSlaRule(initial.id, body);
      } else {
        await createSlaRule(body);
      }
      message.success(t('approvalCenter.rules.formSubmit'));
      onSaved();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={
        initial ? t('approvalCenter.rules.edit') : t('approvalCenter.rules.add')
      }
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('approvalCenter.rules.formSubmit')}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div>
          <div>{t('approvalCenter.rules.formName')}</div>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            placeholder={t('approvalCenter.rules.formNameRequired')}
          />
        </div>
        <div>
          <div>{t('approvalCenter.rules.formSource')}</div>
          <Select
            value={source}
            style={{ width: '100%' }}
            onChange={(v) => setSource(v)}
            options={sourceOptions}
          />
        </div>
        <Space size="middle">
          <div>
            <div>{t('approvalCenter.rules.formMinAge')}</div>
            <InputNumber
              min={1}
              max={10080}
              value={minAgeMinutes}
              onChange={(v) => setMinAgeMinutes(typeof v === 'number' ? v : 60)}
            />
          </div>
          <div>
            <div>{t('approvalCenter.rules.formRemind')}</div>
            <InputNumber
              min={0}
              max={43200}
              value={remindAgainMinutes}
              onChange={(v) =>
                setRemindAgainMinutes(typeof v === 'number' ? v : 240)
              }
            />
          </div>
        </Space>
        <Space>
          <Switch checked={enabled} onChange={setEnabled} />
          <span>{t('approvalCenter.rules.formEnabled')}</span>
        </Space>
      </Space>
    </Modal>
  );
}
