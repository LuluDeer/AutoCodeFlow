/**
 * 项目新建/编辑弹窗 —— 从 `ProjectsPage` 外提。
 *
 * 为什么单独成文件：`ProjectsPage` 在 `scripts/source-size-baseline.json` 里是
 * **逐文件棘轮**（nonCommentLines 863 / functionLines 544，只减不增），本轮实测
 * 双双越线。本弹窗是页内唯一一块**与列表/搜索/分页/删除零耦合**的自治表单
 * （两个字段 + 校验规则，读写只落在传入的 form 实例上）。
 *
 * 纯搬移：Modal/Form 的全部属性（`forceRender`、`afterOpenChange` 里的
 * 「打开新建才 resetFields」口径、`preserve={false}`）、`autoFocus`、maxLength、
 * i18n key 与校验文案逐字保留；提交仍由页面编排（本文件不发请求）。
 */
import { Form, Input, Modal } from 'antd';
import { useTranslation } from 'react-i18next';
import type { CreateProjectDto } from '../../api/projects';
import type { FormInstance } from 'antd';

export interface ProjectFormModalProps {
  open: boolean;
  /** 非空 = 编辑既有项目（只影响标题文案，字段规则与新建一致） */
  isEditing: boolean;
  form: FormInstance<CreateProjectDto>;
  saving: boolean;
  onOk: () => void;
  onCancel: () => void;
}

export default function ProjectFormModal({
  open,
  isEditing,
  form,
  saving,
  onOk,
  onCancel,
}: ProjectFormModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      title={isEditing ? t('projects.modal.edit') : t('projects.modal.create')}
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      okText={t('projects.form.ok')}
      cancelText={t('projects.form.cancel')}
      // 防重复提交：保存请求飞行中确定按钮 loading+禁用（对齐 appList 的 saving 口径）
      confirmLoading={saving}
      forceRender
      afterOpenChange={(opened) => {
        if (opened && !isEditing) form.resetFields();
      }}
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          name="name"
          label={t('projects.form.name')}
          rules={[
            { required: true, whitespace: true, message: t('projects.form.nameRequired') },
            { max: 100, message: t('projects.form.nameMax') },
          ]}
        >
          <Input
            placeholder={t('projects.form.namePlaceholder')}
            maxLength={100}
            // 编辑默认项目之外的既有项目时，name 是可变字段（后端 UpdateProjectDto
            // 允许改），无需禁用；默认项目本就不给编辑入口。
            autoFocus
          />
        </Form.Item>
        <Form.Item
          name="description"
          label={t('projects.form.description')}
          rules={[{ max: 500, message: t('projects.form.descriptionMax') }]}
        >
          <Input.TextArea
            placeholder={t('projects.form.descriptionPlaceholder')}
            rows={3}
            maxLength={500}
            showCount
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
