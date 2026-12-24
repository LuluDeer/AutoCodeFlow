/**
 * W4-7：新建 / 编辑值守职责弹窗。
 *
 * 表单字段：归属数字员工、范围类型与引用、巡检周期、冷却 / 配额、动作策略与
 * 触发关键词。CAS 版本号在编辑模式随表单回显，提交时随更新请求带上。
 */
import { useEffect, useState } from 'react';
import {
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Switch,
  Button,
  Space,
  message,
} from 'antd';
import { useTranslation } from 'react-i18next';
import { employeeDutyApi } from './api';
import { showApiError } from '../../utils/error';
import { ACTION_TYPE_LABELS, SCOPE_LABELS } from './labels';
import type {
  DutyActionConfig,
  DutyActionType,
  DutyScopeType,
  EmployeeDutyCharter,
} from './types';

interface CharterFormModalProps {
  open: boolean;
  /** 编辑时回显的既有配置；null 表示新建。 */
  initial: EmployeeDutyCharter | null;
  onClose: () => void;
  onSubmitted: () => void;
}

interface FormValues {
  name: string;
  employeeId: string;
  scopeType: DutyScopeType;
  scopeRef?: string;
  intervalMinutes: number;
  cooldownMinutes: number;
  maxRunsPerHour: number;
  budgetQuotaLimit?: number | null;
  actionType: DutyActionType;
  keywords: string;
  notifyTitle?: string;
  notifySummary?: string;
  targetUserId?: number;
  skillKey?: string;
  skillArgs?: string;
  enabled: boolean;
}

const SCOPE_OPTIONS: DutyScopeType[] = ['project', 'skill', 'queue', 'global_readonly'];
const ACTION_OPTIONS: DutyActionType[] = ['notify', 'create_work_item', 'run_skill'];

/** 解析技能入参 JSON；空串返回 undefined，非法 JSON 抛错交由表单提示。 */
function parseSkillArgs(raw?: string): Record<string, unknown> | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('invalid skill args JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('skill args must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

export default function CharterFormModal({
  open,
  initial,
  onClose,
  onSubmitted,
}: CharterFormModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();
  const [busy, setBusy] = useState(false);

  const scopeType = Form.useWatch('scopeType', form);
  const actionType = Form.useWatch('actionType', form);

  useEffect(() => {
    if (!open) return;
    const conditions = initial?.triggerConditions ?? {};
    const config = initial?.actionConfig ?? { actionType: 'notify' as DutyActionType };
    const skillArgs = config.params && Object.keys(config.params).length > 0
      ? JSON.stringify(config.params, null, 2)
      : '';
    form.setFieldsValue({
      name: initial?.name ?? '',
      employeeId: initial?.employeeId ?? '',
      scopeType: initial?.scopeType ?? 'project',
      scopeRef: initial?.scopeRef ?? '',
      intervalMinutes: initial?.intervalMinutes ?? 30,
      cooldownMinutes: initial?.cooldownMinutes ?? 30,
      maxRunsPerHour: initial?.maxRunsPerHour ?? 10,
      budgetQuotaLimit: initial?.budgetQuotaLimit ?? null,
      actionType: config.actionType,
      keywords: (conditions.keywords ?? []).join(', '),
      notifyTitle: config.template?.title ?? '',
      notifySummary: config.template?.summary ?? '',
      targetUserId: config.target?.userId,
      skillKey: config.target?.skillKey ?? '',
      skillArgs,
      enabled: initial?.enabled ?? true,
    });
  }, [open, initial, form]);

  const scopeOptions = SCOPE_OPTIONS.map((value) => ({
    value,
    label: t(SCOPE_LABELS[value]),
  }));
  const actionOptions = ACTION_OPTIONS.map((value) => ({
    value,
    label: t(ACTION_TYPE_LABELS[value]),
  }));

  const handleSubmit = async () => {
    setBusy(true);
    try {
      const values = await form.validateFields();
      const keywords = values.keywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);

      const actionConfig: DutyActionConfig = { actionType: values.actionType };
  if (values.actionType === 'notify') {
        if (values.targetUserId != null && Number.isFinite(values.targetUserId)) {
          actionConfig.target = { userId: values.targetUserId };
        }
        if (values.notifyTitle || values.notifySummary) {
          actionConfig.template = {
            title: values.notifyTitle,
            summary: values.notifySummary,
          };
        }
      } else if (values.actionType === 'create_work_item') {
        if (values.notifyTitle || values.notifySummary) {
          actionConfig.template = {
            title: values.notifyTitle,
            summary: values.notifySummary,
          };
        }
      } else {
        actionConfig.target = { skillKey: values.skillKey?.trim() };
        const args = parseSkillArgs(values.skillArgs);
        if (args) actionConfig.params = args;
      }

      const payload = {
        name: values.name.trim(),
        employeeId: values.employeeId,
        scopeType: values.scopeType,
        scopeRef: values.scopeRef?.trim() || undefined,
        intervalMinutes: values.intervalMinutes,
        triggerConditions: { keywords },
        actionConfig,
        cooldownMinutes: values.cooldownMinutes,
        maxRunsPerHour: values.maxRunsPerHour,
        budgetQuotaLimit: values.budgetQuotaLimit ?? null,
        enabled: values.enabled,
      };
      if (initial) {
        await employeeDutyApi.update(initial.id, {
          ...payload,
          expectedVersion: initial.version,
        });
        message.success(t('employeeDuty.msg.updated'));
      } else {
        await employeeDutyApi.create(payload);
        message.success(t('employeeDuty.msg.created'));
      }
      onSubmitted();
    } catch (err) {
      showApiError(err, t('employeeDuty.msg.loadFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={initial ? t('employeeDuty.form.titleEdit') : t('employeeDuty.form.titleCreate')}
      onCancel={onClose}
      destroyOnHidden
      footer={
        <Space>
          <Button onClick={onClose}>{t('employeeDuty.form.cancel')}</Button>
          <Button
            type="primary"
            loading={busy}
            data-testid="duty-charter-form-submit"
            onClick={handleSubmit}
          >
            {t('employeeDuty.form.submit')}
          </Button>
        </Space>
      }
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          label={t('employeeDuty.form.name')}
          name="name"
          rules={[{ required: true, whitespace: true }]}
        >
          <Input maxLength={100} />
        </Form.Item>
        <Form.Item
          label={t('employeeDuty.form.employee')}
          name="employeeId"
          rules={[{ required: true, whitespace: true }]}
        >
          <Input maxLength={64} placeholder="UUID" />
        </Form.Item>
        <Space orientation="vertical" style={{ width: '100%' }} size="middle">
          <Form.Item label={t('employeeDuty.form.scopeType')} name="scopeType">
            <Select options={scopeOptions} />
          </Form.Item>
          <Form.Item
            label={t('employeeDuty.form.scopeRef')}
            name="scopeRef"
            tooltip={t('employeeDuty.form.scopeRefHint')}
            rules={
              scopeType === 'global_readonly'
                ? []
                : [{ required: true, whitespace: true }]
            }
          >
            <Input maxLength={128} />
          </Form.Item>
        </Space>
        <Space orientation="vertical" style={{ width: '100%' }} size="middle">
          <Form.Item
            label={t('employeeDuty.form.intervalMinutes')}
            name="intervalMinutes"
            rules={[{ required: true, type: 'number', min: 5, max: 1440 }]}
          >
            <InputNumber min={5} max={1440} style={{ width: '100%' }} />
          </Form.Item>
          <Space orientation="horizontal" size="middle">
            <Form.Item label={t('employeeDuty.form.cooldownMinutes')} name="cooldownMinutes">
              <InputNumber min={0} max={1440} />
            </Form.Item>
            <Form.Item label={t('employeeDuty.form.maxRunsPerHour')} name="maxRunsPerHour">
              <InputNumber min={1} max={1000} />
            </Form.Item>
          </Space>
          <Form.Item
            label={t('employeeDuty.form.budgetQuotaLimit')}
            name="budgetQuotaLimit"
          >
            <InputNumber min={0} />
          </Form.Item>
        </Space>
        <Form.Item label={t('employeeDuty.form.actionType')} name="actionType">
          <Select options={actionOptions} />
        </Form.Item>
        <Form.Item label={t('employeeDuty.form.keywords')} name="keywords">
          <Input placeholder="" />
        </Form.Item>
        {(actionType === 'notify' || actionType === 'create_work_item') && (
          <>
            <Form.Item label={t('employeeDuty.form.notifyTitle')} name="notifyTitle">
              <Input maxLength={128} />
            </Form.Item>
            <Form.Item label={t('employeeDuty.form.notifySummary')} name="notifySummary">
              <Input maxLength={255} />
            </Form.Item>
          </>
        )}
        {actionType === 'notify' && (
          <Form.Item label={t('employeeDuty.form.targetUserId')} name="targetUserId">
            <InputNumber min={1} />
          </Form.Item>
        )}
        {actionType === 'run_skill' && (
          <>
            <Form.Item
              label={t('employeeDuty.form.skillKey')}
              name="skillKey"
              tooltip={t('employeeDuty.form.skillKeyHint')}
              rules={[{ required: true, whitespace: true }]}
            >
              <Input maxLength={128} />
            </Form.Item>
            <Form.Item
              label={t('employeeDuty.form.skillArgs')}
              name="skillArgs"
              rules={[
                {
                  validator: (_rule, value: string | undefined) => {
                    if (!value?.trim()) return Promise.resolve();
                    try {
                      parseSkillArgs(value);
                      return Promise.resolve();
                    } catch {
                      return Promise.reject(new Error(t('employeeDuty.form.skillArgsInvalid')));
                    }
                  },
                },
              ]}
            >
              <Input.TextArea rows={4} placeholder='{"goal": "..."}' />
            </Form.Item>
          </>
        )}
        <Form.Item label={t('employeeDuty.form.enabled')} name="enabled" valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}
