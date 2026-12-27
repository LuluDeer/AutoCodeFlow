// ALLOW: Wave 44–58 功能与测试集中本文件（ComplianceEvidenceExportModal@L124 函数体 765 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Tamper-Evident Compliance Evidence Exporter & Chain Integrity Verifier Modal.
 *
 * Pairs with BE-11 (`/api/audit/compliance-export/generate` & `/verify`, ADMIN-only):
 * 1. Generate Tab: Framework (SOC2 / ISO-27001 / General), Date Range (7d / 30d / 90d),
 *    Format (JSON / Markdown), 4 control pillar counts, `chainHeadSha256` badge,
 *    redacted preview, Copy + Download bundle, and one-click send to Verify tab.
 * 2. Verify Chain Integrity Tab: Paste or upload exported JSON bundle -> verifies
 *    SHA-256 hash chain -> renders green Tamper-Free Verified badge OR red
 *    Mismatch Index alert with expected vs actual hashes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Input,
  Modal,
  Segmented,
  Space,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  AuditOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  FileProtectOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  COMPLIANCE_PILLAR_KEYS,
  COMPLIANCE_RANGE_DAYS,
  generateComplianceExport,
  verifyComplianceBundle,
  type ComplianceEvidenceExportModalProps,
  type ComplianceExportFormat,
  type ComplianceExportGenerateResponse,
  type ComplianceExportVerifyResponse,
  type ComplianceFramework,
  type CompliancePillarKey,
  type ComplianceRangePreset,
  type ComplianceVerifyFailureReason,
} from '../../api/complianceAndChaos';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  parseComplianceVerifyJson,
  shortenSha256,
} from './complianceAndChaosTypes';
import './compliance-and-chaos.css';

const { Text } = Typography;

type ModalTabKey = 'generate' | 'verify';

const PREVIEW_MAX_CHARS = 12_000;

async function copyToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea fallback.
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function triggerFileDownload(
  content: string,
  filename: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ComplianceEvidenceExportModal({
  open,
  canManage,
  onClose,
}: ComplianceEvidenceExportModalProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const effectiveCanManage = canManage ?? isAdminUser(user);

  const [activeTab, setActiveTab] = useState<ModalTabKey>('generate');

  // Generate Tab State
  const [framework, setFramework] = useState<ComplianceFramework>('soc2');
  const [rangePreset, setRangePreset] = useState<ComplianceRangePreset>('30d');
  const [format, setFormat] = useState<ComplianceExportFormat>('json');
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] =
    useState<ComplianceExportGenerateResponse | null>(null);

  // Verify Tab State
  const [verifyInput, setVerifyInput] = useState('');
  const [verifyParseError, setVerifyParseError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] =
    useState<ComplianceExportVerifyResponse | null>(null);

  const generateGuard = useRaceGuard();
  const verifyGuard = useRaceGuard();
  const generateAbortRef = useRef<AbortController | null>(null);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      generateAbortRef.current?.abort();
      verifyAbortRef.current?.abort();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      generateAbortRef.current?.abort();
      verifyAbortRef.current?.abort();
    };
  }, []);

  const pillarTitle = useCallback(
    (key: CompliancePillarKey): string => {
      switch (key) {
        case 'access_and_rbac':
          return bi('访问控制与 RBAC', 'Access & RBAC');
        case 'human_in_the_loop_approvals':
          return bi('人工审批闭环', 'Human-in-the-Loop Approvals');
        case 'high_risk_blocks_and_guardrails':
          return bi('高危拦截与护栏', 'High-Risk Blocks & Guardrails');
        case 'change_management_and_promotions':
          return bi('变更管理与发布晋升', 'Change Management & Promotions');
      }
    },
    [bi],
  );

  const verifyReasonLabel = useCallback(
    (reason?: ComplianceVerifyFailureReason): string => {
      switch (reason) {
        case 'invalid_chain_head':
          return bi('链头 SHA-256 格式无效', 'Invalid chain head SHA-256 format');
        case 'out_of_order':
          return bi('记录时间戳顺序异常', 'Evidence records out of chronological order');
        case 'sequence_mismatch':
          return bi('记录序号不连续', 'Record sequence number mismatch');
        case 'prev_hash_mismatch':
          return bi('前驱哈希断裂', 'Previous hash link mismatch');
        case 'entry_hash_mismatch':
          return bi('记录内容哈希不匹配（疑似篡改）', 'Entry hash mismatch (possible tampering)');
        case 'chain_head_mismatch':
          return bi('链头根哈希与末条记录不一致', 'Chain head hash does not match terminal entry');
        case 'invalid_record':
          return bi('存在结构非法的证据记录', 'Malformed evidence record structure');
        default:
          return bi('哈希链校验失败', 'Hash chain verification failed');
      }
    },
    [bi],
  );

  const handleGenerate = useCallback(async () => {
    if (!effectiveCanManage) {
      message.warning(
        bi('仅管理员可生成合规证据包', 'Only administrators can generate compliance evidence bundles'),
      );
      return;
    }

    generateAbortRef.current?.abort();
    const controller = new AbortController();
    generateAbortRef.current = controller;
    const seq = generateGuard.next();
    setGenerating(true);

    try {
      const res = await generateComplianceExport(
        {
          framework,
          days: COMPLIANCE_RANGE_DAYS[rangePreset],
          format,
        },
        controller.signal,
      );
      if (!generateGuard.isLatest(seq)) return;
      setGenerated(res);
      message.success(
        bi(
          `已生成 ${res.recordCount} 条防篡改合规证据记录`,
          `Generated ${res.recordCount} tamper-evident compliance records`,
        ),
      );
    } catch (err: unknown) {
      if (isCancel(err) || !generateGuard.isLatest(seq)) return;
      showApiError(
        err,
        bi('生成合规证据包失败', 'Failed to generate compliance evidence bundle'),
      );
    } finally {
      if (generateGuard.isLatest(seq)) {
        setGenerating(false);
      }
    }
  }, [bi, effectiveCanManage, format, framework, generateGuard, rangePreset]);

  const handleCopyBundle = useCallback(async () => {
    if (!generated) return;
    const ok = await copyToClipboard(generated.content);
    if (ok) {
      message.success(
        bi('已复制合规证据包内容到剪贴板', 'Copied compliance bundle to clipboard'),
      );
    } else {
      message.error(bi('复制失败，请手动下载文件', 'Copy failed. Please download the file instead'));
    }
  }, [bi, generated]);

  const handleCopyHash = useCallback(
    async (hash: string) => {
      const ok = await copyToClipboard(hash);
      if (ok) {
        message.success(bi('已复制链头 SHA-256 哈希', 'Copied chain head SHA-256 hash'));
      } else {
        message.error(bi('复制哈希失败', 'Failed to copy hash'));
      }
    },
    [bi],
  );

  const handleDownloadBundle = useCallback(() => {
    if (!generated) return;
    const fallbackName = `compliance-evidence-${generated.framework}-${rangePreset}.${generated.format === 'markdown' ? 'md' : 'json'}`;
    triggerFileDownload(
      generated.content,
      generated.filename || fallbackName,
      generated.mimeType || (generated.format === 'markdown' ? 'text/markdown' : 'application/json'),
    );
    message.success(
      bi(`已下载 ${generated.filename || fallbackName}`, `Downloaded ${generated.filename || fallbackName}`),
    );
  }, [bi, generated, rangePreset]);

  const handleSendToVerify = useCallback(() => {
    if (!generated) return;
    const serialized =
      generated.format === 'json'
        ? generated.content
        : JSON.stringify(generated.bundle, null, 2);
    setVerifyInput(serialized);
    setVerifyParseError(null);
    setVerifyResult(null);
    setActiveTab('verify');
  }, [generated]);

  const handleUploadFile = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      try {
        const text = await file.text();
        setVerifyInput(text);
        setVerifyParseError(null);
        setVerifyResult(null);
        message.info(
          bi(`已载入文件 ${file.name}`, `Loaded file ${file.name}`),
        );
      } catch {
        message.error(bi('读取上传文件失败', 'Failed to read uploaded file'));
      }
    },
    [bi],
  );

  const handleVerify = useCallback(async () => {
    if (!effectiveCanManage) {
      message.warning(
        bi('仅管理员可执行合规证据链验签', 'Only administrators can verify compliance evidence bundles'),
      );
      return;
    }

    const parsed = parseComplianceVerifyJson(verifyInput);
    if (!parsed.ok) {
      if (parsed.error === 'empty') {
        setVerifyParseError(
          bi('请先粘贴或上传导出的 JSON 证据包', 'Please paste or upload an exported JSON bundle first'),
        );
      } else if (parsed.error === 'not_object') {
        setVerifyParseError(
          bi('JSON 根节点必须是证据包对象', 'JSON root must be a compliance bundle object'),
        );
      } else {
        setVerifyParseError(
          bi(`JSON 解析失败：${parsed.error}`, `Invalid JSON: ${parsed.error}`),
        );
      }
      return;
    }

    setVerifyParseError(null);
    verifyAbortRef.current?.abort();
    const controller = new AbortController();
    verifyAbortRef.current = controller;
    const seq = verifyGuard.next();
    setVerifying(true);

    try {
      const res = await verifyComplianceBundle(parsed.payload, controller.signal);
      if (!verifyGuard.isLatest(seq)) return;
      setVerifyResult(res);
    } catch (err: unknown) {
      if (isCancel(err) || !verifyGuard.isLatest(seq)) return;
      showApiError(
        err,
        bi('校验合规证据链失败', 'Failed to verify compliance evidence chain'),
      );
    } finally {
      if (verifyGuard.isLatest(seq)) {
        setVerifying(false);
      }
    }
  }, [bi, effectiveCanManage, verifyGuard, verifyInput]);

  const previewText = useMemo(() => {
    if (!generated) return '';
    if (generated.content.length <= PREVIEW_MAX_CHARS) {
      return generated.content;
    }
    return `${generated.content.slice(0, PREVIEW_MAX_CHARS)}\n\n... (${generated.content.length - PREVIEW_MAX_CHARS} ${bi('字符已折叠，请下载或复制完整包', 'characters truncated; download or copy full bundle')})`;
  }, [bi, generated]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={880}
      destroyOnHidden
      data-testid="compliance-evidence-export-modal"
      title={
        <Space size="small">
          <FileProtectOutlined aria-hidden="true" />
          <span>
            {bi('防篡改合规证据包导出与验签', 'Tamper-Evident Compliance Evidence Exporter')}
          </span>
        </Space>
      }
      footer={[
        <Button key="close" onClick={onClose} data-testid="compliance-modal-close-btn">
          {bi('关闭', 'Close')}
        </Button>,
      ]}
    >
      <div className="acf-cc-section">
        {!effectiveCanManage ? (
          <Alert
            type="warning"
            showIcon
            icon={<LockOutlined />}
            data-testid="compliance-admin-only-alert"
            title={bi('需要管理员权限', 'Administrator privileges required')}
            description={bi(
              '生成与校验合规证据包为管理员专属操作，当前账号处于只读状态。',
              'Generating and verifying tamper-evident compliance evidence bundles is restricted to ADMIN users. Your account is currently read-only.',
            )}
          />
        ) : null}

        <Tabs
          activeKey={activeTab}
          onChange={(key) => setActiveTab(key as ModalTabKey)}
          items={[
            {
              key: 'generate',
              label: (
                <Space size={6}>
                  <AuditOutlined aria-hidden="true" />
                  <span>{bi('生成证据包', 'Generate Bundle')}</span>
                </Space>
              ),
              children: (
                <div className="acf-cc-section" data-testid="compliance-generate-tab">
                  <div className="acf-cc-toolbar">
                    <div className="acf-cc-field-group">
                      <span className="acf-cc-field-label">
                        {bi('合规框架', 'Compliance Framework')}
                      </span>
                      <Segmented
                        value={framework}
                        data-testid="compliance-framework-segmented"
                        onChange={(v) => setFramework(v as ComplianceFramework)}
                        options={[
                          { label: 'SOC2', value: 'soc2' },
                          { label: 'ISO-27001', value: 'iso27001' },
                          { label: bi('通用 (General)', 'General'), value: 'general' },
                        ]}
                      />
                    </div>

                    <div className="acf-cc-field-group">
                      <span className="acf-cc-field-label">
                        {bi('时间范围', 'Date Range')}
                      </span>
                      <Segmented
                        value={rangePreset}
                        data-testid="compliance-range-segmented"
                        onChange={(v) => setRangePreset(v as ComplianceRangePreset)}
                        options={[
                          { label: bi('近 7 天', '7d'), value: '7d' },
                          { label: bi('近 30 天', '30d'), value: '30d' },
                          { label: bi('近 90 天', '90d'), value: '90d' },
                        ]}
                      />
                    </div>

                    <div className="acf-cc-field-group">
                      <span className="acf-cc-field-label">
                        {bi('导出格式', 'Format')}
                      </span>
                      <Segmented
                        value={format}
                        data-testid="compliance-format-segmented"
                        onChange={(v) => setFormat(v as ComplianceExportFormat)}
                        options={[
                          { label: 'JSON', value: 'json' },
                          { label: 'Markdown', value: 'markdown' },
                        ]}
                      />
                    </div>

                    <Button
                      type="primary"
                      icon={<SafetyCertificateOutlined />}
                      loading={generating}
                      disabled={!effectiveCanManage}
                      data-testid="compliance-generate-btn"
                      onClick={() => void handleGenerate()}
                    >
                      {bi('生成合规证据包', 'Generate Evidence Bundle')}
                    </Button>
                  </div>

                  {generated ? (
                    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                      <div
                        className="acf-ce-chain-banner"
                        data-testid="compliance-chain-head-banner"
                      >
                        <div className="acf-ce-chain-meta">
                          <span className="acf-ce-chain-title">
                            <SafetyCertificateOutlined aria-hidden="true" />
                            <span>
                              {bi('链头防篡改摘要 (chainHeadSha256)', 'Tamper-Evident Chain Head (chainHeadSha256)')}
                            </span>
                            <Tag color="blue">{generated.chainAlgorithm}</Tag>
                            <Tag color="success">{bi('敏感字段已脱敏', 'Scrubbed & Redacted')}</Tag>
                          </span>
                          <code
                            className="acf-ce-hash-chip"
                            data-testid="compliance-chain-head-sha256"
                          >
                            {generated.chainHeadSha256}
                          </code>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {bi('记录数', 'Records')}:{' '}
                            <strong className="acf-cc-mono">{generated.recordCount}</strong>
                            {' · '}
                            {bi('窗口', 'Window')}: {formatDateTime(generated.from)} ~{' '}
                            {formatDateTime(generated.to)}
                            {' · '}
                            {bi('生成于', 'Generated')}: {formatDateTime(generated.generatedAt)}
                          </Text>
                        </div>
                        <Space wrap size="small">
                          <Tooltip title={bi('复制链头 SHA-256', 'Copy chain head SHA-256')}>
                            <Button
                              size="small"
                              icon={<CopyOutlined />}
                              data-testid="compliance-copy-hash-btn"
                              onClick={() => void handleCopyHash(generated.chainHeadSha256)}
                            >
                              {shortenSha256(generated.chainHeadSha256)}
                            </Button>
                          </Tooltip>
                        </Space>
                      </div>

                      {generated.truncated || generated.degradedSources.length > 0 ? (
                        <Alert
                          type="warning"
                          showIcon
                          data-testid="compliance-degraded-alert"
                          title={bi('导出完整性提示', 'Export Completeness Notice')}
                          description={
                            <Space orientation="vertical" size={4}>
                              {generated.truncated ? (
                                <span>
                                  {bi(
                                    '该时间窗口记录超过单次上限，结果已按上限截断；建议缩短时间范围分批导出。',
                                    'Records in this window exceeded the per-export limit and were truncated. Consider exporting smaller date ranges.',
                                  )}
                                </span>
                              ) : null}
                              {generated.degradedSources.length > 0 ? (
                                <span>
                                  {bi('降级数据源：', 'Degraded sources: ')}
                                  {generated.degradedSources.join(', ')}
                                </span>
                              ) : null}
                            </Space>
                          }
                        />
                      ) : null}

                      <div
                        className="acf-ce-pillar-grid"
                        data-testid="compliance-pillars-grid"
                      >
                        {COMPLIANCE_PILLAR_KEYS.map((pillarKey) => {
                          const summary = generated.controlSummary[pillarKey];
                          return (
                            <div
                              key={pillarKey}
                              className="acf-ce-pillar-card"
                              data-testid={`compliance-pillar-${pillarKey}`}
                            >
                              <span className="acf-ce-pillar-label">
                                {pillarTitle(pillarKey)}
                              </span>
                              <span className="acf-ce-pillar-count">
                                {summary?.count ?? 0}
                              </span>
                              <span className="acf-ce-pillar-key">{pillarKey}</span>
                              {summary && summary.controlRefs.length > 0 ? (
                                <Space size={4} wrap style={{ marginTop: 2 }}>
                                  {summary.controlRefs.slice(0, 4).map((ref) => (
                                    <Tag key={ref} style={{ marginInlineEnd: 0 }}>
                                      {ref}
                                    </Tag>
                                  ))}
                                </Space>
                              ) : null}
                              {summary && summary.failureOrDeniedCount > 0 ? (
                                <Text type="danger" style={{ fontSize: 12 }}>
                                  {bi('失败/拦截', 'Failed/Denied')}:{' '}
                                  <span className="acf-cc-mono">
                                    {summary.failureOrDeniedCount}
                                  </span>
                                </Text>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>

                      <div className="acf-ce-preview-box">
                        <div className="acf-ce-preview-header">
                          <Space size="small" wrap>
                            <Text strong>
                              {bi('脱敏证据预览', 'Redacted Evidence Preview')}
                            </Text>
                            <Tag>{generated.filename}</Tag>
                            <Tag color="geekblue">{generated.format.toUpperCase()}</Tag>
                          </Space>
                          <Space size="small" wrap>
                            <Button
                              size="small"
                              icon={<CopyOutlined />}
                              data-testid="compliance-copy-bundle-btn"
                              onClick={() => void handleCopyBundle()}
                            >
                              {bi('复制内容', 'Copy Bundle')}
                            </Button>
                            <Button
                              size="small"
                              type="primary"
                              icon={<DownloadOutlined />}
                              data-testid="compliance-download-bundle-btn"
                              onClick={handleDownloadBundle}
                            >
                              {bi('下载证据包', 'Download Bundle')}
                            </Button>
                            <Button
                              size="small"
                              icon={<SendOutlined />}
                              data-testid="compliance-send-to-verify-btn"
                              onClick={handleSendToVerify}
                            >
                              {bi('送去验签', 'Verify Chain')}
                            </Button>
                          </Space>
                        </div>
                        <pre
                          className="acf-ce-preview-pre"
                          data-testid="compliance-redacted-preview"
                        >
                          {previewText}
                        </pre>
                      </div>
                    </Space>
                  ) : (
                    <Alert
                      type="info"
                      showIcon
                      title={bi('一键生成可独立核验的合规证据包', 'Generate a self-verifiable compliance evidence dossier')}
                      description={bi(
                        '证据包会自动归类四大审计控制域，剔除密钥与个人敏感数据，并按确定性 SHA-256 哈希链逐条串联。',
                        'Bundles classify events across 4 governance control pillars, redact credentials and PII, and link every record in a deterministic SHA-256 hash chain.',
                      )}
                    />
                  )}
                </div>
              ),
            },
            {
              key: 'verify',
              label: (
                <Space size={6}>
                  <SafetyCertificateOutlined aria-hidden="true" />
                  <span>{bi('校验链完整性', 'Verify Chain Integrity')}</span>
                </Space>
              ),
              children: (
                <div className="acf-cc-section" data-testid="compliance-verify-tab">
                  <Space wrap size="small">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="acf-ce-file-input"
                      data-testid="compliance-verify-file-input"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        void handleUploadFile(file);
                        e.target.value = '';
                      }}
                    />
                    <Button
                      icon={<UploadOutlined />}
                      data-testid="compliance-verify-upload-btn"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {bi('上传 JSON 证据包', 'Upload JSON Bundle')}
                    </Button>
                    {generated ? (
                      <Button
                        icon={<FileProtectOutlined />}
                        data-testid="compliance-verify-load-generated-btn"
                        onClick={handleSendToVerify}
                      >
                        {bi('载入刚生成的证据包', 'Load Last Generated Bundle')}
                      </Button>
                    ) : null}
                    <Button
                      icon={<ClearOutlined />}
                      disabled={!verifyInput && !verifyResult}
                      onClick={() => {
                        setVerifyInput('');
                        setVerifyParseError(null);
                        setVerifyResult(null);
                      }}
                    >
                      {bi('清空', 'Clear')}
                    </Button>
                  </Space>

                  <Input.TextArea
                    rows={7}
                    value={verifyInput}
                    data-testid="compliance-verify-textarea"
                    onChange={(e) => {
                      setVerifyInput(e.target.value);
                      if (verifyParseError) setVerifyParseError(null);
                    }}
                    placeholder={bi(
                      '在此粘贴导出的合规证据包 JSON（包含 chainHeadSha256 与 records 数组）...',
                      'Paste an exported compliance evidence JSON bundle containing chainHeadSha256 and records...',
                    )}
                    className="acf-cc-mono"
                  />

                  {verifyParseError ? (
                    <Alert
                      type="error"
                      showIcon
                      data-testid="compliance-verify-parse-error"
                      title={verifyParseError}
                    />
                  ) : null}

                  <div>
                    <Button
                      type="primary"
                      icon={<SafetyCertificateOutlined />}
                      loading={verifying}
                      disabled={!effectiveCanManage || !verifyInput.trim()}
                      data-testid="compliance-verify-submit-btn"
                      onClick={() => void handleVerify()}
                    >
                      {bi('校验 SHA-256 哈希链完整性', 'Verify SHA-256 Chain Integrity')}
                    </Button>
                  </div>

                  {verifyResult ? (
                    verifyResult.valid ? (
                      <Space
                        orientation="vertical"
                        size="middle"
                        style={{ width: '100%' }}
                        data-testid="compliance-verify-pass"
                      >
                        <div className="acf-ce-verify-badge acf-ce-verify-badge--ok">
                          <Space size="small">
                            <CheckCircleOutlined style={{ fontSize: 18 }} />
                            <strong>
                              {bi('防篡改校验通过 (Tamper-Free Verified)', 'Tamper-Free Verified')}
                            </strong>
                          </Space>
                          <Tag color="success" icon={<CheckCircleOutlined />}>
                            {bi(
                              `已核验 ${verifyResult.verifiedCount} / ${verifyResult.totalRecords} 条`,
                              `Verified ${verifyResult.verifiedCount} / ${verifyResult.totalRecords}`,
                            )}
                          </Tag>
                        </div>

                        <Alert
                          type="success"
                          showIcon
                          title={bi('所有证据记录哈希链完整且未被篡改', 'All evidence records passed cryptographic chain verification')}
                          description={verifyResult.message}
                        />

                        <Descriptions
                          size="small"
                          bordered
                          column={1}
                          items={[
                            {
                              key: 'algorithm',
                              label: bi('校验算法与创世锚点', 'Algorithm & Genesis'),
                              children: (
                                <span className="acf-cc-mono">
                                  {verifyResult.chainAlgorithm} · {verifyResult.genesis}
                                </span>
                              ),
                            },
                            {
                              key: 'head',
                              label: bi('链头 SHA-256 根哈希', 'Computed Chain Head SHA-256'),
                              children: (
                                <code className="acf-ce-hash-chip">
                                  {verifyResult.computedChainHeadSha256}
                                </code>
                              ),
                            },
                          ]}
                        />
                      </Space>
                    ) : (
                      <Space
                        orientation="vertical"
                        size="middle"
                        style={{ width: '100%' }}
                        data-testid="compliance-verify-fail"
                      >
                        <div className="acf-ce-verify-badge acf-ce-verify-badge--fail">
                          <Space size="small">
                            <CloseCircleOutlined style={{ fontSize: 18 }} />
                            <strong>
                              {bi('检测到哈希链异常 / 疑似篡改', 'Chain Integrity Mismatch Detected')}
                            </strong>
                          </Space>
                          {typeof verifyResult.firstMismatchIndex === 'number' ? (
                            <Tag
                              color="error"
                              icon={<WarningOutlined />}
                              data-testid="compliance-mismatch-index-tag"
                            >
                              {bi(
                                `首个失配索引 #${verifyResult.firstMismatchIndex}`,
                                `Mismatch Index #${verifyResult.firstMismatchIndex}`,
                              )}
                            </Tag>
                          ) : null}
                        </div>

                        <Alert
                          type="error"
                          showIcon
                          title={verifyReasonLabel(verifyResult.reason)}
                          description={
                            <Space orientation="vertical" size={4}>
                              <span>{verifyResult.message}</span>
                              {typeof verifyResult.firstMismatchIndex === 'number' ? (
                                <span className="acf-cc-mono">
                                  {bi('首个失配记录索引', 'First Mismatch Index')}:{' '}
                                  {verifyResult.firstMismatchIndex} ({bi('已通过', 'Verified')}{' '}
                                  {verifyResult.verifiedCount} / {verifyResult.totalRecords})
                                </span>
                              ) : null}
                            </Space>
                          }
                        />

                        <div className="acf-ce-hash-compare">
                          <div className="acf-ce-hash-panel">
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              {bi('期望哈希 (Expected)', 'Expected Hash')}
                            </Text>
                            <code
                              className="acf-ce-hash-chip"
                              data-testid="compliance-expected-hash"
                            >
                              {verifyResult.expectedHash ?? verifyResult.expectedChainHeadSha256}
                            </code>
                          </div>
                          <div className="acf-ce-hash-panel acf-ce-hash-panel--mismatch">
                            <Text type="danger" style={{ fontSize: 12 }}>
                              {bi('实际计算哈希 (Actual)', 'Actual Hash')}
                            </Text>
                            <code
                              className="acf-ce-hash-chip"
                              data-testid="compliance-actual-hash"
                            >
                              {verifyResult.actualHash ?? verifyResult.computedChainHeadSha256}
                            </code>
                          </div>
                        </div>
                      </Space>
                    )
                  ) : null}
                </div>
              ),
            },
          ]}
        />
      </div>
    </Modal>
  );
}

export default ComplianceEvidenceExportModal;
