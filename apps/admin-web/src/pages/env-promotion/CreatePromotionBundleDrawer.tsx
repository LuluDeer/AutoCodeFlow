// ALLOW: Wave 44–58 功能与测试集中本文件（CreatePromotionBundleDrawer@L103 函数体 463 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Collapse,
  Drawer,
  Form,
  Input,
  Row,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import {
  PlusOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';

import { employeesApi } from '../../api/employees';
import { createPromotionBundle } from '../../api/envPromotion';
import { sopsApi } from '../../api/sops';
import { tasksApi } from '../../api/tasks';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { orchestrationApi } from '../orchestration/api';
import type { EnvPromotionCopy } from './locales';
import { EnvRoutePill } from './PromotionBadges';
import {
  PROMOTION_ASSET_TYPES,
  PROMOTION_ENVIRONMENTS,
  type CreatePromotionBundlePayload,
  type PromotionAssetType,
  type PromotionBundleDetail,
  type PromotionEnvironment,
} from './types';
import { parseManualUuidInput } from './utils';

const { Text } = Typography;

interface AssetOption {
  value: string;
  label: string;
  sublabel?: string;
}

interface AssetCatalogState {
  loading: boolean;
  options: Record<PromotionAssetType, AssetOption[]>;
  unavailable: Partial<Record<PromotionAssetType, boolean>>;
}

interface CreateBundleFormValues {
  title: string;
  sourceEnv: PromotionEnvironment;
  targetEnv: PromotionEnvironment;
  changeNotes?: string;
  requireDualControl: boolean;
  submitForApproval: boolean;
}

interface CreatePromotionBundleDrawerProps {
  open: boolean;
  copy: EnvPromotionCopy;
  onClose: () => void;
  onCreated: (bundle: PromotionBundleDetail) => void;
}

const EMPTY_CATALOG: AssetCatalogState = {
  loading: false,
  options: {
    task: [],
    sop: [],
    employee_version: [],
    orchestration_graph: [],
  },
  unavailable: {},
};

const EMPTY_SELECTED: Record<PromotionAssetType, string[]> = {
  task: [],
  sop: [],
  employee_version: [],
  orchestration_graph: [],
};

const EMPTY_MANUAL: Record<PromotionAssetType, string> = {
  task: '',
  sop: '',
  employee_version: '',
  orchestration_graph: '',
};

export default function CreatePromotionBundleDrawer({
  open,
  copy,
  onClose,
  onCreated,
}: CreatePromotionBundleDrawerProps) {
  const [form] = Form.useForm<CreateBundleFormValues>();
  const [catalog, setCatalog] = useState<AssetCatalogState>(EMPTY_CATALOG);
  const [selectedIds, setSelectedIds] =
    useState<Record<PromotionAssetType, string[]>>(EMPTY_SELECTED);
  const [manualText, setManualText] =
    useState<Record<PromotionAssetType, string>>(EMPTY_MANUAL);
  const [submitting, setSubmitting] = useState(false);

  const sourceEnv = Form.useWatch('sourceEnv', form) ?? 'dev';
  const targetEnv = Form.useWatch('targetEnv', form) ?? 'staging';

  const loadCatalog = useCallback(async (signal?: AbortSignal) => {
    setCatalog((prev) => ({ ...prev, loading: true }));

    const [tasksRes, sopsRes, employeesRes, graphsRes] = await Promise.allSettled([
      tasksApi.list({ page: 1, pageSize: 100 }, signal),
      sopsApi.list({ page: 1, pageSize: 100 }),
      employeesApi.list({ page: 1, pageSize: 50 }, signal),
      orchestrationApi.listGraphs({ page: 1, pageSize: 100 }, signal),
    ]);

    if (signal?.aborted) return;

    const nextOptions: Record<PromotionAssetType, AssetOption[]> = {
      task: [],
      sop: [],
      employee_version: [],
      orchestration_graph: [],
    };
    const unavailable: Partial<Record<PromotionAssetType, boolean>> = {};

    if (tasksRes.status === 'fulfilled') {
      nextOptions.task = (tasksRes.value.items ?? []).map((t) => ({
        value: t.id,
        label: t.name,
        sublabel: `${t.runtime} · ${t.status}`,
      }));
    } else {
      unavailable.task = true;
    }

    if (sopsRes.status === 'fulfilled') {
      nextOptions.sop = (sopsRes.value.items ?? []).map((s) => ({
        value: s.id,
        label: s.title || s.slug,
        sublabel: `${s.slug}${s.currentVersion ? ` · v${s.currentVersion}` : ''}`,
      }));
    } else {
      unavailable.sop = true;
    }

    if (employeesRes.status === 'fulfilled') {
      const employees = employeesRes.value.items ?? [];
      const versionMap = new Map<string, AssetOption>();

      for (const emp of employees) {
        if (emp.currentVersionId) {
          const verNum = emp.currentVersion?.version;
          const verStatus = emp.currentVersion?.status ?? emp.status;
          versionMap.set(emp.currentVersionId, {
            value: emp.currentVersionId,
            label: `${emp.name}${verNum != null ? ` (v${verNum})` : ''}`,
            sublabel: `${verStatus} · ${emp.currentVersionId.slice(0, 8)}`,
          });
        }
      }

      // Fetch full version lists for up to 15 employees so draft/candidate versions are selectable too
      const versionChecks = await Promise.allSettled(
        employees.slice(0, 15).map(async (emp) => ({
          emp,
          versions: await employeesApi.listVersions(emp.id),
        })),
      );

      if (signal?.aborted) return;

      for (const res of versionChecks) {
        if (res.status !== 'fulfilled') continue;
        const { emp, versions } = res.value;
        for (const ver of versions ?? []) {
          versionMap.set(ver.id, {
            value: ver.id,
            label: `${emp.name} (v${ver.version})`,
            sublabel: `${ver.status} · ${ver.id.slice(0, 8)}`,
          });
        }
      }

      nextOptions.employee_version = Array.from(versionMap.values());
    } else {
      unavailable.employee_version = true;
    }

    if (graphsRes.status === 'fulfilled') {
      nextOptions.orchestration_graph = (graphsRes.value.data ?? []).map((g) => ({
        value: g.id,
        label: g.name,
        sublabel: `v${g.version} · ${g.status}`,
      }));
    } else {
      unavailable.orchestration_graph = true;
    }

    setCatalog({ loading: false, options: nextOptions, unavailable });
  }, []);

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({
      title: '',
      sourceEnv: 'dev',
      targetEnv: 'staging',
      changeNotes: '',
      requireDualControl: false,
      submitForApproval: false,
    });
    setSelectedIds(EMPTY_SELECTED);
    setManualText(EMPTY_MANUAL);

    const controller = new AbortController();
    void loadCatalog(controller.signal);
    return () => controller.abort();
  }, [open, form, loadCatalog]);

  const handleTargetEnvChange = (nextTarget: PromotionEnvironment) => {
    // Automatically enable dual control when promoting to PROD
    if (nextTarget === 'prod') {
      form.setFieldValue('requireDualControl', true);
    }
  };

  const mergedAssetIds = useMemo(() => {
    const out: Record<PromotionAssetType, string[]> = {
      task: [],
      sop: [],
      employee_version: [],
      orchestration_graph: [],
    };
    const invalidTokens: Record<PromotionAssetType, string[]> = {
      task: [],
      sop: [],
      employee_version: [],
      orchestration_graph: [],
    };
    for (const type of PROMOTION_ASSET_TYPES) {
      const parsed = parseManualUuidInput(manualText[type]);
      invalidTokens[type] = parsed.invalid;
      out[type] = Array.from(new Set([...selectedIds[type], ...parsed.valid]));
    }
    return { ids: out, invalidTokens };
  }, [selectedIds, manualText]);

  const totalSelectedCount = useMemo(
    () =>
      PROMOTION_ASSET_TYPES.reduce(
        (sum, type) => sum + mergedAssetIds.ids[type].length,
        0,
      ),
    [mergedAssetIds],
  );

  const handleSubmit = async () => {
    let values: CreateBundleFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    if (values.sourceEnv === values.targetEnv) {
      message.warning(copy.createDrawer.sameEnvError);
      return;
    }

    if (totalSelectedCount === 0) {
      message.warning(copy.createDrawer.assetsRequiredError);
      return;
    }

    const payload: CreatePromotionBundlePayload = {
      title: values.title.trim(),
      sourceEnv: values.sourceEnv,
      targetEnv: values.targetEnv,
      ...(mergedAssetIds.ids.task.length > 0
        ? { taskIds: mergedAssetIds.ids.task }
        : {}),
      ...(mergedAssetIds.ids.sop.length > 0 ? { sopIds: mergedAssetIds.ids.sop } : {}),
      ...(mergedAssetIds.ids.employee_version.length > 0
        ? { employeeVersionIds: mergedAssetIds.ids.employee_version }
        : {}),
      ...(mergedAssetIds.ids.orchestration_graph.length > 0
        ? { orchestrationGraphIds: mergedAssetIds.ids.orchestration_graph }
        : {}),
      ...(values.changeNotes?.trim() ? { changeNotes: values.changeNotes.trim() } : {}),
      requireDualControl: Boolean(values.requireDualControl),
      submitForApproval: Boolean(values.submitForApproval),
    };

    setSubmitting(true);
    try {
      const created = await createPromotionBundle(payload);
      message.success(copy.createDrawer.createdSuccess);
      onCreated(created);
    } catch (err: unknown) {
      showApiError(err, copy.createDrawer.createFailed);
    } finally {
      setSubmitting(false);
    }
  };

  const tabItems = PROMOTION_ASSET_TYPES.map((type) => {
    const count = mergedAssetIds.ids[type].length;
    const options = catalog.options[type];
    const invalid = mergedAssetIds.invalidTokens[type];
    const unavailable = Boolean(catalog.unavailable[type]);

    return {
      key: type,
      label: (
        <Space size={6}>
          <span>{copy.assetType[type]}</span>
          {count > 0 ? (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {count}
            </Tag>
          ) : null}
        </Space>
      ),
      children: (
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          {catalog.loading ? (
            <Space size="small" style={{ padding: '12px 0' }}>
              <Spin size="small" />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.createDrawer.pickerLoading}
              </Text>
            </Space>
          ) : unavailable ? (
            <Alert type="warning" showIcon title={copy.createDrawer.pickerUnavailable} />
          ) : (
            <Select
              mode="multiple"
              allowClear
              showSearch
              style={{ width: '100%' }}
              data-testid={`env-promotion-create-select-${type}`}
              placeholder={copy.createDrawer.pickerPlaceholder(copy.assetType[type])}
              value={selectedIds[type]}
              optionFilterProp="label"
              options={options.map((opt) => ({
                value: opt.value,
                label: opt.sublabel ? `${opt.label} (${opt.sublabel})` : opt.label,
              }))}
              onChange={(vals: string[]) =>
                setSelectedIds((prev) => ({ ...prev, [type]: vals }))
              }
            />
          )}

          {type === 'employee_version' && !catalog.loading && options.length === 0 ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.createDrawer.noEmployeeVersionsHint}
            </Text>
          ) : null}

          <Collapse
            size="small"
            ghost
            items={[
              {
                key: 'manual',
                label: (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.createDrawer.manualIdsToggle}
                  </Text>
                ),
                children: (
                  <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                    <Input.TextArea
                      rows={2}
                      data-testid={`env-promotion-create-manual-${type}`}
                      placeholder={copy.createDrawer.manualIdsPlaceholder}
                      value={manualText[type]}
                      onChange={(e) =>
                        setManualText((prev) => ({ ...prev, [type]: e.target.value }))
                      }
                    />
                    {invalid.length > 0 ? (
                      <Text type="warning" style={{ fontSize: 12 }}>
                        {copy.createDrawer.manualIdsInvalidWarning(invalid)}
                      </Text>
                    ) : null}
                  </Space>
                ),
              },
            ]}
          />
        </Space>
      ),
    };
  });

  return (
    <Drawer
      open={open}
      size="large"
      destroyOnHidden
      onClose={onClose}
      title={copy.createDrawer.title}
      footer={
        <div className="acf-promo-action-bar">
          <Space size="small">
            <Tag color={totalSelectedCount > 0 ? 'blue' : 'default'}>
              {copy.createDrawer.assetsSelectedCount(totalSelectedCount)}
            </Tag>
            {sourceEnv !== targetEnv ? (
              <EnvRoutePill sourceEnv={sourceEnv} targetEnv={targetEnv} copy={copy} />
            ) : null}
          </Space>
          <Space size="small">
            <Button onClick={onClose}>{copy.actions.cancel}</Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              loading={submitting}
              disabled={totalSelectedCount === 0 || sourceEnv === targetEnv}
              data-testid="env-promotion-create-submit"
              onClick={() => void handleSubmit()}
            >
              {copy.createDrawer.submitBtn}
            </Button>
          </Space>
        </div>
      }
    >
      <div data-testid="env-promotion-create-drawer">
        {/* Explicit Zero-Secret Guarantee Callout */}
        <div className="acf-promo-zero-secret-card" role="note">
          <div className="acf-promo-zero-secret-header">
            <SafetyCertificateOutlined />
            <span>{copy.createDrawer.zeroSecretTitle}</span>
          </div>
          <p className="acf-promo-zero-secret-desc">{copy.createDrawer.zeroSecretDesc}</p>
        </div>

        <Form form={form} layout="vertical" requiredMark="optional">
          <Form.Item
            name="title"
            label={copy.createDrawer.bundleTitleLabel}
            rules={[
              { required: true, whitespace: true, message: copy.createDrawer.bundleTitleRequired },
              { max: 160, message: copy.createDrawer.bundleTitleRequired },
            ]}
          >
            <Input
              maxLength={160}
              showCount
              data-testid="env-promotion-create-title"
              placeholder={copy.createDrawer.bundleTitlePlaceholder}
            />
          </Form.Item>

          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="sourceEnv"
                label={copy.createDrawer.sourceEnvLabel}
                rules={[{ required: true }]}
              >
                <Select<PromotionEnvironment>
                  data-testid="env-promotion-create-source-env"
                  options={PROMOTION_ENVIRONMENTS.map((env) => ({
                    value: env,
                    label: copy.env[env],
                  }))}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="targetEnv"
                label={copy.createDrawer.targetEnvLabel}
                rules={[
                  { required: true },
                  () => ({
                    validator(_, val) {
                      if (val && val === form.getFieldValue('sourceEnv')) {
                        return Promise.reject(new Error(copy.createDrawer.sameEnvError));
                      }
                      return Promise.resolve();
                    },
                  }),
                ]}
              >
                <Select<PromotionEnvironment>
                  data-testid="env-promotion-create-target-env"
                  options={PROMOTION_ENVIRONMENTS.map((env) => ({
                    value: env,
                    label: copy.env[env],
                  }))}
                  onChange={handleTargetEnvChange}
                />
              </Form.Item>
            </Col>
          </Row>

          {/* Asset Picker Tabs */}
          <div style={{ marginBottom: 16 }}>
            <Space
              align="center"
              style={{ width: '100%', justifyContent: 'space-between', marginBottom: 8 }}
            >
              <Text strong>{copy.createDrawer.assetsSectionTitle}</Text>
              <Tag color={totalSelectedCount > 0 ? 'blue' : 'default'}>
                {copy.createDrawer.assetsSelectedCount(totalSelectedCount)}
              </Tag>
            </Space>
            <Tabs size="small" items={tabItems} />
          </div>

          <Form.Item name="changeNotes" label={copy.createDrawer.changeNotesLabel}>
            <Input.TextArea
              rows={3}
              maxLength={4000}
              showCount
              data-testid="env-promotion-create-notes"
              placeholder={copy.createDrawer.changeNotesPlaceholder}
            />
          </Form.Item>

          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="requireDualControl"
                label={copy.createDrawer.dualControlLabel}
                valuePropName="checked"
                extra={
                  targetEnv === 'prod'
                    ? copy.createDrawer.dualControlProdHint
                    : copy.createDrawer.dualControlHint
                }
              >
                <Switch data-testid="env-promotion-create-dual-control" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="submitForApproval"
                label={copy.createDrawer.submitDirectlyLabel}
                valuePropName="checked"
                extra={copy.createDrawer.submitDirectlyHint}
              >
                <Switch data-testid="env-promotion-create-submit-direct" />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </div>
    </Drawer>
  );
}
