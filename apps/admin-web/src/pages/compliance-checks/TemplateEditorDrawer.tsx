/**
 * W7-9 巡检模板新建 / 编辑抽屉。
 *
 * 字段口径对齐后端 `CreateComplianceCheckTemplateDto` /
 * `UpdateComplianceCheckTemplateDto`：检查项至少 1 项、key 在模板内唯一、
 * severity 只能是 low / medium / high（前端只做空值与重复 key 的轻校验，
 * 完整校验由后端兜底，避免两份逻辑漂移）。
 */
import { useEffect, useState } from 'react';
import { Button, Drawer, Input, Select, Space, Switch, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import {
  createComplianceCheckTemplate,
  updateComplianceCheckTemplate,
} from '../../api/complianceChecks';
import type {
  ComplianceCheckSeverity,
  ComplianceCheckTemplate,
  ComplianceCheckTemplateItemInput,
} from './types';

interface TemplateEditorDrawerProps {
  open: boolean;
  initial: ComplianceCheckTemplate | null;
  onClose: () => void;
  onSaved: () => void;
}

interface ItemDraft {
  key: string;
  title: string;
  description: string;
  severity: ComplianceCheckSeverity;
}

const emptyItem = (): ItemDraft => ({
  key: '',
  title: '',
  description: '',
  severity: 'medium',
});

export default function TemplateEditorDrawer({
  open,
  initial,
  onClose,
  onSaved,
}: TemplateEditorDrawerProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [items, setItems] = useState<ItemDraft[]>([emptyItem()]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setName(initial.name);
      setDescription(initial.description ?? '');
      setCategory(initial.category ?? '');
      setEnabled(initial.enabled);
      setItems(
        initial.items.map((item) => ({
          key: item.key,
          title: item.title,
          description: item.description ?? '',
          severity: item.severity,
        })),
      );
    } else {
      setName('');
      setDescription('');
      setCategory('');
      setEnabled(true);
      setItems([emptyItem()]);
    }
  }, [open, initial]);

  const patchItem = (index: number, patch: Partial<ItemDraft>) => {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const severityOptions: Array<{ value: ComplianceCheckSeverity; label: string }> = [
    { value: 'low', label: t('complianceChecks.severity.low') },
    { value: 'medium', label: t('complianceChecks.severity.medium') },
    { value: 'high', label: t('complianceChecks.severity.high') },
  ];

  const submit = async () => {
    const normalized: ComplianceCheckTemplateItemInput[] = items
      .map((item) => ({
        key: item.key.trim(),
        title: item.title.trim(),
        description: item.description.trim() || null,
        severity: item.severity,
      }))
      .filter((item) => item.key !== '' || item.title !== '' || (item.description ?? '') !== '');

    if (!name.trim()) {
      message.warning(t('complianceChecks.templates.form.nameRequired'));
      return;
    }
    if (normalized.length === 0) {
      message.warning(t('complianceChecks.templates.form.atLeastOneItem'));
      return;
    }
    if (normalized.some((item) => !item.key || !item.title)) {
      message.warning(t('complianceChecks.templates.form.itemsHint'));
      return;
    }
    const seen = new Set<string>();
    for (const item of normalized) {
      if (seen.has(item.key)) {
        message.warning(t('complianceChecks.templates.form.duplicateKey'));
        return;
      }
      seen.add(item.key);
    }

    setSubmitting(true);
    try {
      const body = {
        name: name.trim(),
        description: description.trim() || null,
        category: category.trim() || null,
        enabled,
        items: normalized,
      };
      if (initial) {
        await updateComplianceCheckTemplate(initial.id, body);
      } else {
        await createComplianceCheckTemplate(body);
      }
      message.success(t('complianceChecks.templates.saved'));
      onSaved();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={open}
      title={
        initial
          ? t('complianceChecks.templates.editTitle')
          : t('complianceChecks.templates.createTitle')
      }
      onClose={onClose}
      size={760}
      destroyOnHidden
      footer={
        <Space orientation="horizontal" size="small" style={{ justifyContent: 'flex-end', width: '100%' }}>
          <Button onClick={onClose}>{t('complianceChecks.action.cancel')}</Button>
          <Button type="primary" loading={submitting} onClick={() => void submit()}>
            {t('complianceChecks.action.save')}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('complianceChecks.templates.form.name')}
          aria-label={t('complianceChecks.templates.form.name')}
          maxLength={160}
        />
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('complianceChecks.templates.form.description')}
          aria-label={t('complianceChecks.templates.form.description')}
          maxLength={2000}
        />
        <Space orientation="horizontal" size="middle" wrap>
          <Input
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder={t('complianceChecks.templates.form.category')}
            aria-label={t('complianceChecks.templates.form.category')}
            style={{ width: 220 }}
            maxLength={64}
          />
          <Space orientation="horizontal" size="small">
            <span>{t('complianceChecks.templates.form.enabled')}</span>
            <Switch checked={enabled} onChange={setEnabled} />
          </Space>
        </Space>

        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Typography.Text strong>{t('complianceChecks.templates.form.items')}</Typography.Text>
          {items.map((item, index) => (
            <Space key={index} orientation="vertical" size="small" style={{ width: '100%' }}>
              <Space orientation="horizontal" size="small" wrap>
                <Input
                  value={item.key}
                  onChange={(e) => patchItem(index, { key: e.target.value })}
                  placeholder={t('complianceChecks.templates.form.itemKey')}
                  aria-label={t('complianceChecks.templates.form.itemKey')}
                  style={{ width: 160 }}
                  maxLength={120}
                />
                <Input
                  value={item.title}
                  onChange={(e) => patchItem(index, { title: e.target.value })}
                  placeholder={t('complianceChecks.templates.form.itemTitle')}
                  aria-label={t('complianceChecks.templates.form.itemTitle')}
                  style={{ width: 260 }}
                  maxLength={200}
                />
                <Select<ComplianceCheckSeverity>
                  value={item.severity}
                  onChange={(value) => patchItem(index, { severity: value })}
                  options={severityOptions}
                  style={{ width: 130 }}
                  aria-label={t('complianceChecks.templates.form.itemSeverity')}
                />
                <Button
                  danger
                  size="small"
                  icon={<DeleteOutlined />}
                  aria-label={t('complianceChecks.action.removeItem')}
                  disabled={items.length <= 1}
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== index))}
                />
              </Space>
              <Input
                value={item.description}
                onChange={(e) => patchItem(index, { description: e.target.value })}
                placeholder={t('complianceChecks.templates.form.itemDescription')}
                aria-label={t('complianceChecks.templates.form.itemDescription')}
                maxLength={2000}
              />
            </Space>
          ))}
          <Button
            type="dashed"
            icon={<PlusOutlined />}
            onClick={() => setItems((prev) => [...prev, emptyItem()])}
          >
            {t('complianceChecks.action.addItem')}
          </Button>
        </Space>
      </Space>
    </Drawer>
  );
}
