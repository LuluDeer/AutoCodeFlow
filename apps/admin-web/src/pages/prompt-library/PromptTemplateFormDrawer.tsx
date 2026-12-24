/**
 * W6-6 提示词模板创建 / 编辑抽屉。
 *
 * 变量不单独编辑：正文变化时前端即时提取 `{{var}}` 做提示，保存后以服务端
 * 重算的 variables 为准（前端提取只用于交互反馈，不作为契约）。
 */
import { useEffect } from 'react';
import { Form, Input, Drawer, Button, Space, Tag, Typography, Select } from 'antd';
import { useTranslation } from 'react-i18next';

import { createPromptTemplate, updatePromptTemplate } from '../../api/prompt-library';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { visibilityLabel, VISIBILITY_OPTIONS } from './labels';
import type {
  CreatePromptTemplatePayload,
  PromptTemplateView,
  PromptVisibility,
} from './types';
import { extractPromptVariables } from './variables';

interface PromptTemplateFormDrawerProps {
  open: boolean;
  /** null = 新建；非空 = 编辑该模板。 */
  template: PromptTemplateView | null;
  onClose: () => void;
  onSaved: (saved: PromptTemplateView) => void;
}

interface FormValues {
  title: string;
  description?: string;
  body: string;
  category?: string;
  visibility: PromptVisibility;
  teamKey?: string;
}

export default function PromptTemplateFormDrawer({
  open,
  template,
  onClose,
  onSaved,
}: PromptTemplateFormDrawerProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();
  const body = Form.useWatch('body', form);
  const visibility = Form.useWatch('visibility', form);
  const variables = extractPromptVariables(body ?? '');

  useEffect(() => {
    if (!open) return;
    if (template) {
      form.setFieldsValue({
        title: template.title,
        description: template.description ?? '',
        body: template.body,
        category: template.category ?? '',
        visibility: template.visibility,
        teamKey: template.teamKey ?? '',
      });
    } else {
      form.resetFields();
      form.setFieldsValue({ visibility: 'private' });
    }
  }, [open, template, form]);

  const handleSubmit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return; // 表单校验错误由 antd 就地呈现
    }

    const payload: CreatePromptTemplatePayload = {
      title: values.title.trim(),
      body: values.body,
      description: values.description?.trim() || undefined,
      category: values.category?.trim() || undefined,
      visibility: values.visibility,
      teamKey:
        values.visibility === 'team' ? values.teamKey?.trim() || undefined : undefined,
    };

    try {
      const saved = template
        ? await updatePromptTemplate(template.id, payload)
        : await createPromptTemplate(payload);
      message.success(
        template ? t('promptLibrary.updateSuccess') : t('promptLibrary.createSuccess'),
      );
      onSaved(saved);
    } catch (err) {
      showApiError(err);
    }
  };

  return (
    <Drawer
      title={
        template ? t('promptLibrary.drawer.editTitle') : t('promptLibrary.drawer.createTitle')
      }
      size={560}
      open={open}
      onClose={onClose}
      destroyOnHidden
      extra={
        <Space>
          <Button onClick={onClose}>{t('promptLibrary.form.cancel')}</Button>
          <Button type="primary" onClick={() => void handleSubmit()} data-testid="prompt-template-save">
            {t('promptLibrary.form.submit')}
          </Button>
        </Space>
      }
    >
      <Form<FormValues> form={form} layout="vertical" initialValues={{ visibility: 'private' }}>
        <Form.Item
          name="title"
          label={t('promptLibrary.form.title')}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t('promptLibrary.form.titleRequired'),
            },
          ]}
        >
          <Input maxLength={120} placeholder={t('promptLibrary.form.titlePlaceholder')} />
        </Form.Item>

        <Form.Item name="description" label={t('promptLibrary.form.description')}>
          <Input
            maxLength={500}
            placeholder={t('promptLibrary.form.descriptionPlaceholder')}
          />
        </Form.Item>

        <Form.Item name="category" label={t('promptLibrary.form.category')}>
          <Input
            maxLength={64}
            placeholder={t('promptLibrary.form.categoryPlaceholder')}
          />
        </Form.Item>

        <Form.Item
          name="body"
          label={t('promptLibrary.form.body')}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t('promptLibrary.form.bodyRequired'),
            },
          ]}
        >
          <Input.TextArea
            autoSize={{ minRows: 8, maxRows: 18 }}
            placeholder={t('promptLibrary.form.bodyPlaceholder')}
          />
        </Form.Item>

        <Form.Item label={t('promptLibrary.form.variablesHint')}>
          {variables.length === 0 ? (
            <Typography.Text type="secondary">{t('promptLibrary.variables.none')}</Typography.Text>
          ) : (
            <Space wrap>
              {variables.map((name) => (
                <Tag key={name} color="blue">
                  {'{{' + name + '}}'}
                </Tag>
              ))}
            </Space>
          )}
        </Form.Item>

        <Form.Item name="visibility" label={t('promptLibrary.form.visibility')}>
          <Select
            options={VISIBILITY_OPTIONS.map((value) => ({
              value,
              label: visibilityLabel(t, value),
            }))}
          />
        </Form.Item>

        {visibility === 'team' ? (
          <>
            <Form.Item name="teamKey" label={t('promptLibrary.form.teamKey')}>
              <Input
                maxLength={64}
                placeholder={t('promptLibrary.form.teamKeyPlaceholder')}
              />
            </Form.Item>
            <Typography.Text type="secondary">
              {t('promptLibrary.form.teamKeyHint')}
            </Typography.Text>
          </>
        ) : null}
      </Form>
    </Drawer>
  );
}
