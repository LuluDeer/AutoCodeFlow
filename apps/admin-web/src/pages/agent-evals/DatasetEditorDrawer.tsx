/**
 * W7-4 评测集创建 / 编辑抽屉。
 *
 * 名称全局唯一（后端 409）；默认可见范围 team。写操作限创建者或管理员，
 * 后端负责归属校验，页面只做表单与错误提示。
 */
import { useEffect } from 'react';
import { Button, Drawer, Form, Input, Select, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { createEvalDataset, updateEvalDataset } from '../../api/agentEvals';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { scopeLabel } from './labels';
import {
  EVAL_DATASET_SCOPES,
  type CreateEvalDatasetPayload,
  type EvalDataset,
  type EvalDatasetScope,
} from './types';

interface DatasetEditorDrawerProps {
  open: boolean;
  /** null = 新建；非 null = 编辑该评测集。 */
  dataset: EvalDataset | null;
  onClose: () => void;
  onSaved: (saved: EvalDataset) => void;
}

interface FormValues {
  name: string;
  description?: string;
  scope: EvalDatasetScope;
}

export default function DatasetEditorDrawer({
  open,
  dataset,
  onClose,
  onSaved,
}: DatasetEditorDrawerProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();

  useEffect(() => {
    if (!open) return;
    if (dataset) {
      form.setFieldsValue({
        name: dataset.name,
        description: dataset.description ?? '',
        scope: dataset.scope,
      });
    } else {
      form.resetFields();
      form.setFieldsValue({ scope: 'team' });
    }
  }, [open, dataset, form]);

  const handleSubmit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const payload: CreateEvalDatasetPayload = {
      name: values.name.trim(),
      description: values.description?.trim() || null,
      scope: values.scope,
    };
    try {
      const saved = dataset
        ? await updateEvalDataset(dataset.id, payload)
        : await createEvalDataset(payload);
      message.success(
        dataset ? t('agentEvals.updateSuccess') : t('agentEvals.createSuccess'),
      );
      onSaved(saved);
    } catch (error: unknown) {
      showApiError(error);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={560}
      destroyOnHidden
      title={
        dataset
          ? t('agentEvals.datasetEditor.editTitle')
          : t('agentEvals.datasetEditor.createTitle')
      }
      extra={
        <Space>
          <Button onClick={onClose}>{t('agentEvals.datasetEditor.cancel')}</Button>
          <Button
            type="primary"
            onClick={() => void handleSubmit()}
            data-testid="agent-evals-dataset-save"
          >
            {t('agentEvals.datasetEditor.save')}
          </Button>
        </Space>
      }
    >
      <Form<FormValues>
        form={form}
        layout="vertical"
        initialValues={{ scope: 'team' }}
      >
        <Form.Item
          name="name"
          label={t('agentEvals.datasetEditor.name')}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t('agentEvals.datasetEditor.nameRequired'),
            },
          ]}
        >
          <Input
            maxLength={160}
            placeholder={t('agentEvals.datasetEditor.namePlaceholder')}
          />
        </Form.Item>

        <Form.Item
          name="description"
          label={t('agentEvals.datasetEditor.description')}
        >
          <Input.TextArea
            maxLength={2000}
            rows={4}
            showCount
            placeholder={t('agentEvals.datasetEditor.descriptionPlaceholder')}
          />
        </Form.Item>

        <Form.Item
          name="scope"
          label={t('agentEvals.datasetEditor.scope')}
        >
          <Select
            options={EVAL_DATASET_SCOPES.map((item) => ({
              value: item,
              label: scopeLabel(t, item),
            }))}
          />
        </Form.Item>
        <Typography.Text type="secondary">
          {t('agentEvals.datasetEditor.scopeHint')}
        </Typography.Text>
      </Form>
    </Drawer>
  );
}
