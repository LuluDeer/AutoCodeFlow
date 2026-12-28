/**
 * 受治理虚拟模型预设 RBAC 权限诊断（Check Access）弹窗。
 *
 * 对接端点：`POST /api/model-presets/:id/check-access`
 */
import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Descriptions,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';

import { checkModelPresetAccess } from '../../api/modelPresets';
import { showApiError } from '../../utils/error';
import {
  REASON_CODE_COLOR,
  cleanStringList,
  isUuidShape,
  type ModelPresetsCopy,
} from './copy';
import type {
  CheckModelPresetAccessPayload,
  CheckModelPresetAccessResponse,
  ModelPresetView,
} from './types';

interface AccessFormValues {
  userId?: string;
  role?: string;
  resolveUserMemberships: boolean;
  projectIds?: string[];
  scimGroupIds?: string[];
}

export interface ModelPresetAccessModalProps {
  preset: ModelPresetView | null;
  c: ModelPresetsCopy;
  onClose: () => void;
}

export default function ModelPresetAccessModal({
  preset,
  c,
  onClose,
}: ModelPresetAccessModalProps) {
  const [form] = Form.useForm<AccessFormValues>();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<CheckModelPresetAccessResponse | null>(null);

  useEffect(() => {
    if (!preset) return;
    setResult(null);
    form.resetFields();
    form.setFieldsValue({ resolveUserMemberships: true });
  }, [preset, form]);

  const handleRun = async () => {
    if (!preset) return;
    let values: AccessFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const userId = values.userId?.trim();
    const role = values.role?.trim();
    const projectIds = cleanStringList(values.projectIds);
    const scimGroupIds = cleanStringList(values.scimGroupIds);

    const payload: CheckModelPresetAccessPayload = {
      resolveUserMemberships: values.resolveUserMemberships,
      ...(userId ? { userId } : {}),
      ...(role ? { role } : {}),
      ...(projectIds.length > 0 ? { projectIds } : {}),
      ...(scimGroupIds.length > 0 ? { scimGroupIds } : {}),
    };

    setRunning(true);
    try {
      const res = await checkModelPresetAccess(preset.id, payload);
      setResult(res);
    } catch (err) {
      showApiError(err);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={preset !== null}
      onCancel={onClose}
      width={680}
      title={
        <Space>
          <SafetyCertificateOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{c.accessTitle}</span>
          {preset && <span className="acf-mp-mono-pill">{preset.slug}</span>}
        </Space>
      }
      footer={[
        <Button key="close" onClick={onClose}>
          {c.cancelBtn}
        </Button>,
        <Button
          key="run"
          type="primary"
          loading={running}
          onClick={() => void handleRun()}
          data-testid="mp-check-access-run"
        >
          {c.accessRunBtn}
        </Button>,
      ]}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%', marginTop: 8 }}>
        <Typography.Text type="secondary">{c.accessDesc}</Typography.Text>

        <Form<AccessFormValues> form={form} layout="vertical">
          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item name="userId" label={c.accessUserId}>
                <Input maxLength={64} placeholder={c.accessUserIdPh} data-testid="mp-access-userid" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="role" label={c.accessRole}>
                <Select
                  allowClear
                  placeholder={c.accessRoleAuto}
                  options={[
                    { value: 'user', label: 'user' },
                    { value: 'admin', label: 'admin' },
                  ]}
                />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="resolveUserMemberships"
            label={c.accessResolveDir}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>

          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="projectIds"
                label={c.accessProjectIds}
                rules={[
                  {
                    validator: (_, v) => {
                      const bad = cleanStringList(v).filter((id) => !isUuidShape(id));
                      return bad.length === 0
                        ? Promise.resolve()
                        : Promise.reject(new Error(`${c.invalidUuidPrefix}${bad[0]}`));
                    },
                  },
                ]}
              >
                <Select mode="tags" tokenSeparators={[',', ' ', '\n']} placeholder={c.accessProjectIdsPh} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="scimGroupIds" label={c.accessGroupIds}>
                <Select mode="tags" tokenSeparators={[',', ' ', '\n']} placeholder={c.accessGroupIdsPh} />
              </Form.Item>
            </Col>
          </Row>
        </Form>

        {result && (
          <div className="acf-mp-diag-result" data-testid="mp-check-access-result">
            <Space orientation="vertical" size="small" style={{ width: '100%' }}>
              <Alert
                type={result.allowed ? 'success' : 'error'}
                showIcon
                icon={result.allowed ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
                title={
                  <Space wrap>
                    <span>{result.allowed ? c.accessAllowed : c.accessDenied}</span>
                    <Tag color={REASON_CODE_COLOR[result.reasonCode]}>
                      {c.reasonLabels[result.reasonCode]} ({result.reasonCode})
                    </Tag>
                    <Tag color={result.resolvedFromDirectory ? 'blue' : 'default'}>
                      {result.resolvedFromDirectory ? c.accessDirResolved : c.accessHypothetical}
                    </Tag>
                  </Space>
                }
                description={result.reason}
              />

              {!result.presetEnabled && (
                <Alert
                  type="warning"
                  showIcon
                  title={`${c.accessDisabledExtra} ${result.wouldBeAllowedIfEnabled ? c.accessWouldAllow : c.accessWouldDeny}`}
                />
              )}

              <div>
                <Typography.Text strong style={{ marginRight: 8 }}>
                  {c.accessMatchedRules}:
                </Typography.Text>
                {result.matchedRules.length === 0 ? (
                  <Typography.Text type="secondary">{c.accessNoRules}</Typography.Text>
                ) : (
                  <Space wrap size={[4, 4]}>
                    {result.matchedRules.map((rule) => (
                      <Tag key={rule} style={{ fontFamily: 'var(--acf-font-family-mono)' }}>
                        {rule}
                      </Tag>
                    ))}
                  </Space>
                )}
              </div>

              <Descriptions
                size="small"
                bordered
                column={2}
                title={c.accessSubjectTitle}
              >
                <Descriptions.Item label="userId">
                  {result.evaluatedSubject.userId ?? '—'}
                </Descriptions.Item>
                <Descriptions.Item label="role">
                  {result.evaluatedSubject.role ?? '—'}
                </Descriptions.Item>
                <Descriptions.Item label="projectIds" span={2}>
                  {result.evaluatedSubject.projectIds.join(', ') || '—'}
                </Descriptions.Item>
                <Descriptions.Item label="scimGroupIds" span={2}>
                  {result.evaluatedSubject.scimGroupIds.join(', ') || '—'}
                </Descriptions.Item>
              </Descriptions>
            </Space>
          </div>
        )}
      </Space>
    </Modal>
  );
}
