// ALLOW: Wave 44–58 功能与测试集中本文件（PermissionRuleFormModal@L247 函数体 417 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Create / Edit Declarative Permission Rule Modal with quick preset chips.
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import { useFormValidationA11y } from '../../utils/formValidationA11y';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import {
  Button,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Segmented,
  Select,
  Space,
  Switch,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  QuestionCircleOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';

import {
  PERMISSION_RULE_SCOPES,
  createPermissionRule,
  updatePermissionRule,
} from '../../api/permissionRules';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type {
  BiFn,
  CreatePermissionRulePayload,
  PermissionRuleEffect,
  PermissionRuleItem,
  PermissionRulePreset,
  PermissionRuleScope,
  UpdatePermissionRulePayload,
} from './types';

const { Text } = Typography;

interface RuleFormValues {
  name: string;
  description?: string;
  scope: PermissionRuleScope;
  scopeId?: string;
  effect: PermissionRuleEffect;
  priority: number;
  enabled: boolean;
  toolPattern: string;
  commandPattern?: string;
  pathPrefix?: string;
  hostPattern?: string;
  reason?: string;
}

const PERMISSION_RULE_PRESETS: readonly PermissionRulePreset[] = [
  {
    key: 'readonly-git-allow',
    labelZh: '只读 Git / 状态放行',
    labelEn: 'Read-only Git/Status Allow',
    hintZh: '自动放行 git status 等无副作用只读查看命令',
    hintEn: 'Automatically allow non-destructive git status inspection commands',
    effect: 'allow',
    values: {
      nameZh: '只读 Git 与状态巡检放行',
      nameEn: 'Read-only Git/Status Allow',
      descriptionZh: '允许 Agent 执行无副作用的 Git 只读状态查询命令，减少无效审批打扰。',
      descriptionEn: 'Allow read-only Git status commands without manual approval.',
      scope: 'global',
      effect: 'allow',
      priority: 50,
      enabled: true,
      toolPattern: 'execute_command',
      commandPattern: 'git status*',
      reasonZh: '只读 Git 状态查询属于安全操作，自动放行',
      reasonEn: 'Read-only Git status inspection is safe to auto-allow',
    },
  },
  {
    key: 'prod-db-write-ask',
    labelZh: '生产库写入需审批',
    labelEn: 'Production DB Write Ask',
    hintZh: '命中生产主机数据库写入命令时强制人工确认',
    hintEn: 'Require human approval before mutating production databases',
    effect: 'ask',
    values: {
      nameZh: '生产数据库写入人工确认',
      nameEn: 'Production DB Write Ask',
      descriptionZh: '涉及生产主机数据库 UPDATE/写操作前强制进入审批。',
      descriptionEn: 'Gate database write operations against production hosts behind approval.',
      scope: 'global',
      effect: 'ask',
      priority: 30,
      enabled: true,
      toolPattern: '*sql*',
      commandPattern: '*UPDATE *',
      hostPattern: '*.prod.internal',
      reasonZh: '生产数据库写操作需运维人员二次审批确认',
      reasonEn: 'Production database write operations require operator approval',
    },
  },
  {
    key: 'block-destructive-shell',
    labelZh: '阻断破坏性 Shell',
    labelEn: 'Block Destructive Shell',
    hintZh: '最高优先级硬拒绝 rm -rf 等不可逆高危命令行',
    hintEn: 'Top-priority hard-deny rule blocking destructive rm -rf shell commands',
    effect: 'deny',
    values: {
      nameZh: '阻断高危破坏性 Shell 命令',
      nameEn: 'Block Destructive Shell',
      descriptionZh: '全局最高优先级拦截不可逆根目录删除命令。',
      descriptionEn: 'Top-priority global deny rule blocking destructive filesystem commands.',
      scope: 'global',
      effect: 'deny',
      priority: 10,
      enabled: true,
      toolPattern: 'execute_command',
      commandPattern: 'rm -rf /*',
      reasonZh: '检测到不可逆破坏性 Shell 命令，已硬拒绝执行',
      reasonEn: 'Irreversible destructive shell command blocked by policy',
    },
  },
  {
    key: 'workspace-read-allow',
    labelZh: '工作区只读文件放行',
    labelEn: 'Workspace Read-only Allow',
    hintZh: '放行 /workspace 目录下的只读文件检索工具',
    hintEn: 'Allow read-only file lookup tools scoped to /workspace',
    effect: 'allow',
    values: {
      nameZh: '工作区只读文件访问放行',
      nameEn: 'Workspace Read-only Allow',
      descriptionZh: '允许项目内只读检索工作区代码与文档文件。',
      descriptionEn: 'Allow read-only inspection of source files under /workspace.',
      scope: 'project',
      effect: 'allow',
      priority: 60,
      enabled: true,
      toolPattern: 'read_*',
      pathPrefix: '/workspace',
      reasonZh: '工作区目录只读检索自动放行',
      reasonEn: 'Read-only workspace file inspection is allowed',
    },
  },
  {
    key: 'block-metadata-ssrf',
    labelZh: '阻断元数据 SSRF',
    labelEn: 'Block Metadata SSRF',
    hintZh: '阻断访问 169.254.* 云实例元数据内网保留地址',
    hintEn: 'Deny HTTP requests targeting link-local cloud metadata hosts',
    effect: 'deny',
    values: {
      nameZh: '阻断云实例元数据 SSRF 访问',
      nameEn: 'Block Cloud Metadata SSRF',
      descriptionZh: '禁止网络请求工具访问云厂商链路本地元数据接口。',
      descriptionEn: 'Prevent outbound HTTP tools from reaching link-local cloud metadata endpoints.',
      scope: 'global',
      effect: 'deny',
      priority: 10,
      enabled: true,
      toolPattern: 'http_*',
      hostPattern: '169.254.*',
      reasonZh: '禁止访问云主机元数据内网保留地址',
      reasonEn: 'Access to cloud instance metadata endpoints is denied',
    },
  },
];

export interface PermissionRuleFormModalProps {
  open: boolean;
  editing: PermissionRuleItem | null;
  defaultPriority?: number;
  onClose: () => void;
  onSaved: () => void;
  bi: BiFn;
}

function resolveInitialScopeId(editing: PermissionRuleItem): string {
  if (editing.scope === 'project') {
    return editing.projectId ?? editing.scopeId ?? '';
  }
  if (editing.scope === 'employee') {
    return editing.employeeId ?? editing.scopeId ?? '';
  }
  return '';
}

function buildInitialValues(
  editing: PermissionRuleItem | null,
  defaultPriority: number,
): RuleFormValues {
  if (editing) {
    return {
      name: editing.name,
      description: editing.description ?? '',
      scope: editing.scope,
      scopeId: resolveInitialScopeId(editing),
      effect: editing.effect,
      priority: editing.priority,
      enabled: editing.enabled,
      toolPattern: editing.toolPattern,
      commandPattern: editing.commandPattern ?? '',
      pathPrefix: editing.pathPrefix ?? '',
      hostPattern: editing.hostPattern ?? '',
      reason: editing.reason ?? '',
    };
  }
  return {
    name: '',
    description: '',
    scope: 'global',
    scopeId: '',
    effect: 'ask',
    priority: defaultPriority,
    enabled: true,
    toolPattern: '*',
    commandPattern: '',
    pathPrefix: '',
    hostPattern: '',
    reason: '',
  };
}

function trimOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function trimOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export default function PermissionRuleFormModal({
  open,
  editing,
  defaultPriority = 100,
  onClose,
  onSaved,
  bi,
}: PermissionRuleFormModalProps) {
  const [form] = Form.useForm<RuleFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const formA11yRef = useRef<HTMLDivElement>(null);
  const [formA11yMounted, setFormA11yMounted] = useState(false);
  const setFormA11yNode = useCallback((el: HTMLDivElement | null) => {
    formA11yRef.current = el;
    setFormA11yMounted((prev) => (prev === !!el ? prev : !!el));
  }, []);
  const [validationFailCount, setValidationFailCount] = useState(0);
  useFormValidationA11y(
    formA11yRef,
    'permission-rule-form',
    validationFailCount ? `validation-failed-${validationFailCount}` : '',
    prefersReducedMotion(),
    formA11yMounted,
  );

  const scopeValue = Form.useWatch('scope', form) ?? 'global';

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue(buildInitialValues(editing, defaultPriority));
  }, [open, editing, defaultPriority, form]);

  const handleApplyPreset = (preset: PermissionRulePreset) => {
    const v = preset.values;
    form.setFieldsValue({
      name: bi(v.nameZh, v.nameEn),
      description: bi(v.descriptionZh, v.descriptionEn),
      scope: v.scope,
      scopeId: v.scope === 'global' ? '' : form.getFieldValue('scopeId') ?? '',
      effect: v.effect,
      priority: v.priority,
      enabled: v.enabled,
      toolPattern: v.toolPattern,
      commandPattern: v.commandPattern ?? '',
      pathPrefix: v.pathPrefix ?? '',
      hostPattern: v.hostPattern ?? '',
      reason: v.reasonZh && v.reasonEn ? bi(v.reasonZh, v.reasonEn) : '',
    });
  };

  const handleSubmit = async () => {
    let values: RuleFormValues;
    try {
      values = await form.validateFields();
    } catch {
      setValidationFailCount((n) => n + 1);
      return;
    }

    setSubmitting(true);
    try {
      const normalizedScopeId =
        values.scope === 'global' ? null : trimOrNull(values.scopeId);

      if (editing) {
        const patch: UpdatePermissionRulePayload = {
          name: values.name.trim(),
          description: trimOrNull(values.description),
          scope: values.scope,
          scopeId: normalizedScopeId,
          effect: values.effect,
          priority: Number(values.priority),
          enabled: Boolean(values.enabled),
          toolPattern: values.toolPattern.trim(),
          commandPattern: trimOrNull(values.commandPattern),
          pathPrefix: trimOrNull(values.pathPrefix),
          hostPattern: trimOrNull(values.hostPattern),
          reason: trimOrNull(values.reason),
        };
        await updatePermissionRule(editing.id, patch);
        message.success(bi('权限规则已更新', 'Permission rule updated'));
      } else {
        const payload: CreatePermissionRulePayload = {
          name: values.name.trim(),
          scope: values.scope,
          effect: values.effect,
          priority: Number(values.priority),
          enabled: Boolean(values.enabled),
          toolPattern: values.toolPattern.trim(),
          ...(trimOrUndefined(values.description)
            ? { description: trimOrUndefined(values.description) }
            : {}),
          ...(normalizedScopeId ? { scopeId: normalizedScopeId } : {}),
          ...(trimOrUndefined(values.commandPattern)
            ? { commandPattern: trimOrUndefined(values.commandPattern) }
            : {}),
          ...(trimOrUndefined(values.pathPrefix)
            ? { pathPrefix: trimOrUndefined(values.pathPrefix) }
            : {}),
          ...(trimOrUndefined(values.hostPattern)
            ? { hostPattern: trimOrUndefined(values.hostPattern) }
            : {}),
          ...(trimOrUndefined(values.reason)
            ? { reason: trimOrUndefined(values.reason) }
            : {}),
        };
        await createPermissionRule(payload);
        message.success(bi('权限规则已创建', 'Permission rule created'));
      }
      onClose();
      onSaved();
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      width={760}
      destroyOnHidden
      onCancel={onClose}
      title={
        editing
          ? bi('编辑声明式权限规则', 'Edit Permission Rule')
          : bi('新建声明式权限规则', 'Create Permission Rule')
      }
      footer={
        <Space>
          <Button onClick={onClose} disabled={submitting}>
            {bi('取消', 'Cancel')}
          </Button>
          <Button
            type="primary"
            loading={submitting}
            onClick={() => void handleSubmit()}
            data-testid="pr-modal-submit-btn"
          >
            {editing ? bi('保存修改', 'Save Changes') : bi('创建规则', 'Create Rule')}
          </Button>
        </Space>
      }
    >
      <div className="pr-preset-strip" data-testid="pr-preset-strip">
        <Space size={6}>
          <ThunderboltOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <Text strong style={{ fontSize: 12 }}>
            {bi('快捷策略预设（一键填充模板）', 'Quick Presets (One-click Fill)')}
          </Text>
        </Space>
        <div className="pr-preset-chips">
          {PERMISSION_RULE_PRESETS.map((preset) => (
            <Tooltip
              key={preset.key}
              title={bi(preset.hintZh, preset.hintEn)}
            >
              <button
                type="button"
                className="pr-preset-chip"
                data-testid={`pr-preset-${preset.key}`}
                onClick={() => handleApplyPreset(preset)}
              >
                <span
                  className={`pr-preset-dot pr-effect-${preset.effect}`}
                  aria-hidden="true"
                />
                <span>{bi(preset.labelZh, preset.labelEn)}</span>
              </button>
            </Tooltip>
          ))}
        </div>
      </div>

      <div ref={setFormA11yNode}>
      <Form<RuleFormValues> form={form} layout="vertical">
        <Row gutter={16}>
          <Col xs={24} sm={16}>
            <Form.Item
              name="name"
              label={bi('规则名称', 'Rule Name')}
              rules={[
                {
                  required: true,
                  whitespace: true,
                  message: bi('请输入规则名称', 'Please enter a rule name'),
                },
                { max: 120 },
              ]}
            >
              <Input
                maxLength={120}
                data-testid="pr-form-name"
                placeholder={bi(
                  '例如：阻断生产高危 Shell 命令',
                  'e.g. Block Destructive Shell Commands',
                )}
              />
            </Form.Item>
          </Col>
          <Col xs={12} sm={4}>
            <Form.Item
              name="priority"
              label={bi('优先级', 'Priority')}
              tooltip={bi(
                '数值越小越优先求值（0 最高），也可在列表使用上移/下移按钮重排',
                'Lower number evaluates first (0 = highest); you can also reorder rows from the table',
              )}
              rules={[{ required: true }]}
            >
              <InputNumber
                min={0}
                max={1_000_000}
                style={{ width: '100%' }}
                data-testid="pr-form-priority"
              />
            </Form.Item>
          </Col>
          <Col xs={12} sm={4}>
            <Form.Item
              name="enabled"
              label={bi('启用', 'Enabled')}
              valuePropName="checked"
            >
              <Switch
                checkedChildren={bi('开', 'On')}
                unCheckedChildren={bi('关', 'Off')}
              />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col xs={24} sm={12}>
            <Form.Item
              name="effect"
              label={bi('裁决动作 (effect)', 'Effect')}
              rules={[{ required: true }]}
            >
              <Segmented<PermissionRuleEffect>
                block
                data-testid="pr-form-effect"
                options={[
                  {
                    value: 'allow',
                    label: (
                      <Space size={4}>
                        <CheckCircleOutlined
                          style={{ color: 'var(--acf-color-success)' }}
                        />
                        <span>{bi('允许 (Allow)', 'Allow')}</span>
                      </Space>
                    ),
                  },
                  {
                    value: 'ask',
                    label: (
                      <Space size={4}>
                        <QuestionCircleOutlined
                          style={{ color: 'var(--acf-color-warning)' }}
                        />
                        <span>{bi('审批 (Ask)', 'Ask')}</span>
                      </Space>
                    ),
                  },
                  {
                    value: 'deny',
                    label: (
                      <Space size={4}>
                        <StopOutlined
                          style={{ color: 'var(--acf-color-danger)' }}
                        />
                        <span>{bi('拒绝 (Deny)', 'Deny')}</span>
                      </Space>
                    ),
                  },
                ]}
              />
            </Form.Item>
          </Col>

          <Col xs={24} sm={scopeValue === 'global' ? 12 : 6}>
            <Form.Item
              name="scope"
              label={bi('作用域 (scope)', 'Scope')}
              rules={[{ required: true }]}
            >
              <Select<PermissionRuleScope>
                data-testid="pr-form-scope"
                options={PERMISSION_RULE_SCOPES.map((s) => ({
                  value: s,
                  label:
                    s === 'global'
                      ? bi('全局 (global)', 'Global')
                      : s === 'project'
                        ? bi('项目级 (project)', 'Project')
                        : bi('数字员工级 (employee)', 'Employee'),
                }))}
              />
            </Form.Item>
          </Col>

          {scopeValue !== 'global' && (
            <Col xs={24} sm={6}>
              <Form.Item
                name="scopeId"
                label={
                  scopeValue === 'project'
                    ? bi('项目 ID', 'Project ID')
                    : bi('数字员工 ID', 'Employee ID')
                }
              >
                <Input
                  className="pr-mono"
                  data-testid="pr-form-scope-id"
                  placeholder={bi('可选 UUID', 'Optional UUID')}
                />
              </Form.Item>
            </Col>
          )}
        </Row>

        <div className="pr-matcher-section">
          <div style={{ marginBottom: 10 }}>
            <Text strong style={{ fontSize: 13 }}>
              {bi('Glob 通配匹配条件', 'Glob Matcher Conditions')}
            </Text>
            <Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
              {bi(
                '工具/命令/主机支持 * 与 ? 通配符，路径前缀为目录边界感知匹配；留空的可选匹配器表示不限制该维度。',
                'Tool/command/host matchers support * and ? wildcards; pathPrefix is boundary-aware. Leave optional matchers blank to match any value.',
              )}
            </Text>
          </div>
          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="toolPattern"
                label={bi('工具名模式 (toolPattern)', 'Tool Pattern (toolPattern)')}
                rules={[
                  {
                    required: true,
                    whitespace: true,
                    message: bi('请输入工具名通配模式', 'Enter a tool glob pattern'),
                  },
                  { max: 160 },
                ]}
              >
                <Input
                  className="pr-mono"
                  maxLength={160}
                  data-testid="pr-form-tool-pattern"
                  placeholder="e.g. execute_command / write_* / *"
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="commandPattern"
                label={bi('命令模式 (commandPattern)', 'Command Pattern (commandPattern)')}
                rules={[{ max: 256 }]}
              >
                <Input
                  className="pr-mono"
                  maxLength={256}
                  data-testid="pr-form-command-pattern"
                  placeholder="e.g. git status* / rm -rf /*"
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="pathPrefix"
                label={bi('路径前缀 (pathPrefix)', 'Path Prefix (pathPrefix)')}
                rules={[{ max: 512 }]}
              >
                <Input
                  className="pr-mono"
                  maxLength={512}
                  data-testid="pr-form-path-prefix"
                  placeholder="e.g. /workspace/src or /etc"
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="hostPattern"
                label={bi('主机模式 (hostPattern)', 'Host Pattern (hostPattern)')}
                rules={[{ max: 256 }]}
              >
                <Input
                  className="pr-mono"
                  maxLength={256}
                  data-testid="pr-form-host-pattern"
                  placeholder="e.g. *.prod.internal / 169.254.*"
                />
              </Form.Item>
            </Col>
          </Row>
        </div>

        <Row gutter={16}>
          <Col xs={24} sm={12}>
            <Form.Item
              name="description"
              label={bi('规则说明', 'Description')}
              rules={[{ max: 2000 }]}
            >
              <Input.TextArea
                rows={2}
                maxLength={2000}
                placeholder={bi(
                  '描述该规则的业务背景与合规依据（可选）',
                  'Explain the intent and security rationale (optional)',
                )}
              />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item
              name="reason"
              label={bi('命中提示文案 (reason)', 'Decision Feedback (reason)')}
              rules={[{ max: 300 }]}
            >
              <Input.TextArea
                rows={2}
                maxLength={300}
                placeholder={bi(
                  '规则命中时返回给审批单或 Agent 的原因说明（可选）',
                  'Message shown in approvals or deny feedback when matched (optional)',
                )}
              />
            </Form.Item>
          </Col>
        </Row>
      </Form>
      </div>
    </Modal>
  );
}
