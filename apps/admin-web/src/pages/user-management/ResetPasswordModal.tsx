/**
 * 重置密码弹窗 —— 从 `UserManagementPage` 外提。
 *
 * 为什么单独成文件：`UserManagementPage` 的非注释行/最长函数体在
 * `scripts/source-size-baseline.json` 里是**逐文件棘轮**（只减不增），
 * 而本弹窗是页内唯一一块**与列表/搜索/分页零耦合**的自治表单块
 * （自身三字段 + 强度计 + 确认密码依赖校验，读写都只落在 form 实例上）。
 * 把它搬出来是纯搬移：DOM 结构、`data-testid`、i18n key、校验规则、
 * antd 属性一律逐字保留，页面只多一行调用。
 *
 * 表单实例与「实时密码值」都仍由页面持有并传入：`Form.useWatch` 必须留在页面里，
 * 这样 hook 调用顺序与拆分前逐字一致（本文件只做呈现，不新增订阅、不发请求）。
 */
import { Form, Input, Modal } from 'antd';
import { useTranslation } from 'react-i18next';
import PasswordStrengthMeter from '../../components/PasswordStrengthMeter';
import { PASSWORD_MIN_LENGTH, PASSWORD_POLICY_PATTERN } from '../../utils/passwordPolicy';
import type { User } from '../../api/users';

export interface ResetPasswordModalProps {
  open: boolean;
  user: User | null;
  form: ReturnType<typeof Form.useForm>[0];
  /** 新密码实时值（页面 `Form.useWatch('newPassword', resetPwdForm)` 的结果） */
  password: string;
  loading: boolean;
  onOk: () => void;
  onCancel: () => void;
}

export default function ResetPasswordModal({
  open,
  user,
  form,
  password,
  loading,
  onOk,
  onCancel,
}: ResetPasswordModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      title={t('users.resetPwd.title', { name: user?.username ?? '' })}
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      confirmLoading={loading}
      okText={t('users.resetPwd.ok')}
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
          name="newPassword"
          label={t('users.resetPwd.newPassword')}
          rules={[
            { required: true, message: t('users.resetPwd.newPasswordRequired') },
            { min: PASSWORD_MIN_LENGTH, message: t('users.resetPwd.newPasswordMin') },
            {
              pattern: PASSWORD_POLICY_PATTERN,
              message: t('users.field.passwordPattern'),
            },
          ]}
        >
          <Input.Password
            placeholder={t('users.resetPwd.newPasswordPlaceholder')}
            autoComplete="new-password"
          />
        </Form.Item>
        <div style={{ marginTop: -16, marginBottom: 12 }}>
          <PasswordStrengthMeter
            password={password}
            idPrefix="pwd-reset"
          />
        </div>
        <Form.Item
          name="confirmPassword"
          label={t('users.resetPwd.confirm')}
          dependencies={['newPassword']}
          rules={[
            { required: true, message: t('users.resetPwd.confirmRequired') },
            ({ getFieldValue }) => ({
              validator(_, value) {
                if (!value || getFieldValue('newPassword') === value) {
                  return Promise.resolve();
                }
                return Promise.reject(
                  new Error(t('users.resetPwd.mismatch')),
                );
              },
            }),
          ]}
        >
          <Input.Password
            placeholder={t('users.resetPwd.confirmPlaceholder')}
            autoComplete="new-password"
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
