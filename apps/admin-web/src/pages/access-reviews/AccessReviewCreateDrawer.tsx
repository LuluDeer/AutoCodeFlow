/**
 * W15-2 新建授权复核活动抽屉。
 *
 * 名称必填（≤160），描述可选（≤4000），截止时间可选；提交成功后通知父级刷新列表。
 */
import { useEffect, useState } from 'react';
import { Button, DatePicker, Drawer, Form, Input, Space } from 'antd';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import { createAccessReviewCampaign } from '../../api/accessReviews';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type {
  AccessReviewCampaign,
  CreateAccessReviewCampaignPayload,
} from './types';

interface AccessReviewCreateDrawerProps {
  open: boolean;
  onClose: () => void;
  onCreated: (campaign: AccessReviewCampaign) => void;
}

interface FormValues {
  name: string;
  description?: string;
  dueAt?: Dayjs;
}

export default function AccessReviewCreateDrawer({
  open,
  onClose,
  onCreated,
}: AccessReviewCreateDrawerProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
  }, [open, form]);

  const handleSubmit = async () => {
    if (submitting) return;
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return; // 表单校验错误由 antd 就地呈现
    }

    const payload: CreateAccessReviewCampaignPayload = { name: values.name.trim() };
    const description = values.description?.trim();
    if (description) payload.description = description;
    if (values.dueAt) payload.dueAt = values.dueAt.toISOString();

    setSubmitting(true);
    try {
      const created = await createAccessReviewCampaign(payload);
      message.success(t('accessReviews.actionSuccess'));
      onCreated(created);
    } catch (error: unknown) {
      showApiError(error, t('accessReviews.actionFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      title={t('accessReviews.create.title')}
      size={520}
      open={open}
      onClose={onClose}
      destroyOnHidden
      extra={
        <Space>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            type="primary"
            loading={submitting}
            data-testid="access-review-create-submit"
            onClick={() => void handleSubmit()}
          >
            {t('accessReviews.create.submit')}
          </Button>
        </Space>
      }
    >
      <Form<FormValues> form={form} layout="vertical">
        <Form.Item
          name="name"
          label={t('accessReviews.create.name')}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t('accessReviews.create.nameRequired'),
            },
          ]}
        >
          <Input maxLength={160} />
        </Form.Item>
        <Form.Item name="description" label={t('accessReviews.create.description')}>
          <Input.TextArea maxLength={4000} autoSize={{ minRows: 3, maxRows: 8 }} />
        </Form.Item>
        <Form.Item name="dueAt" label={t('accessReviews.create.dueAt')}>
          <DatePicker showTime style={{ width: '100%' }} />
        </Form.Item>
      </Form>
    </Drawer>
  );
}
