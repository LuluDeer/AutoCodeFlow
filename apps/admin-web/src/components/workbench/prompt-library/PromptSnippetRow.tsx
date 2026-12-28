/**
 * 指令片段列表单行条目渲染组件（含参数/宏高亮预览与操作区）。
 */
import { Button, Popconfirm, Tag, Tooltip } from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  HistoryOutlined,
  LockOutlined,
  PushpinFilled,
  PushpinOutlined,
  SlidersOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import type { PromptSnippet } from '../../../api/promptSnippets';
import {
  formatCategoryLabel,
  type PromptLibraryTexts,
} from './prompt-library-texts';
import {
  extractMacroNames,
  resolveSnippetVariables,
  splitTemplateTokens,
} from './snippet-template';

export interface PromptSnippetRowProps {
  snippet: PromptSnippet;
  mode: 'cloud' | 'offline';
  editable: boolean;
  texts: PromptLibraryTexts;
  editLabel: string;
  deleteLabel: string;
  cancelLabel: string;
  onSelect: (snippet: PromptSnippet) => void;
  onTogglePin: (snippet: PromptSnippet) => void;
  onEdit: (snippet: PromptSnippet) => void;
  onDelete: (snippet: PromptSnippet) => void;
  onOpenHistory: (snippet: PromptSnippet) => void;
}

export default function PromptSnippetRow({
  snippet,
  mode,
  editable,
  texts,
  editLabel,
  deleteLabel,
  cancelLabel,
  onSelect,
  onTogglePin,
  onEdit,
  onDelete,
  onOpenHistory,
}: PromptSnippetRowProps) {
  const snippetVars = resolveSnippetVariables(snippet);
  const snippetMacros = extractMacroNames(snippet.content);
  const previewTokens = splitTemplateTokens(snippet.content);

  return (
    <div className="cxwb-prompt-row cxwb-prompt-row--group">
      <button
        type="button"
        className="cxwb-prompt-row-main"
        onClick={() => onSelect(snippet)}
        data-testid="workbench-prefs-library-item"
      >
        <div className="cxwb-prompt-row-head">
          {snippet.isPinned ? (
            <PushpinFilled className="cxwb-prompt-pin-icon" aria-hidden />
          ) : null}
          <span className="cxwb-prompt-row-title" title={snippet.title}>
            {snippet.title}
          </span>
          {snippet.slashCommand ? (
            <code className="cxwb-slash-badge" data-testid="prompt-item-slash">
              {snippet.slashCommand}
            </code>
          ) : null}
        </div>

        <span className="cxwb-prompt-row-text" title={snippet.content}>
          {previewTokens.map((tok, idx) =>
            tok.type === 'variable' ? (
              <mark
                key={`row-${snippet.id}-${idx}`}
                className="cxwb-var-chip cxwb-var-chip--inline"
              >
                {tok.raw}
              </mark>
            ) : tok.type === 'macro' ? (
              <mark
                key={`row-m-${snippet.id}-${idx}`}
                className="cxwb-macro-chip cxwb-macro-chip--inline"
              >
                {tok.raw}
              </mark>
            ) : (
              <span key={`row-t-${snippet.id}-${idx}`}>{tok.text}</span>
            ),
          )}
        </span>

        <div className="cxwb-prompt-row-meta">
          <Tag
            color={snippet.scope === 'team' ? 'blue' : 'default'}
            className="cxwb-snippet-compact-tag"
            data-testid="prompt-item-scope"
          >
            {snippet.scope === 'team'
              ? texts.scopeTeamTag
              : texts.scopePrivateTag}
          </Tag>
          {snippet.category ? (
            <span className="cxwb-meta-pill" data-testid="prompt-item-category">
              {formatCategoryLabel(snippet.category, texts)}
            </span>
          ) : null}
          {snippetVars.length > 0 ? (
            <span
              className="cxwb-meta-pill cxwb-meta-pill--var"
              data-testid="prompt-item-vars"
            >
              <SlidersOutlined aria-hidden />
              <span>{texts.varBadge(snippetVars.length)}</span>
            </span>
          ) : null}
          {snippetMacros.length > 0 ? (
            <span
              className="cxwb-meta-pill cxwb-meta-pill--macro"
              data-testid="prompt-item-macros"
            >
              <ThunderboltOutlined aria-hidden />
              <span>{texts.macroBadge(snippetMacros.length)}</span>
            </span>
          ) : null}
          {snippet.usageCount > 0 ? (
            <Tooltip title={texts.usageTooltip(snippet.usageCount)}>
              <span className="cxwb-meta-usage" data-testid="prompt-item-usage">
                ×{snippet.usageCount}
              </span>
            </Tooltip>
          ) : null}
        </div>
      </button>

      <span className="cxwb-prompt-row-actions">
        {mode === 'cloud' ? (
          <Tooltip title={texts.versionHistoryButton}>
            <Button
              type="text"
              size="small"
              aria-label={texts.versionHistoryButton}
              icon={<HistoryOutlined aria-hidden />}
              onClick={() => onOpenHistory(snippet)}
              data-testid="workbench-prefs-library-history"
            />
          </Tooltip>
        ) : null}
        {editable ? (
          <>
            {mode === 'cloud' ? (
              <Tooltip title={snippet.isPinned ? texts.unpin : texts.pin}>
                <Button
                  type="text"
                  size="small"
                  aria-label={snippet.isPinned ? texts.unpin : texts.pin}
                  icon={
                    snippet.isPinned ? (
                      <PushpinFilled aria-hidden />
                    ) : (
                      <PushpinOutlined aria-hidden />
                    )
                  }
                  onClick={() => onTogglePin(snippet)}
                  data-testid="workbench-prefs-library-pin"
                />
              </Tooltip>
            ) : null}
            <Button
              type="text"
              size="small"
              aria-label={editLabel}
              icon={<EditOutlined aria-hidden />}
              onClick={() => onEdit(snippet)}
              data-testid="workbench-prefs-library-edit"
            />
            <Popconfirm
              title={texts.deleteConfirmTitle}
              okText={texts.deleteConfirmOk}
              cancelText={cancelLabel}
              okButtonProps={{ danger: true }}
              getPopupContainer={(trigger) =>
                (trigger.closest('.cxwb-prompt-panel') as HTMLElement) ||
                document.body
              }
              onConfirm={() => onDelete(snippet)}
            >
              <Button
                type="text"
                size="small"
                danger
                aria-label={deleteLabel}
                icon={<DeleteOutlined aria-hidden />}
                data-testid="workbench-prefs-library-delete"
              />
            </Popconfirm>
          </>
        ) : (
          <Tooltip title={texts.readOnlyTeamHint}>
            <LockOutlined
              className="cxwb-prompt-readonly-icon"
              aria-label={texts.readOnlyTeamHint}
            />
          </Tooltip>
        )}
      </span>
    </div>
  );
}
