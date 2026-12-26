/**
 * 指令片段参数填写弹窗：
 * - 兼容显式变量声明与正文内联类型简写（如 `{{env | select:staging,prod | default=staging}}`）；
 * - 按变量类型渲染安全白名单受控表单（Select / InputNumber / Switch / Date / TextArea / Input）；
 * - 自动识别内置动态上下文宏（`{{CURRENT_DATE}}`、`{{USER_NAME}}`、`{{CLIPBOARD}}` 等），
 *   以紧凑「上下文宏」芯片条展示且严格排除在手填表单之外，并支持一键读取剪贴板预览；
 * - 实时预览替换后的最终提示词并校验必填与类型约束，提交后触发 `/render` 渲染并插入草稿。
 */
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert, Button, Modal, Tag, Tooltip } from 'antd';
import {
  CopyOutlined,
  LockOutlined,
  SendOutlined,
  TeamOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  PromptSnippet,
  PromptSnippetVariable,
  RenderPromptSnippetContext,
  RenderPromptSnippetResponse,
} from '../../../api/promptSnippets';
import { useAuthStore } from '../../../store/auth';
import { getPromptLibraryTexts } from './prompt-library-texts';
import {
  buildLocalMacroPreviewMap,
  extractMacroNames,
  renderSnippetLocally,
  resolveSnippetVariables,
  splitTemplateTokens,
  type PromptSnippetMacroName,
  type TemplateToken,
} from './snippet-template';
import SnippetVariableControl from './SnippetVariableControl';

export interface SnippetVariableModalProps {
  snippet: PromptSnippet | null;
  open: boolean;
  submitting: boolean;
  error: string | null;
  activeEmployee?: string | null;
  activeProject?: string | null;
  sessionId?: string | null;
  onCancel: () => void;
  onSubmit: (
    snippet: PromptSnippet,
    values: Record<string, string>,
    context?: RenderPromptSnippetContext,
  ) => Promise<RenderPromptSnippetResponse | null>;
}

function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

interface AutoResolvedMacroStripProps {
  detectedMacros: PromptSnippetMacroName[];
  macroPreviewMap: Map<PromptSnippetMacroName, string | undefined>;
  clipboardText: string;
  clipboardError: string | null;
  readingClipboard: boolean;
  texts: ReturnType<typeof getPromptLibraryTexts>;
  onReadClipboard: () => void;
  onClearClipboard: () => void;
}

function AutoResolvedMacroStrip({
  detectedMacros,
  macroPreviewMap,
  clipboardText,
  clipboardError,
  readingClipboard,
  texts,
  onReadClipboard,
  onClearClipboard,
}: AutoResolvedMacroStripProps) {
  const hasClipboardMacro = detectedMacros.includes('CLIPBOARD');
  return (
    <div className="cxwb-macro-strip" data-testid="prompt-var-macros-strip">
      <div className="cxwb-macro-strip-head">
        <span className="cxwb-macro-strip-title">
          <ThunderboltOutlined aria-hidden />
          <span>{texts.autoResolvedMacrosTitle}</span>
        </span>
        {hasClipboardMacro ? (
          <span className="cxwb-macro-clipboard-actions">
            <Button
              size="small"
              type="default"
              icon={<CopyOutlined aria-hidden />}
              loading={readingClipboard}
              onClick={onReadClipboard}
              data-testid="prompt-var-read-clipboard"
            >
              {texts.readClipboardButton}
            </Button>
            {clipboardText ? (
              <Button
                size="small"
                type="link"
                onClick={onClearClipboard}
                data-testid="prompt-var-clear-clipboard"
              >
                {texts.clearClipboardButton}
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      <div className="cxwb-macro-strip-chips">
        {detectedMacros.map((macroName) => {
          const previewVal = macroPreviewMap.get(macroName);
          const desc = texts.macroDescriptions[macroName] ?? macroName;
          const clipped =
            previewVal && previewVal.length > 32
              ? `${previewVal.slice(0, 32)}…`
              : previewVal;
          return (
            <Tooltip key={macroName} title={desc}>
              <span
                className="cxwb-macro-chip"
                data-testid={`prompt-var-macro-${macroName}`}
              >
                <code>{`{{${macroName}}}`}</code>
                <span className="cxwb-macro-chip-val">
                  {clipped || texts.macroAutoTag}
                </span>
              </span>
            </Tooltip>
          );
        })}
      </div>
      {clipboardText ? (
        <div
          className="cxwb-clipboard-preview"
          data-testid="prompt-var-clipboard-preview"
        >
          <span className="cxwb-clipboard-preview-label">
            {texts.clipboardLoadedLabel}:
          </span>
          <code className="cxwb-clipboard-preview-text">
            {clipboardText.length > 120
              ? `${clipboardText.slice(0, 120)}…`
              : clipboardText}
          </code>
        </div>
      ) : null}
      {clipboardError ? (
        <span
          className="cxwb-snippet-hint cxwb-snippet-hint--error"
          role="alert"
          data-testid="prompt-var-clipboard-error"
        >
          {clipboardError}
        </span>
      ) : null}
    </div>
  );
}

interface VariableFieldsSectionProps {
  variables: readonly PromptSnippetVariable[];
  values: Record<string, string>;
  missingSet: Set<string>;
  fieldErrors: Record<string, string>;
  texts: ReturnType<typeof getPromptLibraryTexts>;
  onFieldChange: (name: string, nextVal: string) => void;
}

function VariableFieldsSection({
  variables,
  values,
  missingSet,
  fieldErrors,
  texts,
  onFieldChange,
}: VariableFieldsSectionProps) {
  if (variables.length === 0) return null;
  return (
    <div className="cxwb-var-inputs">
      {variables.map((variable, index) => {
        const displayLabel = variable.label?.trim() || variable.name;
        const isMissing = missingSet.has(variable.name);
        const typedError = fieldErrors[variable.name];
        const hasErr = isMissing || Boolean(typedError);
        const inputId = `cxwb-var-input-${variable.name}`;
        const rangeHint =
          variable.type === 'number'
            ? texts.varRangeHint(variable.min, variable.max)
            : '';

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
              <span className="cxwb-var-meta-hints">
                {rangeHint ? (
                  <span className="cxwb-snippet-hint">{rangeHint}</span>
                ) : null}
                {variable.pattern ? (
                  <span className="cxwb-snippet-hint">
                    {texts.varPatternHint(variable.pattern)}
                  </span>
                ) : null}
                {variable.defaultValue ? (
                  <span className="cxwb-snippet-hint">
                    {texts.varDefaultHint(variable.defaultValue)}
                  </span>
                ) : null}
              </span>
            </div>
            <SnippetVariableControl
              variable={variable}
              inputId={inputId}
              displayLabel={displayLabel}
              autoFocus={index === 0}
              hasError={hasErr}
              value={values[variable.name] ?? ''}
              texts={texts}
              onChange={(nextVal) => onFieldChange(variable.name, nextVal)}
            />
            {isMissing ? (
              <span
                className="cxwb-snippet-hint cxwb-snippet-hint--error"
                role="alert"
                data-testid={`prompt-var-error-${variable.name}`}
              >
                {texts.varRequiredError(displayLabel)}
              </span>
            ) : typedError ? (
              <span
                className="cxwb-snippet-hint cxwb-snippet-hint--error"
                role="alert"
                data-testid={`prompt-var-error-${variable.name}`}
              >
                {typedError}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function LivePreviewBox({
  tokens,
  label,
}: {
  tokens: readonly TemplateToken[];
  label: string;
}) {
  return (
    <div
      className="cxwb-snippet-preview-box"
      data-testid="prompt-var-live-preview"
    >
      <div className="cxwb-snippet-preview-head">
        <span className="cxwb-snippet-preview-title">{label}</span>
      </div>
      <div className="cxwb-snippet-preview-body">
        {tokens.map((token, idx) =>
          token.type === 'variable' ? (
            <mark
              key={`pv-${idx}-${token.name}`}
              className="cxwb-var-chip cxwb-var-chip--pending"
            >
              {token.raw}
            </mark>
          ) : token.type === 'macro' ? (
            <mark
              key={`pm-${idx}-${token.name}`}
              className="cxwb-macro-chip cxwb-macro-chip--inline"
            >
              {token.raw}
            </mark>
          ) : (
            <span key={`pt-${idx}`}>{token.text}</span>
          ),
        )}
      </div>
    </div>
  );
}

export default function SnippetVariableModal({
  snippet,
  open,
  submitting,
  error,
  activeEmployee,
  activeProject,
  sessionId,
  onCancel,
  onSubmit,
}: SnippetVariableModalProps) {
  const { t, i18n } = useTranslation();
  const texts = getPromptLibraryTexts(i18n.language);
  const currentUser = useAuthStore((s) => s.user);

  const variables = useMemo(
    () => (snippet ? resolveSnippetVariables(snippet) : []),
    [snippet],
  );
  const detectedMacros = useMemo<PromptSnippetMacroName[]>(
    () => (snippet ? extractMacroNames(snippet.content) : []),
    [snippet],
  );

  const [values, setValues] = useState<Record<string, string>>({});
  const [missingFields, setMissingFields] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [clipboardText, setClipboardText] = useState<string>('');
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [readingClipboard, setReadingClipboard] = useState(false);

  useEffect(() => {
    if (!open || !snippet) return;
    const initial: Record<string, string> = {};
    for (const variable of resolveSnippetVariables(snippet)) {
      if (variable.defaultValue !== undefined) {
        initial[variable.name] = variable.defaultValue;
      } else if (variable.type === 'boolean') {
        initial[variable.name] = 'false';
      } else {
        initial[variable.name] = '';
      }
    }
    setValues(initial);
    setMissingFields([]);
    setFieldErrors({});
    setClipboardText('');
    setClipboardError(null);
  }, [open, snippet]);

  const requestContext = useMemo<RenderPromptSnippetContext>(() => {
    const ctx: RenderPromptSnippetContext = {
      timezone: getBrowserTimezone(),
    };
    if (activeProject?.trim()) ctx.activeProject = activeProject.trim();
    if (activeEmployee?.trim()) ctx.activeEmployee = activeEmployee.trim();
    if (sessionId?.trim()) ctx.sessionId = sessionId.trim();
    if (clipboardText.length > 0) ctx.clipboard = clipboardText;
    return ctx;
  }, [activeEmployee, activeProject, clipboardText, sessionId]);

  const previewContext = useMemo(
    () => ({
      ...requestContext,
      userName: currentUser?.username ?? null,
      userRole: currentUser?.role ?? null,
      keepUnresolvedMacros: true,
    }),
    [currentUser?.role, currentUser?.username, requestContext],
  );

  const macroPreviewMap = useMemo(
    () => buildLocalMacroPreviewMap(previewContext),
    [previewContext],
  );

  const livePreview = useMemo(() => {
    if (!snippet) {
      return {
        rendered: '',
        missingRequired: [] as string[],
        validationErrors: [],
      };
    }
    return renderSnippetLocally(
      snippet.content,
      variables,
      values,
      previewContext,
      texts,
    );
  }, [snippet, variables, values, previewContext, texts]);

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
    if (fieldErrors[name]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
  };

  const handleReadClipboard = async () => {
    setClipboardError(null);
    const reader = navigator?.clipboard?.readText;
    if (typeof reader !== 'function') {
      setClipboardError(texts.clipboardUnavailable);
      return;
    }
    setReadingClipboard(true);
    try {
      const text = await navigator.clipboard.readText();
      setClipboardText(text);
    } catch {
      setClipboardError(texts.clipboardUnavailable);
    } finally {
      setReadingClipboard(false);
    }
  };

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!snippet || submitting) return;

    const localCheck = renderSnippetLocally(
      snippet.content,
      variables,
      values,
      previewContext,
      texts,
    );
    const nextFieldErrors: Record<string, string> = {};
    for (const item of localCheck.validationErrors ?? []) {
      if (!nextFieldErrors[item.name]) nextFieldErrors[item.name] = item.reason;
    }
    if (
      localCheck.missingRequired.length > 0 ||
      Object.keys(nextFieldErrors).length > 0
    ) {
      setMissingFields(localCheck.missingRequired);
      setFieldErrors(nextFieldErrors);
      return;
    }

    setMissingFields([]);
    setFieldErrors({});
    const result = await onSubmit(
      snippet,
      values,
      detectedMacros.length > 0 ? requestContext : undefined,
    );
    if (!result) return;
    if (result.missingRequired.length > 0) {
      setMissingFields(result.missingRequired);
    }
    if (result.validationErrors && result.validationErrors.length > 0) {
      const serverErrors: Record<string, string> = {};
      for (const item of result.validationErrors) {
        if (!serverErrors[item.name]) serverErrors[item.name] = item.reason;
      }
      setFieldErrors(serverErrors);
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
      width={540}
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

          {detectedMacros.length > 0 ? (
            <AutoResolvedMacroStrip
              detectedMacros={detectedMacros}
              macroPreviewMap={macroPreviewMap}
              clipboardText={clipboardText}
              clipboardError={clipboardError}
              readingClipboard={readingClipboard}
              texts={texts}
              onReadClipboard={() => void handleReadClipboard()}
              onClearClipboard={() => setClipboardText('')}
            />
          ) : null}

          <VariableFieldsSection
            variables={variables}
            values={values}
            missingSet={missingSet}
            fieldErrors={fieldErrors}
            texts={texts}
            onFieldChange={handleFieldChange}
          />

          <LivePreviewBox
            tokens={previewTokens}
            label={texts.livePreviewLabel}
          />
        </form>
      ) : null}
    </Modal>
  );
}
