import { useEffect } from 'react';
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
import { useTranslation } from 'react-i18next';
import type { Dayjs } from 'dayjs';
import type { CreateEmployeeGrantPayload } from '../../api/employees';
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

interface GrantFormValues {
  userId: number;
  capabilitySubset?: string[];
  projects?: string;
  resources?: string;
  deviceBinding?: string;
  expiryAt?: Dayjs;
  /** 以下三条配额规则全部可选；留空 = 该维不限。 */
  dailyRuns?: number;
  monthlyRuns?: number;
  maxActive?: number;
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
          rules={[
            {
              validator: (_rule, value: number | null | undefined) => {
                const daily = toPositiveInt(form.getFieldValue('dailyRuns'));
                const monthly = toPositiveInt(value);
                if (daily !== null && monthly !== null && daily > monthly) {
                  return Promise.reject(
                    new Error(t('empDetail.grants.form.quotaInvalid')),
                  );
                }
                return Promise.resolve();
              },
            },
          ]}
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
      </Form>
    </Modal>
  );
}
