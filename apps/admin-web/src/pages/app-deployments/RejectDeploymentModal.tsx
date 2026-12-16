/**
 * Round14-B：部署审批的「拒绝理由」弹窗（从 `AppDeploymentPage.tsx` 外提）。
 *
 * ## 为什么外提
 *
 * 本轮给 approve/reject 都加了「写后失效 /inbox 计数面」的接线，页面主组件的
 * 最长函数体因此越过 `check-size-caps` 的基线（933 → 936）。按本仓纪律
 * （体量棘轮只减不增），新增逻辑必须落到 `pages/app-deployments/` 子模块，
 * 而不是把基线往上调。
 *
 * ## 行为逐条保留（既有 `app-deployment-approval.test.tsx` 锚定）
 *
 * · `reason` 可选、≤200（与后端 `ApprovalActionDto` 同口径），随审批留痕落库；
 * · 确认时先 `validateFields`——校验失败**不得**当成接口失败弹 toast
 *   （`isFormValidationError` 分支，既有行为）；
 * · 成功后关弹窗 + 重置表单 + 刷新本页列表 + **失效 /inbox 计数面**。
 *
 * 失效动作由页面注入（`onWritten`），本组件不自己决定缓存语义——页面同时还要
 * `fetchAll()`，两个动作必须在一个地方成对出现，否则「刷了一半」没人能看出来。
 */
import { useRef, useState } from 'react';
import { Form, Input, Modal, Typography } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import { isFormValidationError, showApiError } from '../../utils/error';
import { deploymentsApi, type AppDeployment } from '../../api/applications';

const { Text } = Typography;

export interface RejectDeploymentModalProps {
  /** 待拒绝的部署行；`null` = 关闭。 */
  target: AppDeployment | null;
  /** 关闭（取消 / 成功后）。 */
  onClose: () => void;
  /** 写成功后：页面负责 `fetchAll()` + 失效 /inbox 计数面。 */
  onWritten: () => void;
}

export default function RejectDeploymentModal({ target, onClose, onWritten }: RejectDeploymentModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [rejecting, setRejecting] = useState(false);
  // FORM-IDEM：rejecting 要到 validateFields 之后才置位 ⇒ 校验在途连点会各发一次
  // reject（同页 deploy/approve 同款缺口）。同步 ref 在入口判定，finally 释放。
  const rejectLockRef = useRef(false);

  const handleReject = async () => {
    if (!target || rejectLockRef.current) return;
    rejectLockRef.current = true;
    setRejecting(true);
    try {
      const values = await form.validateFields();
      await deploymentsApi.reject(target.id, values.reason || undefined);
      message.success(t('appDeploy.msg.rejectSuccess'));
      onClose();
      form.resetFields();
      // Round14-B：拒绝也会让待批计数减一 ⇒ 与 approve 同一条失效路径。
      onWritten();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('appDeploy.msg.rejectFail'));
    } finally {
      rejectLockRef.current = false;
      setRejecting(false);
    }
  };

  return (
    <Modal
      title={t('appDeploy.reject.title')}
      open={!!target}
      onOk={handleReject}
      onCancel={() => { form.resetFields(); onClose(); }}
      confirmLoading={rejecting}
      okText={t('appDeploy.reject.confirm')}
      okButtonProps={{ danger: true, icon: <CloseOutlined />, 'aria-busy': rejecting }} // A11Y: antd v6 confirmLoading 只转圈+吞点击，不下发 aria-busy
      width={540}
    >
      {target && (
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          {t('appDeploy.reject.description', { executor: target.executorAddress })}
        </Text>
      )}
      <Form form={form} layout="vertical">
        <Form.Item
          name="reason"
          label={t('appDeploy.reject.reasonLabel')}
          rules={[{ max: 200, message: t('appDeploy.reject.reasonMax') }]}
        >
          <Input.TextArea rows={3} maxLength={200} showCount placeholder={t('appDeploy.reject.reasonPlaceholder')} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
