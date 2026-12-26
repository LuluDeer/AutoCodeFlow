import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Divider,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Typography,
  Upload,
} from 'antd';
import {
  CloudUploadOutlined,
  DiffOutlined,
  ImportOutlined,
  InboxOutlined,
} from '@ant-design/icons';

import {
  importPromotionBundle,
  previewImportBundle,
} from '../../api/envPromotion';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { EnvPromotionCopy } from './locales';
import PreflightReportView from './PreflightReportView';
import { EnvRoutePill, Sha256Badge } from './PromotionBadges';
import {
  PROMOTION_ENVIRONMENTS,
  type PreflightReport,
  type PromotionBundleDetail,
  type PromotionEnvironment,
} from './types';
import { parseExportEnvelopeJson } from './utils';

const { Dragger } = Upload;
const { Text } = Typography;

interface ImportPromotionModalProps {
  open: boolean;
  copy: EnvPromotionCopy;
  onCancel: () => void;
  onImported: (bundle: PromotionBundleDetail) => void;
}

export default function ImportPromotionModal({
  open,
  copy,
  onCancel,
  onImported,
}: ImportPromotionModalProps) {
  const [rawJson, setRawJson] = useState('');
  const [targetEnvOverride, setTargetEnvOverride] = useState<
    PromotionEnvironment | undefined
  >(undefined);
  const [submitForApproval, setSubmitForApproval] = useState(true);
  const [requireDualControl, setRequireDualControl] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [previewReport, setPreviewReport] = useState<PreflightReport | null>(null);

  useEffect(() => {
    if (!open) return;
    setRawJson('');
    setTargetEnvOverride(undefined);
    setSubmitForApproval(true);
    setRequireDualControl(true);
    setPreviewReport(null);
  }, [open]);

  const parsed = useMemo(() => parseExportEnvelopeJson(rawJson), [rawJson]);

  const effectiveTargetEnv: PromotionEnvironment | undefined = useMemo(() => {
    if (targetEnvOverride) return targetEnvOverride;
    return parsed.ok ? parsed.payload.manifest.targetEnv : undefined;
  }, [targetEnvOverride, parsed]);

  useEffect(() => {
    if (effectiveTargetEnv === 'prod') {
      setRequireDualControl(true);
    }
  }, [effectiveTargetEnv]);

  const handleJsonChange = (nextText: string) => {
    setRawJson(nextText);
    setPreviewReport(null);
  };

  const handleFileBeforeUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      handleJsonChange(content);
      message.success(copy.importModal.fileLoaded(file.name));
    };
    reader.readAsText(file);
    return false;
  };

  const handlePreview = async () => {
    if (!parsed.ok) {
      message.warning(copy.importModal.parseErrors[parsed.errorCode]);
      return;
    }

    setPreviewing(true);
    try {
      const report = await previewImportBundle({
        ...parsed.payload,
        ...(targetEnvOverride ? { targetEnv: targetEnvOverride } : {}),
      });
      setPreviewReport(report);
    } catch (err: unknown) {
      showApiError(err, copy.importModal.previewFailed);
    } finally {
      setPreviewing(false);
    }
  };

  const handleImport = async () => {
    if (!parsed.ok) {
      message.warning(copy.importModal.parseErrors[parsed.errorCode]);
      return;
    }
    if (previewReport && !previewReport.integrityValid) {
      message.error(copy.importModal.integrityBlockedHint);
      return;
    }

    setImporting(true);
    try {
      const created = await importPromotionBundle({
        ...parsed.payload,
        ...(targetEnvOverride ? { targetEnv: targetEnvOverride } : {}),
        submitForApproval,
        requireDualControl,
      });
      message.success(copy.importModal.importSuccess);
      onImported(created);
    } catch (err: unknown) {
      showApiError(err, copy.importModal.importFailed);
    } finally {
      setImporting(false);
    }
  };

  const integrityBlocked = Boolean(previewReport && !previewReport.integrityValid);

  return (
    <Modal
      open={open}
      width={920}
      destroyOnHidden
      onCancel={onCancel}
      title={
        <Space size="small">
          <CloudUploadOutlined />
          <span>{copy.importModal.title}</span>
        </Space>
      }
      footer={
        <Space wrap size="small">
          <Button onClick={onCancel}>{copy.actions.cancel}</Button>
          <Button
            icon={<DiffOutlined />}
            loading={previewing}
            disabled={!parsed.ok}
            data-testid="env-promotion-import-preview-btn"
            onClick={() => void handlePreview()}
          >
            {copy.importModal.previewBtn}
          </Button>
          <Button
            type="primary"
            icon={<ImportOutlined />}
            loading={importing}
            disabled={!parsed.ok || integrityBlocked}
            data-testid="env-promotion-import-submit-btn"
            onClick={() => void handleImport()}
          >
            {copy.importModal.importBtn}
          </Button>
        </Space>
      }
    >
      <Space
        orientation="vertical"
        size="middle"
        style={{ width: '100%' }}
        data-testid="env-promotion-import-modal"
      >
        <Text type="secondary" style={{ fontSize: 13 }}>
          {copy.importModal.subtitle}
        </Text>

        {/* File Dropzone */}
        <Dragger
          accept=".json,application/json"
          multiple={false}
          showUploadList={false}
          beforeUpload={handleFileBeforeUpload}
          data-testid="env-promotion-import-upload"
        >
          <p className="ant-upload-drag-icon" style={{ marginBottom: 8 }}>
            <InboxOutlined />
          </p>
          <p className="ant-upload-text" style={{ fontSize: 13 }}>
            {copy.importModal.uploadTitle}
          </p>
          <p className="ant-upload-hint" style={{ fontSize: 12 }}>
            {copy.importModal.uploadHint}
          </p>
        </Dragger>

        {/* JSON Textarea */}
        <div>
          <Space
            align="center"
            style={{ width: '100%', justifyContent: 'space-between', marginBottom: 6 }}
          >
            <Text strong style={{ fontSize: 13 }}>
              {copy.importModal.pasteLabel}
            </Text>
            {rawJson.trim() ? (
              <Button size="small" type="link" onClick={() => handleJsonChange('')}>
                {copy.importModal.clearJson}
              </Button>
            ) : null}
          </Space>
          <Input.TextArea
            rows={5}
            style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 12 }}
            data-testid="env-promotion-import-textarea"
            placeholder={copy.importModal.pastePlaceholder}
            value={rawJson}
            onChange={(e) => handleJsonChange(e.target.value)}
          />
        </div>

        {/* Parse Feedback or Envelope Summary */}
        {rawJson.trim() && !parsed.ok ? (
          <Alert
            type="error"
            showIcon
            title={copy.importModal.parseErrors[parsed.errorCode]}
          />
        ) : null}

        {parsed.ok ? (
          <Descriptions
            size="small"
            bordered
            column={{ xs: 1, sm: 2 }}
            title={copy.importModal.envelopeMetaTitle}
          >
            <Descriptions.Item label={copy.createDrawer.bundleTitleLabel}>
              {parsed.payload.manifest.title}
            </Descriptions.Item>
            <Descriptions.Item label={copy.table.routeCol}>
              <EnvRoutePill
                sourceEnv={parsed.payload.manifest.sourceEnv}
                targetEnv={effectiveTargetEnv ?? parsed.payload.manifest.targetEnv}
                copy={copy}
              />
            </Descriptions.Item>
            <Descriptions.Item label={copy.table.assetsCol}>
              {copy.table.itemsCount(parsed.payload.manifest.items.length)}
            </Descriptions.Item>
            <Descriptions.Item label={copy.table.integrityCol}>
              <Sha256Badge
                hash={parsed.payload.contentHash}
                integrityValid={previewReport?.integrityValid}
                copy={copy}
              />
            </Descriptions.Item>
          </Descriptions>
        ) : null}

        {/* Import Options */}
        <Space wrap size="large" align="center">
          <Space size="small" align="center">
            <Text style={{ fontSize: 12 }}>{copy.importModal.targetEnvOverrideLabel}:</Text>
            <Select<PromotionEnvironment>
              allowClear
              size="small"
              style={{ width: 150 }}
              data-testid="env-promotion-import-target-override"
              placeholder={copy.filters.targetEnvPlaceholder}
              value={targetEnvOverride}
              options={PROMOTION_ENVIRONMENTS.map((env) => ({
                value: env,
                label: copy.env[env],
              }))}
              onChange={(val) => {
                setTargetEnvOverride(val);
                setPreviewReport(null);
              }}
            />
          </Space>

          <Space size="small" align="center">
            <Switch
              size="small"
              checked={submitForApproval}
              data-testid="env-promotion-import-submit-approval"
              onChange={setSubmitForApproval}
            />
            <Text style={{ fontSize: 12 }}>{copy.importModal.submitForApprovalLabel}</Text>
          </Space>

          <Space size="small" align="center">
            <Switch
              size="small"
              checked={requireDualControl}
              data-testid="env-promotion-import-dual-control"
              onChange={setRequireDualControl}
            />
            <Text style={{ fontSize: 12 }}>{copy.importModal.requireDualControlLabel}</Text>
          </Space>
        </Space>

        {parsed.ok && !previewReport ? (
          <Alert type="info" showIcon title={copy.importModal.previewFirstHint} />
        ) : null}

        {integrityBlocked ? (
          <Alert type="error" showIcon title={copy.importModal.integrityBlockedHint} />
        ) : null}

        {previewReport ? (
          <>
            <Divider style={{ margin: '8px 0' }} />
            <PreflightReportView
              report={previewReport}
              copy={copy}
              testId="env-promotion-import-preflight-view"
            />
          </>
        ) : null}
      </Space>
    </Modal>
  );
}
