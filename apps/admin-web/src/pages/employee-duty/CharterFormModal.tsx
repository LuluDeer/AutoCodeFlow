/**
 * W4-7：新建 / 编辑值守职责弹窗。
 *
 * 表单字段：归属数字员工、范围类型与引用、巡检周期、冷却 / 配额、动作策略、
 * 触发关键词，以及加固项（单轮工作项上限、静默 NO_REPLY、连续无发现降级阈值、
 * 零 Token 预检门控）与草稿职责重叠检测。CAS 版本号在编辑模式随表单回显。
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
import { RadarChartOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { employeeDutyApi } from './api';
import { showApiError } from '../../utils/error';
import { ACTION_TYPE_LABELS, SCOPE_LABELS } from './labels';
import { useDutyHardeningCopy } from './duty-hardening-copy';
import CharterHardeningFields, { type PrecheckKindChoice } from './CharterHardeningFields';
import DutyOverlapAlert from './DutyOverlapAlert';
import type {
  CheckDutyOverlapPayload,
  CheckDutyOverlapResponse,
  DutyActionConfig,
  DutyActionType,
  DutyPrecheckConfig,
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
  maxWorkItemsPerRound: number;
  quietReplyEnabled: boolean;
  noopStepdownThreshold: number;
  resetNoopCounter?: boolean;
  precheckKind: PrecheckKindChoice;
  precheckUrl?: string;
  precheckTimeoutMs?: number;
  precheckMaxBacklog?: number;
  enabled: boolean;
}

const SCOPE_OPTIONS: DutyScopeType[] = ['project', 'skill', 'queue', 'global_readonly'];
const ACTION_OPTIONS: DutyActionType[] = ['notify', 'create_work_item', 'run_skill'];
const UUID_SHAPE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function splitKeywords(raw?: string): string[] {
  return (raw ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

function buildActionConfig(values: FormValues): DutyActionConfig {
  const actionConfig: DutyActionConfig = { actionType: values.actionType };
  if (values.actionType === 'notify') {
    if (values.targetUserId != null && Number.isFinite(values.targetUserId)) {
      actionConfig.target = { userId: values.targetUserId };
    }
    if (values.notifyTitle || values.notifySummary) {
      actionConfig.template = { title: values.notifyTitle, summary: values.notifySummary };
    }
  } else if (values.actionType === 'create_work_item') {
    if (values.notifyTitle || values.notifySummary) {
      actionConfig.template = { title: values.notifyTitle, summary: values.notifySummary };
    }
  } else {
    actionConfig.target = { skillKey: values.skillKey?.trim() };
    const args = parseSkillArgs(values.skillArgs);
    if (args) actionConfig.params = args;
  }
  return actionConfig;
}

function buildPrecheckConfig(values: FormValues): DutyPrecheckConfig | null {
  if (values.precheckKind === 'http_health') {
    return {
      kind: 'http_health',
      url: values.precheckUrl?.trim(),
      timeoutMs: values.precheckTimeoutMs ?? 3000,
    };
  }
  if (values.precheckKind === 'backlog_threshold') {
    return {
      kind: 'backlog_threshold',
      maxBacklog: values.precheckMaxBacklog ?? 0,
    };
  }
  return null;
}

function buildOverlapPayload(
  values: Partial<FormValues>,
  initial: EmployeeDutyCharter | null,
): CheckDutyOverlapPayload {
  const keywords = splitKeywords(values.keywords);
  const trimmedEmp = values.employeeId?.trim();
  return {
    excludeCharterId: initial?.id,
    employeeId: trimmedEmp && UUID_SHAPE_RE.test(trimmedEmp) ? trimmedEmp : undefined,
    scopeType: values.scopeType ?? 'project',
    scopeRef: values.scopeRef?.trim() || null,
    name: values.name?.trim() || undefined,
    title: values.notifyTitle?.trim() || undefined,
    description: values.notifySummary?.trim() || undefined,
    triggerConditions: keywords.length > 0 ? { keywords } : undefined,
  };
}

export default function CharterFormModal({
  open,
  initial,
  onClose,
  onSubmitted,
}: CharterFormModalProps) {
  const { t } = useTranslation();
  const copy = useDutyHardeningCopy();
  const [form] = Form.useForm<FormValues>();
  const [busy, setBusy] = useState(false);
  const [checkingOverlap, setCheckingOverlap] = useState(false);
  const [overlapResult, setOverlapResult] = useState<CheckDutyOverlapResponse | null>(null);

  const scopeType = Form.useWatch('scopeType', form);
  const actionType = Form.useWatch('actionType', form);
  const precheckKind = Form.useWatch('precheckKind', form) ?? 'none';

  useEffect(() => {
    if (!open) {
      setOverlapResult(null);
      return;
    }
    setOverlapResult(null);
    const conditions = initial?.triggerConditions ?? {};
    const config = initial?.actionConfig ?? { actionType: 'notify' as DutyActionType };
    const precheck = initial?.precheckConfig ?? null;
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
      maxWorkItemsPerRound: initial?.maxWorkItemsPerRound ?? 3,
      quietReplyEnabled: initial?.quietReplyEnabled ?? false,
      noopStepdownThreshold: initial?.noopStepdownThreshold ?? 10,
      resetNoopCounter: false,
      precheckKind: precheck?.kind ?? 'none',
      precheckUrl: precheck?.url ?? '',
      precheckTimeoutMs: precheck?.timeoutMs ?? 3000,
      precheckMaxBacklog: precheck?.maxBacklog ?? 0,
      enabled: initial?.enabled ?? true,
    });
  }, [open, initial, form]);

  const scopeOptions = SCOPE_OPTIONS.map((value) => ({ value, label: t(SCOPE_LABELS[value]) }));
  const actionOptions = ACTION_OPTIONS.map((value) => ({ value, label: t(ACTION_TYPE_LABELS[value]) }));

  const handleCheckOverlap = async () => {
    if (typeof employeeDutyApi.checkOverlap !== 'function') return;
    setCheckingOverlap(true);
    try {
      const payload = buildOverlapPayload(form.getFieldsValue(), initial);
      const result = await employeeDutyApi.checkOverlap(payload);
      setOverlapResult(result);
    } catch (err) {
      showApiError(err, copy.overlapFailed);
    } finally {
      setCheckingOverlap(false);
    }
  };

  const handleSubmit = async () => {
    setBusy(true);
    try {
      const values = await form.validateFields();
      const payload = {
        name: values.name.trim(),
        employeeId: values.employeeId,
        scopeType: values.scopeType,
        scopeRef: values.scopeRef?.trim() || undefined,
        intervalMinutes: values.intervalMinutes,
        triggerConditions: { keywords: splitKeywords(values.keywords) },
        actionConfig: buildActionConfig(values),
        cooldownMinutes: values.cooldownMinutes,
        maxRunsPerHour: values.maxRunsPerHour,
        budgetQuotaLimit: values.budgetQuotaLimit ?? null,
        maxWorkItemsPerRound: values.maxWorkItemsPerRound ?? 3,
        quietReplyEnabled: Boolean(values.quietReplyEnabled),
        noopStepdownThreshold: values.noopStepdownThreshold ?? 10,
        precheckConfig: buildPrecheckConfig(values),
        enabled: values.enabled,
      };
      if (initial) {
        await employeeDutyApi.update(initial.id, {
          ...payload,
          expectedVersion: initial.version,
          ...(values.resetNoopCounter ? { resetNoopCounter: true } : {}),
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
      width={620}
      destroyOnHidden
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Button
            icon={<RadarChartOutlined />}
            loading={checkingOverlap}
            data-testid="duty-charter-check-overlap"
            onClick={() => void handleCheckOverlap()}
          >
            {checkingOverlap ? copy.overlapChecking : copy.checkOverlapBtn}
          </Button>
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
        </div>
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

        <CharterHardeningFields
          precheckKind={precheckKind}
          consecutiveNoopRuns={initial?.consecutiveNoopRuns ?? 0}
          isEdit={Boolean(initial)}
        />

        <DutyOverlapAlert result={overlapResult} />

        <Form.Item label={t('employeeDuty.form.enabled')} name="enabled" valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}
