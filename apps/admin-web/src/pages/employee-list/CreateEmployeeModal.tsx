import { useEffect } from 'react';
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
  const [form] = Form.useForm<CreateEmployeeValues>();

  useEffect(() => {
    if (open) form.resetFields();
  }, [open, form]);

  const handleOk = async () => {
    let values: CreateEmployeeValues;
    try {
      values = await form.validateFields();
    } catch {
      // 校验失败：字段标红已可见，静默返回；不把 reject 冒泡成未处理拒绝
      // （否则全局兜底横幅会误报「页面加载出错」）。
      return;
    }
    onOk(values);
  };

  return (
    <Modal
      title={t('empList.create.title')}
      open={open}
      onOk={handleOk}
      onCancel={onCancel}
      confirmLoading={saving}
      okText={t('empList.create.ok')}
      cancelText={t('empList.create.cancel')}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" initialValues={{ name: '', title: '', avatar: '' }}>
        <Form.Item
          name="name"
          label={t('empList.create.name')}
          rules={[{ required: true, message: t('empList.create.nameRequired') }]}
        >
          <Input maxLength={64} placeholder={t('empList.create.name')} />
        </Form.Item>
        <Form.Item name="title" label={t('empList.create.titleField')}>
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="avatar" label={t('empList.create.avatar')}>
          <Input maxLength={256} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
