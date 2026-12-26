/**
 * 参数化指令片段填写弹窗：
 * - 展示片段标题、斜杠指令、说明与每个 `{{var}}` 参数输入框（带默认值预填与必填标识）；
 * - 实时预览替换后的最终提示词；
 * - 提交时校验必填项并调用后端 `POST /api/prompt-snippets/:id/render`（离线时本地渲染兜底），
 *   渲染成功后直接填入工作台输入框并自增使用计数。
 */
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert, Button, Input, Modal, Tag } from 'antd';
import { SendOutlined, TeamOutlined, LockOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  PromptSnippet,
  RenderPromptSnippetResponse,
} from '../../../api/promptSnippets';
import { getPromptLibraryTexts } from './prompt-library-texts';
import {
  renderSnippetLocally,
  resolveSnippetVariables,
  splitTemplateTokens,
} from './snippet-template';

export interface SnippetVariableModalProps {
  snippet: PromptSnippet | null;
  open: boolean;
  submitting: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (
    snippet: PromptSnippet,
    values: Record<string, string>,
  ) => Promise<RenderPromptSnippetResponse | null>;
}

export default function SnippetVariableModal({
  snippet,
  open,
  submitting,
  error,
  onCancel,
  onSubmit,
}: SnippetVariableModalProps) {
  const { t, i18n } = useTranslation();
  const texts = getPromptLibraryTexts(i18n.language);

  const variables = useMemo(
    () => (snippet ? resolveSnippetVariables(snippet) : []),
    [snippet],
  );

  const [values, setValues] = useState<Record<string, string>>({});
  const [missingFields, setMissingFields] = useState<string[]>([]);

  useEffect(() => {
    if (!open || !snippet) return;
    const initial: Record<string, string> = {};
    for (const variable of resolveSnippetVariables(snippet)) {
      initial[variable.name] = variable.defaultValue ?? '';
    }
    setValues(initial);
    setMissingFields([]);
  }, [open, snippet]);

  const livePreview = useMemo(() => {
    if (!snippet) return { rendered: '', missingRequired: [] as string[] };
    return renderSnippetLocally(snippet.content, variables, values);
  }, [snippet, variables, values]);

  const previewTokens = useMemo(
    () => splitTemplateTokens(livePreview.rendered),
    [livePreview.rendered],
  );

  const missingSet = useMemo(() => new Set(missingFields), [missingFields]);

  const handleFieldChange = (name: string, nextVal: string) => {
    setValues((prev) => ({ ...prev, [name]: nextVal }));
    if (missingSet.has(name) && nextVal.trim()) {
      setMissingFields((prev) => prev.filter((item) => item !== name));
    }
  };

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!snippet || submitting) return;

    const localCheck = renderSnippetLocally(snippet.content, variables, values);
    if (localCheck.missingRequired.length > 0) {
      setMissingFields(localCheck.missingRequired);
      return;
    }

    setMissingFields([]);
    const result = await onSubmit(snippet, values);
    if (result && result.missingRequired.length > 0) {
      setMissingFields(result.missingRequired);
    }
  };

  return (
    <Modal
      open={open && Boolean(snippet)}
      title={
        snippet ? (
          <div className="cxwb-var-modal-title">
            <span>{snippet.title}</span>
            {snippet.slashCommand ? (
              <code className="cxwb-slash-badge">{snippet.slashCommand}</code>
            ) : null}
            <Tag
              color={snippet.scope === 'team' ? 'blue' : 'default'}
              icon={
                snippet.scope === 'team' ? (
                  <TeamOutlined aria-hidden />
                ) : (
                  <LockOutlined aria-hidden />
                )
              }
              className="cxwb-snippet-compact-tag"
            >
              {snippet.scope === 'team'
                ? texts.scopeTeamTag
                : texts.scopePrivateTag}
            </Tag>
          </div>
        ) : (
          texts.fillVarsTitle
        )
      }
      onCancel={onCancel}
      destroyOnHidden
      width={520}
      className="cxwb-snippet-modal"
      footer={[
        <Button
          key="cancel"
          data-testid="prompt-var-modal-cancel"
          onClick={onCancel}
          disabled={submitting}
        >
          {t('workbenchPrefs.library.cancel')}
        </Button>,
        <Button
          key="submit"
          type="primary"
          icon={<SendOutlined aria-hidden />}
          loading={submitting}
          data-testid="prompt-var-modal-submit"
          onClick={() => void handleSubmit()}
        >
          {texts.insertButton}
        </Button>,
      ]}
    >
      {snippet ? (
        <form
          className="cxwb-snippet-form"
          onSubmit={(event) => void handleSubmit(event)}
          data-testid="prompt-var-modal-form"
        >
          <div className="cxwb-var-modal-subtitle">
            {snippet.description || texts.fillVarsSubtitle}
          </div>

          {error ? (
            <Alert
              type="error"
              showIcon
              title={error}
              className="cxwb-snippet-form-alert"
              data-testid="prompt-var-modal-error"
            />
          ) : null}

          <div className="cxwb-var-inputs">
            {variables.map((variable, index) => {
              const displayLabel = variable.label?.trim() || variable.name;
              const isMissing = missingSet.has(variable.name);
              const inputId = `cxwb-var-input-${variable.name}`;
              return (
                <div key={variable.name} className="cxwb-snippet-field">
                  <div className="cxwb-snippet-label-row">
                    <label className="cxwb-snippet-label" htmlFor={inputId}>
                      {variable.required ? (
                        <span className="cxwb-required-star" aria-hidden>
                          *
                        </span>
                      ) : null}
                      <span>{displayLabel}</span>
                      {displayLabel !== variable.name ? (
                        <code className="cxwb-var-code-inline">
                          {`{{${variable.name}}}`}
                        </code>
                      ) : null}
                    </label>
                    {variable.defaultValue ? (
                      <span className="cxwb-snippet-hint">
                        {texts.varDefaultHint(variable.defaultValue)}
                      </span>
                    ) : null}
                  </div>
                  <Input
                    id={inputId}
                    autoFocus={index === 0}
                    status={isMissing ? 'error' : undefined}
                    aria-label={displayLabel}
                    aria-required={Boolean(variable.required)}
                    placeholder={
                      variable.placeholder ||
                      texts.varInputPlaceholder(displayLabel)
                    }
                    value={values[variable.name] ?? ''}
                    onChange={(event) =>
                      handleFieldChange(variable.name, event.target.value)
                    }
                    data-testid={`prompt-var-input-${variable.name}`}
                  />
                  {isMissing ? (
                    <span
                      className="cxwb-snippet-hint cxwb-snippet-hint--error"
                      role="alert"
                      data-testid={`prompt-var-error-${variable.name}`}
                    >
                      {texts.varRequiredError(displayLabel)}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div
            className="cxwb-snippet-preview-box"
            data-testid="prompt-var-live-preview"
          >
            <div className="cxwb-snippet-preview-head">
              <span className="cxwb-snippet-preview-title">
                {texts.livePreviewLabel}
              </span>
            </div>
            <div className="cxwb-snippet-preview-body">
              {previewTokens.map((token, idx) =>
                token.type === 'variable' ? (
                  <mark
                    key={`pv-${idx}-${token.name}`}
                    className="cxwb-var-chip cxwb-var-chip--pending"
                  >
                    {token.raw}
                  </mark>
                ) : (
                  <span key={`pt-${idx}`}>{token.text}</span>
                ),
              )}
            </div>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}
