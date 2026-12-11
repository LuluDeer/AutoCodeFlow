import { useEffect } from 'react';
import { Button, Form, Input, Space, Typography } from 'antd';
import { SaveOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Employee } from '../../api/employees';
import '../../i18n';

const { Text } = Typography;

export interface EmployeeInfoValues {
  name: string;
  title?: string;
  avatar?: string;
}

interface EmployeeInfoFormProps {
  employee: Employee;
  saving: boolean;
  disabled: boolean;
  onSave: (values: EmployeeInfoValues) => void;
}

/** 基本信息编辑：名称、岗位、头像 URL（PATCH /employees/:id）。 */
export default function EmployeeInfoForm({ employee, saving, disabled, onSave }: EmployeeInfoFormProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<EmployeeInfoValues>();

  useEffect(() => {
    form.setFieldsValue({
      name: employee.name,
      title: employee.title ?? '',
      avatar: employee.avatar ?? '',
    });
  }, [employee, form]);

  const handleOk = async () => {
    const values = await form.validateFields();
    onSave(values);
  };

  return (
    <Form form={form} layout="vertical" disabled={disabled}>
      {/* S4：原始 ID 只作为详情字段展示（保留复制），不进页面标题/面包屑。 */}
      <div className="emp-detail-id-row">
        <Text type="secondary">{t('empDetail.field.id')}</Text>
        <Text code copyable={{ text: employee.id }}>
          {employee.id}
        </Text>
      </div>
      <Space size={16} style={{ display: 'flex' }} wrap>
        <Form.Item
          name="name"
          label={t('empDetail.field.name')}
          rules={[{ required: true, message: t('empDetail.field.nameRequired') }]}
          style={{ minWidth: 240 }}
        >
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="title" label={t('empDetail.field.title')} style={{ minWidth: 200 }}>
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="avatar" label={t('empDetail.field.avatar')} style={{ minWidth: 280 }}>
          <Input maxLength={256} />
        </Form.Item>
      </Space>
      <Form.Item>
        <Button
          type="primary"
          icon={<SaveOutlined />}
          loading={saving}
          disabled={disabled}
          onClick={handleOk}
        >
          {t('empDetail.info.save')}
        </Button>
      </Form.Item>
    </Form>
  );
}
