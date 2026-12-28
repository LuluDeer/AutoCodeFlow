/**
 * W4-3：保存 / 编辑预设弹窗。
 *
 * 目标由面板绑定（传入 `targetKind` / `targetId`）；弹窗内只编辑名称、说明、
 * 可见性与参数取值。新建时参数模式来自面板「带出表单」的草稿；编辑时回显预设
 * 已存模式与取值。服务端 400 `fieldErrors` 回填到对应参数字段。
 */
import { useEffect, useState } from 'react';
import { Button, Form, Input, Modal, Radio, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import PresetParamsForm from './PresetParamsForm';
import { runPresetsApi } from './api';
import { showApiError } from '../../utils/error';
import type { PresetParamSchema, PresetTargetKind, RunPreset, PresetVisibility } from './types';

interface PresetFormModalProps {
  open: boolean;
  targetKind: PresetTargetKind;
  targetId: string;
  /** 编辑时回显的既有预设；null 表示新建。 */
  initial: RunPreset | null;
  /** 新建草稿：面板带出的初始参数模式。 */
  draftSchema: PresetParamSchema[];
  onClose: () => void;
  onSubmitted: () => void;
}

interface PresetFormValues {
  name: string;
  description?: string;
  visibility: PresetVisibility;
  [param: string]: unknown;
}

export default function PresetFormModal({
  open,
  targetKind,
  targetId,
  initial,
  draftSchema,
  onClose,
  onSubmitted,
}: PresetFormModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<PresetFormValues>();
  const [busy, setBusy] = useState(false);
  const [schema, setSchema] = useState<PresetParamSchema[]>(draftSchema);

  useEffect(() => {
    if (!open) return;
    setSchema(initial?.paramsSchema ?? draftSchema);
    form.setFieldsValue({
      name: initial?.name ?? '',
      description: initial?.description ?? '',
      visibility: initial?.visibility ?? 'private',
      ...(initial?.values ?? {}),
    });
  }, [open, initial, draftSchema, form]);

  const handleSubmit = async () => {
    const values = await form.validateFields();
    const { name, description, visibility, ...paramValues } = values;
    setBusy(true);
    try {
      if (initial) {
        await runPresetsApi.update(initial.id, {
          name: name.trim(),
          description: description?.trim() || undefined,
          visibility,
          paramsSchema: schema,
          values: paramValues,
        });
      } else {
        await runPresetsApi.create({
          name: name.trim(),
          description: description?.trim() || undefined,
          targetKind,
          targetId,
          paramsSchema: schema,
          values: paramValues,
          visibility,
        });
      }
      form.resetFields();
      onSubmitted();
      onClose();
    } catch (err) {
      const fieldErrors = (err as { response?: { data?: { params?: { fieldErrors?: Record<string, string> } } } })
        .response?.data?.params?.fieldErrors;
      if (fieldErrors) {
        form.setFields(
          Object.entries(fieldErrors).map(([fieldName, message]) => ({
            name: fieldName,
            errors: [message],
          })),
        );
      }
      showApiError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={initial ? t('runPresets.modal.editTitle') : t('runPresets.modal.createTitle')}
      onCancel={() => {
        form.resetFields();
        onClose();
      }}
      footer={
        <Space>
          <Button onClick={onClose}>{t('runPresets.common.cancel')}</Button>
          <Button type="primary" loading={busy} data-testid="run-preset-form-submit" onClick={handleSubmit}>
            {t('runPresets.common.save')}
          </Button>
        </Space>
      }
    >
      <Form form={form} layout="vertical">
        <Form.Item
          name="name"
          label={t('runPresets.modal.nameLabel')}
          rules={[{ required: true, message: t('runPresets.modal.nameRequired') }, { max: 128 }]}
        >
          <Input maxLength={128} placeholder={t('runPresets.modal.namePlaceholder')} />
        </Form.Item>
        <Form.Item name="description" label={t('runPresets.modal.descriptionLabel')}>
          <Input.TextArea rows={2} maxLength={500} showCount />
        </Form.Item>
        <Form.Item name="visibility" label={t('runPresets.modal.visibilityLabel')}>
          <Radio.Group
            options={[
              { label: t('runPresets.visibility.private'), value: 'private' },
              { label: t('runPresets.visibility.team'), value: 'team' },
            ]}
          />
        </Form.Item>
      </Form>
      <PresetParamsForm schema={schema} />
    </Modal>
  );
}
