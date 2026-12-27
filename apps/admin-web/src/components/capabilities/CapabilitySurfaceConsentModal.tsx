// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1132 > 900、CapabilitySurfaceConsentModal@L131 函数体 1076 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Capability Surface Consent Modal (Wave 55 FE-10, pairs with BE-9 `/api/capabilities/surface`).
 *
 * Security governance gate displayed before upgrading or enabling a plugin / MCP / skill version:
 * 1. Capability Surface Diff (`POST /capabilities/surface/diff`) — added/removed tools,
 *    dangerous flags, outbound egress hosts, env secrets, filesystem scopes, hooks, and MCP servers.
 * 2. Static Code-Safety Scanner (`POST /capabilities/surface/scan`, ADMIN) — critical/high/medium/low
 *    findings with rule ID, file path, line number, and diagnostic message.
 * 3. Consent & Blocker Gating — requires explicit widening acknowledgment tied to `nextHash`,
 *    and blocks confirmation whenever critical code-safety findings exist (with optional
 *    high-friction ADMIN override checkbox).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Collapse,
  Divider,
  Empty,
  Input,
  Modal,
  Progress,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  EyeOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SecurityScanOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  CAPABILITY_SURFACE_DIMENSIONS,
  SURFACE_SCAN_MAX_FILES,
  SURFACE_SCAN_MAX_TOTAL_BYTES,
  diffCapabilitySurface,
  inspectCapabilitySurface,
  scanCapabilityCode,
  type CapabilityCodeSafetyScanResponse,
  type CapabilitySurfaceConsentConfirmResult,
  type CapabilitySurfaceDiffResponse,
  type CapabilitySurfaceDimensionKey,
  type CapabilitySurfaceInspectResponse,
  type CodeSafetyFinding,
  type CodeSafetyScanFileInput,
} from '../../api/capabilitySurface';
import StateError from '../StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import {
  codeSafetyRuleLabel,
  codeSafetySeverityLabel,
  codeSafetySeverityTagColor,
  countFindingsBySeverity,
  countSurfaceItems,
  isHighRiskDimension,
  shortSurfaceHash,
  surfaceDimensionLabel,
  surfaceRiskLabel,
  surfaceRiskTagColor,
} from './capabilitySurfaceTypes';

const { Text } = Typography;

export interface CapabilitySurfaceConsentModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: (
    result: CapabilitySurfaceConsentConfirmResult,
  ) => void | Promise<void>;
  /** Capability registry key (used for display and live surface inspect). */
  capabilityKey?: string;
  /** Human-readable capability name. */
  capabilityName?: string;
  currentVersion?: string;
  nextVersion?: string;
  /** Previous version manifest object for live `POST /capabilities/surface/diff`. */
  previousManifest?: Record<string, unknown>;
  /** Candidate next version manifest object for live `POST /capabilities/surface/diff`. */
  nextManifest?: Record<string, unknown>;
  /** Optional source files to scan via `POST /capabilities/surface/scan` (ADMIN). */
  filesToScan?: CodeSafetyScanFileInput[];
  /** Optional pre-fetched diff response (e.g., from a 409 widening consent gate). */
  initialDiff?: CapabilitySurfaceDiffResponse | null;
  /** Optional pre-fetched static code-safety scan result. */
  initialScan?: CapabilityCodeSafetyScanResponse | null;
  /**
   * When true (default), ADMIN users see an explicit high-friction override checkbox
   * to proceed despite critical code-safety findings. Non-ADMIN users can never override.
   */
  allowAdminCriticalOverride?: boolean;
  /** External confirm spinner state while caller finishes upgrade/enable mutation. */
  confirmLoading?: boolean;
}

function formatBytesKiB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

export function CapabilitySurfaceConsentModal({
  open,
  onCancel,
  onConfirm,
  capabilityKey,
  capabilityName,
  currentVersion,
  nextVersion,
  previousManifest,
  nextManifest,
  filesToScan,
  initialDiff = null,
  initialScan = null,
  allowAdminCriticalOverride = true,
  confirmLoading = false,
}: CapabilitySurfaceConsentModalProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [diffData, setDiffData] =
    useState<CapabilitySurfaceDiffResponse | null>(initialDiff);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<unknown>(null);

  const [scanData, setScanData] =
    useState<CapabilityCodeSafetyScanResponse | null>(initialScan);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<unknown>(null);

  const [inspectData, setInspectData] =
    useState<CapabilitySurfaceInspectResponse | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [manualCapabilityKey, setManualCapabilityKey] = useState(
    capabilityKey ?? '',
  );

  const [wideningAccepted, setWideningAccepted] = useState(false);
  const [adminOverrideAccepted, setAdminOverrideAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const diffGuard = useRaceGuard();
  const scanGuard = useRaceGuard();
  const inspectGuard = useRaceGuard();
  const diffAbortRef = useRef<AbortController | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const inspectAbortRef = useRef<AbortController | null>(null);

  const effectiveCapabilityKey = (capabilityKey ?? manualCapabilityKey).trim();

  const runDiff = useCallback(async () => {
    if (!previousManifest || !nextManifest) return;
    diffAbortRef.current?.abort();
    const controller = new AbortController();
    diffAbortRef.current = controller;
    const seq = diffGuard.next();

    setDiffLoading(true);
    setDiffError(null);
    try {
      const res = await diffCapabilitySurface(
        { previousManifest, nextManifest },
        controller.signal,
      );
      if (!diffGuard.isLatest(seq)) return;
      setDiffData(res);
    } catch (err) {
      if (controller.signal.aborted || !diffGuard.isLatest(seq)) return;
      setDiffError(err);
    } finally {
      if (diffGuard.isLatest(seq)) {
        setDiffLoading(false);
      }
    }
  }, [diffGuard, nextManifest, previousManifest]);

  const runScan = useCallback(async () => {
    if (!filesToScan || filesToScan.length === 0 || !isAdmin) return;
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    const seq = scanGuard.next();

    setScanLoading(true);
    setScanError(null);
    try {
      const res = await scanCapabilityCode(
        { files: filesToScan },
        controller.signal,
      );
      if (!scanGuard.isLatest(seq)) return;
      setScanData(res);
    } catch (err) {
      if (controller.signal.aborted || !scanGuard.isLatest(seq)) return;
      setScanError(err);
    } finally {
      if (scanGuard.isLatest(seq)) {
        setScanLoading(false);
      }
    }
  }, [filesToScan, isAdmin, scanGuard]);

  const handleInspectLive = useCallback(
    async (keyOverride?: string) => {
      const targetKey = (keyOverride ?? effectiveCapabilityKey).trim();
      if (!targetKey) return;
      inspectAbortRef.current?.abort();
      const controller = new AbortController();
      inspectAbortRef.current = controller;
      const seq = inspectGuard.next();

      setInspectLoading(true);
      try {
        const res = await inspectCapabilitySurface(
          targetKey,
          controller.signal,
        );
        if (controller.signal.aborted || !inspectGuard.isLatest(seq)) return;
        setInspectData(res);
      } catch (err) {
        if (controller.signal.aborted || !inspectGuard.isLatest(seq)) return;
        showApiError(
          err,
          bi('读取线上声明权限面失败', 'Failed to inspect live declared surface'),
        );
      } finally {
        if (inspectAbortRef.current === controller) {
          inspectAbortRef.current = null;
        }
        if (inspectGuard.isLatest(seq)) {
          setInspectLoading(false);
        }
      }
    },
    [bi, effectiveCapabilityKey, inspectGuard],
  );

  // Abort live-surface inspect and reset inspect state on close, unmount, or capabilityKey change
  useEffect(() => {
    inspectAbortRef.current?.abort();
    inspectAbortRef.current = null;
    inspectGuard.next();
    setInspectLoading(false);
    setInspectData(null);
    setManualCapabilityKey(open ? (capabilityKey ?? '') : '');
    return () => {
      inspectAbortRef.current?.abort();
      inspectAbortRef.current = null;
      inspectGuard.next();
    };
  }, [capabilityKey, inspectGuard, open]);

  useEffect(() => {
    if (!open) {
      diffAbortRef.current?.abort();
      scanAbortRef.current?.abort();
      inspectAbortRef.current?.abort();
      return;
    }

    setWideningAccepted(false);
    setAdminOverrideAccepted(false);

    if (initialDiff) {
      setDiffData(initialDiff);
      setDiffError(null);
    } else if (previousManifest && nextManifest) {
      setDiffData(null);
      void runDiff();
    } else {
      setDiffData(null);
      setDiffError(null);
    }

    if (initialScan) {
      setScanData(initialScan);
      setScanError(null);
    } else if (filesToScan && filesToScan.length > 0 && isAdmin) {
      setScanData(null);
      void runScan();
    } else {
      setScanData(null);
      setScanError(null);
    }

    return () => {
      diffAbortRef.current?.abort();
      scanAbortRef.current?.abort();
      inspectAbortRef.current?.abort();
    };
  }, [
    filesToScan,
    initialDiff,
    initialScan,
    isAdmin,
    nextManifest,
    open,
    previousManifest,
    runDiff,
    runScan,
  ]);

  const severityCounts = useMemo(
    () => countFindingsBySeverity(scanData?.findings ?? []),
    [scanData],
  );

  const criticalCount = severityCounts.critical;
  const hasCriticalBlocker = criticalCount > 0;
  const canUseAdminOverride =
    hasCriticalBlocker && allowAdminCriticalOverride && isAdmin;
  const requiresWideningAck = Boolean(
    diffData && (diffData.requiresConsent || diffData.hasWidening),
  );

  const totalAddedCount = useMemo(
    () => (diffData ? countSurfaceItems(diffData.added) : 0),
    [diffData],
  );
  const totalRemovedCount = useMemo(
    () => (diffData ? countSurfaceItems(diffData.removed) : 0),
    [diffData],
  );

  const confirmDisabled =
    diffLoading ||
    scanLoading ||
    submitting ||
    confirmLoading ||
    Boolean(diffError) ||
    (requiresWideningAck && !wideningAccepted) ||
    (hasCriticalBlocker && (!canUseAdminOverride || !adminOverrideAccepted));

  const handleConfirm = useCallback(async () => {
    if (confirmDisabled) return;
    setSubmitting(true);
    try {
      let resolvedDiff = diffData;
      const acceptedHash = diffData?.nextHash ?? '';
      if (
        previousManifest &&
        nextManifest &&
        acceptedHash &&
        requiresWideningAck
      ) {
        resolvedDiff = await diffCapabilitySurface({
          previousManifest,
          nextManifest,
          acceptedSurfaceHash: acceptedHash,
        });
        setDiffData(resolvedDiff);
      }

      await onConfirm({
        acceptedSurfaceHash: resolvedDiff?.nextHash ?? acceptedHash,
        riskLevel: resolvedDiff?.riskLevel ?? 'none',
        hasWidening: resolvedDiff?.hasWidening ?? false,
        adminOverrideUsed: hasCriticalBlocker && adminOverrideAccepted,
        diff: resolvedDiff,
        scan: scanData,
      });
    } catch (err) {
      showApiError(
        err,
        bi('提交能力权限面确认失败', 'Failed to confirm capability surface consent'),
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    adminOverrideAccepted,
    bi,
    confirmDisabled,
    diffData,
    hasCriticalBlocker,
    nextManifest,
    onConfirm,
    previousManifest,
    requiresWideningAck,
    scanData,
  ]);

  const findingsColumns: TableProps<CodeSafetyFinding>['columns'] = useMemo(
    () => [
      {
        title: bi('严重级别', 'Severity'),
        dataIndex: 'severity',
        key: 'severity',
        width: 110,
        render: (sev: CodeSafetyFinding['severity']) => (
          <Tag color={codeSafetySeverityTagColor(sev)}>
            {codeSafetySeverityLabel(sev, bi)}
          </Tag>
        ),
      },
      {
        title: bi('安全规则', 'Rule'),
        dataIndex: 'ruleId',
        key: 'ruleId',
        width: 220,
        render: (ruleId: CodeSafetyFinding['ruleId']) => (
          <Space orientation="vertical" size={0}>
            <Text strong style={{ fontSize: 'var(--acf-font-xs)' }}>
              {codeSafetyRuleLabel(ruleId, bi)}
            </Text>
            <Text
              type="secondary"
              style={{
                fontFamily: 'var(--acf-font-family-mono)',
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {ruleId}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('文件位置', 'Location'),
        key: 'location',
        width: 190,
        render: (_: unknown, row: CodeSafetyFinding) => (
          <Text
            style={{
              fontFamily: 'var(--acf-font-family-mono)',
              fontSize: 'var(--acf-font-xs)',
              wordBreak: 'break-all',
            }}
          >
            {row.line > 0 ? `${row.path}:${row.line}` : row.path}
          </Text>
        ),
      },
      {
        title: bi('告警详情', 'Diagnostic'),
        dataIndex: 'message',
        key: 'message',
        render: (msg: string) => (
          <Text style={{ fontSize: 'var(--acf-font-xs)' }}>{msg}</Text>
        ),
      },
    ],
    [bi],
  );

  const renderDimensionCard = (dim: CapabilitySurfaceDimensionKey) => {
    if (!diffData) return null;
    const addedItems = diffData.added[dim] ?? [];
    const removedItems = diffData.removed[dim] ?? [];
    if (addedItems.length === 0 && removedItems.length === 0) return null;

    const highRisk = isHighRiskDimension(dim) && addedItems.length > 0;
    return (
      <div
        key={dim}
        data-testid={`surface-diff-dim-${dim}`}
        style={{
          padding: 'var(--acf-space-3)',
          borderRadius: 'var(--acf-radius-sm)',
          border: `1px solid ${
            highRisk
              ? 'var(--acf-color-danger-border)'
              : 'var(--acf-color-border)'
          }`,
          background: highRisk
            ? 'var(--acf-color-danger-bg)'
            : 'var(--acf-color-surface-raised)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 'var(--acf-space-2)',
            gap: 'var(--acf-space-2)',
          }}
        >
          <Space size={6}>
            <Text strong style={{ fontSize: 'var(--acf-font-sm)' }}>
              {surfaceDimensionLabel(dim, bi)}
            </Text>
            {highRisk ? (
              <Tag color="error">
                {bi('高敏扩展', 'Escalated')}
              </Tag>
            ) : null}
          </Space>
          <Space size={4}>
            {addedItems.length > 0 ? (
              <Tag color="volcano">+{addedItems.length}</Tag>
            ) : null}
            {removedItems.length > 0 ? (
              <Tag color="green">-{removedItems.length}</Tag>
            ) : null}
          </Space>
        </div>
        <Space size={[6, 6]} wrap>
          {addedItems.map((entry) => (
            <Tag
              key={`add-${entry}`}
              color={highRisk ? 'error' : 'orange'}
              style={{ fontFamily: 'var(--acf-font-family-mono)' }}
            >
              + {entry}
            </Tag>
          ))}
          {removedItems.map((entry) => (
            <Tag
              key={`rem-${entry}`}
              color="default"
              style={{
                fontFamily: 'var(--acf-font-family-mono)',
                textDecoration: 'line-through',
              }}
            >
              - {entry}
            </Tag>
          ))}
        </Space>
      </div>
    );
  };

  const titleNode = (
    <Space size={8} wrap>
      <SafetyCertificateOutlined
        style={{ color: 'var(--acf-color-primary)' }}
      />
      <span>
        {bi(
          '能力权限面变更与代码安全审查',
          'Capability Surface Diff & Code-Safety Gate',
        )}
      </span>
      {capabilityName || capabilityKey ? (
        <Tag color="geekblue">{capabilityName ?? capabilityKey}</Tag>
      ) : null}
      {currentVersion || nextVersion ? (
        <Tag
          style={{ fontFamily: 'var(--acf-font-family-mono)' }}
          color="default"
        >
          {currentVersion ?? '—'} → {nextVersion ?? '—'}
        </Tag>
      ) : null}
    </Space>
  );

  const riskScore = scanData?.riskScore ?? 0;
  const riskScoreStatus: 'success' | 'normal' | 'exception' =
    riskScore >= 60 ? 'exception' : riskScore >= 25 ? 'normal' : 'success';

  return (
    <Modal
      open={open}
      onCancel={onCancel}
      title={titleNode}
      width={860}
      destroyOnHidden
      data-testid="capability-surface-consent-modal"
      footer={
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 'var(--acf-space-2)',
          }}
        >
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
            {hasCriticalBlocker
              ? bi(
                  '存在严重代码安全阻断项，未解除前禁止启用或升级',
                  'Critical code-safety blockers detected; activation is gated',
                )
              : requiresWideningAck
                ? bi(
                    '检测到权限面扩张，请勾选确认后继续',
                    'Surface widening detected; explicit hash acknowledgment required',
                  )
                : bi(
                    '审查通过后即可确认执行升级或启用',
                    'Review completed; ready to confirm activation',
                  )}
          </Text>
          <Space>
            <Button onClick={onCancel} disabled={submitting || confirmLoading}>
              {bi('取消', 'Cancel')}
            </Button>
            <Button
              type="primary"
              danger={hasCriticalBlocker || diffData?.riskLevel === 'high'}
              disabled={confirmDisabled}
              loading={submitting || confirmLoading}
              onClick={() => void handleConfirm()}
              data-testid="capability-surface-confirm-btn"
            >
              {hasCriticalBlocker && adminOverrideAccepted
                ? bi('管理员覆写并继续', 'Override & Proceed (Admin)')
                : requiresWideningAck
                  ? bi('确认权限扩展并继续', 'Acknowledge Widening & Proceed')
                  : bi('确认继续', 'Confirm & Proceed')}
            </Button>
          </Space>
        </div>
      }
    >
      <Space
        orientation="vertical"
        size={16}
        style={{ width: '100%' }}
      >
        {/* ── 1. Capability Surface Diff Section ─────────────────────────── */}
        <section aria-label={bi('能力声明权限面差异', 'Capability Surface Diff')}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 'var(--acf-space-2)',
              marginBottom: 'var(--acf-space-2)',
            }}
          >
            <Space size={8}>
              <Text strong style={{ fontSize: 'var(--acf-font-md)' }}>
                {bi('1. 声明权限面差异 (Surface Diff)', '1. Declared Capability Surface Diff')}
              </Text>
              {diffData ? (
                <Tag color={surfaceRiskTagColor(diffData.riskLevel)}>
                  {surfaceRiskLabel(diffData.riskLevel, bi)}
                </Tag>
              ) : null}
              {diffData ? (
                <Space size={4}>
                  <Badge
                    count={`+${totalAddedCount}`}
                    style={{
                      backgroundColor:
                        totalAddedCount > 0
                          ? 'var(--acf-color-danger)'
                          : 'var(--acf-color-neutral-text)',
                    }}
                  />
                  <Badge
                    count={`-${totalRemovedCount}`}
                    style={{
                      backgroundColor: 'var(--acf-color-success)',
                    }}
                  />
                </Space>
              ) : null}
            </Space>
            <Space size={8}>
              {capabilityKey ? (
                <Button
                  size="small"
                  icon={<EyeOutlined />}
                  loading={inspectLoading}
                  onClick={() => void handleInspectLive()}
                >
                  {bi('检查线上基线', 'Inspect Live Surface')}
                </Button>
              ) : null}
              {previousManifest && nextManifest ? (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={diffLoading}
                  onClick={() => void runDiff()}
                >
                  {bi('重新比对', 'Re-diff')}
                </Button>
              ) : null}
            </Space>
          </div>

          {diffLoading ? (
            <div style={{ textAlign: 'center', padding: 'var(--acf-space-5)' }}>
              <Spin />
            </div>
          ) : diffError ? (
            <StateError
              error={diffError}
              onRetry={
                previousManifest && nextManifest
                  ? () => void runDiff()
                  : undefined
              }
            />
          ) : diffData ? (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              {/* Hash fingerprint strip */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 'var(--acf-space-2)',
                  padding: 'var(--acf-space-2) var(--acf-space-3)',
                  borderRadius: 'var(--acf-radius-sm)',
                  background: 'var(--acf-color-surface-raised)',
                  border: '1px solid var(--acf-color-border)',
                  fontSize: 'var(--acf-font-xs)',
                }}
              >
                <Space size={6} wrap>
                  <Text type="secondary">{bi('权限面哈希变更:', 'Surface Hash:')}</Text>
                  <Tooltip title={diffData.previousHash}>
                    <code style={{ fontFamily: 'var(--acf-font-family-mono)' }}>
                      {shortSurfaceHash(diffData.previousHash)}
                    </code>
                  </Tooltip>
                  <span>→</span>
                  <Tooltip title={diffData.nextHash}>
                    <code
                      style={{
                        fontFamily: 'var(--acf-font-family-mono)',
                        fontWeight: 600,
                      }}
                    >
                      {shortSurfaceHash(diffData.nextHash)}
                    </code>
                  </Tooltip>
                </Space>
                <Tag color={diffData.requiresConsent ? 'warning' : 'success'}>
                  {diffData.requiresConsent
                    ? bi('需显式同意 (409 Gate)', 'Consent Required')
                    : bi('已放行 / 无扩展', 'Cleared')}
                </Tag>
              </div>

              {diffData.highRiskReasons.length > 0 ? (
                <Alert
                  type="error"
                  showIcon
                  icon={<WarningOutlined />}
                  title={bi(
                    '高风险权限面扩张告警',
                    'High-Risk Capability Surface Escalation',
                  )}
                  description={
                    <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                      {diffData.highRiskReasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  }
                />
              ) : null}

              {totalAddedCount === 0 && totalRemovedCount === 0 ? (
                <Alert
                  type="success"
                  showIcon
                  icon={<CheckCircleOutlined />}
                  title={bi(
                    '未检测到声明权限面扩张或缩减',
                    'No declared capability surface changes detected',
                  )}
                />
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--acf-space-2)',
                  }}
                >
                  {CAPABILITY_SURFACE_DIMENSIONS.map((dim) =>
                    renderDimensionCard(dim),
                  )}
                </div>
              )}

              <Collapse
                size="small"
                items={[
                  {
                    key: 'full-surface',
                    label: bi(
                      '查看目标版本完整声明权限面快照',
                      'View Full Target Declared Surface Snapshot',
                    ),
                    children: (
                      <Space
                        orientation="vertical"
                        size={8}
                        style={{ width: '100%' }}
                      >
                        {CAPABILITY_SURFACE_DIMENSIONS.map((dim) => {
                          const values = diffData.nextSurface[dim] ?? [];
                          return (
                            <div key={dim}>
                              <Text
                                type="secondary"
                                style={{ fontSize: 'var(--acf-font-xs)' }}
                              >
                                {surfaceDimensionLabel(dim, bi)} ({values.length})
                              </Text>
                              <div style={{ marginTop: 4 }}>
                                {values.length > 0 ? (
                                  <Space size={[4, 4]} wrap>
                                    {values.map((v) => (
                                      <Tag
                                        key={v}
                                        style={{
                                          fontFamily:
                                            'var(--acf-font-family-mono)',
                                        }}
                                      >
                                        {v}
                                      </Tag>
                                    ))}
                                  </Space>
                                ) : (
                                  <Text
                                    type="secondary"
                                    style={{ fontSize: 'var(--acf-font-xs)' }}
                                  >
                                    —
                                  </Text>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </Space>
                    ),
                  },
                ]}
              />
            </Space>
          ) : (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={bi(
                  '未提供版本清单，跳过权限面差异比对',
                  'No manifest pair supplied; surface diff skipped',
                )}
              />
              {!capabilityKey || !previousManifest || !nextManifest ? (
                <div
                  data-testid="capability-surface-standalone-inspect"
                  style={{
                    padding: 'var(--acf-space-3)',
                    borderRadius: 'var(--acf-radius-sm)',
                    border: '1px solid var(--acf-color-border)',
                    background: 'var(--acf-color-surface-raised)',
                  }}
                >
                  <Space
                    orientation="vertical"
                    size={8}
                    style={{ width: '100%' }}
                  >
                    <Text
                      type="secondary"
                      style={{ fontSize: 'var(--acf-font-xs)' }}
                    >
                      {bi(
                        '输入能力 Key 即可实时查看线上已声明权限面基线。',
                        'Enter a capability key to inspect its live declared surface baseline.',
                      )}
                    </Text>
                    <div
                      style={{
                        display: 'flex',
                        gap: 'var(--acf-space-2)',
                        alignItems: 'center',
                      }}
                    >
                      <Input
                        value={capabilityKey ?? manualCapabilityKey}
                        disabled={Boolean(capabilityKey)}
                        onChange={(e) => {
                          if (inspectAbortRef.current) {
                            inspectAbortRef.current.abort();
                            inspectAbortRef.current = null;
                            inspectGuard.next();
                            setInspectLoading(false);
                          }
                          setManualCapabilityKey(e.target.value);
                        }}
                        onPressEnter={() => void handleInspectLive()}
                        placeholder={bi(
                          '例如 billing-mcp 或 skill.k8s-triage',
                          'e.g. billing-mcp or skill.k8s-triage',
                        )}
                        aria-label={bi('能力 Key', 'Capability key')}
                        data-testid="capability-surface-inspect-key-input"
                        allowClear={!capabilityKey}
                      />
                      <Button
                        type="primary"
                        icon={<EyeOutlined />}
                        loading={inspectLoading}
                        disabled={!effectiveCapabilityKey}
                        onClick={() => void handleInspectLive()}
                        data-testid="capability-surface-inspect-live-btn"
                      >
                        {bi('检查线上基线', 'Inspect Live Surface')}
                      </Button>
                    </div>
                  </Space>
                </div>
              ) : null}
            </Space>
          )}

          {inspectData ? (
            <Alert
              style={{ marginTop: 'var(--acf-space-2)' }}
              type="info"
              showIcon
              data-testid="capability-surface-live-inspect-result"
              title={bi(
                `线上运行基线 (${inspectData.key}@${inspectData.version})`,
                `Live Installed Surface (${inspectData.key}@${inspectData.version})`,
              )}
              description={
                <Text
                  style={{
                    fontFamily: 'var(--acf-font-family-mono)',
                    fontSize: 'var(--acf-font-xs)',
                  }}
                >
                  SHA-256: {inspectData.declaredSurfaceHash} ·{' '}
                  {bi(
                    `共 ${countSurfaceItems(inspectData.declaredSurface)} 项声明能力`,
                    `${countSurfaceItems(inspectData.declaredSurface)} declared surface items`,
                  )}
                </Text>
              }
            />
          ) : null}
        </section>

        <Divider style={{ margin: '4px 0' }} />

        {/* ── 2. Static Code-Safety Scanner Section ──────────────────────── */}
        <section
          aria-label={bi('静态代码安全扫描', 'Static Code-Safety Scanner')}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 'var(--acf-space-2)',
              marginBottom: 'var(--acf-space-2)',
            }}
          >
            <Space size={8}>
              <SecurityScanOutlined
                style={{ color: 'var(--acf-color-primary)' }}
              />
              <Text strong style={{ fontSize: 'var(--acf-font-md)' }}>
                {bi(
                  '2. 静态代码安全扫描 (Static Code-Safety)',
                  '2. Static Code-Safety Scanner',
                )}
              </Text>
              {scanData ? (
                <Tag color={scanData.safe ? 'success' : 'error'}>
                  {scanData.safe
                    ? bi('通过', 'Safe')
                    : bi(
                        `发现 ${scanData.findings.length} 项风险`,
                        `${scanData.findings.length} Findings`,
                      )}
                </Tag>
              ) : null}
            </Space>
            {filesToScan && filesToScan.length > 0 && isAdmin ? (
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={scanLoading}
                onClick={() => void runScan()}
              >
                {bi('重新扫描', 'Re-scan')}
              </Button>
            ) : null}
          </div>

          {scanLoading ? (
            <div style={{ textAlign: 'center', padding: 'var(--acf-space-5)' }}>
              <Spin />
            </div>
          ) : scanError ? (
            <StateError
              error={scanError}
              onRetry={
                filesToScan && filesToScan.length > 0 && isAdmin
                  ? () => void runScan()
                  : undefined
              }
            />
          ) : scanData ? (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 'var(--acf-space-3)',
                  padding: 'var(--acf-space-3)',
                  borderRadius: 'var(--acf-radius-sm)',
                  background: 'var(--acf-color-surface-raised)',
                  border: '1px solid var(--acf-color-border)',
                }}
              >
                <div style={{ minWidth: 200, flex: '1 1 220px' }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      marginBottom: 4,
                    }}
                  >
                    <Text
                      type="secondary"
                      style={{ fontSize: 'var(--acf-font-xs)' }}
                    >
                      {bi('综合风险评分 (0-100)', 'Risk Score (0-100)')}
                    </Text>
                    <Text strong style={{ fontSize: 'var(--acf-font-xs)' }}>
                      {scanData.riskScore} / 100
                    </Text>
                  </div>
                  <Progress
                    percent={Math.min(100, Math.max(0, scanData.riskScore))}
                    status={riskScoreStatus}
                    showInfo={false}
                    size="small"
                  />
                </div>
                <Space size={6} wrap>
                  <Tag color={severityCounts.critical > 0 ? 'error' : 'default'}>
                    {bi('严重', 'Critical')}: {severityCounts.critical}
                  </Tag>
                  <Tag color={severityCounts.high > 0 ? 'volcano' : 'default'}>
                    {bi('高危', 'High')}: {severityCounts.high}
                  </Tag>
                  <Tag color={severityCounts.medium > 0 ? 'warning' : 'default'}>
                    {bi('中危', 'Medium')}: {severityCounts.medium}
                  </Tag>
                  <Tag color={severityCounts.low > 0 ? 'blue' : 'default'}>
                    {bi('低危', 'Low')}: {severityCounts.low}
                  </Tag>
                </Space>
                <Text
                  type="secondary"
                  style={{ fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi(
                    `已扫描 ${scanData.scannedFiles} 个文件 (${formatBytesKiB(scanData.totalBytes)})`,
                    `${scanData.scannedFiles} files scanned (${formatBytesKiB(scanData.totalBytes)})`,
                  )}
                </Text>
              </div>

              {scanData.findings.length > 0 ? (
                <Table<CodeSafetyFinding>
                  size="small"
                  pagination={false}
                  scroll={{ y: 220 }}
                  rowKey={(row) =>
                    `${row.ruleId}-${row.path}-${row.line}-${row.message}`
                  }
                  columns={findingsColumns}
                  dataSource={scanData.findings}
                />
              ) : (
                <Alert
                  type="success"
                  showIcon
                  icon={<CheckCircleOutlined />}
                  title={bi(
                    '静态安全规则扫描未发现已知危险模式',
                    'Static code-safety scan passed with zero findings',
                  )}
                />
              )}
            </Space>
          ) : (
            <Alert
              type="info"
              showIcon
              title={
                filesToScan && filesToScan.length > 0 && !isAdmin
                  ? bi(
                      '静态代码扫描端点仅对管理员开放',
                      'Static code-safety scan requires ADMIN privileges',
                    )
                  : bi(
                      `未附带待扫描源码文件（单次上限 ${SURFACE_SCAN_MAX_FILES} 文件 / ${formatBytesKiB(SURFACE_SCAN_MAX_TOTAL_BYTES)}）`,
                      `No source files attached for scan (cap: ${SURFACE_SCAN_MAX_FILES} files / ${formatBytesKiB(SURFACE_SCAN_MAX_TOTAL_BYTES)})`,
                    )
              }
            />
          )}
        </section>

        {/* ── 3. Consent & Blocker Gating Controls ───────────────────────── */}
        {hasCriticalBlocker ? (
          <Alert
            type="error"
            showIcon
            icon={<ExclamationCircleOutlined />}
            data-testid="capability-surface-critical-blocker"
            title={bi(
              `检测到 ${criticalCount} 项严重阻断级代码安全问题`,
              `${criticalCount} critical code-safety blocker(s) detected`,
            )}
            description={
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                <Text style={{ fontSize: 'var(--acf-font-xs)' }}>
                  {bi(
                    '包含动态代码执行、Shell 命令插值注入或路径穿越等高危模式。默认已阻断确认操作。',
                    'High-severity patterns such as dynamic eval, shell interpolation, or path traversal were found. Confirmation is blocked by default.',
                  )}
                </Text>
                {canUseAdminOverride ? (
                  <Checkbox
                    checked={adminOverrideAccepted}
                    onChange={(e) => setAdminOverrideAccepted(e.target.checked)}
                    data-testid="capability-surface-admin-override"
                  >
                    <Text strong style={{ color: 'var(--acf-color-danger-text)' }}>
                      {bi(
                        '管理员安全覆写：我已人工复核上述全部严重告警并自愿承担风险继续执行',
                        'Admin Override: I have manually audited all critical findings and accept the risk to proceed',
                      )}
                    </Text>
                  </Checkbox>
                ) : (
                  <Space size={6}>
                    <LockOutlined />
                    <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                      {bi(
                        '当前账号无严重阻断覆写权限，请修复源码问题后重新提交。',
                        'Critical findings cannot be overridden with your current permissions. Remediate the source code first.',
                      )}
                    </Text>
                  </Space>
                )}
              </Space>
            }
          />
        ) : null}

        {requiresWideningAck && diffData ? (
          <div
            style={{
              padding: 'var(--acf-space-3)',
              borderRadius: 'var(--acf-radius-sm)',
              border: '1px solid var(--acf-color-warning-border)',
              background: 'var(--acf-color-warning-bg)',
            }}
          >
            <Checkbox
              checked={wideningAccepted}
              onChange={(e) => setWideningAccepted(e.target.checked)}
              data-testid="capability-surface-consent-ack"
            >
              <Text strong style={{ color: 'var(--acf-color-warning-text)' }}>
                {bi(
                  `我已审查新增权限面变更，并确认接受目标哈希 ${shortSurfaceHash(diffData.nextHash)}`,
                  `I have reviewed the added capability surface and acknowledge target hash ${shortSurfaceHash(diffData.nextHash)}`,
                )}
              </Text>
            </Checkbox>
          </div>
        ) : null}
      </Space>
    </Modal>
  );
}

export default CapabilitySurfaceConsentModal;
