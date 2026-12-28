/**
 * W4-3：按参数模式动态渲染表单控件。
 *
 * 字段类型 → 控件映射：text=Input / textarea=TextArea / number=InputNumber /
 * select=Select / boolean=Switch。必填、范围、长度、选项在 rules 与控件 props 上
 * 同时收口；服务端 400 `fieldErrors` 由父层回填到对应 `Form.Item`。
 *
 * 不另开 `<Form>`：控件条目继承父弹窗 Form 的实例上下文，避免嵌套 Form 双实例。
 */
import { Form, Input, InputNumber, Select, Switch } from 'antd';
import type { Rule } from 'antd/es/form';
import { useTranslation } from 'react-i18next';
import type { PresetParamSchema, PresetParamType } from './types';

interface PresetParamsFormProps {
  /** 当前参数模式。 */
  schema: PresetParamSchema[];
  disabled?: boolean;
}

/** 类型标签（switch 字面量返回，供 i18n 键与回显使用）。 */
function typeLabel(type: PresetParamType): PresetParamType {
  switch (type) {
    case 'number':
      return 'number';
    case 'select':
      return 'select';
    case 'boolean':
      return 'boolean';
    case 'textarea':
      return 'textarea';
    case 'text':
    default:
      return 'text';
  }
}

function buildRules(field: PresetParamSchema, t: ReturnType<typeof useTranslation>['t']): Rule[] {
  const rules: Rule[] = [];
  if (field.required) {
    rules.push({ required: true, message: t('runPresets.params.required') });
  }
  if (field.type === 'number') {
    rules.push({ type: 'number', message: t('runPresets.params.numberInvalid') });
    if (field.min !== undefined) {
      rules.push({ type: 'number', min: field.min, message: t('runPresets.params.numberMin') });
    }
    if (field.max !== undefined) {
      rules.push({ type: 'number', max: field.max, message: t('runPresets.params.numberMax') });
    }
  }
  const maxLen = field.maxLength;
  if (maxLen !== undefined) {
    rules.push({ max: maxLen, message: t('runPresets.params.maxLength') });
  }
  return rules;
}

function renderControl(field: PresetParamSchema, disabled?: boolean) {
  switch (typeLabel(field.type)) {
    case 'number':
      return <InputNumber min={field.min} max={field.max} disabled={disabled} style={{ width: '100%' }} />;
    case 'select':
      return (
        <Select
          disabled={disabled}
          options={(field.options ?? []).map((option) => ({ label: option, value: option }))}
        />
      );
    case 'boolean':
      return <Switch disabled={disabled} />;
    case 'textarea':
      return (
        <Input.TextArea
          rows={3}
          maxLength={field.maxLength}
          showCount
          disabled={disabled}
        />
      );
    case 'text':
    default:
      return <Input maxLength={field.maxLength} disabled={disabled} />;
  }
}

export default function PresetParamsForm({ schema, disabled }: PresetParamsFormProps) {
  const { t } = useTranslation();

  return (
    <>
      {schema.map((field) => (
        <Form.Item
          key={field.name}
          name={field.name}
          label={field.label}
          rules={buildRules(field, t)}
        >
          {renderControl(field, disabled)}
        </Form.Item>
      ))}
    </>
  );
}
