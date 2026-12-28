import { useEffect } from 'react';
import { Button, Form, Input, Typography } from 'antd';
import { SaveOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Employee } from '../../api/employees';
import '../../i18n';

const { Text } = Typography;

/**
 * AR-04（R374）：员工 ID 复制按钮的点击盒。
 *
 * 真 Chromium 实测：antd 6 的 `.ant-typography-copy` 只有 13.3×15px（图标本身
 * 1em，无内距）——远低于 24×24 最小点击目标，鼠标/触控都难命中。这里用 antd 6
 * 的语义样式 `styles.action` 把按钮抬到 24×24 并居中图标；不改 `copyable`
 * 语义（仍是 Typography 内建复制，tooltip/aria-label 由 antd 提供：
 * 实测 DOM `aria-label="复制"`，locale 词条）。
 * 用内联语义样式而非 CSS：员工详情的样式表是 `styles/detail-pages-v5.css`，
 * 不归本切片改（本切片只有 `system-pages-v5.css`，那是系统设置域的样式）。
 */
const COPY_BTN_HIT_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 24,
  minHeight: 24,
  verticalAlign: 'middle',
} as const;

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

  return (
    <Form
      form={form}
      name="employee-info"
      layout="vertical"
      disabled={disabled || saving}
      onFinish={(values) => { if (!disabled && !saving) onSave(values); }}
      scrollToFirstError={{ focus: true }}
    >
      {/* S4：原始 ID 只作为详情字段展示（保留复制），不进页面标题/面包屑。 */}
      <div className="emp-detail-id-row">
        <Text type="secondary">{t('empDetail.field.id')}</Text>
        <Text
          code
          copyable={{ text: employee.id }}
          // AR-04：复制图标按钮 13.3×15 → 24×24（见 COPY_BTN_HIT_STYLE）。
          styles={{ action: COPY_BTN_HIT_STYLE }}
        >
          {employee.id}
        </Text>
      </div>
      <div className="employee-info-fields">
        <Form.Item
          name="name"
          label={t('empDetail.field.name')}
          rules={[{ required: true, whitespace: true, message: t('empDetail.field.nameRequired') }]}
        >
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="title" label={t('empDetail.field.title')}>
          <Input maxLength={64} />
        </Form.Item>
        <div className="employee-info-submit">
          <Form.Item name="avatar" label={t('empDetail.field.avatar')}>
            <Input maxLength={256} inputMode="url" placeholder="https://…" />
          </Form.Item>
          <Button
            type="primary"
            icon={<SaveOutlined aria-hidden />}
            loading={saving}
            disabled={disabled}
            htmlType="submit"
          >
            {t('empDetail.info.save')}
          </Button>
        </div>
      </div>
    </Form>
  );
}
