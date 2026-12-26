/**
 * 用户新建/编辑弹窗 —— 从 `UserManagementPage` 外提（棘轮收敛，与 ResetPasswordModal 同口径）。
 *
 * 为什么独立成文件：`UserManagementPage` 的非注释行/最长函数体在
 * `scripts/source-size-baseline.json` 里是逐文件棘轮（只减不增），本弹窗是一块
 * 与列表/搜索/分页零耦合的自治表单块；搬出去是纯搬移，DOM 结构、i18n key、
 * 校验规则、antd 属性逐字保留，页面只留一行调用。
 *
 * 表单实例、实时密码值、提交锁与提交动作仍由页面持有；本组件只承载 Modal + Form
 * 展示，不新增订阅、不发请求。
 */
import { Form, Input, Modal, Select } from 'antd';
import { useTranslation } from 'react-i18next';
import PasswordStrengthMeter from '../../../components/PasswordStrengthMeter';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_PATTERN,
} from '../../../utils/passwordPolicy';

export interface UserCreateEditModalProps {
  open: boolean;
  editing: boolean;
  form: ReturnType<typeof Form.useForm>[0];
  /** 密码字段实时值（页面 `Form.useWatch('password', createForm)` 的结果） */
  password?: string;
  submitting: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

export default function UserCreateEditModal({
  open,
  editing,
  form,
  password,
  submitting,
  onSubmit,
  onCancel,
}: UserCreateEditModalProps) {
  const { t } = useTranslation();
  return (
    <Modal
      title={editing ? t('users.modal.edit') : t('users.modal.create')}
      open={open}
      onOk={onSubmit}
      onCancel={onCancel}
      confirmLoading={submitting}
      okText={editing ? t('users.ok.save') : t('users.ok.create')}
      cancelText={t('users.cancel')}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        style={{ marginTop: 16 }}
        autoComplete="off"
      >
        <Form.Item
          name="username"
          label={t('users.field.username')}
          rules={[
            { required: true, message: t('users.field.usernameRequired') },
            { min: 2, message: t('users.field.usernameMin') },
            // F-18（UIAUDIT P3-11）：镜像后端 CreateUserDto @MaxLength(128)
            // （entity DB-006 varchar(128)），超限不再提交后才吃裸 400。
            { max: 128, message: t('users.field.usernameMax') },
          ]}
        >
          <Input placeholder={t('users.field.usernamePlaceholder')} />
        </Form.Item>
        {!editing && (
          <>
            <Form.Item
              name="password"
              label={t('users.field.password')}
              // SECURITY §3.1：此前这里内联 `/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)
              // (?=.*[^a-zA-Z\d])/`——**比后端更严**（多要求小写字母），会拒绝
              // 后端本可接受的密码（如 ADMIN2026!）。现统一走 utils/passwordPolicy
              // 的单条合取正则（后端策略的语义镜像，由守卫逐字符核验）。
              rules={[
                { required: true, message: t('users.field.passwordRequired') },
                {
                  min: PASSWORD_MIN_LENGTH,
                  message: t('users.field.passwordMin'),
                },
                {
                  pattern: PASSWORD_POLICY_PATTERN,
                  message: t('users.field.passwordPattern'),
                },
              ]}
            >
              <Input.Password
                placeholder={t('users.field.passwordPlaceholder')}
                autoComplete="new-password"
              />
            </Form.Item>
            {/* 实时强度 + 逐条规则清单（不合规时明确告知"提交会被后端拒绝"） */}
            <div style={{ marginTop: -16, marginBottom: 12 }}>
              <PasswordStrengthMeter
                password={password ?? ''}
                idPrefix="pwd-create"
              />
            </div>
          </>
        )}
        <Form.Item
          name="email"
          label={t('users.field.email')}
          // P1-4（生产审查）：与后端契约对齐（admin-api users DTO）——
          // create-user.dto.ts 的 email 为 @IsEmail() 必填（此前新建态零校验，
          // 必填拦截只弹原始 400 toast）；update-user.dto.ts 是
          // PartialType(CreateUserDto)：选填，但填了必须格式合法。
          rules={
            editing
              ? [{ type: 'email', message: t('users.field.emailInvalid') }]
              : [
                  { required: true, message: t('users.field.emailRequired') },
                  { type: 'email', message: t('users.field.emailInvalid') },
                ]
          }
        >
          {/* 新建态后端必填，「选填」占位符只在编辑态成立 */}
          <Input
            placeholder={
              editing ? t('users.field.emailPlaceholder') : undefined
            }
            type="email"
          />
        </Form.Item>
        <Form.Item
          name="department"
          label={t('users.field.department')}
          rules={[{ max: 128, message: t('users.field.departmentMax') }]}
        >
          <Input placeholder={t('users.field.departmentPlaceholder')} maxLength={128} allowClear />
        </Form.Item>
        <Form.Item
          name="role"
          label={t('users.field.role')}
          initialValue="user"
        >
          <Select>
            <Select.Option value="user">{t('users.role.user')}</Select.Option>
            <Select.Option value="admin">{t('users.role.admin')}</Select.Option>
          </Select>
        </Form.Item>
      </Form>
    </Modal>
  );
}
