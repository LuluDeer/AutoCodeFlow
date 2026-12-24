/**
 * W6-3 入职模板新建 / 编辑弹窗。
 *
 * 字段口径对齐后端 `CreateOnboardingTemplateDto` / `UpdateOnboardingTemplateDto`：
 * 清单项至少 1 项、最多 50 项，key 在模板内唯一（重复由后端 400 兜底，前端只做
 * 空值与空 key 的轻校验，避免把两份校验逻辑写出漂移）。
 */
import { useEffect, useState } from 'react';
import { Button, Input, InputNumber, Modal, Space, Switch } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { createOnboardingTemplate, updateOnboardingTemplate } from '../../api/onboarding';
import type { OnboardingTemplateItemInput, OnboardingTemplateView } from './types';

interface TemplateModalProps {
  open: boolean;
  initial: OnboardingTemplateView | null;
  onClose: () => void;
  onSaved: () => void;
}

interface ItemDraft {
  key: string;
  title: string;
  description: string;
  ownerRole: string;
  dueOffsetDays: number | null;
}

const emptyItem = (): ItemDraft => ({
  key: '',
  title: '',
  description: '',
  ownerRole: '',
  dueOffsetDays: null,
});

export default function TemplateModal({ open, initial, onClose, onSaved }: TemplateModalProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [department, setDepartment] = useState('');
  const [roleKey, setRoleKey] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [items, setItems] = useState<ItemDraft[]>([emptyItem()]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setName(initial.name);
      setDescription(initial.description ?? '');
      setDepartment(initial.department ?? '');
      setRoleKey(initial.roleKey ?? '');
      setEnabled(initial.enabled);
      setItems(
        initial.items.map((item) => ({
          key: item.key,
          title: item.title,
          description: item.description ?? '',
          ownerRole: item.ownerRole ?? '',
          dueOffsetDays: item.dueOffsetDays,
        })),
      );
    } else {
      setName('');
      setDescription('');
      setDepartment('');
      setRoleKey('');
      setEnabled(true);
      setItems([emptyItem()]);
    }
  }, [open, initial]);

  const patchItem = (index: number, patch: Partial<ItemDraft>) => {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const submit = async () => {
    const normalized: OnboardingTemplateItemInput[] = items
      .map((item) => ({
        key: item.key.trim(),
        title: item.title.trim(),
        description: item.description.trim() || null,
        ownerRole: item.ownerRole.trim() || null,
        dueOffsetDays: item.dueOffsetDays,
      }))
      .filter((item) => item.key !== '' || item.title !== '');

    if (!name.trim()) {
      message.warning(t('onboarding.templates.form.name'));
      return;
    }
    if (normalized.length === 0) {
      message.warning(t('onboarding.templates.form.atLeastOneItem'));
      return;
    }
    if (normalized.some((item) => !item.key || !item.title)) {
      message.warning(t('onboarding.templates.form.itemsHint'));
      return;
    }

    setSubmitting(true);
    try {
      const body = {
        name: name.trim(),
        description: description.trim() || null,
        department: department.trim() || null,
        roleKey: roleKey.trim() || null,
        enabled,
        items: normalized,
      };
      if (initial) {
        await updateOnboardingTemplate(initial.id, body);
      } else {
        await createOnboardingTemplate(body);
      }
      message.success(t('onboarding.templates.saved'));
      onSaved();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={initial ? t('onboarding.templates.editTitle') : t('onboarding.templates.createTitle')}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('onboarding.action.save')}
      cancelText={t('onboarding.action.cancel')}
      confirmLoading={submitting}
      width={860}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('onboarding.templates.form.name')}
          aria-label={t('onboarding.templates.form.name')}
          maxLength={100}
        />
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('onboarding.templates.form.description')}
          aria-label={t('onboarding.templates.form.description')}
        />
        <Space orientation="horizontal" size="middle" wrap>
          <Input
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            placeholder={t('onboarding.templates.form.department')}
            aria-label={t('onboarding.templates.form.department')}
            style={{ width: 220 }}
            maxLength={64}
          />
          <Input
            value={roleKey}
            onChange={(e) => setRoleKey(e.target.value)}
            placeholder={t('onboarding.templates.form.roleKey')}
            aria-label={t('onboarding.templates.form.roleKey')}
            style={{ width: 220 }}
            maxLength={64}
          />
          <Space orientation="horizontal" size="small">
            <span>{t('onboarding.templates.form.enabled')}</span>
            <Switch checked={enabled} onChange={setEnabled} />
          </Space>
        </Space>

        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <strong>{t('onboarding.templates.form.items')}</strong>
          {items.map((item, index) => (
            <Space key={index} orientation="vertical" size="small" style={{ width: '100%' }}>
              <Space orientation="horizontal" size="small" wrap>
                <Input
                  value={item.key}
                  onChange={(e) => patchItem(index, { key: e.target.value })}
                  placeholder={t('onboarding.templates.form.itemKey')}
                  aria-label={t('onboarding.templates.form.itemKey')}
                  style={{ width: 150 }}
                  maxLength={64}
                />
                <Input
                  value={item.title}
                  onChange={(e) => patchItem(index, { title: e.target.value })}
                  placeholder={t('onboarding.templates.form.itemTitle')}
                  aria-label={t('onboarding.templates.form.itemTitle')}
                  style={{ width: 240 }}
                  maxLength={120}
                />
                <Input
                  value={item.ownerRole}
                  onChange={(e) => patchItem(index, { ownerRole: e.target.value })}
                  placeholder={t('onboarding.templates.form.itemOwnerRole')}
                  aria-label={t('onboarding.templates.form.itemOwnerRole')}
                  style={{ width: 130 }}
                  maxLength={32}
                />
                <InputNumber
                  value={item.dueOffsetDays}
                  onChange={(value) => patchItem(index, { dueOffsetDays: value ?? null })}
                  placeholder={t('onboarding.templates.form.itemDueOffset')}
                  aria-label={t('onboarding.templates.form.itemDueOffset')}
                  min={0}
                  max={365}
                  style={{ width: 150 }}
                />
                <Button
                  danger
                  size="small"
                  icon={<DeleteOutlined />}
                  aria-label={t('onboarding.action.removeItem')}
                  disabled={items.length <= 1}
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== index))}
                />
              </Space>
              <Input
                value={item.description}
                onChange={(e) => patchItem(index, { description: e.target.value })}
                placeholder={t('onboarding.templates.form.itemDescription')}
                aria-label={t('onboarding.templates.form.itemDescription')}
                maxLength={500}
              />
            </Space>
          ))}
          <Button
            type="dashed"
            icon={<PlusOutlined />}
            onClick={() => setItems((prev) => [...prev, emptyItem()])}
          >
            {t('onboarding.action.addItem')}
          </Button>
        </Space>
      </Space>
    </Modal>
  );
}
