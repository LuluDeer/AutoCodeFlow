import { useCallback, useEffect, useMemo } from 'react';
import {
  Alert,
  DatePicker,
  Divider,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
} from 'antd';
import type { FormInstance } from 'antd';
import { useTranslation } from 'react-i18next';
import type { Dayjs } from 'dayjs';
import type {
  CreateEmployeeGrantPayload,
  EmployeeGrant,
  UpdateEmployeeGrantQuotaPayload,
} from '../../api/employees';
import type { Capability } from '../../api/capabilities';
import '../../i18n';

interface EmployeeGrantCreateModalProps {
  open: boolean;
  creating: boolean;
  /** 父级已加载的能力注册表（Select 选项来源，与版本编辑器同口径）。 */
  capabilities: Capability[];
  capabilitiesLoadError: unknown;
  /** 校验通过后回传完整 payload（API 调用与列表刷新由面板负责）。 */
  onOk: (payload: CreateEmployeeGrantPayload) => void;
  onCancel: () => void;
}

/** 三条配额规则的共享表单视图（create / 调整两个弹窗同形）。 */
export interface QuotaFormValues {
  dailyRuns?: number;
  monthlyRuns?: number;
  maxActive?: number;
}

interface GrantFormValues extends QuotaFormValues {
  userId: number;
  capabilitySubset?: string[];
  projects?: string;
  resources?: string;
  deviceBinding?: string;
  expiryAt?: Dayjs;
}

/** 逗号分隔输入 → 去空去重数组（英文逗号；空白视为未填）。 */
function parseCsv(value?: string): string[] {
  if (!value) return [];
  return Array.from(
    new Set(
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0),
    ),
  );
}

/**
 * 配额输入 → 正整数；空串 / NaN / 非正数一律视为未填（不写进 payload）。
 * 调整弹窗据此把空输入归一成 `null`（清规则），create 弹窗据此「不写键」。
 */
function toPositiveInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null;
  }
  return null;
}

/**
 * 三条配额输入 + `dailyRuns <= monthlyRuns` 跨字段校验，create 与调整弹窗共用。
 *
 * v2 §2.2 硬约束：不要把同一规则复制成两份不同实现——两处弹窗都渲染这同一个
 * 组件，校验器在组件内构造，规则改一处即两处同步生效。
 */
export function QuotaFields<T extends QuotaFormValues>({
  form,
}: {
  form: FormInstance<T>;
}) {
  const { t } = useTranslation();
  // 两种表单都 extends QuotaFormValues；读值只碰三条配额键，收窄视图即可。
  const quotaForm = form as unknown as FormInstance<QuotaFormValues>;
  const compatibleRule = {
    validator: (_rule: unknown, value: number | null | undefined) => {
      const daily = toPositiveInt(quotaForm.getFieldValue('dailyRuns'));
      const monthly = toPositiveInt(value);
      if (daily !== null && monthly !== null && daily > monthly) {
        return Promise.reject(new Error(t('empDetail.grants.form.quotaInvalid')));
      }
      return Promise.resolve();
    },
  };

  return (
    <>
      <Divider titlePlacement="left" plain>
        {t('empDetail.grants.form.quotaTitle')}
      </Divider>
      <Form.Item name="dailyRuns" label={t('empDetail.grants.form.dailyRuns')}>
        <InputNumber
          min={1}
          max={10000}
          precision={0}
          style={{ width: '100%' }}
          placeholder={t('empDetail.grants.quota.unlimited')}
        />
      </Form.Item>
      <Form.Item
        name="monthlyRuns"
        label={t('empDetail.grants.form.monthlyRuns')}
        dependencies={['dailyRuns']}
        rules={[compatibleRule]}
      >
        <InputNumber
          min={1}
          max={100000}
          precision={0}
          style={{ width: '100%' }}
          placeholder={t('empDetail.grants.quota.unlimited')}
        />
      </Form.Item>
      <Form.Item name="maxActive" label={t('empDetail.grants.form.maxActive')}>
        <InputNumber
          min={1}
          max={1000}
          precision={0}
          style={{ width: '100%' }}
          placeholder={t('empDetail.grants.quota.unlimited')}
        />
      </Form.Item>
    </>
  );
}

/**
 * 创建员工授权弹窗（从 EmployeeGrantsPanel 抽出，控制面板主函数体大小）。
 *
 * 表单采集 task-12 约定的字段：userId（必填）/ capabilitySubset / scopeJson 的
 * projects+resources / deviceBinding / expiryAt；另加三条可选配额规则
 * （dailyRuns / monthlyRuns / maxActive，留空 = 不限）。提交前把逗号输入归一为
 * 去重数组，只携带非空字段，并且只把有值的配额键写进 quota（后端 DTO 均可选）。
 */
export default function EmployeeGrantCreateModal({
  open,
  creating,
  capabilities,
  capabilitiesLoadError,
  onOk,
  onCancel,
}: EmployeeGrantCreateModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<GrantFormValues>();

  useEffect(() => {
    if (open) form.resetFields();
  }, [open, form]);

  const capabilityOptions = capabilities.map((capability) => ({
    value: capability.key,
    label: `${capability.label} (${capability.key})`,
  }));

  const handleOk = async () => {
    let values: GrantFormValues;
    try {
      values = await form.validateFields();
    } catch {
      // 字段校验失败：错误已就地在 Form.Item 展示，不冒泡成全局异常。
      return;
    }

    const projects = parseCsv(values.projects);
    const resources = parseCsv(values.resources);
    const deviceBinding = parseCsv(values.deviceBinding);
    const capabilitySubset = values.capabilitySubset ?? [];

    const payload: CreateEmployeeGrantPayload = { userId: values.userId };
    if (capabilitySubset.length > 0) payload.capabilitySubset = capabilitySubset;
    if (projects.length > 0 || resources.length > 0) {
      payload.scopeJson = {
        ...(projects.length > 0 ? { projects } : {}),
        ...(resources.length > 0 ? { resources } : {}),
      };
    }
    if (deviceBinding.length > 0) payload.deviceBinding = deviceBinding;
    if (values.expiryAt) payload.expiryAt = values.expiryAt.toISOString();

    // 三条配额规则逐条判空：空串 / NaN / 非正数都不写键（留空 = 不限）。
    const quota: Record<string, number> = {};
    for (const rule of ['dailyRuns', 'monthlyRuns', 'maxActive'] as const) {
      const parsed = toPositiveInt(values[rule]);
      if (parsed !== null) quota[rule] = parsed;
    }
    if (Object.keys(quota).length > 0) payload.quota = quota;

    onOk(payload);
  };

  return (
    <Modal
      title={t('empDetail.grants.createTitle')}
      open={open}
      onOk={handleOk}
      onCancel={onCancel}
      confirmLoading={creating}
      okText={t('empDetail.grants.createOk')}
      cancelText={t('empDetail.grants.createCancel')}
      destroyOnHidden
      width={560}
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          name="userId"
          label={t('empDetail.grants.form.userId')}
          rules={[{ required: true, message: t('empDetail.grants.form.userIdRequired') }]}
        >
          <InputNumber
            min={1}
            precision={0}
            style={{ width: '100%' }}
            placeholder={t('empDetail.grants.form.userIdPlaceholder')}
          />
        </Form.Item>

        {capabilitiesLoadError !== null && (
          <Alert
            type="warning"
            showIcon
            title={t('empDetail.grants.form.capabilitiesLoadFail')}
            style={{ marginBottom: 16 }}
          />
        )}

        <Form.Item
          name="capabilitySubset"
          label={t('empDetail.grants.form.capabilitySubset')}
          extra={t('empDetail.grants.form.capabilitySubsetPlaceholder')}
        >
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t('empDetail.grants.form.capabilitySubsetPlaceholder')}
            options={capabilityOptions}
            notFoundContent={t('empDetail.grants.form.capabilityEmpty')}
          />
        </Form.Item>

        <Form.Item name="projects" label={t('empDetail.grants.form.projects')}>
          <Input placeholder={t('empDetail.grants.form.projectsPlaceholder')} />
        </Form.Item>
        <Form.Item name="resources" label={t('empDetail.grants.form.resources')}>
          <Input placeholder={t('empDetail.grants.form.resourcesPlaceholder')} />
        </Form.Item>
        <Form.Item name="deviceBinding" label={t('empDetail.grants.form.deviceBinding')}>
          <Input placeholder={t('empDetail.grants.form.deviceBindingPlaceholder')} />
        </Form.Item>
        <Form.Item name="expiryAt" label={t('empDetail.grants.form.expiryAt')}>
          <DatePicker
            showTime
            style={{ width: '100%' }}
            placeholder={t('empDetail.grants.form.expiryAtPlaceholder')}
          />
        </Form.Item>

        <QuotaFields form={form} />
      </Form>
    </Modal>
  );
}

export interface EmployeeGrantQuotaModalProps {
  open: boolean;
  updating: boolean;
  /** 待调整的授权行；null 时不渲染表单内容（列表重拉后可能已消失）。 */
  grant: EmployeeGrant | null;
  /** 三键齐备的请求体：空输入 → null（清规则）。 */
  onOk: (body: UpdateEmployeeGrantQuotaPayload) => void;
  onCancel: () => void;
}

/**
 * 从 grant.quota 读三条规则做预填：只认正整数，缺失/非法 → undefined（留空）。
 * 与「空输入 → null 清规则」的提交语义分开：这里 undefined 表示「没值可预填」。
 */
function readQuotaValues(grant: EmployeeGrant | null): QuotaFormValues {
  const quota = (grant?.quota ?? {}) as Record<string, unknown>;
  const read = (key: keyof QuotaFormValues): number | undefined => {
    const value = quota[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.trunc(value)
      : undefined;
  };
  return {
    dailyRuns: read('dailyRuns'),
    monthlyRuns: read('monthlyRuns'),
    maxActive: read('maxActive'),
  };
}

/**
 * 调整已有 active 授权的配额（v2 §2.2 B-2）。
 *
 * 与创建弹窗共用 `QuotaFields`（同一套三输入与 `dailyRuns <= monthlyRuns` 校验）。
 * 差异只在提交语义：这里**始终提交三个键**，空输入归一为 `null` 以清除规则；
 * 创建弹窗则只写有值的键（后端 DTO 均可选）。
 */
export function EmployeeGrantQuotaModal({
  open,
  updating,
  grant,
  onOk,
  onCancel,
}: EmployeeGrantQuotaModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<QuotaFormValues>();
  const initialValues = useMemo(() => readQuotaValues(grant), [grant]);

  // 立即写入：覆盖 jsdom/无动画环境下 children 已随 open 同批挂载的路径。
  useEffect(() => {
    if (!open || !grant) return;
    form.setFieldsValue(initialValues);
  }, [open, grant, form, initialValues]);

  /**
   * 真浏览器补偿：Modal 开了 destroyOnHidden + CSSMotion，children（Form）在
   * open 动画**之后**才挂载；上面的 effect 先跑时 setFieldsValue 落在尚未注册的
   * 字段上，字段挂载后读不到值（真栈 D4 现象：表格显示「每日 1」但输入框为空）。
   * afterOpenChange 是「children 已挂载」的第一个可靠时机，再写一次预填。
   */
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) form.setFieldsValue(initialValues);
    },
    [form, initialValues],
  );

  const handleOk = async () => {
    let values: QuotaFormValues;
    try {
      values = await form.validateFields();
    } catch {
      // 校验失败：错误已就地在 Form.Item 展示，不冒泡成全局异常。
      return;
    }
    const body: UpdateEmployeeGrantQuotaPayload = {
      dailyRuns: toPositiveInt(values.dailyRuns),
      monthlyRuns: toPositiveInt(values.monthlyRuns),
      maxActive: toPositiveInt(values.maxActive),
    };
    onOk(body);
  };

  return (
    <Modal
      title={t('empDetail.grants.quota.adjustTitle')}
      open={open}
      onOk={handleOk}
      onCancel={onCancel}
      confirmLoading={updating}
      okText={t('empDetail.grants.quota.adjustOk')}
      cancelText={t('empDetail.grants.quota.adjustCancel')}
      afterOpenChange={handleOpenChange}
      destroyOnHidden
      width={480}
    >
      <Alert
        type="info"
        showIcon
        title={t('empDetail.grants.quota.adjustHint')}
        style={{ marginBottom: 16 }}
      />
      <Form form={form} layout="vertical" preserve={false} initialValues={initialValues}>
        <QuotaFields form={form} />
      </Form>
    </Modal>
  );
}
