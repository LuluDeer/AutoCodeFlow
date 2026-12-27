// ALLOW: Wave 44–58 功能与测试集中本文件（TemplatePreviewPanel@L66 函数体 435 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Divider,
  Empty,
  Input,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleOutlined,
  ClearOutlined,
  CodeOutlined,
  EyeOutlined,
  FormatPainterOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import {
  notificationTemplatesApi,
  type NotificationEventCatalogItem,
  type NotificationTemplateChannel,
  type NotificationTemplateFormat,
  type PreviewNotificationTemplateResponse,
} from '../../api/notificationTemplates';
import { getErrMsg } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  buildDefaultSampleObject,
  formatSampleJson,
  parseSampleVariablesJson,
} from './helpers';
import { useNotificationTemplatesLocale } from './locale';
import TemplatePreviewRenderer from './TemplatePreviewRenderer';

const { Text } = Typography;
const { TextArea } = Input;

const AUTO_PREVIEW_DEBOUNCE_MS = 350;

export interface TemplatePreviewPanelProps {
  eventType: string;
  channel: NotificationTemplateChannel;
  format: NotificationTemplateFormat;
  titleTemplate: string;
  bodyTemplate: string;
  catalog: NotificationEventCatalogItem | null;
}

export default function TemplatePreviewPanel({
  eventType,
  channel,
  format,
  titleTemplate,
  bodyTemplate,
  catalog,
}: TemplatePreviewPanelProps) {
  const { token } = theme.useToken();
  const { text } = useNotificationTemplatesLocale();

  const [sampleJsonText, setSampleJsonText] = useState<string>(() =>
    formatSampleJson(buildDefaultSampleObject(catalog)),
  );
  const [useDefaultSampleVariables, setUseDefaultSampleVariables] = useState(false);
  const [previewResult, setPreviewResult] =
    useState<PreviewNotificationTemplateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const prevEventTypeRef = useRef<string>(eventType);

  // When switching to a different eventType, refresh sample JSON to that event's catalog examples.
  useEffect(() => {
    if (prevEventTypeRef.current !== eventType) {
      prevEventTypeRef.current = eventType;
      setSampleJsonText(formatSampleJson(buildDefaultSampleObject(catalog)));
      setPreviewError(null);
    }
  }, [eventType, catalog]);

  // Also initialize sample JSON once when catalog arrives asynchronously on first load
  // if sampleJsonText is currently empty `{}`.
  const catalogInitializedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!catalog) return;
    if (catalogInitializedForRef.current === catalog.eventType) return;
    catalogInitializedForRef.current = catalog.eventType;
    setSampleJsonText(formatSampleJson(buildDefaultSampleObject(catalog)));
  }, [catalog]);

  const parsedSample = useMemo(
    () => parseSampleVariablesJson(sampleJsonText),
    [sampleJsonText],
  );

  const hasEmptyTemplate =
    titleTemplate.trim().length === 0 || bodyTemplate.trim().length === 0;

  const runPreview = useCallback(async () => {
    if (hasEmptyTemplate) {
      abortRef.current?.abort();
      setPreviewResult(null);
      setPreviewError(null);
      setLoading(false);
      return;
    }

    if (!parsedSample.ok) {
      abortRef.current?.abort();
      setLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setPreviewError(null);

    try {
      const response = await notificationTemplatesApi.preview(
        {
          eventType,
          channel,
          titleTemplate,
          bodyTemplate,
          format,
          sampleVariables: parsedSample.variables,
          useDefaultSampleVariables,
        },
        controller.signal,
      );
      if (seq !== seqRef.current || controller.signal.aborted) return;
      setPreviewResult(response);
    } catch (error: unknown) {
      if (controller.signal.aborted || isCancel(error)) return;
      if (seq !== seqRef.current) return;
      setPreviewError(getErrMsg(error, text('previewErrorTitle')));
    } finally {
      if (seq === seqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [
    bodyTemplate,
    channel,
    eventType,
    format,
    hasEmptyTemplate,
    parsedSample,
    text,
    titleTemplate,
    useDefaultSampleVariables,
  ]);

  // Auto-debounced live preview
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runPreview();
    }, AUTO_PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [runPreview]);

  // Cancel any in-flight preview on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleResetSamples = () => {
    setSampleJsonText(formatSampleJson(buildDefaultSampleObject(catalog)));
    message.success(text('sampleJsonRestored'));
  };

  const handleClearSamples = () => {
    setSampleJsonText('{}');
    setUseDefaultSampleVariables(false);
  };

  const handleFormatJson = () => {
    if (!parsedSample.ok) return;
    setSampleJsonText(formatSampleJson(parsedSample.variables));
  };

  const handleFillMissingFromCatalog = () => {
    if (!catalog || !previewResult || !parsedSample.ok) return;
    const catalogMap = new Map(catalog.variables.map((v) => [v.key, v.example]));
    const merged = { ...parsedSample.variables };
    let filledAny = false;
    for (const key of previewResult.missingVariables) {
      const example = catalogMap.get(key);
      if (example !== undefined) {
        merged[key] = example;
        filledAny = true;
      }
    }
    if (filledAny) {
      setSampleJsonText(formatSampleJson(merged));
      message.success(text('sampleJsonFilledMissing'));
    }
  };

  const canFillMissing = useMemo(() => {
    if (!catalog || !previewResult || !parsedSample.ok) return false;
    if (previewResult.missingVariables.length === 0) return false;
    const keys = new Set(catalog.variables.map((v) => v.key));
    return previewResult.missingVariables.some((v) => keys.has(v));
  }, [catalog, parsedSample.ok, previewResult]);

  const hasIssues =
    previewResult !== null &&
    (previewResult.missingVariables.length > 0 ||
      previewResult.unknownVariables.length > 0);

  return (
    <Card
      size="small"
      className="acf-nt-preview-panel"
      data-testid="nt-preview-panel"
      title={
        <Space size={6} wrap>
          <EyeOutlined style={{ color: token.colorPrimary }} />
          <span>{text('previewTitle')}</span>
          <Tag
            color="processing"
            icon={<ThunderboltOutlined />}
            style={{ margin: 0, fontSize: 11 }}
          >
            {text('autoSyncBadge')}
          </Tag>
        </Space>
      }
      extra={
        <Button
          size="small"
          type="primary"
          ghost
          icon={<PlayCircleOutlined />}
          loading={loading}
          disabled={hasEmptyTemplate || !parsedSample.ok}
          onClick={() => void runPreview()}
          data-testid="nt-preview-now-btn"
        >
          {text('previewNow')}
        </Button>
      }
      styles={{ body: { padding: 14 } }}
    >
      {/* Validation Error Alert (Red Alert for missingVariables / unknownVariables) */}
      {hasIssues && previewResult && (
        <Alert
          type="error"
          showIcon
          data-testid="nt-validation-error-alert"
          style={{ marginBottom: 12 }}
          title={text('validationAlertTitle')}
          description={
            <div className="acf-nt-validation-details">
              {previewResult.missingVariables.length > 0 && (
                <div
                  className="acf-nt-validation-group"
                  data-testid="nt-missing-variables"
                >
                  <div className="acf-nt-validation-heading">
                    {text('missingVarsHeading')}
                  </div>
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                    {text('missingVarsDesc')}
                  </Text>
                  <Space size={4} wrap>
                    {previewResult.missingVariables.map((v) => (
                      <Tag key={v} color="error" style={{ margin: 0, fontFamily: 'monospace' }}>
                        {`{{${v}}}`}
                      </Tag>
                    ))}
                  </Space>
                  {canFillMissing && (
                    <div style={{ marginTop: 6 }}>
                      <Button
                        size="small"
                        danger
                        type="link"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={handleFillMissingFromCatalog}
                        data-testid="nt-fill-missing-btn"
                      >
                        {text('fillMissingFromCatalog')}
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {previewResult.unknownVariables.length > 0 && (
                <div
                  className="acf-nt-validation-group"
                  data-testid="nt-unknown-variables"
                >
                  <div className="acf-nt-validation-heading">
                    {text('unknownVarsHeading')}
                  </div>
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                    {text('unknownVarsDesc')}
                  </Text>
                  <Space size={4} wrap>
                    {previewResult.unknownVariables.map((v) => (
                      <Tag key={v} color="error" style={{ margin: 0, fontFamily: 'monospace' }}>
                        {`{{${v}}}`}
                      </Tag>
                    ))}
                  </Space>
                </div>
              )}
            </div>
          }
        />
      )}

      {/* Valid Success Banner */}
      {previewResult && previewResult.valid && !previewError && (
        <Alert
          type="success"
          showIcon
          icon={<CheckCircleOutlined />}
          data-testid="nt-validation-valid-alert"
          style={{ marginBottom: 12 }}
          title={text('previewValidTitle')}
          description={text('previewValidDesc')}
        />
      )}

      {/* Preview API Error */}
      {previewError && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          title={text('previewErrorTitle')}
          description={previewError}
          data-testid="nt-preview-api-error"
        />
      )}

      {/* Rendered Notification Output */}
      <Spin spinning={loading}>
        {hasEmptyTemplate ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={text('previewEmptyHint')}
            style={{ marginBlock: 28 }}
          />
        ) : previewResult ? (
          <>
            <TemplatePreviewRenderer
              title={previewResult.title}
              body={previewResult.body}
              format={previewResult.format}
              channel={previewResult.channel}
            />

            {/* Referenced Variables Summary */}
            <div className="acf-nt-referenced-vars" data-testid="nt-referenced-vars">
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                {text('referencedVarsLabel')}:
              </Text>
              {previewResult.referencedVariables.length > 0 ? (
                <Space size={4} wrap style={{ marginTop: 4 }}>
                  {previewResult.referencedVariables.map((varName) => {
                    const isMissing = previewResult.missingVariables.includes(varName);
                    const isUnknown = previewResult.unknownVariables.includes(varName);
                    return (
                      <Tag
                        key={varName}
                        color={isMissing || isUnknown ? 'error' : 'default'}
                        style={{ margin: 0, fontSize: 11, fontFamily: 'monospace' }}
                      >
                        {`{{${varName}}}`}
                      </Tag>
                    );
                  })}
                </Space>
              ) : (
                <Text type="secondary" style={{ fontSize: 11.5, marginLeft: 6 }}>
                  {text('noReferencedVars')}
                </Text>
              )}
            </div>
          </>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={text('previewEmptyHint')}
            style={{ marginBlock: 28 }}
          />
        )}
      </Spin>

      <Divider style={{ marginBlock: 14 }} />

      {/* Custom Sample Variables JSON Editor */}
      <div className="acf-nt-sample-json" data-testid="nt-sample-json-section">
        <div className="acf-nt-sample-json-head">
          <Space size={6}>
            <CodeOutlined style={{ color: token.colorPrimary }} />
            <Text strong style={{ fontSize: 13 }}>
              {text('sampleJsonTitle')}
            </Text>
          </Space>
          <Space size={4} wrap>
            <Tooltip title={text('sampleJsonFormat')}>
              <Button
                size="small"
                type="text"
                icon={<FormatPainterOutlined />}
                disabled={!parsedSample.ok}
                onClick={handleFormatJson}
              />
            </Tooltip>
            <Button
              size="small"
              icon={<ClearOutlined />}
              onClick={handleClearSamples}
              data-testid="nt-sample-clear-btn"
            >
              {text('sampleJsonClear')}
            </Button>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={handleResetSamples}
              data-testid="nt-sample-reset-btn"
            >
              {text('sampleJsonReset')}
            </Button>
          </Space>
        </div>

        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
          {text('sampleJsonDesc')}
        </Text>

        <div className="acf-nt-sample-defaults-row">
          <Tooltip title={text('sampleJsonUseDefaultsTip')}>
            <Space size={6}>
              <Switch
                size="small"
                checked={useDefaultSampleVariables}
                onChange={setUseDefaultSampleVariables}
                data-testid="nt-use-default-samples-switch"
              />
              <Text style={{ fontSize: 12 }}>{text('sampleJsonUseDefaults')}</Text>
            </Space>
          </Tooltip>
        </div>

        <TextArea
          value={sampleJsonText}
          onChange={(e) => setSampleJsonText(e.target.value)}
          autoSize={{ minRows: 6, maxRows: 14 }}
          status={!parsedSample.ok ? 'error' : undefined}
          className="acf-nt-mono-input"
          data-testid="nt-sample-json-input"
          spellCheck={false}
        />

        {!parsedSample.ok && (
          <Alert
            type="error"
            showIcon
            style={{ marginTop: 8 }}
            data-testid="nt-sample-json-error"
            title={
              parsedSample.reason === 'not_object'
                ? text('sampleJsonMustBeObject')
                : text('sampleJsonInvalid', {
                    error: parsedSample.errorMessage ?? 'Invalid JSON',
                  })
            }
          />
        )}
      </div>
    </Card>
  );
}
