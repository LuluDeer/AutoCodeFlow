/**
 * 受治理虚拟模型预设新建 / 编辑弹窗。
 *
 * 支持配置：基础标识、基础模型引用、推理参数与 lockedParams 锁定、系统提示词前缀、
 * 知识库文档 UUID 绑定、护栏策略 UUID、角色/项目/SCIM 组/用户 deny-wins RBAC 及版本提交说明。
 */
import { useEffect, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Checkbox,
  Col,
  Divider,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Switch,
} from 'antd';

import {
  MODEL_PRESET_LOCKABLE_PARAMS,
  MODEL_PRESET_REASONING_EFFORTS,
  createModelPreset,
  updateModelPreset,
  type ModelPresetLockableParam,
  type ModelPresetReasoningEffort,
} from '../../api/modelPresets';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  SLUG_SHAPE_RE,
  cleanStringList,
  isUuidShape,
  type ModelPresetsCopy,
} from './copy';
import type {
  CreateModelPresetPayload,
  ModelPresetAccessGrants,
  ModelPresetParams,
  ModelPresetView,
  UpdateModelPresetPayload,
} from './types';

interface EditorFormValues {
  slug: string;
  displayName: string;
  description?: string;
  baseModelRef: string;
  enabled: boolean;
  temperature?: number | null;
  maxTokens?: number | null;
  reasoningEffort?: ModelPresetReasoningEffort;
  lockedParams?: ModelPresetLockableParam[];
  systemPromptPrefix?: string;
  boundKbDocIds?: string[];
  guardrailProfileId?: string;
  publicToOrg?: boolean;
  allowRoles?: string[];
  allowProjectIds?: string[];
  allowGroupIds?: string[];
  allowUserIds?: string[];
  denyRoles?: string[];
  denyUserIds?: string[];
  commitMessage?: string;
}

const BASE_MODEL_SUGGESTIONS = [
  { value: 'fast' },
  { value: 'balanced' },
  { value: 'reasoning' },
  { value: 'openai/gpt-4.1' },
  { value: 'anthropic/claude-sonnet-4' },
];

const ROLE_OPTIONS = [
  { value: 'user', label: 'user' },
  { value: 'admin', label: 'admin' },
];

function validateUuidList(values: string[] | undefined, prefix: string): Promise<void> {
  const cleaned = cleanStringList(values);
  const bad = cleaned.filter((item) => !isUuidShape(item));
  if (bad.length > 0) {
    return Promise.reject(new Error(`${prefix}${bad.slice(0, 3).join(', ')}`));
  }
  return Promise.resolve();
}

function buildParams(values: EditorFormValues): ModelPresetParams {
  const params: ModelPresetParams = {};
  if (typeof values.temperature === 'number' && Number.isFinite(values.temperature)) {
    params.temperature = values.temperature;
  }
  if (typeof values.maxTokens === 'number' && Number.isFinite(values.maxTokens)) {
    params.maxTokens = Math.floor(values.maxTokens);
  }
  if (values.reasoningEffort) {
    params.reasoningEffort = values.reasoningEffort;
  }
  if (Array.isArray(values.lockedParams) && values.lockedParams.length > 0) {
    params.lockedParams = values.lockedParams;
  }
  return params;
}

function buildAccessGrants(values: EditorFormValues): ModelPresetAccessGrants {
  return {
    publicToOrg: Boolean(values.publicToOrg),
    allowRoles: cleanStringList(values.allowRoles),
    allowProjectIds: cleanStringList(values.allowProjectIds),
    allowGroupIds: cleanStringList(values.allowGroupIds),
    allowUserIds: cleanStringList(values.allowUserIds),
    denyRoles: cleanStringList(values.denyRoles),
    denyUserIds: cleanStringList(values.denyUserIds),
  };
}

export interface ModelPresetEditorModalProps {
  open: boolean;
  preset: ModelPresetView | null;
  c: ModelPresetsCopy;
  onClose: () => void;
  onSaved: (saved: ModelPresetView) => void;
}

export default function ModelPresetEditorModal({
  open,
  preset,
  c,
  onClose,
  onSaved,
}: ModelPresetEditorModalProps) {
  const [form] = Form.useForm<EditorFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const isEdit = preset !== null;

  useEffect(() => {
    if (!open) return;
    if (preset) {
      form.setFieldsValue({
        slug: preset.slug,
        displayName: preset.displayName,
        description: preset.description ?? '',
        baseModelRef: preset.baseModelRef,
        enabled: preset.enabled,
        temperature: preset.params?.temperature ?? null,
        maxTokens: preset.params?.maxTokens ?? null,
        reasoningEffort: preset.params?.reasoningEffort,
        lockedParams: preset.params?.lockedParams ?? [],
        systemPromptPrefix: preset.systemPromptPrefix ?? '',
        boundKbDocIds: preset.boundKbDocIds ?? [],
        guardrailProfileId: preset.guardrailProfileId ?? '',
        publicToOrg: Boolean(preset.accessGrants?.publicToOrg),
        allowRoles: preset.accessGrants?.allowRoles ?? [],
        allowProjectIds: preset.accessGrants?.allowProjectIds ?? [],
        allowGroupIds: preset.accessGrants?.allowGroupIds ?? [],
        allowUserIds: preset.accessGrants?.allowUserIds ?? [],
        denyRoles: preset.accessGrants?.denyRoles ?? [],
        denyUserIds: preset.accessGrants?.denyUserIds ?? [],
        commitMessage: '',
      });
    } else {
      form.resetFields();
      form.setFieldsValue({
        enabled: true,
        publicToOrg: false,
        lockedParams: [],
        boundKbDocIds: [],
        allowRoles: [],
        allowProjectIds: [],
        allowGroupIds: [],
        allowUserIds: [],
        denyRoles: [],
        denyUserIds: [],
      });
    }
  }, [open, preset, form]);

  const handleSubmit = async () => {
    let values: EditorFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const description = values.description?.trim() ?? '';
    const promptPrefix = values.systemPromptPrefix?.trim() ?? '';
    const guardrailId = values.guardrailProfileId?.trim() ?? '';
    const commitMsg = values.commitMessage?.trim() ?? '';

    const shared = {
      slug: values.slug.trim(),
      displayName: values.displayName.trim(),
      baseModelRef: values.baseModelRef.trim(),
      enabled: Boolean(values.enabled),
      params: buildParams(values),
      boundKbDocIds: cleanStringList(values.boundKbDocIds),
      accessGrants: buildAccessGrants(values),
    };

    setSubmitting(true);
    try {
      let result: ModelPresetView;
      if (preset) {
        const payload: UpdateModelPresetPayload = {
          ...shared,
          description: description || null,
          systemPromptPrefix: promptPrefix || null,
          guardrailProfileId: guardrailId || null,
          ...(commitMsg ? { commitMessage: commitMsg } : {}),
        };
        result = await updateModelPreset(preset.id, payload);
        message.success(c.updatedToast);
      } else {
        const payload: CreateModelPresetPayload = {
          ...shared,
          ...(description ? { description } : {}),
          ...(promptPrefix ? { systemPromptPrefix: promptPrefix } : {}),
          ...(guardrailId ? { guardrailProfileId: guardrailId } : {}),
          ...(commitMsg ? { commitMessage: commitMsg } : {}),
        };
        result = await createModelPreset(payload);
        message.success(c.createdToast);
      }
      onSaved(result);
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      onOk={handleSubmit}
      confirmLoading={submitting}
      width={780}
      title={isEdit ? `${c.editModalTitle} · ${preset.slug} (v${preset.version})` : c.createModalTitle}
      okText={isEdit ? c.saveUpdateBtn : c.saveCreateBtn}
      cancelText={c.cancelBtn}
      mask={{ closable: false }}
    >
      <Form<EditorFormValues> form={form} layout="vertical" style={{ marginTop: 12 }}>
        <Divider titlePlacement="left" style={{ marginTop: 0 }}>{c.secBasic}</Divider>
        <Row gutter={16}>
          <Col xs={24} sm={12}>
            <Form.Item
              name="slug"
              label={c.fieldSlug}
              rules={[
                { required: true, message: c.fieldSlugErr },
                { pattern: SLUG_SHAPE_RE, message: c.fieldSlugErr },
              ]}
            >
              <Input maxLength={80} placeholder={c.fieldSlugPh} data-testid="mp-editor-slug" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="displayName" label={c.fieldDisplayName} rules={[{ required: true }]}>
              <Input maxLength={160} placeholder={c.fieldDisplayNamePh} data-testid="mp-editor-name" />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={16}>
          <Col xs={24} sm={16}>
            <Form.Item name="baseModelRef" label={c.fieldBaseModel} rules={[{ required: true }]}>
              <AutoComplete
                options={BASE_MODEL_SUGGESTIONS}
                placeholder={c.fieldBaseModelPh}
                filterOption={(input, opt) =>
                  String(opt?.value ?? '').toLowerCase().includes(input.toLowerCase())
                }
              />
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="enabled" label={c.fieldEnabled} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="description" label={c.fieldDesc}>
          <Input.TextArea rows={2} maxLength={4000} placeholder={c.fieldDescPh} />
        </Form.Item>

        <Divider titlePlacement="left">{c.secParams}</Divider>
        <Row gutter={16}>
          <Col xs={24} sm={8}>
            <Form.Item name="temperature" label={c.fieldTemp}>
              <InputNumber min={0} max={2} step={0.1} style={{ width: '100%' }} placeholder="0.2" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="maxTokens" label={c.fieldMaxTokens}>
              <InputNumber min={1} max={2000000} step={256} style={{ width: '100%' }} placeholder="4096" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="reasoningEffort" label={c.fieldEffort}>
              <Select
                allowClear
                placeholder={c.effortUnset}
                options={MODEL_PRESET_REASONING_EFFORTS.map((e) => ({ value: e, label: c.effortLabels[e] }))}
              />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="lockedParams" label={c.fieldLockedParams}>
          <Checkbox.Group
            options={MODEL_PRESET_LOCKABLE_PARAMS.map((key) => ({ value: key, label: c.lockParamLabels[key] }))}
          />
        </Form.Item>

        <Divider titlePlacement="left">{c.secGovernance}</Divider>
        <Form.Item name="systemPromptPrefix" label={c.fieldSystemPrompt}>
          <Input.TextArea rows={3} maxLength={4000} showCount placeholder={c.fieldSystemPromptPh} />
        </Form.Item>
        <Row gutter={16}>
          <Col xs={24} sm={14}>
            <Form.Item
              name="boundKbDocIds"
              label={c.fieldKbDocs}
              rules={[{ validator: (_, v) => validateUuidList(v, c.invalidUuidPrefix) }]}
            >
              <Select mode="tags" tokenSeparators={[',', ' ', '\n']} placeholder={c.fieldKbDocsPh} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={10}>
            <Form.Item
              name="guardrailProfileId"
              label={c.fieldGuardrail}
              rules={[
                {
                  validator: (_, v) => {
                    const s = typeof v === 'string' ? v.trim() : '';
                    return !s || isUuidShape(s)
                      ? Promise.resolve()
                      : Promise.reject(new Error(`${c.invalidUuidPrefix}${s}`));
                  },
                },
              ]}
            >
              <Input placeholder={c.fieldGuardrailPh} />
            </Form.Item>
          </Col>
        </Row>

        <Divider titlePlacement="left">{c.secRbac}</Divider>
        <Alert type="info" showIcon title={c.rbacDenyWinsHint} style={{ marginBottom: 12 }} />
        <Form.Item name="publicToOrg" label={c.fieldPublicToOrg} valuePropName="checked">
          <Switch />
        </Form.Item>
        <Row gutter={16}>
          <Col xs={24} sm={12}>
            <Form.Item name="allowRoles" label={c.fieldAllowRoles}>
              <Select mode="tags" options={ROLE_OPTIONS} tokenSeparators={[',', ' ']} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item
              name="allowProjectIds"
              label={c.fieldAllowProjects}
              rules={[{ validator: (_, v) => validateUuidList(v, c.invalidUuidPrefix) }]}
            >
              <Select mode="tags" tokenSeparators={[',', ' ', '\n']} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="allowGroupIds" label={c.fieldAllowGroups}>
              <Select mode="tags" tokenSeparators={[',', ' ', '\n']} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="allowUserIds" label={c.fieldAllowUsers}>
              <Select mode="tags" tokenSeparators={[',', ' ', '\n']} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="denyRoles" label={c.fieldDenyRoles}>
              <Select mode="tags" options={ROLE_OPTIONS} tokenSeparators={[',', ' ']} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="denyUserIds" label={c.fieldDenyUsers}>
              <Select mode="tags" tokenSeparators={[',', ' ', '\n']} />
            </Form.Item>
          </Col>
        </Row>

        <Divider titlePlacement="left">{c.secAudit}</Divider>
        <Form.Item name="commitMessage" label={c.fieldCommitMessage}>
          <Input maxLength={300} placeholder={c.fieldCommitMessagePh} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
