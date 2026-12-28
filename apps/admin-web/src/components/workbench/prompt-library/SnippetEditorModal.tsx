/**
 * 新建 / 编辑指令片段弹窗：
 * - 支持私有 / 团队共享范围选择、分类、斜杠指令（如 /weekly-ops）、置顶、说明与版本提交说明；
 * - 提供可点击的「插入上下文宏」芯片条（`{{CURRENT_DATE}}`、`{{USER_NAME}}`、`{{CLIPBOARD}}` 等）；
 * - 实时解析正文中的 `{{varName}}` / 内联类型简写与上下文宏并高亮预览；
 * - 识别到用户变量时自动展开类型化参数配置区（类型 / 标签 / 默认值 / 选项 / 上下限 / 正则 / 必填）；
 * - 编辑已有云端片段时提供「版本历史」入口直达差异对比与一键回滚抽屉。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Input,
  Modal,
  Segmented,
  Switch,
} from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import {
  HistoryOutlined,
  LockOutlined,
  PushpinOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  promptSnippetsApi,
  type PromptSnippet,
  type PromptSnippetMacroCatalogItem,
  type PromptSnippetScope,
  type PromptSnippetVariable,
} from '../../../api/promptSnippets';
import {
  formatCategoryLabel,
  getPromptLibraryTexts,
  isZhLocale,
  type PromptLibraryTexts,
} from './prompt-library-texts';
import {
  extractMacroNames,
  normalizeOptionsList,
  normalizeSlashCommandInput,
  PRESET_CATEGORIES,
  SNIPPET_CATEGORY_MAX,
  SNIPPET_COMMIT_MESSAGE_MAX,
  SNIPPET_CONTENT_MAX,
  SNIPPET_DESCRIPTION_MAX,
  SNIPPET_SLASH_MAX,
  SNIPPET_TITLE_MAX,
  SNIPPET_VAR_PATTERN_MAX_LEN,
  splitTemplateTokens,
  syncVariablesWithContent,
  validateSnippetRegexPattern,
} from './snippet-template';
import {
  SnippetEditorPreviewBox,
  SnippetEditorVarsSection,
  SnippetMacroInsertBar,
} from './SnippetEditorVarsSection';

export interface SnippetEditorSubmitData {
  title: string;
  description: string | null;
  content: string;
  scope: PromptSnippetScope;
  category: string;
  slashCommand: string | null;
  variables: PromptSnippetVariable[];
  isPinned: boolean;
  commitMessage: string | null;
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
  onOpenVersionHistory?: (snippet: PromptSnippet) => void;
}

function cleanAndValidateVariables(
  content: string,
  variables: readonly PromptSnippetVariable[],
  texts: PromptLibraryTexts,
): { cleaned: PromptSnippetVariable[]; error: string | null } {
  const synced = syncVariablesWithContent(content, variables);
  const cleaned: PromptSnippetVariable[] = [];

  for (const item of synced) {
    const next: PromptSnippetVariable = { name: item.name };
    if (item.label?.trim()) next.label = item.label.trim().slice(0, 80);
    if (item.defaultValue && item.defaultValue.length > 0) {
      next.defaultValue = item.defaultValue.slice(0, 2000);
    }
    if (item.required) next.required = true;
    if (item.placeholder?.trim()) {
      next.placeholder = item.placeholder.trim().slice(0, 200);
    }
    if (item.type) {
      next.type = item.type;
    }
    if (item.type === 'select') {
      const options = normalizeOptionsList(item.options ?? []);
      if (options.length === 0) {
        return {
          cleaned: [],
          error: texts.varSelectOptionsRequired(item.name),
        };
      }
      next.options = options;
    }
    if (item.type === 'number') {
      if (typeof item.min === 'number' && Number.isFinite(item.min)) {
        next.min = item.min;
      }
      if (typeof item.max === 'number' && Number.isFinite(item.max)) {
        next.max = item.max;
      }
      if (
        next.min !== undefined &&
        next.max !== undefined &&
        next.min > next.max
      ) {
        return { cleaned: [], error: texts.varMinMaxInvalid(item.name) };
      }
    }
    const pattern = item.pattern?.trim();
    if (pattern && item.type !== 'boolean') {
      if (!validateSnippetRegexPattern(pattern)) {
        return { cleaned: [], error: texts.varPatternInvalid(item.name) };
      }
      next.pattern = pattern.slice(0, SNIPPET_VAR_PATTERN_MAX_LEN);
    }
    cleaned.push(next);
  }

  return { cleaned, error: null };
}

interface CloudMetaFieldsProps {
  scopeValue: PromptSnippetScope;
  categoryValue: string;
  categoryOptions: { value: string; label: string }[];
  slashValue: string;
  slashCheck: { normalized: string | null; valid: boolean };
  descriptionValue: string;
  isPinnedValue: boolean;
  texts: PromptLibraryTexts;
  onScopeChange: (val: PromptSnippetScope) => void;
  onCategoryChange: (val: string) => void;
  onSlashChange: (val: string) => void;
  onSlashBlur: () => void;
  onDescriptionChange: (val: string) => void;
  onPinChange: (val: boolean) => void;
}

function CloudMetaFields({
  scopeValue,
  categoryValue,
  categoryOptions,
  slashValue,
  slashCheck,
  descriptionValue,
  isPinnedValue,
  texts,
  onScopeChange,
  onCategoryChange,
  onSlashChange,
  onSlashBlur,
  onDescriptionChange,
  onPinChange,
}: CloudMetaFieldsProps) {
  return (
    <>
      <div className="cxwb-snippet-row-grid">
        <div className="cxwb-snippet-field">
          <span className="cxwb-snippet-label">{texts.scopeLabel}</span>
          <Segmented
            block
            size="small"
            value={scopeValue}
            onChange={(val) => onScopeChange(val as PromptSnippetScope)}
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
              onCategoryChange(val.slice(0, SNIPPET_CATEGORY_MAX))
            }
            placeholder={texts.categoryPlaceholder}
            style={{ width: '100%' }}
            data-testid="prompt-editor-category"
          />
        </div>
      </div>

      <div className="cxwb-snippet-row-grid">
        <div className="cxwb-snippet-field">
          <label className="cxwb-snippet-label" htmlFor="cxwb-snippet-slash">
            {texts.slashLabel}
          </label>
          <Input
            id="cxwb-snippet-slash"
            aria-label={texts.slashLabel}
            placeholder={texts.slashPlaceholder}
            maxLength={SNIPPET_SLASH_MAX}
            status={
              slashValue.trim() && !slashCheck.valid ? 'error' : undefined
            }
            value={slashValue}
            onChange={(event) => onSlashChange(event.target.value)}
            onBlur={onSlashBlur}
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
          <label className="cxwb-snippet-label" htmlFor="cxwb-snippet-desc">
            {texts.descriptionLabel}
          </label>
          <Input
            id="cxwb-snippet-desc"
            aria-label={texts.descriptionLabel}
            placeholder={texts.descriptionPlaceholder}
            maxLength={SNIPPET_DESCRIPTION_MAX}
            value={descriptionValue}
            onChange={(event) => onDescriptionChange(event.target.value)}
          />
          <div className="cxwb-snippet-pin-row">
            <PushpinOutlined aria-hidden />
            <span>{texts.pinLabel}</span>
            <Switch
              size="small"
              checked={isPinnedValue}
              onChange={onPinChange}
              aria-label={texts.pinLabel}
            />
          </div>
        </div>
      </div>
    </>
  );
}

function useSnippetMacroCatalog(open: boolean, mode: 'cloud' | 'offline') {
  const [catalogMacros, setCatalogMacros] = useState<
    PromptSnippetMacroCatalogItem[] | null
  >(null);

  useEffect(() => {
    if (!open || mode !== 'cloud' || catalogMacros) return;
    if (typeof promptSnippetsApi.getMacros !== 'function') return;
    let active = true;
    const controller = new AbortController();
    void Promise.resolve(
      promptSnippetsApi.getMacros({
        signal: controller.signal,
        skipGlobalToast: true,
        skipRetry: true,
      }),
    )
      .then((res) => {
        if (active && Array.isArray(res?.macros) && res.macros.length > 0) {
          setCatalogMacros(res.macros);
        }
      })
      .catch(() => {
        // 离线或目录拉取失败时平滑回落内置 DEFAULT_MACRO_SPECS
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [open, mode, catalogMacros]);

  return catalogMacros;
}

interface EditorFooterProps {
  showVersionHistoryBtn: boolean;
  initialSnippet: PromptSnippet | null;
  submitting: boolean;
  versionHistoryLabel: string;
  cancelLabel: string;
  saveLabel: string;
  onOpenVersionHistory?: (snippet: PromptSnippet) => void;
  onCancel: () => void;
  onSave: () => void;
}

function EditorFooter({
  showVersionHistoryBtn,
  initialSnippet,
  submitting,
  versionHistoryLabel,
  cancelLabel,
  saveLabel,
  onOpenVersionHistory,
  onCancel,
  onSave,
}: EditorFooterProps) {
  return (
    <div className="cxwb-snippet-modal-footer">
      <div className="cxwb-snippet-modal-footer-left">
        {showVersionHistoryBtn && initialSnippet ? (
          <Button
            icon={<HistoryOutlined aria-hidden />}
            onClick={() => onOpenVersionHistory?.(initialSnippet)}
            disabled={submitting}
            data-testid="prompt-editor-version-history"
          >
            {versionHistoryLabel}
          </Button>
        ) : null}
      </div>
      <div className="cxwb-snippet-modal-footer-right">
        <Button
          data-testid="workbench-prefs-library-cancel"
          onClick={onCancel}
          disabled={submitting}
        >
          {cancelLabel}
        </Button>
        <Button
          type="primary"
          loading={submitting}
          data-testid="workbench-prefs-library-save"
          onClick={onSave}
        >
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}

function insertTokenIntoTextArea(
  textareaEl: HTMLTextAreaElement | null | undefined,
  current: string,
  macroToken: string,
): { nextValue: string; nextCursor: number | null } {
  if (
    textareaEl &&
    typeof textareaEl.selectionStart === 'number' &&
    typeof textareaEl.selectionEnd === 'number'
  ) {
    const start = textareaEl.selectionStart;
    const end = textareaEl.selectionEnd;
    const nextValue = `${current.slice(0, start)}${macroToken}${current.slice(end)}`.slice(
      0,
      SNIPPET_CONTENT_MAX,
    );
    return {
      nextValue,
      nextCursor: Math.min(start + macroToken.length, SNIPPET_CONTENT_MAX),
    };
  }
  const separator = current.length > 0 && !/\s$/.test(current) ? ' ' : '';
  return {
    nextValue: `${current}${separator}${macroToken}`.slice(
      0,
      SNIPPET_CONTENT_MAX,
    ),
    nextCursor: null,
  };
}

function buildCategoryOptions(
  existingCategories: readonly string[],
  texts: PromptLibraryTexts,
) {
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
  onOpenVersionHistory,
}: SnippetEditorModalProps) {
  const { t, i18n } = useTranslation();
  const texts = getPromptLibraryTexts(i18n.language);
  const zh = isZhLocale(i18n.language);
  const textAreaRef = useRef<TextAreaRef | null>(null);

  const [titleValue, setTitleValue] = useState('');
  const [descriptionValue, setDescriptionValue] = useState('');
  const [contentValue, setContentValue] = useState('');
  const [scopeValue, setScopeValue] = useState<PromptSnippetScope>(defaultScope);
  const [categoryValue, setCategoryValue] = useState('general');
  const [slashValue, setSlashValue] = useState('');
  const [isPinnedValue, setIsPinnedValue] = useState(false);
  const [commitMessageValue, setCommitMessageValue] = useState('');
  const [variables, setVariables] = useState<PromptSnippetVariable[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);
  const catalogMacros = useSnippetMacroCatalog(open, mode);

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
    setCommitMessageValue('');
    setValidationError(null);
  }, [open, initialSnippet, defaultScope, mode]);

  const tokens = useMemo(
    () => splitTemplateTokens(contentValue),
    [contentValue],
  );
  const detectedMacros = useMemo(
    () => extractMacroNames(contentValue),
    [contentValue],
  );
  const slashCheck = useMemo(
    () => normalizeSlashCommandInput(slashValue),
    [slashValue],
  );

  const categoryOptions = useMemo(
    () => buildCategoryOptions(existingCategories, texts),
    [existingCategories, texts],
  );

  const handleContentChange = (nextContent: string) => {
    setContentValue(nextContent);
    setVariables((prev) => syncVariablesWithContent(nextContent, prev));
    if (validationError) setValidationError(null);
  };

  const handleInsertMacro = (macroToken: string) => {
    const textareaEl = textAreaRef.current?.resizableTextArea?.textArea;
    const { nextValue, nextCursor } = insertTokenIntoTextArea(
      textareaEl,
      contentValue,
      macroToken,
    );
    handleContentChange(nextValue);
    if (textareaEl && nextCursor !== null) {
      window.requestAnimationFrame(() => {
        textareaEl.focus();
        textareaEl.setSelectionRange(nextCursor, nextCursor);
      });
    }
  };

  const updateVariableMeta = (
    name: string,
    patch: Partial<PromptSnippetVariable>,
  ) => {
    setVariables((prev) =>
      prev.map((item) => (item.name === name ? { ...item, ...patch } : item)),
    );
    if (validationError) setValidationError(null);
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

    const { cleaned, error } = cleanAndValidateVariables(
      content,
      variables,
      texts,
    );
    if (error) {
      setValidationError(error);
      return;
    }

    setValidationError(null);
    const trimmedCommit = commitMessageValue.trim();
    void onSubmit({
      title: title.slice(0, SNIPPET_TITLE_MAX),
      description: descriptionValue.trim() || null,
      content,
      scope: mode === 'offline' ? 'private' : scopeValue,
      category: categoryValue.trim() || 'general',
      slashCommand: mode === 'cloud' ? slashCheck.normalized : null,
      variables: cleaned,
      isPinned: mode === 'cloud' ? isPinnedValue : false,
      commitMessage:
        mode === 'cloud' && trimmedCommit
          ? trimmedCommit.slice(0, SNIPPET_COMMIT_MESSAGE_MAX)
          : null,
    });
  };

  const activeError = validationError || submitError;
  const showVersionHistoryBtn =
    mode === 'cloud' && Boolean(initialSnippet) && Boolean(onOpenVersionHistory);

  return (
    <Modal
      open={open}
      title={initialSnippet ? texts.editModalTitle : texts.createModalTitle}
      onCancel={onCancel}
      destroyOnHidden
      width={620}
      className="cxwb-snippet-modal"
      footer={
        <EditorFooter
          showVersionHistoryBtn={showVersionHistoryBtn}
          initialSnippet={initialSnippet}
          submitting={submitting}
          versionHistoryLabel={texts.versionHistoryButton}
          cancelLabel={t('workbenchPrefs.library.cancel')}
          saveLabel={t('workbenchPrefs.library.save')}
          onOpenVersionHistory={onOpenVersionHistory}
          onCancel={onCancel}
          onSave={handleSave}
        />
      }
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
          <CloudMetaFields
            scopeValue={scopeValue}
            categoryValue={categoryValue}
            categoryOptions={categoryOptions}
            slashValue={slashValue}
            slashCheck={slashCheck}
            descriptionValue={descriptionValue}
            isPinnedValue={isPinnedValue}
            texts={texts}
            onScopeChange={setScopeValue}
            onCategoryChange={setCategoryValue}
            onSlashChange={(val) => {
              setSlashValue(val);
              if (validationError) setValidationError(null);
            }}
            onSlashBlur={() => {
              if (
                slashValue.trim() &&
                slashCheck.valid &&
                slashCheck.normalized
              ) {
                setSlashValue(slashCheck.normalized);
              }
            }}
            onDescriptionChange={setDescriptionValue}
            onPinChange={setIsPinnedValue}
          />
        ) : (
          <div className="cxwb-snippet-hint">{texts.offlineScopeHint}</div>
        )}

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
          <SnippetMacroInsertBar
            catalogMacros={catalogMacros}
            isZh={zh}
            texts={texts}
            onInsertMacro={handleInsertMacro}
          />
          <Input.TextArea
            ref={textAreaRef}
            id="cxwb-snippet-content"
            aria-label={t('workbenchPrefs.library.contentLabel')}
            placeholder={texts.contentPlaceholder}
            rows={4}
            maxLength={SNIPPET_CONTENT_MAX}
            value={contentValue}
            onChange={(event) => handleContentChange(event.target.value)}
          />
        </div>

        <SnippetEditorPreviewBox
          contentValue={contentValue}
          tokens={tokens}
          variableCount={variables.length}
          macroCount={detectedMacros.length}
          texts={texts}
        />

        <SnippetEditorVarsSection
          variables={variables}
          texts={texts}
          onUpdateVariable={updateVariableMeta}
        />

        {mode === 'cloud' ? (
          <div className="cxwb-snippet-field">
            <label
              className="cxwb-snippet-label"
              htmlFor="cxwb-snippet-commit-msg"
            >
              {texts.commitMessageLabel}
            </label>
            <Input
              id="cxwb-snippet-commit-msg"
              aria-label={texts.commitMessageLabel}
              placeholder={texts.commitMessagePlaceholder}
              maxLength={SNIPPET_COMMIT_MESSAGE_MAX}
              value={commitMessageValue}
              onChange={(event) => setCommitMessageValue(event.target.value)}
              data-testid="prompt-editor-commit-message"
            />
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
