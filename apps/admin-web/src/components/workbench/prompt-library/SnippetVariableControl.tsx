/**
 * 类型化变量表单控件渲染器：
 * 按 `PromptSnippetVariable.type`（text / textarea / select / number / date / boolean）
 * 映射到对应 Ant Design 控件，并严格采用属性白名单（绝不透传未知字段到 DOM/组件）。
 */
import { Input, InputNumber, Select, Switch } from 'antd';
import type { PromptSnippetVariable } from '../../../api/promptSnippets';
import type { PromptLibraryTexts } from './prompt-library-texts';

export interface SnippetVariableControlProps {
  variable: PromptSnippetVariable;
  inputId: string;
  displayLabel: string;
  autoFocus: boolean;
  hasError: boolean;
  value: string;
  texts: PromptLibraryTexts;
  onChange: (nextVal: string) => void;
}

export default function SnippetVariableControl({
  variable,
  inputId,
  displayLabel,
  autoFocus,
  hasError,
  value,
  texts,
  onChange,
}: SnippetVariableControlProps) {
  const controlType = variable.type ?? 'text';
  const placeholder =
    variable.placeholder || texts.varInputPlaceholder(displayLabel);
  const status = hasError ? 'error' : undefined;
  const testId = `prompt-var-input-${variable.name}`;
  const ariaRequired = Boolean(variable.required);

  if (controlType === 'select') {
    const safeOptions = Array.isArray(variable.options)
      ? variable.options
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => ({ label: item, value: item }))
      : [];
    return (
      <Select
        id={inputId}
        autoFocus={autoFocus}
        status={status}
        aria-label={displayLabel}
        aria-required={ariaRequired}
        placeholder={placeholder}
        allowClear={!ariaRequired}
        options={safeOptions}
        value={value ? value : undefined}
        onChange={(nextVal: string | undefined) => onChange(nextVal ?? '')}
        style={{ width: '100%' }}
        data-testid={testId}
      />
    );
  }

  if (controlType === 'number') {
    const safeMin =
      typeof variable.min === 'number' && Number.isFinite(variable.min)
        ? variable.min
        : undefined;
    const safeMax =
      typeof variable.max === 'number' && Number.isFinite(variable.max)
        ? variable.max
        : undefined;
    const parsedNum = value.trim() === '' ? null : Number(value);
    const numericValue =
      parsedNum !== null && Number.isFinite(parsedNum) ? parsedNum : null;

    return (
      <InputNumber
        id={inputId}
        autoFocus={autoFocus}
        status={status}
        aria-label={displayLabel}
        aria-required={ariaRequired}
        placeholder={placeholder}
        min={safeMin}
        max={safeMax}
        value={numericValue}
        onChange={(nextVal) => {
          if (nextVal === null || nextVal === undefined) {
            onChange('');
            return;
          }
          onChange(String(nextVal));
        }}
        style={{ width: '100%' }}
        data-testid={testId}
      />
    );
  }

  if (controlType === 'boolean') {
    const checked = value.trim().toLowerCase() === 'true';
    return (
      <div className="cxwb-var-boolean-row">
        <Switch
          id={inputId}
          checked={checked}
          onChange={(nextChecked) => onChange(nextChecked ? 'true' : 'false')}
          aria-label={displayLabel}
          data-testid={testId}
        />
        <span className="cxwb-snippet-hint">
          {checked ? texts.varBooleanTrue : texts.varBooleanFalse}
        </span>
      </div>
    );
  }

  if (controlType === 'date') {
    return (
      <Input
        id={inputId}
        type="date"
        autoFocus={autoFocus}
        status={status}
        aria-label={displayLabel}
        aria-required={ariaRequired}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-testid={testId}
      />
    );
  }

  if (controlType === 'textarea') {
    return (
      <Input.TextArea
        id={inputId}
        autoFocus={autoFocus}
        status={status}
        aria-label={displayLabel}
        aria-required={ariaRequired}
        placeholder={placeholder}
        rows={3}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-testid={testId}
      />
    );
  }

  return (
    <Input
      id={inputId}
      autoFocus={autoFocus}
      status={status}
      aria-label={displayLabel}
      aria-required={ariaRequired}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      data-testid={testId}
    />
  );
}
