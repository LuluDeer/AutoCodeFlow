// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 959 > 900、PromotionBundleDetailDrawer@L88 函数体 929 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Descriptions,
  Drawer,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DiffOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
} from '@ant-design/icons';

import {
  applyPromotionBundle,
  approvePromotionBundle,
  exportPromotionBundle,
  getPromotionBundle,
  preflightPromotionBundle,
  rejectPromotionBundle,
  rollbackPromotionBundle,
  submitPromotionBundle,
} from '../../api/envPromotion';
import StateError from '../../components/StateError';
import { useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import type { EnvPromotionCopy } from './locales';
import PreflightReportView from './PreflightReportView';
import {
  AssetTypeTag,
  BundleStatusTag,
  DualControlBadge,
  EnvRoutePill,
  Sha256Badge,
} from './PromotionBadges';
import {
  PROMOTION_ENVIRONMENTS,
  type PreflightReport,
  type PromotionBundleDetail,
  type PromotionEnvironment,
} from './types';
import {
  downloadPromotionEnvelopeJson,
  formatBundleBytes,
  isSameActorAsCreator,
} from './utils';

const { Text } = Typography;

interface PromotionBundleDetailDrawerProps {
  bundleId: string | null;
  cachedDetail?: PromotionBundleDetail | null;
  copy: EnvPromotionCopy;
  onClose: () => void;
  onBundleUpdated: (updated: PromotionBundleDetail) => void;
}

type ActiveModalKind = 'approve' | 'reject' | 'apply' | 'rollback' | null;

export default function PromotionBundleDetailDrawer({
  bundleId,
  cachedDetail,
  copy,
  onClose,
  onBundleUpdated,
}: PromotionBundleDetailDrawerProps) {
  const currentUser = useAuthStore((s) => s.user);

  const [detail, setDetail] = useState<PromotionBundleDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [activeTab, setActiveTab] = useState<string>('manifest');
  const [preflightOverrideEnv, setPreflightOverrideEnv] = useState<
    PromotionEnvironment | undefined
  >(undefined);
  const [livePreflight, setLivePreflight] = useState<PreflightReport | null>(null);

  const [runningPreflight, setRunningPreflight] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  // Lifecycle action dialog states
  const [activeModal, setActiveModal] = useState<ActiveModalKind>(null);
  const [approveComment, setApproveComment] = useState('');
  const [approveEnforceSod, setApproveEnforceSod] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [applyForce, setApplyForce] = useState(false);
  const [applyComment, setApplyComment] = useState('');
  const [rollbackReason, setRollbackReason] = useState('');

  const loadDetail = useCallback(async (id: string, signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await getPromotionBundle(id, signal);
      if (signal?.aborted) return;
      setDetail(res);
      setLivePreflight(res.preflightJson ?? null);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setError(err);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!bundleId) {
      setDetail(null);
      setLivePreflight(null);
      setError(null);
      setActiveModal(null);
      return;
    }
    setActiveTab('manifest');
    setPreflightOverrideEnv(undefined);
    setLivePreflight(null);
    setError(null);
  }, [bundleId]);

  useEffect(() => {
    if (!bundleId) return;

    if (cachedDetail && cachedDetail.id === bundleId) {
      setDetail(cachedDetail);
      if (cachedDetail.preflightJson != null) {
        setLivePreflight(cachedDetail.preflightJson);
      }
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    void loadDetail(bundleId, controller.signal);
    return () => controller.abort();
  }, [bundleId, cachedDetail, loadDetail]);

  const handleCopyId = async (id: string) => {
    const ok = await copyText(id);
    if (ok) message.success(copy.toast.copiedId);
    else message.error(copy.toast.copyFailed);
  };

  const handleExport = async () => {
    if (!detail) return;
    setExporting(true);
    try {
      const envelope = await exportPromotionBundle(detail.id);
      const filename = downloadPromotionEnvelopeJson(envelope);
      message.success(copy.toast.exportedFile(filename));
    } catch (err: unknown) {
      showApiError(err, copy.toast.exportFailed);
    } finally {
      setExporting(false);
    }
  };

  const handleRunPreflight = async () => {
    if (!detail) return;
    setRunningPreflight(true);
    try {
      const report = await preflightPromotionBundle(
        detail.id,
        preflightOverrideEnv ? { targetEnv: preflightOverrideEnv } : {},
      );
      setLivePreflight(report);
      setActiveTab('preflight');
      message.success(copy.toast.preflightSuccess);
    } catch (err: unknown) {
      showApiError(err, copy.toast.preflightFailed);
    } finally {
      setRunningPreflight(false);
    }
  };

  const handleSubmitForApproval = async () => {
    if (!detail) return;
    setActionLoading(true);
    try {
      const updated = await submitPromotionBundle(detail.id);
      setDetail(updated);
      onBundleUpdated(updated);
      message.success(copy.toast.submittedSuccess);
    } catch (err: unknown) {
      showApiError(err, copy.toast.submitFailed);
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmApprove = async () => {
    if (!detail) return;
    setActionLoading(true);
    try {
      const updated = await approvePromotionBundle(detail.id, {
        ...(approveComment.trim() ? { comment: approveComment.trim() } : {}),
        ...(approveEnforceSod ? { enforceSeparationOfDuties: true } : {}),
      });
      setDetail(updated);
      onBundleUpdated(updated);
      setActiveModal(null);
      setApproveComment('');
      setApproveEnforceSod(false);
      message.success(copy.toast.approvedSuccess);
    } catch (err: unknown) {
      showApiError(err, copy.toast.approveFailed);
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmReject = async () => {
    if (!detail) return;
    const trimmed = rejectReason.trim();
    if (!trimmed) {
      message.warning(copy.detailDrawer.rejectReasonRequired);
      return;
    }
    setActionLoading(true);
    try {
      const updated = await rejectPromotionBundle(detail.id, { reason: trimmed });
      setDetail(updated);
      onBundleUpdated(updated);
      setActiveModal(null);
      setRejectReason('');
      message.success(copy.toast.rejectedSuccess);
    } catch (err: unknown) {
      showApiError(err, copy.toast.rejectFailed);
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmApply = async () => {
    if (!detail) return;
    setActionLoading(true);
    try {
      const res = await applyPromotionBundle(detail.id, {
        force: applyForce,
        ...(applyComment.trim() ? { comment: applyComment.trim() } : {}),
      });
      setDetail(res.bundle);
      setLivePreflight(res.preflight);
      onBundleUpdated(res.bundle);
      setActiveModal(null);
      setApplyForce(false);
      setApplyComment('');
      setActiveTab('audit');
      message.success(
        copy.toast.appliedSuccess(
          res.applyResult.createdCount,
          res.applyResult.updatedCount,
        ),
      );
    } catch (err: unknown) {
      showApiError(err, copy.toast.applyFailed);
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!detail) return;
    setActionLoading(true);
    try {
      const res = await rollbackPromotionBundle(detail.id, {
        ...(rollbackReason.trim() ? { reason: rollbackReason.trim() } : {}),
      });
      setDetail(res.bundle);
      onBundleUpdated(res.bundle);
      setActiveModal(null);
      setRollbackReason('');
      setActiveTab('audit');
      message.success(
        copy.toast.rolledBackSuccess(
          res.rollbackResult.restoredCount,
          res.rollbackResult.revertedCreateCount,
        ),
      );
    } catch (err: unknown) {
      showApiError(err, copy.toast.rollbackFailed);
    } finally {
      setActionLoading(false);
    }
  };

  const isCreator = detail ? isSameActorAsCreator(detail.createdBy, currentUser) : false;
  const selfApprovalBlocked = Boolean(
    detail && isCreator && (detail.requireDualControl || approveEnforceSod),
  );

  const canSubmit = detail?.status === 'draft' && detail.integrityValid;
  const canApprove =
    (detail?.status === 'draft' || detail?.status === 'pending_approval') &&
    detail.integrityValid;
  const canReject =
    detail?.status === 'draft' ||
    detail?.status === 'pending_approval' ||
    detail?.status === 'approved';
  const canApply = detail?.status === 'approved' && detail.integrityValid;
  const canRollback =
    detail?.status === 'applied' && Boolean(detail.rollbackSnapshotJson);

  const renderManifestTab = () => {
    if (!detail) return null;
    const manifest = detail.bundleJson;
    const summary = manifest?.summary;

    return (
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        {summary ? (
          <Alert
            type="info"
            showIcon
            title={copy.detailDrawer.manifestSummaryStrip(
              summary.totalItems,
              summary.strippedSecretCount,
              summary.credentialRefCount,
            )}
          />
        ) : null}

        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          {(manifest?.items ?? []).map((item, idx) => (
            <div
              key={`${item.assetType}-${item.sourceId}-${idx}`}
              className="acf-promo-manifest-item"
            >
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                <Space wrap size={6} align="center">
                  <AssetTypeTag assetType={item.assetType} copy={copy} />
                  <Text strong>{item.displayName}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    naturalKey: <Text code>{item.naturalKey}</Text>
                  </Text>
                </Space>

                {item.credentialRefs.length > 0 ? (
                  <Space wrap size={4} align="center">
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.detailDrawer.credentialRefsLabel}:
                    </Text>
                    {item.credentialRefs.map((ref) => (
                      <Tag key={ref} color="gold" style={{ marginInlineEnd: 0 }}>
                        {ref}
                      </Tag>
                    ))}
                  </Space>
                ) : null}

                {item.dependencyRefs.length > 0 ? (
                  <Space wrap size={4} align="center">
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.detailDrawer.dependencyRefsLabel}:
                    </Text>
                    {item.dependencyRefs.map((dep, dIdx) => (
                      <Tag key={`${dep.kind}-${dep.ref}-${dIdx}`} style={{ marginInlineEnd: 0 }}>
                        {copy.dependencyKind[dep.kind] ?? dep.kind}: {dep.ref}
                      </Tag>
                    ))}
                  </Space>
                ) : null}

                {item.strippedSecretFields.length > 0 ? (
                  <Space wrap size={4} align="center">
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.detailDrawer.strippedSecretsLabel}:
                    </Text>
                    {item.strippedSecretFields.map((path) => (
                      <Tag key={path} color="green" style={{ marginInlineEnd: 0 }}>
                        {path}
                      </Tag>
                    ))}
                  </Space>
                ) : null}

                <Collapse
                  size="small"
                  ghost
                  items={[
                    {
                      key: 'def',
                      label: (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.detailDrawer.definitionPreviewLabel}
                        </Text>
                      ),
                      children: (
                        <pre className="acf-promo-json-pre">
                          {JSON.stringify(item.definition, null, 2)}
                        </pre>
                      ),
                    },
                  ]}
                />
              </Space>
            </div>
          ))}
        </Space>
      </Space>
    );
  };

  const renderPreflightTab = () => {
    if (!detail) return null;
    return (
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Space wrap size="small">
          <Select<PromotionEnvironment>
            allowClear
            size="small"
            style={{ width: 220 }}
            placeholder={copy.detailDrawer.preflightOverridePlaceholder}
            value={preflightOverrideEnv}
            options={PROMOTION_ENVIRONMENTS.map((env) => ({
              value: env,
              label: copy.env[env],
            }))}
            onChange={setPreflightOverrideEnv}
          />
          <Button
            size="small"
            type="primary"
            ghost
            icon={<DiffOutlined />}
            loading={runningPreflight}
            data-testid="env-promotion-drawer-run-preflight"
            onClick={() => void handleRunPreflight()}
          >
            {copy.actions.runPreflight}
          </Button>
        </Space>

        {livePreflight ? (
          <PreflightReportView
            report={livePreflight}
            copy={copy}
            testId="env-promotion-drawer-preflight-view"
          />
        ) : (
          <Alert type="info" showIcon title={copy.detailDrawer.preflightEmpty} />
        )}
      </Space>
    );
  };

  const renderAuditTab = () => {
    if (!detail) return null;
    const applyRes = detail.applyResultJson;
    const rollbackRes = detail.rollbackResultJson;

    if (!applyRes && !rollbackRes && !detail.rollbackSnapshotJson) {
      return (
        <Alert type="info" showIcon title={copy.detailDrawer.noExecutionAuditYet} />
      );
    }

    return (
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Alert
          type={detail.rollbackSnapshotJson ? 'success' : 'warning'}
          showIcon
          title={
            detail.rollbackSnapshotJson
              ? copy.detailDrawer.rollbackSnapshotReady
              : copy.detailDrawer.rollbackSnapshotMissing
          }
        />

        {applyRes ? (
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Text strong>{copy.detailDrawer.applyResultTitle}</Text>
            <Descriptions size="small" bordered column={{ xs: 1, sm: 3 }}>
              <Descriptions.Item label={copy.preflight.summaryToCreate}>
                {applyRes.createdCount}
              </Descriptions.Item>
              <Descriptions.Item label={copy.preflight.summaryToUpdate}>
                {applyRes.updatedCount}
              </Descriptions.Item>
              <Descriptions.Item label={copy.preflight.summaryUnchanged}>
                {applyRes.unchangedCount}
              </Descriptions.Item>
            </Descriptions>
            {applyRes.warnings.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                title={applyRes.warnings.join(' · ')}
              />
            ) : null}
            <pre className="acf-promo-json-pre">
              {JSON.stringify(applyRes.items, null, 2)}
            </pre>
          </Space>
        ) : null}

        {rollbackRes ? (
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Text strong>{copy.detailDrawer.rollbackResultTitle}</Text>
            <Descriptions size="small" bordered column={{ xs: 1, sm: 3 }}>
              <Descriptions.Item label="Restored">
                {rollbackRes.restoredCount}
              </Descriptions.Item>
              <Descriptions.Item label="Reverted Created">
                {rollbackRes.revertedCreateCount}
              </Descriptions.Item>
              <Descriptions.Item label="No-op">
                {rollbackRes.noopCount}
              </Descriptions.Item>
            </Descriptions>
            <pre className="acf-promo-json-pre">
              {JSON.stringify(rollbackRes.items, null, 2)}
            </pre>
          </Space>
        ) : null}
      </Space>
    );
  };

  return (
    <>
      <Drawer
        open={Boolean(bundleId)}
        size="large"
        destroyOnHidden
        onClose={onClose}
        title={detail ? detail.title : copy.detailDrawer.titleFallback}
        extra={
          detail ? (
            <Space wrap size="small">
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void loadDetail(detail.id)}
              >
                {copy.actions.refresh}
              </Button>
              <Button
                size="small"
                icon={<DiffOutlined />}
                loading={runningPreflight}
                data-testid="env-promotion-drawer-header-preflight"
                onClick={() => void handleRunPreflight()}
              >
                {copy.actions.runPreflight}
              </Button>
              <Button
                size="small"
                icon={<DownloadOutlined />}
                loading={exporting}
                disabled={!detail.integrityValid}
                data-testid="env-promotion-drawer-export"
                onClick={() => void handleExport()}
              >
                {copy.actions.exportJson}
              </Button>
            </Space>
          ) : null
        }
        footer={
          detail ? (
            <div className="acf-promo-action-bar" data-testid="env-promotion-drawer-footer">
              <Space size="small">
                <BundleStatusTag status={detail.status} copy={copy} />
                <DualControlBadge
                  requireDualControl={detail.requireDualControl}
                  copy={copy}
                />
              </Space>

              <Space wrap size="small">
                {canSubmit ? (
                  <Button
                    icon={<SendOutlined />}
                    loading={actionLoading}
                    data-testid="env-promotion-action-submit"
                    onClick={() => void handleSubmitForApproval()}
                  >
                    {copy.actions.submitApproval}
                  </Button>
                ) : null}

                {canApprove ? (
                  <Button
                    type="primary"
                    icon={<CheckCircleOutlined />}
                    loading={actionLoading}
                    disabled={Boolean(detail.requireDualControl && isCreator)}
                    data-testid="env-promotion-action-approve"
                    onClick={() => setActiveModal('approve')}
                  >
                    {copy.actions.approve}
                  </Button>
                ) : null}

                {canReject ? (
                  <Button
                    danger
                    icon={<CloseCircleOutlined />}
                    loading={actionLoading}
                    data-testid="env-promotion-action-reject"
                    onClick={() => setActiveModal('reject')}
                  >
                    {copy.actions.reject}
                  </Button>
                ) : null}

                {canApply ? (
                  <Button
                    type="primary"
                    icon={<PlayCircleOutlined />}
                    loading={actionLoading}
                    data-testid="env-promotion-action-apply"
                    onClick={() => setActiveModal('apply')}
                  >
                    {copy.actions.apply}
                  </Button>
                ) : null}

                {canRollback ? (
                  <Button
                    danger
                    icon={<RollbackOutlined />}
                    loading={actionLoading}
                    data-testid="env-promotion-action-rollback"
                    onClick={() => setActiveModal('rollback')}
                  >
                    {copy.actions.rollback}
                  </Button>
                ) : null}
              </Space>
            </div>
          ) : null
        }
      >
        {loading && !detail ? (
          <div style={{ padding: '48px 0', textAlign: 'center' }}>
            <Spin />
          </div>
        ) : error ? (
          <StateError
            error={error}
            title={copy.detailDrawer.loadFailed}
            onRetry={() => {
              if (bundleId) void loadDetail(bundleId);
            }}
          />
        ) : detail ? (
          <Space
            orientation="vertical"
            size="middle"
            style={{ width: '100%' }}
            data-testid="env-promotion-detail-drawer"
          >
            {/* Integrity Banner */}
            <Alert
              type={detail.integrityValid ? 'success' : 'error'}
              showIcon
              icon={
                detail.integrityValid ? (
                  <SafetyCertificateOutlined />
                ) : (
                  <ExclamationCircleOutlined />
                )
              }
              title={
                detail.integrityValid
                  ? copy.detailDrawer.integrityAlertValid
                  : copy.detailDrawer.integrityAlertInvalid
              }
              description={
                detail.integrityValid ? undefined : copy.detailDrawer.integrityAlertInvalidDesc
              }
            />

            {/* Separation of Duties Notice for pending/draft bundles */}
            {(detail.status === 'draft' || detail.status === 'pending_approval') &&
            detail.requireDualControl ? (
              <Alert
                type={isCreator ? 'warning' : 'info'}
                showIcon
                data-testid="env-promotion-sod-notice"
                title={copy.detailDrawer.sodNoticeTitle}
                description={
                  isCreator
                    ? copy.detailDrawer.sodNoticeSelfBlocked
                    : copy.detailDrawer.sodNoticeEnforced
                }
              />
            ) : null}

            {/* Terminal State Notices */}
            {detail.status === 'rejected' ? (
              <Alert
                type="error"
                showIcon
                title={copy.detailDrawer.terminalRejectedBanner}
                description={detail.rejectionReason ?? undefined}
              />
            ) : null}

            {detail.status === 'rolled_back' ? (
              <Alert
                type="warning"
                showIcon
                title={copy.detailDrawer.terminalRolledBackBanner}
                description={detail.rollbackReason ?? undefined}
              />
            ) : null}

            {/* Metadata Descriptions */}
            <Descriptions
              size="small"
              bordered
              column={{ xs: 1, sm: 2 }}
              title={copy.detailDrawer.metaCardTitle}
            >
              <Descriptions.Item label={copy.detailDrawer.bundleId}>
                <Space size={4}>
                  <Text code style={{ fontSize: 12 }}>
                    {detail.id}
                  </Text>
                  <Button
                    type="text"
                    size="small"
                    icon={<CopyOutlined />}
                    aria-label={copy.actions.copyId}
                    onClick={() => void handleCopyId(detail.id)}
                  />
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={copy.detailDrawer.route}>
                <EnvRoutePill
                  sourceEnv={detail.sourceEnv}
                  targetEnv={detail.targetEnv}
                  copy={copy}
                />
              </Descriptions.Item>
              <Descriptions.Item label={copy.detailDrawer.sha256} span={2}>
                <Sha256Badge
                  hash={detail.contentHash}
                  integrityValid={detail.integrityValid}
                  copy={copy}
                  full
                />
              </Descriptions.Item>
              <Descriptions.Item label={copy.detailDrawer.schemaAndSize}>
                v{detail.schemaVersion} · {formatBundleBytes(detail.sizeBytes)} ·{' '}
                {copy.table.itemsCount(detail.itemCount)}
              </Descriptions.Item>
              <Descriptions.Item label={copy.detailDrawer.dualControl}>
                <DualControlBadge
                  requireDualControl={detail.requireDualControl}
                  copy={copy}
                />
              </Descriptions.Item>
              <Descriptions.Item label={copy.detailDrawer.changeNotes} span={2}>
                {detail.changeNotes || (
                  <Text type="secondary">{copy.detailDrawer.noChangeNotes}</Text>
                )}
              </Descriptions.Item>
            </Descriptions>

            {/* Governance Trail */}
            <Descriptions
              size="small"
              bordered
              column={{ xs: 1, sm: 2 }}
              title={copy.detailDrawer.governanceTitle}
            >
              <Descriptions.Item label={copy.detailDrawer.createdByAt}>
                {detail.createdByUsername || detail.createdBy} ·{' '}
                {formatDateTime(detail.createdAt)}
              </Descriptions.Item>
              {detail.approvedBy ? (
                <Descriptions.Item label={copy.detailDrawer.approvedByAt}>
                  {detail.approvedByUsername || detail.approvedBy} ·{' '}
                  {detail.approvedAt ? formatDateTime(detail.approvedAt) : '—'}
                  {detail.approvalComment ? ` (${detail.approvalComment})` : ''}
                </Descriptions.Item>
              ) : null}
              {detail.rejectedBy ? (
                <Descriptions.Item label={copy.detailDrawer.rejectedByAt}>
                  {detail.rejectedByUsername || detail.rejectedBy} ·{' '}
                  {detail.rejectedAt ? formatDateTime(detail.rejectedAt) : '—'}
                </Descriptions.Item>
              ) : null}
              {detail.appliedBy ? (
                <Descriptions.Item label={copy.detailDrawer.appliedByAt}>
                  {detail.appliedByUsername || detail.appliedBy} ·{' '}
                  {detail.appliedAt ? formatDateTime(detail.appliedAt) : '—'}
                </Descriptions.Item>
              ) : null}
              {detail.rolledBackBy ? (
                <Descriptions.Item label={copy.detailDrawer.rolledBackByAt}>
                  {detail.rolledBackByUsername || detail.rolledBackBy} ·{' '}
                  {detail.rolledBackAt ? formatDateTime(detail.rolledBackAt) : '—'}
                </Descriptions.Item>
              ) : null}
            </Descriptions>

            {/* Tabbed Details */}
            <Tabs
              activeKey={activeTab}
              onChange={setActiveTab}
              items={[
                {
                  key: 'manifest',
                  label: `${copy.detailDrawer.tabManifest} (${detail.itemCount})`,
                  children: renderManifestTab(),
                },
                {
                  key: 'preflight',
                  label: copy.detailDrawer.tabPreflight,
                  children: renderPreflightTab(),
                },
                {
                  key: 'audit',
                  label: copy.detailDrawer.tabAudit,
                  children: renderAuditTab(),
                },
              ]}
            />
          </Space>
        ) : null}
      </Drawer>

      {/* Approve Modal */}
      <Modal
        open={activeModal === 'approve'}
        destroyOnHidden
        title={copy.detailDrawer.approveModalTitle}
        okText={copy.actions.approve}
        cancelText={copy.actions.cancel}
        confirmLoading={actionLoading}
        okButtonProps={{ disabled: selfApprovalBlocked }}
        onCancel={() => setActiveModal(null)}
        onOk={() => void handleConfirmApprove()}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {selfApprovalBlocked ? (
            <Alert
              type="error"
              showIcon
              title={copy.detailDrawer.sodNoticeTitle}
              description={copy.detailDrawer.sodNoticeSelfBlocked}
            />
          ) : (
            <Alert
              type="info"
              showIcon
              title={copy.detailDrawer.sodNoticeTitle}
              description={copy.detailDrawer.sodNoticeEnforced}
            />
          )}
          <div>
            <Text style={{ display: 'block', marginBottom: 6 }}>
              {copy.detailDrawer.approveCommentLabel}
            </Text>
            <Input.TextArea
              rows={3}
              maxLength={1000}
              data-testid="env-promotion-approve-comment"
              placeholder={copy.detailDrawer.approveCommentPlaceholder}
              value={approveComment}
              onChange={(e) => setApproveComment(e.target.value)}
            />
          </div>
          {!detail?.requireDualControl ? (
            <Checkbox
              checked={approveEnforceSod}
              onChange={(e) => setApproveEnforceSod(e.target.checked)}
            >
              {copy.detailDrawer.approveEnforceSodLabel}
            </Checkbox>
          ) : null}
        </Space>
      </Modal>

      {/* Reject Modal */}
      <Modal
        open={activeModal === 'reject'}
        destroyOnHidden
        title={copy.detailDrawer.rejectModalTitle}
        okText={copy.actions.reject}
        cancelText={copy.actions.cancel}
        okButtonProps={{ danger: true, disabled: !rejectReason.trim() }}
        confirmLoading={actionLoading}
        onCancel={() => setActiveModal(null)}
        onOk={() => void handleConfirmReject()}
      >
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Text>{copy.detailDrawer.rejectReasonLabel}</Text>
          <Input.TextArea
            rows={3}
            maxLength={1000}
            data-testid="env-promotion-reject-reason"
            placeholder={copy.detailDrawer.rejectReasonPlaceholder}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
        </Space>
      </Modal>

      {/* Apply Confirmation Modal */}
      <Modal
        open={activeModal === 'apply'}
        destroyOnHidden
        title={copy.detailDrawer.applyModalTitle}
        okText={copy.actions.apply}
        cancelText={copy.actions.cancel}
        confirmLoading={actionLoading}
        onCancel={() => setActiveModal(null)}
        onOk={() => void handleConfirmApply()}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {detail ? (
            <Alert
              type={detail.targetEnv === 'prod' ? 'warning' : 'info'}
              showIcon
              title={copy.detailDrawer.applyModalWarning(detail.targetEnv)}
            />
          ) : null}

          <Space orientation="vertical" size={4}>
            <Space size="small" align="center">
              <Switch
                size="small"
                checked={applyForce}
                data-testid="env-promotion-apply-force"
                onChange={setApplyForce}
              />
              <Text style={{ fontSize: 13 }}>{copy.detailDrawer.applyForceLabel}</Text>
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.detailDrawer.applyForceHint}
            </Text>
          </Space>

          <div>
            <Text style={{ display: 'block', marginBottom: 6 }}>
              {copy.detailDrawer.applyCommentLabel}
            </Text>
            <Input.TextArea
              rows={2}
              maxLength={1000}
              data-testid="env-promotion-apply-comment"
              placeholder={copy.detailDrawer.applyCommentPlaceholder}
              value={applyComment}
              onChange={(e) => setApplyComment(e.target.value)}
            />
          </div>
        </Space>
      </Modal>

      {/* Rollback Safety Confirmation Modal */}
      <Modal
        open={activeModal === 'rollback'}
        destroyOnHidden
        title={copy.detailDrawer.rollbackModalTitle}
        okText={copy.actions.rollback}
        cancelText={copy.actions.cancel}
        okButtonProps={{ danger: true }}
        confirmLoading={actionLoading}
        onCancel={() => setActiveModal(null)}
        onOk={() => void handleConfirmRollback()}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Alert
            type="warning"
            showIcon
            title={copy.detailDrawer.rollbackModalWarning}
          />
          <div>
            <Text style={{ display: 'block', marginBottom: 6 }}>
              {copy.detailDrawer.rollbackReasonLabel}
            </Text>
            <Input.TextArea
              rows={3}
              maxLength={1000}
              data-testid="env-promotion-rollback-reason"
              placeholder={copy.detailDrawer.rollbackReasonPlaceholder}
              value={rollbackReason}
              onChange={(e) => setRollbackReason(e.target.value)}
            />
          </div>
        </Space>
      </Modal>
    </>
  );
}
