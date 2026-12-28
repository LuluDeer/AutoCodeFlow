import { useId } from 'react';
import { Modal, Form, Input } from 'antd';
import { useTranslation } from 'react-i18next';
import '../../i18n';

export interface CreateEmployeeValues {
  name: string;
  title?: string;
  avatar?: string;
}

interface CreateEmployeeModalProps {
  open: boolean;
  saving: boolean;
  onOk: (values: CreateEmployeeValues) => void;
  onCancel: () => void;
}

/**
 * 新建员工弹窗（列表页 ceiling 已顶格，弹窗外提，数据流仍在列表页）。
 * 仅采集基本信息；人格/能力/触发器在详情页的草稿版本里编辑。
 */
export default function CreateEmployeeModal({ open, saving, onOk, onCancel }: CreateEmployeeModalProps) {
  const { t } = useTranslation();
  const formId = useId();

  return (
    <Modal
      title={t('empList.create.title')}
      open={open}
      okButtonProps={{ htmlType: 'submit', form: formId }}
      onCancel={onCancel}
      confirmLoading={saving}
      okText={t('empList.create.ok')}
      cancelText={t('empList.create.cancel')}
      destroyOnHidden
    >
      <Form<CreateEmployeeValues>
        id={formId}
        name="create-employee"
        layout="vertical"
        disabled={saving}
        initialValues={{ name: '', title: '', avatar: '' }}
        onFinish={(values) => { if (!saving) onOk(values); }}
        scrollToFirstError={{ focus: true }}
      >
        <Form.Item
          name="name"
          label={t('empList.create.name')}
          rules={[{ required: true, whitespace: true, message: t('empList.create.nameRequired') }]}
        >
          <Input maxLength={64} placeholder={t('empList.create.name')} />
        </Form.Item>
        <Form.Item name="title" label={t('empList.create.titleField')}>
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="avatar" label={t('empList.create.avatar')} style={{ marginBottom: 0 }}>
          <Input maxLength={256} inputMode="url" placeholder="https://…" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
