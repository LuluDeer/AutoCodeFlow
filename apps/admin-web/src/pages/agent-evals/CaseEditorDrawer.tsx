/**
 * W7-4 评测用例创建 / 编辑抽屉。
 *
 * 权重 1~100（后端 CHECK + DTO 同口径）；排序号留空时由后端自动追加到末尾。
 * 写操作限所属评测集创建者或管理员。
 */
import { useEffect } from 'react';
import { Button, Drawer, Form, Input, InputNumber, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { createEvalCase, updateEvalCase } from '../../api/agentEvals';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type {
  CreateEvalCasePayload,
  EvalCase,
  UpdateEvalCasePayload,
} from './types';

interface CaseEditorDrawerProps {
  open: boolean;
  datasetId: string;
  /** null = 新建；非 null = 编辑该用例。 */
  item: EvalCase | null;
  onClose: () => void;
  onSaved: () => void;
}

interface FormValues {
  input: string;
  expectedOutput?: string;
  rubric?: string;
  weight: number;
  orderIndex?: number | null;
}

export default function CaseEditorDrawer({
  open,
  datasetId,
  item,
  onClose,
  onSaved,
}: CaseEditorDrawerProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();

  useEffect(() => {
    if (!open) return;
    if (item) {
      form.setFieldsValue({
        input: item.input,
        expectedOutput: item.expectedOutput ?? '',
        rubric: item.rubric ?? '',
        weight: item.weight,
        orderIndex: item.orderIndex,
      });
    } else {
      form.resetFields();
      form.setFieldsValue({ weight: 1, orderIndex: null });
    }
  }, [open, item, form]);

  const handleSubmit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const payload: CreateEvalCasePayload = {
      input: values.input.trim(),
      expectedOutput: values.expectedOutput?.trim() || null,
      rubric: values.rubric?.trim() || null,
      weight: values.weight,
      orderIndex:
        values.orderIndex === null || values.orderIndex === undefined
          ? undefined
          : values.orderIndex,
    };
    try {
      if (item) {
        const update: UpdateEvalCasePayload = payload;
        await updateEvalCase(item.id, update);
        message.success(t('agentEvals.case.updateSuccess'));
      } else {
        await createEvalCase(datasetId, payload);
        message.success(t('agentEvals.case.createSuccess'));
      }
      onSaved();
    } catch (error: unknown) {
      showApiError(error);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={640}
      destroyOnHidden
      title={
        item ? t('agentEvals.case.editTitle') : t('agentEvals.case.createTitle')
      }
      extra={
        <Space>
          <Button onClick={onClose}>{t('agentEvals.case.form.cancel')}</Button>
          <Button
            type="primary"
            onClick={() => void handleSubmit()}
            data-testid="agent-evals-case-save"
          >
            {t('agentEvals.case.form.save')}
          </Button>
        </Space>
      }
    >
      <Form<FormValues>
        form={form}
        layout="vertical"
        initialValues={{ weight: 1 }}
      >
        <Form.Item
          name="input"
          label={t('agentEvals.case.form.input')}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t('agentEvals.case.form.inputRequired'),
            },
          ]}
        >
          <Input.TextArea
            rows={5}
            maxLength={20000}
            placeholder={t('agentEvals.case.form.inputPlaceholder')}
          />
        </Form.Item>

        <Form.Item
          name="expectedOutput"
          label={t('agentEvals.case.form.expectedOutput')}
        >
          <Input.TextArea
            rows={4}
            maxLength={20000}
            placeholder={t('agentEvals.case.form.expectedOutputPlaceholder')}
          />
        </Form.Item>

        <Form.Item name="rubric" label={t('agentEvals.case.form.rubric')}>
          <Input.TextArea
            rows={4}
            maxLength={20000}
            placeholder={t('agentEvals.case.form.rubricPlaceholder')}
          />
        </Form.Item>

        <Form.Item
          name="weight"
          label={t('agentEvals.case.form.weight')}
          rules={[
            {
              required: true,
              type: 'number',
              min: 1,
              max: 100,
              message: t('agentEvals.case.form.weightHint'),
            },
          ]}
        >
          <InputNumber min={1} max={100} precision={0} style={{ width: 160 }} />
        </Form.Item>
        <Typography.Text type="secondary">
          {t('agentEvals.case.form.weightHint')}
        </Typography.Text>

        <Form.Item
          name="orderIndex"
          label={t('agentEvals.case.form.orderIndex')}
          style={{ marginTop: 16 }}
        >
          <InputNumber
            min={0}
            max={1000000}
            precision={0}
            style={{ width: 220 }}
            placeholder={t('agentEvals.case.form.orderIndexPlaceholder')}
          />
        </Form.Item>
        <Typography.Text type="secondary">
          {t('agentEvals.case.form.orderIndexHint')}
        </Typography.Text>
      </Form>
    </Drawer>
  );
}
