/**
 * 指令片段编辑弹窗辅助子组件：
 * - `SnippetMacroInsertBar`：可点击的「插入上下文宏」芯片条；
 * - `SnippetEditorVarsSection`：类型化变量配置区（text / textarea / select / number / date / boolean + 选项/范围/正则）。
 */
import { useEffect, useState } from 'react';
import { Checkbox, Input, InputNumber, Select, Tag, Tooltip } from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import type {
  PromptSnippetMacroCatalogItem,
  PromptSnippetVariable,
  PromptSnippetVariableType,
} from '../../../api/promptSnippets';
import type { PromptLibraryTexts } from './prompt-library-texts';
import {
  DEFAULT_MACRO_SPECS,
  normalizeOptionsList,
  SNIPPET_VAR_PATTERN_MAX_LEN,
  SNIPPET_VARIABLE_TYPES,
  type TemplateToken,
} from './snippet-template';

export interface SnippetMacroInsertBarProps {
  catalogMacros: readonly PromptSnippetMacroCatalogItem[] | null;
  isZh: boolean;
  texts: PromptLibraryTexts;
  onInsertMacro: (token: string) => void;
}

export function SnippetMacroInsertBar({
  catalogMacros,
  isZh,
  texts,
  onInsertMacro,
}: SnippetMacroInsertBarProps) {
  const items =
    catalogMacros && catalogMacros.length > 0
      ? catalogMacros.map((item) => ({
          name: item.name,
          token: item.token,
          description: isZh ? item.description : item.descriptionEn,
          example: item.example,
        }))
      : DEFAULT_MACRO_SPECS.map((item) => ({
          name: item.name,
          token: item.token,
          description: texts.macroDescriptions[item.name] ?? item.name,
          example: item.example,
        }));

  return (
    <div
      className="cxwb-macro-insert-bar"
      data-testid="prompt-editor-macro-bar"
    >
      <span className="cxwb-macro-insert-label">
        <ThunderboltOutlined aria-hidden />
        <span>{texts.insertMacroTitle}</span>
      </span>
      <div className="cxwb-macro-insert-chips">
        {items.map((item) => (
          <Tooltip
            key={item.name}
            title={`${item.description} (${item.example})`}
          >
            <button
              type="button"
              className="cxwb-macro-insert-btn"
              onClick={() => onInsertMacro(item.token)}
              data-testid={`prompt-editor-macro-insert-${item.name}`}
            >
              {item.token}
            </button>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}

export interface SnippetEditorVarsSectionProps {
  variables: readonly PromptSnippetVariable[];
  texts: PromptLibraryTexts;
  onUpdateVariable: (
    name: string,
    patch: Partial<PromptSnippetVariable>,
  ) => void;
}

export function SnippetEditorVarsSection({
  variables,
  texts,
  onUpdateVariable,
}: SnippetEditorVarsSectionProps) {
  const [optionsDrafts, setOptionsDrafts] = useState<Record<string, string>>(
    {},
  );

  // 当变量新增或外部选项变化（如内联简写同步）时补齐文本草稿
  useEffect(() => {
    setOptionsDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const variable of variables) {
        const joined = (variable.options ?? []).join(', ');
        const existing = prev[variable.name];
        if (existing !== undefined) {
          const normalizedExisting = normalizeOptionsList(
            existing.split(','),
          ).join(', ');
          next[variable.name] =
            normalizedExisting === joined ? existing : joined;
        } else {
          next[variable.name] = joined;
        }
      }
      return next;
    });
  }, [variables]);

  if (variables.length === 0) return null;

  const typeOptions = SNIPPET_VARIABLE_TYPES.map((typeKey) => ({
    value: typeKey,
    label: texts.varTypeLabels[typeKey],
  }));

  const handleTypeChange = (
    name: string,
    nextType: PromptSnippetVariableType,
  ) => {
    const patch: Partial<PromptSnippetVariable> = { type: nextType };
    if (nextType !== 'select') patch.options = undefined;
    if (nextType !== 'number') {
      patch.min = undefined;
      patch.max = undefined;
    }
    if (nextType === 'boolean') {
      patch.pattern = undefined;
    }
    onUpdateVariable(name, patch);
  };

  return (
    <div className="cxwb-snippet-vars-editor" data-testid="prompt-editor-vars">
      <div className="cxwb-snippet-label">{texts.varConfigTitle}</div>
      <div className="cxwb-snippet-vars-list">
        {variables.map((variable) => {
          const varType: PromptSnippetVariableType = variable.type ?? 'text';
          return (
            <div
              key={variable.name}
              className="cxwb-snippet-var-card"
              data-testid="prompt-editor-var-row"
            >
              <div className="cxwb-snippet-var-config-row">
                <code className="cxwb-var-code">{`{{${variable.name}}}`}</code>
                <Select
                  size="small"
                  value={varType}
                  options={typeOptions}
                  aria-label={`${variable.name} type`}
                  onChange={(val) =>
                    handleTypeChange(
                      variable.name,
                      val as PromptSnippetVariableType,
                    )
                  }
                  data-testid={`prompt-editor-var-type-${variable.name}`}
                />
                <Input
                  size="small"
                  placeholder={texts.varLabelPlaceholder}
                  aria-label={`${variable.name} ${texts.varLabelPlaceholder}`}
                  maxLength={80}
                  value={variable.label ?? ''}
                  onChange={(event) =>
                    onUpdateVariable(variable.name, {
                      label: event.target.value,
                    })
                  }
                />
                {varType === 'boolean' ? (
                  <Select
                    size="small"
                    allowClear
                    placeholder={texts.varDefaultPlaceholder}
                    aria-label={`${variable.name} ${texts.varDefaultPlaceholder}`}
                    value={variable.defaultValue || undefined}
                    options={[
                      { value: 'true', label: texts.varBooleanTrue },
                      { value: 'false', label: texts.varBooleanFalse },
                    ]}
                    onChange={(val: string | undefined) =>
                      onUpdateVariable(variable.name, {
                        defaultValue: val ?? '',
                      })
                    }
                  />
                ) : (
                  <Input
                    size="small"
                    placeholder={texts.varDefaultPlaceholder}
                    aria-label={`${variable.name} ${texts.varDefaultPlaceholder}`}
                    maxLength={2000}
                    value={variable.defaultValue ?? ''}
                    onChange={(event) =>
                      onUpdateVariable(variable.name, {
                        defaultValue: event.target.value,
                      })
                    }
                  />
                )}
                <Checkbox
                  checked={Boolean(variable.required)}
                  onChange={(event) =>
                    onUpdateVariable(variable.name, {
                      required: event.target.checked,
                    })
                  }
                >
                  {texts.varRequiredLabel}
                </Checkbox>
              </div>

              <div className="cxwb-snippet-var-extra-row">
                {varType === 'select' ? (
                  <Input
                    size="small"
                    placeholder={texts.varOptionsPlaceholder}
                    aria-label={`${variable.name} ${texts.varOptionsPlaceholder}`}
                    value={
                      optionsDrafts[variable.name] ??
                      (variable.options ?? []).join(', ')
                    }
                    onChange={(event) => {
                      const raw = event.target.value;
                      setOptionsDrafts((prev) => ({
                        ...prev,
                        [variable.name]: raw,
                      }));
                      onUpdateVariable(variable.name, {
                        options: normalizeOptionsList(raw.split(',')),
                      });
                    }}
                    data-testid={`prompt-editor-var-options-${variable.name}`}
                  />
                ) : null}

                {varType === 'number' ? (
                  <>
                    <InputNumber
                      size="small"
                      placeholder={texts.varMinPlaceholder}
                      aria-label={`${variable.name} ${texts.varMinPlaceholder}`}
                      value={variable.min ?? null}
                      onChange={(val) =>
                        onUpdateVariable(variable.name, {
                          min: typeof val === 'number' ? val : undefined,
                        })
                      }
                      style={{ width: '100%' }}
                      data-testid={`prompt-editor-var-min-${variable.name}`}
                    />
                    <InputNumber
                      size="small"
                      placeholder={texts.varMaxPlaceholder}
                      aria-label={`${variable.name} ${texts.varMaxPlaceholder}`}
                      value={variable.max ?? null}
                      onChange={(val) =>
                        onUpdateVariable(variable.name, {
                          max: typeof val === 'number' ? val : undefined,
                        })
                      }
                      style={{ width: '100%' }}
                      data-testid={`prompt-editor-var-max-${variable.name}`}
                    />
                  </>
                ) : null}

                {varType === 'text' || varType === 'textarea' ? (
                  <Input
                    size="small"
                    placeholder={texts.varPatternPlaceholder}
                    aria-label={`${variable.name} ${texts.varPatternPlaceholder}`}
                    maxLength={SNIPPET_VAR_PATTERN_MAX_LEN}
                    value={variable.pattern ?? ''}
                    onChange={(event) =>
                      onUpdateVariable(variable.name, {
                        pattern: event.target.value,
                      })
                    }
                    data-testid={`prompt-editor-var-pattern-${variable.name}`}
                  />
                ) : null}

                {varType !== 'boolean' ? (
                  <Input
                    size="small"
                    placeholder={texts.varPlaceholderInput}
                    aria-label={`${variable.name} ${texts.varPlaceholderInput}`}
                    maxLength={200}
                    value={variable.placeholder ?? ''}
                    onChange={(event) =>
                      onUpdateVariable(variable.name, {
                        placeholder: event.target.value,
                      })
                    }
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface SnippetEditorPreviewBoxProps {
  contentValue: string;
  tokens: readonly TemplateToken[];
  variableCount: number;
  macroCount: number;
  texts: PromptLibraryTexts;
}

export function SnippetEditorPreviewBox({
  contentValue,
  tokens,
  variableCount,
  macroCount,
  texts,
}: SnippetEditorPreviewBoxProps) {
  return (
    <div
      className="cxwb-snippet-preview-box"
      data-testid="prompt-editor-preview"
    >
      <div className="cxwb-snippet-preview-head">
        <span className="cxwb-snippet-preview-title">{texts.previewLabel}</span>
        <span className="cxwb-preview-tags">
          {variableCount > 0 ? (
            <Tag color="blue" className="cxwb-snippet-compact-tag">
              {texts.detectedVarsLabel(variableCount)}
            </Tag>
          ) : null}
          {macroCount > 0 ? (
            <Tag color="green" className="cxwb-snippet-compact-tag">
              {texts.detectedMacrosLabel(macroCount)}
            </Tag>
          ) : null}
        </span>
      </div>
      <div className="cxwb-snippet-preview-body">
        {contentValue.trim() ? (
          tokens.map((token, idx) =>
            token.type === 'variable' ? (
              <mark
                key={`v-${idx}-${token.name}`}
                className="cxwb-var-chip"
                data-testid="prompt-editor-var-chip"
              >
                {token.raw}
              </mark>
            ) : token.type === 'macro' ? (
              <mark
                key={`m-${idx}-${token.name}`}
                className="cxwb-macro-chip cxwb-macro-chip--inline"
                data-testid="prompt-editor-macro-chip"
              >
                {token.raw}
              </mark>
            ) : (
              <span key={`t-${idx}`}>{token.text}</span>
            ),
          )
        ) : (
          <span className="cxwb-snippet-preview-empty">
            {texts.previewEmpty}
          </span>
        )}
      </div>
    </div>
  );
}
