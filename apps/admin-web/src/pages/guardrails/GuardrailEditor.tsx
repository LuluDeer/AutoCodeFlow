/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W7-3：护栏策略创建 / 编辑抽屉。
 *
 * 规则以动态行维护：类型 / pattern / replacement / label / caseSensitive。
 * 内置策略（builtin）仅允许修改启用状态与优先级，其余字段锁定并给出提示。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { createGuardrailPolicy, updateGuardrailPolicy } from '../../api/guardrails';
import {
  ACTION_LABEL_KEYS,
  DIRECTION_LABEL_KEYS,
  RULE_TYPE_LABEL_KEYS,
  isBuiltinRuleType,
} from './labels';
import type {
  CreateGuardrailPolicyPayload,
  GuardrailAction,
  GuardrailDirection,
  GuardrailPolicy,
  GuardrailRule,
  GuardrailRuleType,
} from './types';

interface GuardrailEditorProps {
  open: boolean;
  /** null = 新建；非 null = 编辑既有策略。 */
  policy: GuardrailPolicy | null;
  onClose: () => void;
  onSaved: () => void;
}

interface EditableRule {
  type: GuardrailRuleType;
  pattern: string;
  replacement: string;
  label: string;
  caseSensitive: boolean;
}

const DIRECTION_VALUES: GuardrailDirection[] = ['input', 'output', 'both'];
const ACTION_VALUES: GuardrailAction[] = ['block', 'redact', 'flag'];
const RULE_TYPE_VALUES: GuardrailRuleType[] = ['keyword', 'regex', 'pii', 'secret'];

function emptyRule(): EditableRule {
  return {
    type: 'keyword',
    pattern: '',
    replacement: '',
    label: '',
    caseSensitive: false,
  };
}

function toEditableRules(rules: GuardrailRule[]): EditableRule[] {
  return rules.map((rule) => ({
    type: rule.type,
    pattern: rule.pattern ?? '',
    replacement: rule.replacement ?? '',
    label: rule.label ?? '',
    caseSensitive: rule.caseSensitive === true,
  }));
}

function toPayloadRules(rules: EditableRule[]): GuardrailRule[] {
  return rules.map((rule) => {
    const out: GuardrailRule = {
      type: rule.type,
      caseSensitive: rule.caseSensitive,
    };
    if (!isBuiltinRuleType(rule.type)) out.pattern = rule.pattern;
    if (rule.replacement !== '') out.replacement = rule.replacement;
    if (rule.label.trim() !== '') out.label = rule.label.trim();
    return out;
  });
}

export default function GuardrailEditor({
  open,
  policy,
  onClose,
  onSaved,
}: GuardrailEditorProps) {
  const { t } = useTranslation();

  const locked = policy?.builtin === true;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [direction, setDirection] = useState<GuardrailDirection>('both');
  const [action, setAction] = useState<GuardrailAction>('block');
  const [enabled, setEnabled] = useState(true);
  const [priority, setPriority] = useState<number | null>(0);
  const [rules, setRules] = useState<EditableRule[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(policy?.name ?? '');
    setDescription(policy?.description ?? '');
    setDirection(policy?.direction ?? 'both');
    setAction(policy?.action ?? 'block');
    setEnabled(policy?.enabled ?? true);
    setPriority(policy?.priority ?? 0);
    setRules(
      policy && policy.rules.length > 0
        ? toEditableRules(policy.rules)
        : [emptyRule()],
    );
  }, [open, policy]);

  const directionOptions = useMemo(
    () =>
      DIRECTION_VALUES.map((value) => ({
        value,
        label: t(DIRECTION_LABEL_KEYS[value]),
      })),
    [t],
  );

  const actionOptions = useMemo(
    () =>
      ACTION_VALUES.map((value) => ({
        value,
        label: t(ACTION_LABEL_KEYS[value]),
      })),
    [t],
  );

  const ruleTypeOptions = useMemo(
    () =>
      RULE_TYPE_VALUES.map((value) => ({
        value,
        label: t(RULE_TYPE_LABEL_KEYS[value]),
      })),
    [t],
  );

  const patchRule = (index: number, patch: Partial<EditableRule>) => {
    setRules((prev) =>
      prev.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)),
    );
  };

  const addRule = () => {
    setRules((prev) => [...prev, emptyRule()]);
  };

  const removeRule = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSave = async () => {
    if (!locked) {
      if (!name.trim()) {
        message.error(t('guardrails.editor.nameRequired'));
        return;
      }
      if (rules.length === 0) {
        message.error(t('guardrails.editor.rulesRequired'));
        return;
      }
      for (const rule of rules) {
        if (!isBuiltinRuleType(rule.type) && !rule.pattern.trim()) {
          message.error(t('guardrails.editor.rule.patternRequired'));
          return;
        }
      }
    }

    const payload: CreateGuardrailPolicyPayload = {
      name: name.trim(),
      description: description.trim() || null,
      direction,
      action,
      enabled,
      priority: priority ?? 0,
      rules: toPayloadRules(rules),
    };

    setSaving(true);
    try {
      if (policy) {
        if (policy.builtin) {
          await updateGuardrailPolicy(policy.id, {
            enabled,
            priority: priority ?? 0,
          });
        } else {
          await updateGuardrailPolicy(policy.id, payload);
        }
        message.success(t('guardrails.updateSuccess'));
      } else {
        await createGuardrailPolicy(payload);
        message.success(t('guardrails.createSuccess'));
      }
      onSaved();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title={policy ? t('guardrails.editor.editTitle') : t('guardrails.editor.createTitle')}
      open={open}
      onClose={onClose}
      size={760}
      destroyOnHidden
      extra={
        <Space>
          <Button onClick={onClose}>{t('guardrails.action.cancel')}</Button>
          <Button
            type="primary"
            loading={saving}
            onClick={() => void handleSave()}
            data-testid="guardrail-policy-save"
          >
            {t('guardrails.action.save')}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        {locked ? <Alert type="info" showIcon title={t('guardrails.editor.builtinHint')} /> : null}

        <div>
          <Typography.Text type="secondary">{t('guardrails.editor.name')}</Typography.Text>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            disabled={locked}
            placeholder={t('guardrails.editor.namePlaceholder')}
            aria-label={t('guardrails.editor.name')}
          />
        </div>

        <div>
          <Typography.Text type="secondary">{t('guardrails.editor.description')}</Typography.Text>
          <Input.TextArea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={3}
            maxLength={2000}
            disabled={locked}
            placeholder={t('guardrails.editor.descriptionPlaceholder')}
            aria-label={t('guardrails.editor.description')}
          />
        </div>

        <Space wrap size="middle" align="start">
          <div>
            <Typography.Text type="secondary">{t('guardrails.editor.direction')}</Typography.Text>
            <div>
              <Select<GuardrailDirection>
                value={direction}
                onChange={setDirection}
                disabled={locked}
                options={directionOptions}
                style={{ minWidth: 150 }}
                aria-label={t('guardrails.editor.direction')}
              />
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">{t('guardrails.editor.action')}</Typography.Text>
            <div>
              <Select<GuardrailAction>
                value={action}
                onChange={setAction}
                disabled={locked}
                options={actionOptions}
                style={{ minWidth: 150 }}
                aria-label={t('guardrails.editor.action')}
              />
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">{t('guardrails.editor.priority')}</Typography.Text>
            <div>
              <InputNumber
                value={priority}
                onChange={(value) => setPriority(value)}
                style={{ width: 150 }}
                aria-label={t('guardrails.editor.priority')}
              />
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">{t('guardrails.editor.enabled')}</Typography.Text>
            <div>
              <Switch
                checked={enabled}
                onChange={setEnabled}
                aria-label={t('guardrails.editor.enabled')}
              />
            </div>
          </div>
        </Space>

        <div>
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Space size="middle">
              <Typography.Text strong>{t('guardrails.editor.rules')}</Typography.Text>
              <Button size="small" disabled={locked} onClick={addRule}>
                {t('guardrails.action.addRule')}
              </Button>
            </Space>

            {rules.length === 0 ? (
              <Typography.Text type="secondary">{t('guardrails.editor.rulesRequired')}</Typography.Text>
            ) : (
              rules.map((rule, index) => {
                const builtinType = isBuiltinRuleType(rule.type);
                return (
                  <Space key={index} wrap size="small" style={{ width: '100%' }} align="start">
                    <Select<GuardrailRuleType>
                      value={rule.type}
                      onChange={(value) => patchRule(index, { type: value })}
                      disabled={locked}
                      options={ruleTypeOptions}
                      style={{ width: 120 }}
                      aria-label={t('guardrails.editor.rule.type')}
                    />
                    <Input
                      value={rule.pattern}
                      onChange={(event) => patchRule(index, { pattern: event.target.value })}
                      disabled={locked || builtinType}
                      maxLength={200}
                      placeholder={
                        builtinType
                          ? t('guardrails.editor.rule.patternBuiltinHint')
                          : t('guardrails.editor.rule.patternPlaceholder')
                      }
                      style={{ width: 220 }}
                      aria-label={t('guardrails.editor.rule.pattern')}
                    />
                    <Input
                      value={rule.replacement}
                      onChange={(event) => patchRule(index, { replacement: event.target.value })}
                      disabled={locked}
                      maxLength={200}
                      placeholder={t('guardrails.editor.rule.replacementPlaceholder')}
                      style={{ width: 180 }}
                      aria-label={t('guardrails.editor.rule.replacement')}
                    />
                    <Input
                      value={rule.label}
                      onChange={(event) => patchRule(index, { label: event.target.value })}
                      disabled={locked}
                      maxLength={200}
                      placeholder={t('guardrails.editor.rule.labelPlaceholder')}
                      style={{ width: 180 }}
                      aria-label={t('guardrails.editor.rule.label')}
                    />
                    <Space size="small">
                      <Switch
                        checked={rule.caseSensitive}
                        onChange={(checked) => patchRule(index, { caseSensitive: checked })}
                        disabled={locked || builtinType}
                        aria-label={t('guardrails.editor.rule.caseSensitive')}
                      />
                      <Typography.Text type="secondary">
                        {t('guardrails.editor.rule.caseSensitive')}
                      </Typography.Text>
                    </Space>
                    <Button
                      size="small"
                      danger
                      disabled={locked}
                      onClick={() => removeRule(index)}
                    >
                      {t('guardrails.action.remove')}
                    </Button>
                  </Space>
                );
              })
            )}
          </Space>
        </div>
      </Space>
    </Drawer>
  );
}
