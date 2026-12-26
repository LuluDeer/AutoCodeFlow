/**
 * 新建 / 编辑指令片段弹窗：
 * - 支持私有 / 团队共享范围选择、分类、斜杠指令（如 /weekly-ops）、置顶与说明；
 * - 实时解析正文中的 `{{varName}}` 占位符并高亮预览；
 * - 识别到变量时自动展开参数配置区（展示名 / 默认值 / 是否必填）。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Checkbox,
  Input,
  Modal,
  Segmented,
  Switch,
  Tag,
} from 'antd';
import {
  LockOutlined,
  PushpinOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  PromptSnippet,
  PromptSnippetScope,
  PromptSnippetVariable,
} from '../../../api/promptSnippets';
import {
  formatCategoryLabel,
  getPromptLibraryTexts,
} from './prompt-library-texts';
import {
  normalizeSlashCommandInput,
  PRESET_CATEGORIES,
  SNIPPET_CATEGORY_MAX,
  SNIPPET_CONTENT_MAX,
  SNIPPET_DESCRIPTION_MAX,
  SNIPPET_SLASH_MAX,
  SNIPPET_TITLE_MAX,
  splitTemplateTokens,
  syncVariablesWithContent,
} from './snippet-template';

export interface SnippetEditorSubmitData {
  title: string;
  description: string | null;
  content: string;
  scope: PromptSnippetScope;
  category: string;
  slashCommand: string | null;
  variables: PromptSnippetVariable[];
  isPinned: boolean;
}

export interface SnippetEditorModalProps {
  open: boolean;
  mode: 'cloud' | 'offline';
  initialSnippet: PromptSnippet | null;
  defaultScope?: PromptSnippetScope;
  existingCategories: string[];
  submitting: boolean;
  submitError: string | null;
  onCancel: () => void;
  onSubmit: (data: SnippetEditorSubmitData) => void | Promise<void>;
}

export default function SnippetEditorModal({
  open,
  mode,
  initialSnippet,
  defaultScope = 'private',
  existingCategories,
  submitting,
  submitError,
  onCancel,
  onSubmit,
}: SnippetEditorModalProps) {
  const { t, i18n } = useTranslation();
  const texts = getPromptLibraryTexts(i18n.language);

  const [titleValue, setTitleValue] = useState('');
  const [descriptionValue, setDescriptionValue] = useState('');
  const [contentValue, setContentValue] = useState('');
  const [scopeValue, setScopeValue] = useState<PromptSnippetScope>(defaultScope);
  const [categoryValue, setCategoryValue] = useState('general');
  const [slashValue, setSlashValue] = useState('');
  const [isPinnedValue, setIsPinnedValue] = useState(false);
  const [variables, setVariables] = useState<PromptSnippetVariable[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialSnippet) {
      setTitleValue(initialSnippet.title);
      setDescriptionValue(initialSnippet.description ?? '');
      setContentValue(initialSnippet.content);
      setScopeValue(mode === 'offline' ? 'private' : initialSnippet.scope);
      setCategoryValue(initialSnippet.category || 'general');
      setSlashValue(initialSnippet.slashCommand ?? '');
      setIsPinnedValue(Boolean(initialSnippet.isPinned));
      setVariables(
        syncVariablesWithContent(
          initialSnippet.content,
          initialSnippet.variables,
        ),
      );
    } else {
      setTitleValue('');
      setDescriptionValue('');
      setContentValue('');
      setScopeValue(mode === 'offline' ? 'private' : defaultScope);
      setCategoryValue('general');
      setSlashValue('');
      setIsPinnedValue(false);
      setVariables([]);
    }
    setValidationError(null);
  }, [open, initialSnippet, defaultScope, mode]);

  const tokens = useMemo(
    () => splitTemplateTokens(contentValue),
    [contentValue],
  );

  const slashCheck = useMemo(
    () => normalizeSlashCommandInput(slashValue),
    [slashValue],
  );

  const categoryOptions = useMemo(() => {
    const merged = new Set<string>(PRESET_CATEGORIES);
    for (const cat of existingCategories) {
      if (cat.trim()) merged.add(cat.trim());
    }
    return [...merged].map((value) => ({
      value,
      label:
        formatCategoryLabel(value, texts) === value
          ? value
          : `${formatCategoryLabel(value, texts)} (${value})`,
    }));
  }, [existingCategories, texts]);

  const handleContentChange = (nextContent: string) => {
    setContentValue(nextContent);
    setVariables((prev) => syncVariablesWithContent(nextContent, prev));
    if (validationError) setValidationError(null);
  };

  const updateVariableMeta = (
    name: string,
    patch: Partial<PromptSnippetVariable>,
  ) => {
    setVariables((prev) =>
      prev.map((item) => (item.name === name ? { ...item, ...patch } : item)),
    );
  };

  const handleSave = () => {
    const content = contentValue.trim();
    if (!content) {
      setValidationError(texts.contentRequired);
      return;
    }
    const title = titleValue.trim() || content.slice(0, 24);
    if (!title) {
      setValidationError(texts.titleRequired);
      return;
    }
    if (mode === 'cloud' && !slashCheck.valid) {
      setValidationError(texts.slashInvalid);
      return;
    }

    setValidationError(null);
    const cleanedVariables = syncVariablesWithContent(content, variables).map(
      (item) => {
        const next: PromptSnippetVariable = { name: item.name };
        if (item.label?.trim()) next.label = item.label.trim().slice(0, 80);
        if (item.defaultValue && item.defaultValue.length > 0) {
          next.defaultValue = item.defaultValue.slice(0, 2000);
        }
        if (item.required) next.required = true;
        if (item.placeholder?.trim()) {
          next.placeholder = item.placeholder.trim().slice(0, 200);
        }
        return next;
      },
    );

    void onSubmit({
      title: title.slice(0, SNIPPET_TITLE_MAX),
      description: descriptionValue.trim() || null,
      content,
      scope: mode === 'offline' ? 'private' : scopeValue,
      category: categoryValue.trim() || 'general',
      slashCommand: mode === 'cloud' ? slashCheck.normalized : null,
      variables: cleanedVariables,
      isPinned: mode === 'cloud' ? isPinnedValue : false,
    });
  };

  const activeError = validationError || submitError;

  return (
    <Modal
      open={open}
      title={initialSnippet ? texts.editModalTitle : texts.createModalTitle}
      onCancel={onCancel}
      destroyOnHidden
      width={560}
      className="cxwb-snippet-modal"
      footer={[
        <Button
          key="cancel"
          data-testid="workbench-prefs-library-cancel"
          onClick={onCancel}
          disabled={submitting}
        >
          {t('workbenchPrefs.library.cancel')}
        </Button>,
        <Button
          key="ok"
          type="primary"
          loading={submitting}
          data-testid="workbench-prefs-library-save"
          onClick={handleSave}
        >
          {t('workbenchPrefs.library.save')}
        </Button>,
      ]}
    >
      <div className="cxwb-snippet-form">
        {activeError ? (
          <Alert
            type="error"
            showIcon
            title={activeError}
            className="cxwb-snippet-form-alert"
            data-testid="prompt-editor-error"
          />
        ) : null}

        <div className="cxwb-snippet-field">
          <label className="cxwb-snippet-label" htmlFor="cxwb-snippet-title">
            {t('workbenchPrefs.library.titleLabel')}
          </label>
          <Input
            id="cxwb-snippet-title"
            aria-label={t('workbenchPrefs.library.titleLabel')}
            placeholder={t('workbenchPrefs.library.titlePlaceholder')}
            maxLength={SNIPPET_TITLE_MAX}
            value={titleValue}
            onChange={(event) => {
              setTitleValue(event.target.value);
              if (validationError) setValidationError(null);
            }}
          />
        </div>

        {mode === 'cloud' ? (
          <div className="cxwb-snippet-row-grid">
            <div className="cxwb-snippet-field">
              <span className="cxwb-snippet-label">{texts.scopeLabel}</span>
              <Segmented
                block
                size="small"
                value={scopeValue}
                onChange={(val) => setScopeValue(val as PromptSnippetScope)}
                data-testid="prompt-editor-scope"
                options={[
                  {
                    value: 'private',
                    label: (
                      <span className="cxwb-scope-opt">
                        <LockOutlined aria-hidden />
                        <span>{texts.scopePrivate}</span>
                      </span>
                    ),
                  },
                  {
                    value: 'team',
                    label: (
                      <span className="cxwb-scope-opt">
                        <TeamOutlined aria-hidden />
                        <span>{texts.scopeTeam}</span>
                      </span>
                    ),
                  },
                ]}
              />
            </div>

            <div className="cxwb-snippet-field">
              <label
                className="cxwb-snippet-label"
                htmlFor="cxwb-snippet-category"
              >
                {texts.categoryLabel}
              </label>
              <AutoComplete
                id="cxwb-snippet-category"
                value={categoryValue}
                options={categoryOptions}
                onChange={(val) =>
                  setCategoryValue(val.slice(0, SNIPPET_CATEGORY_MAX))
                }
                placeholder={texts.categoryPlaceholder}
                style={{ width: '100%' }}
                data-testid="prompt-editor-category"
              />
            </div>
          </div>
        ) : (
          <div className="cxwb-snippet-hint">{texts.offlineScopeHint}</div>
        )}

        {mode === 'cloud' ? (
          <div className="cxwb-snippet-row-grid">
            <div className="cxwb-snippet-field">
              <label
                className="cxwb-snippet-label"
                htmlFor="cxwb-snippet-slash"
              >
                {texts.slashLabel}
              </label>
              <Input
                id="cxwb-snippet-slash"
                aria-label={texts.slashLabel}
                placeholder={texts.slashPlaceholder}
                maxLength={SNIPPET_SLASH_MAX}
                status={slashValue.trim() && !slashCheck.valid ? 'error' : undefined}
                value={slashValue}
                onChange={(event) => {
                  setSlashValue(event.target.value);
                  if (validationError) setValidationError(null);
                }}
                onBlur={() => {
                  if (slashValue.trim() && slashCheck.valid && slashCheck.normalized) {
                    setSlashValue(slashCheck.normalized);
                  }
                }}
                data-testid="prompt-editor-slash"
              />
              <span
                className={
                  slashValue.trim() && !slashCheck.valid
                    ? 'cxwb-snippet-hint cxwb-snippet-hint--error'
                    : 'cxwb-snippet-hint'
                }
              >
                {slashValue.trim() && !slashCheck.valid
                  ? texts.slashInvalid
                  : texts.slashHint}
              </span>
            </div>

            <div className="cxwb-snippet-field">
              <label
                className="cxwb-snippet-label"
                htmlFor="cxwb-snippet-desc"
              >
                {texts.descriptionLabel}
              </label>
              <Input
                id="cxwb-snippet-desc"
                aria-label={texts.descriptionLabel}
                placeholder={texts.descriptionPlaceholder}
                maxLength={SNIPPET_DESCRIPTION_MAX}
                value={descriptionValue}
                onChange={(event) => setDescriptionValue(event.target.value)}
              />
              <div className="cxwb-snippet-pin-row">
                <PushpinOutlined aria-hidden />
                <span>{texts.pinLabel}</span>
                <Switch
                  size="small"
                  checked={isPinnedValue}
                  onChange={setIsPinnedValue}
                  aria-label={texts.pinLabel}
                />
              </div>
            </div>
          </div>
        ) : null}

        <div className="cxwb-snippet-field">
          <div className="cxwb-snippet-label-row">
            <label
              className="cxwb-snippet-label"
              htmlFor="cxwb-snippet-content"
            >
              {t('workbenchPrefs.library.contentLabel')}
            </label>
            <span className="cxwb-snippet-hint">{texts.contentSyntaxHint}</span>
          </div>
          <Input.TextArea
            id="cxwb-snippet-content"
            aria-label={t('workbenchPrefs.library.contentLabel')}
            placeholder={texts.contentPlaceholder}
            rows={4}
            maxLength={SNIPPET_CONTENT_MAX}
            value={contentValue}
            onChange={(event) => handleContentChange(event.target.value)}
          />
        </div>

        <div
          className="cxwb-snippet-preview-box"
          data-testid="prompt-editor-preview"
        >
          <div className="cxwb-snippet-preview-head">
            <span className="cxwb-snippet-preview-title">
              {texts.previewLabel}
            </span>
            {variables.length > 0 ? (
              <Tag color="blue" className="cxwb-snippet-compact-tag">
                {texts.detectedVarsLabel(variables.length)}
              </Tag>
            ) : null}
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

        {variables.length > 0 ? (
          <div
            className="cxwb-snippet-vars-editor"
            data-testid="prompt-editor-vars"
          >
            <div className="cxwb-snippet-label">{texts.varConfigTitle}</div>
            <div className="cxwb-snippet-vars-list">
              {variables.map((variable) => (
                <div
                  key={variable.name}
                  className="cxwb-snippet-var-config-row"
                  data-testid="prompt-editor-var-row"
                >
                  <code className="cxwb-var-code">{`{{${variable.name}}}`}</code>
                  <Input
                    size="small"
                    placeholder={texts.varLabelPlaceholder}
                    aria-label={`${variable.name} ${texts.varLabelPlaceholder}`}
                    maxLength={80}
                    value={variable.label ?? ''}
                    onChange={(event) =>
                      updateVariableMeta(variable.name, {
                        label: event.target.value,
                      })
                    }
                  />
                  <Input
                    size="small"
                    placeholder={texts.varDefaultPlaceholder}
                    aria-label={`${variable.name} ${texts.varDefaultPlaceholder}`}
                    maxLength={2000}
                    value={variable.defaultValue ?? ''}
                    onChange={(event) =>
                      updateVariableMeta(variable.name, {
                        defaultValue: event.target.value,
                      })
                    }
                  />
                  <Checkbox
                    checked={Boolean(variable.required)}
                    onChange={(event) =>
                      updateVariableMeta(variable.name, {
                        required: event.target.checked,
                      })
                    }
                  >
                    {texts.varRequiredLabel}
                  </Checkbox>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
