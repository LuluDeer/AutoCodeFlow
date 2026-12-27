// ALLOW: Wave 44–58 功能与测试集中本文件（TemplateEditorPanel@L89 函数体 532 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Input,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
  type InputRef,
} from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import {
  CheckCircleOutlined,
  CodeOutlined,
  EditOutlined,
  GlobalOutlined,
  PlusOutlined,
  RollbackOutlined,
  SaveOutlined,
  StopOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import {
  TEMPLATE_BODY_MAX_CHARS,
  TEMPLATE_NAME_MAX_CHARS,
  TEMPLATE_TITLE_MAX_CHARS,
  type NotificationEventCatalogItem,
  type NotificationTemplateChannel,
  type NotificationTemplateFormat,
  type NotificationTemplateView,
} from '../../api/notificationTemplates';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  channelTagColor,
  type ResolvedTemplateContext,
  type TemplateDraft,
} from './helpers';
import { useNotificationTemplatesLocale } from './locale';

const { Text } = Typography;
const { TextArea } = Input;

export interface TemplateEditorPanelProps {
  eventType: string;
  channel: NotificationTemplateChannel;
  channels: readonly NotificationTemplateChannel[];
  formats: readonly NotificationTemplateFormat[];
  catalog: NotificationEventCatalogItem | null;
  resolved: ResolvedTemplateContext;
  eventTemplates: readonly NotificationTemplateView[];
  draft: TemplateDraft;
  isDirty: boolean;
  saving: boolean;
  resetting: boolean;
  onChangeDraft: (patch: Partial<TemplateDraft>) => void;
  onSelectChannel: (channel: NotificationTemplateChannel) => void;
  onSave: () => void;
  onResetToDefault: () => void;
  onDiscardChanges: () => void;
}

export default function TemplateEditorPanel({
  eventType,
  channel,
  channels,
  formats,
  catalog,
  resolved,
  eventTemplates,
  draft,
  isDirty,
  saving,
  resetting,
  onChangeDraft,
  onSelectChannel,
  onSave,
  onResetToDefault,
  onDiscardChanges,
}: TemplateEditorPanelProps) {
  const { token } = theme.useToken();
  const {
    text,
    channelLabel,
    formatLabel,
    eventLabel,
    eventDescription,
    variableLabel,
  } = useNotificationTemplatesLocale();

  const [insertTarget, setInsertTarget] = useState<'title' | 'body'>('body');
  const titleRef = useRef<InputRef>(null);
  const bodyRef = useRef<TextAreaRef>(null);

  const customChannelSet = new Set(
    eventTemplates
      .filter((t) => t.source === 'custom')
      .map((t) => t.channel),
  );

  const titleEmpty = draft.titleTemplate.trim().length === 0;
  const bodyEmpty = draft.bodyTemplate.trim().length === 0;
  const canSave = !titleEmpty && !bodyEmpty && !saving && !resetting;

  const insertVariableAtCursor = useCallback(
    (varKey: string) => {
      const placeholder = `{{${varKey}}}`;
      if (insertTarget === 'title') {
        const inputEl = titleRef.current?.input ?? null;
        const current = draft.titleTemplate;
        const start =
          inputEl && typeof inputEl.selectionStart === 'number'
            ? inputEl.selectionStart
            : current.length;
        const end =
          inputEl && typeof inputEl.selectionEnd === 'number'
            ? inputEl.selectionEnd
            : start;
        const nextVal = `${current.slice(0, start)}${placeholder}${current.slice(end)}`;
        onChangeDraft({ titleTemplate: nextVal.slice(0, TEMPLATE_TITLE_MAX_CHARS) });
        const nextCursor = Math.min(start + placeholder.length, TEMPLATE_TITLE_MAX_CHARS);
        requestAnimationFrame(() => {
          const el = titleRef.current?.input;
          if (el) {
            el.focus();
            el.setSelectionRange(nextCursor, nextCursor);
          }
        });
      } else {
        const textareaEl = bodyRef.current?.resizableTextArea?.textArea ?? null;
        const current = draft.bodyTemplate;
        const start =
          textareaEl && typeof textareaEl.selectionStart === 'number'
            ? textareaEl.selectionStart
            : current.length;
        const end =
          textareaEl && typeof textareaEl.selectionEnd === 'number'
            ? textareaEl.selectionEnd
            : start;
        const nextVal = `${current.slice(0, start)}${placeholder}${current.slice(end)}`;
        onChangeDraft({ bodyTemplate: nextVal.slice(0, TEMPLATE_BODY_MAX_CHARS) });
        const nextCursor = Math.min(start + placeholder.length, TEMPLATE_BODY_MAX_CHARS);
        requestAnimationFrame(() => {
          const el = bodyRef.current?.resizableTextArea?.textArea;
          if (el) {
            el.focus();
            el.setSelectionRange(nextCursor, nextCursor);
          }
        });
      }

      message.success(
        text('varInsertedToast', {
          token: placeholder,
          target: insertTarget === 'title' ? text('insertTargetTitle') : text('insertTargetBody'),
        }),
      );
    },
    [draft.bodyTemplate, draft.titleTemplate, insertTarget, onChangeDraft, text],
  );

  const handleLoadBuiltinVariant = (variant: 'zh' | 'en') => {
    const refTpl = resolved.allTemplate ?? resolved.effectiveTemplate;
    if (!refTpl) return;
    if (variant === 'en' && refTpl.titleTemplateEn && refTpl.bodyTemplateEn) {
      onChangeDraft({
        titleTemplate: refTpl.titleTemplateEn,
        bodyTemplate: refTpl.bodyTemplateEn,
      });
      message.info(text('loadedBuiltinNotice'));
    } else if (variant === 'zh') {
      onChangeDraft({
        titleTemplate: refTpl.titleTemplate,
        bodyTemplate: refTpl.bodyTemplate,
      });
      message.info(text('loadedBuiltinNotice'));
    }
  };

  const hasEnReference = Boolean(
    (resolved.allTemplate ?? resolved.effectiveTemplate)?.titleTemplateEn &&
      (resolved.allTemplate ?? resolved.effectiveTemplate)?.bodyTemplateEn,
  );

  const channelOptions = channels.map((ch) => ({
    value: ch,
    label: (
      <Space size={6}>
        <span>{channelLabel(ch)}</span>
        {customChannelSet.has(ch) && (
          <Tag
            color="blue"
            style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 4 }}
          >
            {text('statusCustom')}
          </Tag>
        )}
      </Space>
    ),
  }));

  const formatOptions = formats.map((fmt) => ({
    value: fmt,
    label: formatLabel(fmt),
  }));

  return (
    <Card
      size="small"
      className="acf-nt-editor-card"
      data-testid="nt-editor"
      title={
        <Space size={8} wrap>
          <EditOutlined style={{ color: token.colorPrimary }} />
          <span>{text('editorTitle')}</span>
          <Tag color={channelTagColor(channel)} style={{ margin: 0 }}>
            {channelLabel(channel)}
          </Tag>
          {resolved.hasExactCustom ? (
            <Tag color="blue" style={{ margin: 0 }}>
              {text('statusCustom')}
            </Tag>
          ) : (
            <Tag style={{ margin: 0 }}>{text('statusBuiltin')}</Tag>
          )}
          {isDirty && (
            <Badge
              status="warning"
              text={
                <Text type="warning" style={{ fontSize: 12 }}>
                  {text('unsavedChanges')}
                </Text>
              }
            />
          )}
        </Space>
      }
      extra={
        <Space size={8} wrap>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {text('targetChannelLabel')}:
          </Text>
          <Select
            size="small"
            value={channel}
            options={channelOptions}
            onChange={(nextCh) => onSelectChannel(nextCh as NotificationTemplateChannel)}
            style={{ minWidth: 152 }}
            data-testid="nt-editor-channel-select"
          />
        </Space>
      }
      styles={{ body: { padding: 16 } }}
    >
      {/* Event Context Header */}
      <div
        className="acf-nt-event-banner"
        style={{
          background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadius,
        }}
      >
        <div className="acf-nt-event-banner-main">
          <Space size={8} wrap align="center">
            <Text strong style={{ fontSize: 15 }}>
              {eventLabel(eventType, catalog)}
            </Text>
            <Tag style={{ margin: 0, fontFamily: 'monospace' }}>{eventType}</Tag>
          </Space>
          {catalog && (
            <Text type="secondary" style={{ fontSize: 12.5, display: 'block', marginTop: 4 }}>
              {eventDescription(catalog)}
            </Text>
          )}
          {resolved.hasExactCustom && resolved.exactTemplate?.updatedAt && (
            <Space size={12} wrap style={{ marginTop: 6 }}>
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                {text('lastUpdated', {
                  time: formatDateTime(resolved.exactTemplate.updatedAt),
                })}
              </Text>
              {resolved.exactTemplate.updatedBy && (
                <Text type="secondary" style={{ fontSize: 11.5 }}>
                  {text('updatedByLabel', { actor: resolved.exactTemplate.updatedBy })}
                </Text>
              )}
            </Space>
          )}
        </div>

        {hasEnReference && (
          <Space size={6} wrap className="acf-nt-event-banner-actions">
            <Button
              size="small"
              icon={<GlobalOutlined />}
              onClick={() => handleLoadBuiltinVariant('zh')}
              data-testid="nt-load-zh-builtin"
            >
              {text('loadZhBuiltin')}
            </Button>
            <Button
              size="small"
              icon={<GlobalOutlined />}
              onClick={() => handleLoadBuiltinVariant('en')}
              data-testid="nt-load-en-builtin"
            >
              {text('loadEnBuiltin')}
            </Button>
          </Space>
        )}
      </div>

      {/* Inheritance / Built-in Info Banner */}
      {resolved.isInherited ? (
        <Alert
          type="info"
          showIcon
          style={{ marginTop: 12 }}
          title={text('inheritedBannerTitle', { channel: channelLabel(channel) })}
          description={text('inheritedBannerDesc', { channel: channelLabel(channel) })}
          data-testid="nt-inherited-alert"
        />
      ) : !resolved.hasExactCustom ? (
        <Alert
          type="info"
          showIcon
          style={{ marginTop: 12 }}
          title={text('builtinBannerTitle')}
          description={text('builtinBannerDesc')}
          data-testid="nt-builtin-alert"
        />
      ) : null}

      {/* Clickable Variable Chips Bar */}
      <div
        className="acf-nt-variables-box"
        data-testid="nt-variables-bar"
        style={{
          background: token.colorFillQuaternary,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadius,
          marginTop: 12,
        }}
      >
        <div className="acf-nt-variables-header">
          <Space size={6} wrap>
            <CodeOutlined style={{ color: token.colorPrimary }} />
            <Text strong style={{ fontSize: 13 }}>
              {text('variablesTitle')}
            </Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {text('variablesHint')}
            </Text>
          </Space>
          <Space size={6} align="center">
            <Text type="secondary" style={{ fontSize: 12 }}>
              {text('insertTargetLabel')}:
            </Text>
            <Segmented
              size="small"
              value={insertTarget}
              onChange={(val) => setInsertTarget(val as 'title' | 'body')}
              data-testid="nt-insert-target-segmented"
              options={[
                { value: 'title', label: text('insertTargetTitle') },
                { value: 'body', label: text('insertTargetBody') },
              ]}
            />
          </Space>
        </div>

        {catalog && catalog.variables.length > 0 ? (
          <div className="acf-nt-variable-chips">
            {catalog.variables.map((v) => (
              <Tooltip
                key={v.key}
                title={
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      {`{{${v.key}}}`} · {variableLabel(v)}
                      {v.required ? ` (${text('requiredBadge')})` : ''}
                    </div>
                    <div style={{ marginTop: 2 }}>{v.description}</div>
                    <div style={{ marginTop: 4, opacity: 0.85, fontSize: 12 }}>
                      {text('varTooltipExample', { example: v.example })}
                    </div>
                  </div>
                }
              >
                <Tag
                  color={v.required ? 'processing' : 'default'}
                  icon={<PlusOutlined />}
                  className="acf-nt-var-chip"
                  data-testid={`nt-var-chip-${v.key}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => insertVariableAtCursor(v.key)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      insertVariableAtCursor(v.key);
                    }
                  }}
                >
                  <code className="acf-nt-var-chip-code">{`{{${v.key}}}`}</code>
                  <span className="acf-nt-var-chip-label">{variableLabel(v)}</span>
                  {v.required && <span className="acf-nt-var-required">*</span>}
                </Tag>
              </Tooltip>
            ))}
          </div>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {text('noCatalogVariables')}
          </Text>
        )}
      </div>

      {/* Form Controls */}
      <div className="acf-nt-form-grid">
        {/* Template Name */}
        <div className="acf-nt-field">
          <label className="acf-nt-field-label" htmlFor="nt-field-name">
            {text('fieldName')}
          </label>
          <Input
            id="nt-field-name"
            data-testid="nt-input-name"
            value={draft.name}
            maxLength={TEMPLATE_NAME_MAX_CHARS}
            showCount
            placeholder={text('fieldNamePlaceholder')}
            onChange={(e) => onChangeDraft({ name: e.target.value })}
          />
        </div>

        {/* Format & Enabled row */}
        <div className="acf-nt-meta-controls">
          <div className="acf-nt-field">
            <span className="acf-nt-field-label">{text('fieldFormat')}</span>
            <Segmented
              value={draft.format}
              options={formatOptions}
              onChange={(val) =>
                onChangeDraft({ format: val as NotificationTemplateFormat })
              }
              data-testid="nt-format-segmented"
            />
          </div>

          <div className="acf-nt-field acf-nt-field-switch">
            <span className="acf-nt-field-label">{text('fieldEnabled')}</span>
            <Space size={8} align="center">
              <Switch
                checked={draft.enabled}
                onChange={(checked) => onChangeDraft({ enabled: checked })}
                data-testid="nt-enabled-switch"
              />
              <Tag
                color={draft.enabled ? 'success' : 'default'}
                icon={draft.enabled ? <CheckCircleOutlined /> : <StopOutlined />}
                style={{ margin: 0 }}
              >
                {draft.enabled ? text('statusEnabled') : text('statusDisabled')}
              </Tag>
            </Space>
            <Text type="secondary" style={{ fontSize: 11.5, marginTop: 4, display: 'block' }}>
              {channel === 'all'
                ? text('fieldEnabledHintAll')
                : text('fieldEnabledHintChannel')}
            </Text>
          </div>
        </div>

        {/* Title Template */}
        <div className="acf-nt-field">
          <div className="acf-nt-field-label-row">
            <label className="acf-nt-field-label" htmlFor="nt-field-title">
              {text('fieldTitle')} <span style={{ color: token.colorError }}>*</span>
            </label>
            {insertTarget === 'title' && (
              <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                {text('insertTargetLabel')}: {text('insertTargetTitle')}
              </Tag>
            )}
          </div>
          <Input
            id="nt-field-title"
            ref={titleRef}
            data-testid="nt-input-title"
            value={draft.titleTemplate}
            maxLength={TEMPLATE_TITLE_MAX_CHARS}
            showCount
            status={titleEmpty ? 'error' : undefined}
            placeholder={text('fieldTitlePlaceholder')}
            onFocus={() => setInsertTarget('title')}
            onChange={(e) => onChangeDraft({ titleTemplate: e.target.value })}
            className="acf-nt-mono-input"
          />
          {titleEmpty && (
            <Text type="danger" style={{ fontSize: 12, marginTop: 4, display: 'block' }}>
              {text('titleRequiredMsg')}
            </Text>
          )}
        </div>

        {/* Body Template */}
        <div className="acf-nt-field">
          <div className="acf-nt-field-label-row">
            <label className="acf-nt-field-label" htmlFor="nt-field-body">
              {text('fieldBody')} <span style={{ color: token.colorError }}>*</span>
            </label>
            {insertTarget === 'body' && (
              <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                {text('insertTargetLabel')}: {text('insertTargetBody')}
              </Tag>
            )}
          </div>
          <TextArea
            id="nt-field-body"
            ref={bodyRef}
            data-testid="nt-input-body"
            value={draft.bodyTemplate}
            maxLength={TEMPLATE_BODY_MAX_CHARS}
            showCount
            status={bodyEmpty ? 'error' : undefined}
            autoSize={{ minRows: 9, maxRows: 18 }}
            placeholder={text('fieldBodyPlaceholder')}
            onFocus={() => setInsertTarget('body')}
            onChange={(e) => onChangeDraft({ bodyTemplate: e.target.value })}
            className="acf-nt-mono-input"
          />
          {bodyEmpty && (
            <Text type="danger" style={{ fontSize: 12, marginTop: 4, display: 'block' }}>
              {text('bodyRequiredMsg')}
            </Text>
          )}
        </div>
      </div>

      <Divider style={{ marginBlock: 16 }} />

      {/* Action Footer */}
      <div className="acf-nt-editor-actions">
        <Space size={8} wrap>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            disabled={!canSave}
            onClick={onSave}
            data-testid="nt-save-btn"
          >
            {saving ? text('savingTemplate') : text('saveTemplate')}
          </Button>

          {isDirty && (
            <Button
              icon={<UndoOutlined />}
              disabled={saving || resetting}
              onClick={onDiscardChanges}
              data-testid="nt-discard-btn"
            >
              {text('discardChanges')}
            </Button>
          )}
        </Space>

        {resolved.hasExactCustom ? (
          <Popconfirm
            title={
              channel === 'all'
                ? text('resetAllConfirmTitle')
                : text('resetChannelConfirmTitle', { channel: channelLabel(channel) })
            }
            description={
              channel === 'all'
                ? text('resetAllConfirmDesc')
                : text('resetChannelConfirmDesc')
            }
            okText={text('confirmOk')}
            cancelText={text('confirmCancel')}
            okButtonProps={{ danger: true, loading: resetting }}
            onConfirm={onResetToDefault}
          >
            <Button
              danger
              icon={<RollbackOutlined />}
              loading={resetting}
              disabled={saving}
              data-testid="nt-reset-btn"
            >
              {text('resetToDefault')}
            </Button>
          </Popconfirm>
        ) : (
          <Tooltip title={text('resetDisabledTooltip')}>
            <Button
              icon={<RollbackOutlined />}
              disabled
              data-testid="nt-reset-btn"
            >
              {text('resetToDefault')}
            </Button>
          </Tooltip>
        )}
      </div>
    </Card>
  );
}
