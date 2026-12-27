// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1507 > 900、NodePairingGovernanceCard@L387 函数体 1219 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 个人节点两阶段配对审批与命令面零漂移治理卡片。
 *
 * 双区块治理视图：
 * 1. **待审批设备配对（Two-Phase Device Pairing）**：展示待审批个人设备、硬件指纹、
 *    公钥摘要、实时 5 分钟滑动 TTL 倒计时、请求命令面初始子集勾选、批准与拒绝动作；
 * 2. **节点命令面治理（Command Surface Governance）**：高亮存在 `pendingCommands`
 *    漂移的节点（绿色已批 vs 琥珀色待审），支持一键批准全部新增命令面，并支持
 *    抽屉内精细审批/拒绝/回收及查看三方交集 `declared ∩ approved ∩ platformAllowlist`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Divider,
  Drawer,
  Empty,
  Input,
  Segmented,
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
  CheckOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  DesktopOutlined,
  ExclamationCircleOutlined,
  KeyOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { NodeItem } from '../../api/nodes';
import { nodePairingApi } from '../../api/nodePairing';
import {
  extractNodeSurfaceFields,
  type ListNodePairingStatusFilter,
  type NodeCommandSurfaceView,
  type NodePairingRequestView,
  type NodePairingStatus,
} from './nodePairingTypes';
import { useIsMobile } from '../../hooks/useIsMobile';
import { getErrMsg, showApiError } from '../../utils/error';
import { Modal as confirmModal } from '../../utils/modal';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

export interface NodePairingGovernanceCardProps {
  /** 当前页面已加载的节点列表，用于识别 pendingCommands 漂移并展示命令面治理。 */
  nodes: NodeItem[];
  /** 配对审批通过或命令面变更后触发，通知父页刷新节点列表。 */
  onNodesChanged?: () => void | Promise<void>;
  /** 同步治理待办计数给父页（用于页签角标或提醒条）。 */
  onPendingCountChange?: (counts: { pendingRequests: number; driftNodes: number }) => void;
  /** 测试注入点：默认走真实 `nodePairingApi`。 */
  api?: typeof nodePairingApi;
}

interface GovernedNodeRow {
  node: NodeItem;
  declaredCommands: string[];
  approvedCommands: string[];
  pendingCommands: string[];
  surfaceReviewedAt: string | null;
}

interface GovernanceCopy {
  pairingTitle: string;
  pairingSubtitle: string;
  filterPending: string;
  filterAll: string;
  refresh: string;
  loadPairingFail: string;
  noPendingPairings: string;
  noPairingsHistory: string;
  ownerLabel: string;
  fingerprintLabel: string;
  publicKeyLabel: string;
  requestedCommandsLabel: string;
  noRequestedCommands: string;
  selectAll: string;
  clearSelection: string;
  subsetHint: (selected: number, total: number) => string;
  reviewNotePlaceholder: string;
  approvePairingBtn: string;
  rejectPairingBtn: string;
  rejectConfirmTitle: string;
  rejectConfirmDesc: string;
  rejectConfirmOk: string;
  cancel: string;
  approvePairingDone: (effectiveCount: number, pendingCount: number) => string;
  approvePairingFail: string;
  rejectPairingDone: string;
  rejectPairingFail: string;
  ttlExpired: string;
  ttlLeft: (formatted: string) => string;
  reviewedAtLabel: string;
  reviewNoteLabel: string;
  statusLabels: Record<NodePairingStatus, string>;
  surfaceTitle: string;
  surfaceSubtitle: string;
  surfaceFilterDrift: string;
  surfaceFilterAll: string;
  noDriftNodes: string;
  noGovernedNodes: string;
  colNode: string;
  colApproved: string;
  colPending: string;
  colReviewedAt: string;
  colActions: string;
  approveSurfaceBtn: string;
  reviewSurfaceBtn: string;
  approveSurfaceDone: (effectiveCount: number) => string;
  approveSurfaceFail: string;
  drawerTitle: string;
  drawerLoadFail: string;
  drawerEffectiveTitle: string;
  drawerEffectiveHint: string;
  drawerPendingTitle: string;
  drawerApprovedTitle: string;
  drawerRevokeHint: string;
  drawerAllowlistTitle: string;
  drawerApplyBtn: string;
  drawerApproveChoice: string;
  drawerRejectChoice: string;
  drawerKeepPendingChoice: string;
  drawerRevokeToggle: string;
  drawerNoChangesWarn: string;
  drawerApplyDone: (effectiveCount: number) => string;
  drawerApplyFail: string;
  emptyCommands: string;
  driftBadgeText: (count: number) => string;
}

const ZH_COPY: GovernanceCopy = {
  pairingTitle: '设备两阶段配对审批',
  pairingSubtitle: '个人终端首次接入需经属主或管理员核验设备指纹与初始命令面（5 分钟滑动有效期）',
  filterPending: '待审批',
  filterAll: '全部记录',
  refresh: '刷新',
  loadPairingFail: '加载设备配对请求失败',
  noPendingPairings: '当前没有待审批的设备配对申请',
  noPairingsHistory: '暂无设备配对申请记录',
  ownerLabel: '归属用户',
  fingerprintLabel: '设备指纹',
  publicKeyLabel: '公钥摘要',
  requestedCommandsLabel: '申请命令面（勾选初始放行子集）',
  noRequestedCommands: '未申报命令',
  selectAll: '全选',
  clearSelection: '清空',
  subsetHint: (selected, total) =>
    `已勾选 ${selected} / ${total} 项初始放行；未勾选项将保留在待审批命令面`,
  reviewNotePlaceholder: '可选：填写审批备注（写入审计日志）',
  approvePairingBtn: '批准配对',
  rejectPairingBtn: '拒绝',
  rejectConfirmTitle: '确认拒绝该设备配对申请？',
  rejectConfirmDesc: '拒绝后该台设备本次配对申请立即失效，需重新发起配对并经审批。',
  rejectConfirmOk: '确认拒绝',
  cancel: '取消',
  approvePairingDone: (effectiveCount, pendingCount) =>
    pendingCount > 0
      ? `配对已批准：${effectiveCount} 项命令立即生效，${pendingCount} 项保留待审批`
      : `配对已批准：${effectiveCount} 项命令已生效`,
  approvePairingFail: '批准设备配对失败',
  rejectPairingDone: '已拒绝该设备配对申请',
  rejectPairingFail: '拒绝设备配对失败',
  ttlExpired: '已过期',
  ttlLeft: (formatted) => `剩余 ${formatted}`,
  reviewedAtLabel: '审批时间',
  reviewNoteLabel: '审批备注',
  statusLabels: {
    pending: '待审批',
    approved: '已批准',
    rejected: '已拒绝',
    superseded: '已被取代',
    expired: '已过期',
  },
  surfaceTitle: '节点命令面治理',
  surfaceSubtitle: '客户端升级新增命令不会自动放行；生效命令严格取 declared ∩ approved ∩ 平台白名单交集',
  surfaceFilterDrift: '待审批漂移',
  surfaceFilterAll: '全部已申报节点',
  noDriftNodes: '所有在线/离线节点命令面均无待审批漂移',
  noGovernedNodes: '暂无已申报命令面的个人节点',
  colNode: '节点 / 设备指纹',
  colApproved: '已批准命令面',
  colPending: '待审批新增命令面',
  colReviewedAt: '最近审批',
  colActions: '操作',
  approveSurfaceBtn: '批准新增命令面',
  reviewSurfaceBtn: '精细治理',
  approveSurfaceDone: (effectiveCount) => `已批准新增命令面（当前生效 ${effectiveCount} 项命令）`,
  approveSurfaceFail: '批准新增命令面失败',
  drawerTitle: '节点命令面精细治理',
  drawerLoadFail: '读取节点命令面实时交集失败，当前展示列表快照',
  drawerEffectiveTitle: '当前生效命令（三方交集）',
  drawerEffectiveHint: 'declared ∩ approved ∩ platformAllowlist',
  drawerPendingTitle: '待审批新增命令决策',
  drawerApprovedTitle: '已批准命令（支持零信任即时回收）',
  drawerRevokeHint: '勾选需要立即撤权的命令，提交后即时从已批准集合移除',
  drawerAllowlistTitle: '平台安全白名单基线',
  drawerApplyBtn: '应用命令面变更',
  drawerApproveChoice: '批准',
  drawerRejectChoice: '拒绝',
  drawerKeepPendingChoice: '暂缓',
  drawerRevokeToggle: '标记回收',
  drawerNoChangesWarn: '请至少选择一项批准、拒绝或回收变更',
  drawerApplyDone: (effectiveCount) => `命令面变更已生效（当前生效 ${effectiveCount} 项命令）`,
  drawerApplyFail: '应用命令面变更失败',
  emptyCommands: '无',
  driftBadgeText: (count) => `${count} 项待审`,
};

const EN_COPY: GovernanceCopy = {
  pairingTitle: 'Two-Phase Device Pairing Approvals',
  pairingSubtitle:
    'Verify device fingerprint, public key digest, and initial command subset before onboarding (5-min sliding TTL)',
  filterPending: 'Pending',
  filterAll: 'All History',
  refresh: 'Refresh',
  loadPairingFail: 'Failed to load device pairing requests',
  noPendingPairings: 'No pending device pairing requests',
  noPairingsHistory: 'No pairing request records yet',
  ownerLabel: 'Owner',
  fingerprintLabel: 'Fingerprint',
  publicKeyLabel: 'Key SHA-256',
  requestedCommandsLabel: 'Requested Commands (select initial approved subset)',
  noRequestedCommands: 'No commands requested',
  selectAll: 'Select all',
  clearSelection: 'Clear',
  subsetHint: (selected, total) =>
    `${selected} of ${total} selected for initial approval; unchecked commands remain pending`,
  reviewNotePlaceholder: 'Optional audit review note',
  approvePairingBtn: 'Approve',
  rejectPairingBtn: 'Reject',
  rejectConfirmTitle: 'Reject this device pairing request?',
  rejectConfirmDesc:
    'This pairing request will be closed immediately and the device must submit a new request.',
  rejectConfirmOk: 'Reject',
  cancel: 'Cancel',
  approvePairingDone: (effectiveCount, pendingCount) =>
    pendingCount > 0
      ? `Pairing approved: ${effectiveCount} effective command(s), ${pendingCount} left pending`
      : `Pairing approved: ${effectiveCount} effective command(s)`,
  approvePairingFail: 'Failed to approve pairing request',
  rejectPairingDone: 'Device pairing request rejected',
  rejectPairingFail: 'Failed to reject pairing request',
  ttlExpired: 'Expired',
  ttlLeft: (formatted) => `${formatted} left`,
  reviewedAtLabel: 'Reviewed',
  reviewNoteLabel: 'Note',
  statusLabels: {
    pending: 'Pending',
    approved: 'Approved',
    rejected: 'Rejected',
    superseded: 'Superseded',
    expired: 'Expired',
  },
  surfaceTitle: 'Command Surface Governance',
  surfaceSubtitle:
    'Upgraded node commands require explicit approval; effective set = declared ∩ approved ∩ platform allowlist',
  surfaceFilterDrift: 'Pending Drift',
  surfaceFilterAll: 'All Declared',
  noDriftNodes: 'No nodes have pending command surface drift',
  noGovernedNodes: 'No nodes have declared command surfaces yet',
  colNode: 'Node / Fingerprint',
  colApproved: 'Approved Commands',
  colPending: 'Pending Commands',
  colReviewedAt: 'Last Reviewed',
  colActions: 'Actions',
  approveSurfaceBtn: 'Approve Surface',
  reviewSurfaceBtn: 'Inspect',
  approveSurfaceDone: (effectiveCount) =>
    `Command surface approved (${effectiveCount} effective command(s))`,
  approveSurfaceFail: 'Failed to approve command surface',
  drawerTitle: 'Node Command Surface Review',
  drawerLoadFail: 'Could not fetch live intersection; showing cached node snapshot',
  drawerEffectiveTitle: 'Effective Commands (3-Way Intersection)',
  drawerEffectiveHint: 'declared ∩ approved ∩ platformAllowlist',
  drawerPendingTitle: 'Pending Commands Decision',
  drawerApprovedTitle: 'Approved Commands (Zero-Trust Revocation)',
  drawerRevokeHint: 'Select any approved commands to revoke immediately on submit',
  drawerAllowlistTitle: 'Platform Allowlist Baseline',
  drawerApplyBtn: 'Apply Surface Changes',
  drawerApproveChoice: 'Approve',
  drawerRejectChoice: 'Reject',
  drawerKeepPendingChoice: 'Defer',
  drawerRevokeToggle: 'Revoke',
  drawerNoChangesWarn: 'Select at least one command to approve, reject, or revoke',
  drawerApplyDone: (effectiveCount) =>
    `Command surface updated (${effectiveCount} effective command(s))`,
  drawerApplyFail: 'Failed to update command surface',
  emptyCommands: 'None',
  driftBadgeText: (count) => `${count} pending`,
};

const PAIRING_STATUS_COLOR: Record<NodePairingStatus, string> = {
  pending: 'gold',
  approved: 'green',
  rejected: 'red',
  superseded: 'default',
  expired: 'default',
};

type PendingCommandDecision = 'approve' | 'reject' | 'defer';

function formatCountdown(remainingSec: number): string {
  const clamped = Math.max(0, Math.floor(remainingSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

function CommandChip({
  command,
  tone,
}: {
  command: string;
  tone: 'approved' | 'pending' | 'effective' | 'neutral';
}) {
  const palette =
    tone === 'approved'
      ? {
          bg: 'var(--acf-color-success-bg)',
          border: 'var(--acf-color-success-border)',
          text: 'var(--acf-color-success-text)',
        }
      : tone === 'pending'
        ? {
            bg: 'var(--acf-color-warning-bg)',
            border: 'var(--acf-color-warning-border)',
            text: 'var(--acf-color-warning-text)',
          }
        : tone === 'effective'
          ? {
              bg: 'var(--acf-color-info-bg)',
              border: 'var(--acf-color-info-border)',
              text: 'var(--acf-color-info-text)',
            }
          : {
              bg: 'var(--acf-color-neutral-bg)',
              border: 'var(--acf-color-neutral-border)',
              text: 'var(--acf-color-neutral-text)',
            };

  return (
    <span
      data-command-tone={tone}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '1px 7px',
        borderRadius: 'var(--acf-radius-sm)',
        fontSize: 12,
        lineHeight: '20px',
        fontFamily: 'var(--acf-font-family-mono)',
        backgroundColor: palette.bg,
        border: `1px solid ${palette.border}`,
        color: palette.text,
      }}
    >
      {command}
    </span>
  );
}

export default function NodePairingGovernanceCard({
  nodes,
  onNodesChanged,
  onPendingCountChange,
  api = nodePairingApi,
}: NodePairingGovernanceCardProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const isMobile = useIsMobile();

  // ── Part 1: Pairing Requests state ───────────────────────────────────────
  const [statusFilter, setStatusFilter] = useState<ListNodePairingStatusFilter>('pending');
  const [requests, setRequests] = useState<NodePairingRequestView[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(false);
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [actingRequestId, setActingRequestId] = useState<string | null>(null);

  // Per-request selected initial approved subset & review note
  const [selectedCommandsMap, setSelectedCommandsMap] = useState<Record<string, string[]>>({});
  const [reviewNoteMap, setReviewNoteMap] = useState<Record<string, string>>({});

  // Live 1s clock for sliding TTL countdown
  const [nowMs, setNowMs] = useState(() => Date.now());

  const reqAbortRef = useRef<AbortController | null>(null);
  const reqSeqRef = useRef(0);

  const loadRequests = useCallback(
    async (filter: ListNodePairingStatusFilter = statusFilter) => {
      reqAbortRef.current?.abort();
      const controller = new AbortController();
      reqAbortRef.current = controller;
      const seq = ++reqSeqRef.current;

      setLoadingRequests(true);
      setRequestsError(null);
      try {
        const list = await api.listRequests(
          { status: filter, limit: 100 },
          controller.signal,
          { skipGlobalToast: true },
        );
        if (controller.signal.aborted || seq !== reqSeqRef.current) return;
        setRequests(list);
        setSelectedCommandsMap((prev) => {
          const next: Record<string, string[]> = { ...prev };
          for (const item of list) {
            if (item.status === 'pending' && !(item.id in next)) {
              next[item.id] = [...item.requestedCommands];
            }
          }
          return next;
        });
      } catch (err: unknown) {
        if (controller.signal.aborted || seq !== reqSeqRef.current) return;
        setRequestsError(getErrMsg(err, copy.loadPairingFail));
      } finally {
        if (!controller.signal.aborted && seq === reqSeqRef.current) {
          setLoadingRequests(false);
        }
      }
    },
    [api, copy.loadPairingFail, statusFilter],
  );

  useEffect(() => {
    void loadRequests(statusFilter);
    return () => {
      reqAbortRef.current?.abort();
    };
  }, [loadRequests, statusFilter]);

  const hasPendingRequests = useMemo(
    () => requests.some((r) => r.status === 'pending'),
    [requests],
  );

  useEffect(() => {
    if (!hasPendingRequests) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [hasPendingRequests]);

  // ── Part 2: Command Surface Governance state ─────────────────────────────
  const governedRows = useMemo<GovernedNodeRow[]>(() => {
    return nodes
      .map((node) => ({
        node,
        ...extractNodeSurfaceFields(node),
      }))
      .filter(
        (row) =>
          row.pendingCommands.length > 0 ||
          row.approvedCommands.length > 0 ||
          row.declaredCommands.length > 0,
      )
      .sort((a, b) => b.pendingCommands.length - a.pendingCommands.length);
  }, [nodes]);

  const driftRows = useMemo(
    () => governedRows.filter((row) => row.pendingCommands.length > 0),
    [governedRows],
  );

  const [surfaceScope, setSurfaceScope] = useState<'drift' | 'all'>('drift');
  const [approvingNodeId, setApprovingNodeId] = useState<string | null>(null);

  const visibleSurfaceRows = useMemo(
    () => (surfaceScope === 'drift' ? driftRows : governedRows),
    [driftRows, governedRows, surfaceScope],
  );

  // Sync live pending count back to parent page (for tab badges / alert banner)
  const activePendingCount = useMemo(
    () =>
      requests.filter((r) => {
        if (r.status !== 'pending') return false;
        const expMs = Date.parse(r.expiresAt);
        return !Number.isFinite(expMs) || expMs > nowMs;
      }).length,
    [requests, nowMs],
  );

  useEffect(() => {
    onPendingCountChange?.({
      pendingRequests: activePendingCount,
      driftNodes: driftRows.length,
    });
  }, [activePendingCount, driftRows.length, onPendingCountChange]);

  // ── Pairing actions ──────────────────────────────────────────────────────
  const handleToggleCommand = (requestId: string, command: string, checked: boolean) => {
    setSelectedCommandsMap((prev) => {
      const current = prev[requestId] ?? [];
      if (checked) {
        if (current.includes(command)) return prev;
        return { ...prev, [requestId]: [...current, command] };
      }
      return { ...prev, [requestId]: current.filter((c) => c !== command) };
    });
  };

  const handleApprovePairing = async (req: NodePairingRequestView) => {
    setActingRequestId(req.id);
    try {
      const chosen = selectedCommandsMap[req.id] ?? req.requestedCommands;
      const reviewNote = reviewNoteMap[req.id]?.trim();
      const res = await api.approveRequest(req.id, {
        approvedCommands: chosen,
        ...(reviewNote ? { reviewNote } : {}),
      });
      message.success(
        copy.approvePairingDone(res.effectiveCommands.length, res.pendingCommands.length),
      );
      await Promise.all([loadRequests(statusFilter), onNodesChanged?.()]);
    } catch (err: unknown) {
      showApiError(err, copy.approvePairingFail);
    } finally {
      setActingRequestId(null);
    }
  };

  const handleConfirmReject = (req: NodePairingRequestView) => {
    confirmModal.confirm({
      title: copy.rejectConfirmTitle,
      content: (
        <Space orientation="vertical" size={6}>
          <div>{copy.rejectConfirmDesc}</div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {req.deviceName} · {req.deviceFingerprint}
          </Text>
        </Space>
      ),
      okText: copy.rejectConfirmOk,
      okButtonProps: { danger: true },
      cancelText: copy.cancel,
      onOk: async () => {
        setActingRequestId(req.id);
        try {
          const reviewNote = reviewNoteMap[req.id]?.trim();
          await api.rejectRequest(req.id, reviewNote ? { reviewNote } : undefined);
          message.success(copy.rejectPairingDone);
          await loadRequests(statusFilter);
        } catch (err: unknown) {
          showApiError(err, copy.rejectPairingFail);
        } finally {
          setActingRequestId(null);
        }
      },
    });
  };

  // ── Quick 1-click surface approval ───────────────────────────────────────
  const handleQuickApproveSurface = useCallback(
    async (row: GovernedNodeRow) => {
      setApprovingNodeId(row.node.id);
      try {
        const res = await api.approveSurface(row.node.id, { approveAll: true });
        message.success(copy.approveSurfaceDone(res.effectiveCommands.length));
        await onNodesChanged?.();
      } catch (err: unknown) {
        showApiError(err, copy.approveSurfaceFail);
      } finally {
        setApprovingNodeId(null);
      }
    },
    [api, copy, onNodesChanged],
  );

  // ── Fine-grained Surface Review Drawer ───────────────────────────────────
  const [drawerNode, setDrawerNode] = useState<GovernedNodeRow | null>(null);
  const [drawerSurface, setDrawerSurface] = useState<NodeCommandSurfaceView | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerSubmitting, setDrawerSubmitting] = useState(false);
  const [pendingDecisions, setPendingDecisions] = useState<
    Record<string, PendingCommandDecision>
  >({});
  const [revokeSet, setRevokeSet] = useState<string[]>([]);
  const [drawerNote, setDrawerNote] = useState('');
  const drawerAbortRef = useRef<AbortController | null>(null);

  const openSurfaceDrawer = useCallback(
    async (row: GovernedNodeRow) => {
      drawerAbortRef.current?.abort();
      const controller = new AbortController();
      drawerAbortRef.current = controller;

      setDrawerNode(row);
      setDrawerError(null);
      setDrawerNote('');
      setRevokeSet([]);
      const initDecisions: Record<string, PendingCommandDecision> = {};
      for (const cmd of row.pendingCommands) {
        initDecisions[cmd] = 'approve';
      }
      setPendingDecisions(initDecisions);
      setDrawerSurface({
        nodeId: row.node.id,
        deviceFingerprint: row.node.deviceFingerprint,
        declaredCommands: row.declaredCommands,
        approvedCommands: row.approvedCommands,
        pendingCommands: row.pendingCommands,
        effectiveCommands: [],
        platformAllowlist: [],
        hasPendingDrift: row.pendingCommands.length > 0,
        surfaceReviewedAt: row.surfaceReviewedAt,
      });

      setDrawerLoading(true);
      try {
        const fresh = await api.getSurface(row.node.id, controller.signal, {
          skipGlobalToast: true,
        });
        if (controller.signal.aborted) return;
        setDrawerSurface(fresh);
        const freshDecisions: Record<string, PendingCommandDecision> = {};
        for (const cmd of fresh.pendingCommands) {
          freshDecisions[cmd] = 'approve';
        }
        setPendingDecisions(freshDecisions);
      } catch {
        if (controller.signal.aborted) return;
        setDrawerError(copy.drawerLoadFail);
      } finally {
        if (!controller.signal.aborted) {
          setDrawerLoading(false);
        }
      }
    },
    [api, copy.drawerLoadFail],
  );

  const closeSurfaceDrawer = useCallback(() => {
    drawerAbortRef.current?.abort();
    setDrawerNode(null);
    setDrawerSurface(null);
    setDrawerError(null);
  }, []);

  useEffect(() => {
    return () => {
      drawerAbortRef.current?.abort();
    };
  }, []);

  const handleApplyDrawerDecision = async () => {
    if (!drawerSurface || drawerSubmitting) return;
    const approveCommands: string[] = [];
    const rejectCommands: string[] = [];
    for (const cmd of drawerSurface.pendingCommands) {
      const choice = pendingDecisions[cmd] ?? 'defer';
      if (choice === 'approve') approveCommands.push(cmd);
      else if (choice === 'reject') rejectCommands.push(cmd);
    }
    const revokeCommands = revokeSet.filter((cmd) =>
      drawerSurface.approvedCommands.includes(cmd),
    );

    if (
      approveCommands.length === 0 &&
      rejectCommands.length === 0 &&
      revokeCommands.length === 0
    ) {
      message.warning(copy.drawerNoChangesWarn);
      return;
    }

    setDrawerSubmitting(true);
    try {
      const updated = await api.approveSurface(drawerSurface.nodeId, {
        ...(approveCommands.length > 0 ? { approveCommands } : {}),
        ...(rejectCommands.length > 0 ? { rejectCommands } : {}),
        ...(revokeCommands.length > 0 ? { revokeCommands } : {}),
        approveAll: false,
        ...(drawerNote.trim() ? { reviewNote: drawerNote.trim() } : {}),
      });
      setDrawerSurface(updated);
      const nextDecisions: Record<string, PendingCommandDecision> = {};
      for (const cmd of updated.pendingCommands) {
        nextDecisions[cmd] = 'approve';
      }
      setPendingDecisions(nextDecisions);
      setRevokeSet([]);
      setDrawerNote('');
      message.success(copy.drawerApplyDone(updated.effectiveCommands.length));
      await onNodesChanged?.();
    } catch (err: unknown) {
      showApiError(err, copy.drawerApplyFail);
    } finally {
      setDrawerSubmitting(false);
    }
  };

  // ── Surface governance table columns (desktop only) ──────────────────────
  const surfaceColumns: TableProps<GovernedNodeRow>['columns'] = useMemo(
    () => [
      {
        title: copy.colNode,
        key: 'node',
        width: 240,
        render: (_, row) => (
          <Space orientation="vertical" size={2}>
            <Text
              copyable={{ text: row.node.deviceFingerprint }}
              ellipsis={{ tooltip: row.node.deviceFingerprint }}
              style={{
                maxWidth: 210,
                fontFamily: 'var(--acf-font-family-mono)',
                fontSize: 12,
              }}
            >
              {row.node.deviceFingerprint}
            </Text>
            <Space size={6} wrap>
              <Text style={{ fontSize: 12, color: 'var(--acf-color-text-secondary)' }}>
                {copy.ownerLabel}: {row.node.ownerUserId ?? '—'}
              </Text>
              {row.node.clientVersion ? (
                <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>{row.node.clientVersion}</Tag>
              ) : null}
            </Space>
          </Space>
        ),
      },
      {
        title: copy.colApproved,
        key: 'approved',
        render: (_, row) =>
          row.approvedCommands.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {row.approvedCommands.map((cmd) => (
                <CommandChip key={cmd} command={cmd} tone="approved" />
              ))}
            </div>
          ) : (
            <Text type="secondary">{copy.emptyCommands}</Text>
          ),
      },
      {
        title: copy.colPending,
        key: 'pending',
        render: (_, row) =>
          row.pendingCommands.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {row.pendingCommands.map((cmd) => (
                <CommandChip key={cmd} command={cmd} tone="pending" />
              ))}
            </div>
          ) : (
            <Text type="secondary">{copy.emptyCommands}</Text>
          ),
      },
      {
        title: copy.colReviewedAt,
        key: 'reviewedAt',
        width: 160,
        render: (_, row) =>
          row.surfaceReviewedAt ? (
            <Text style={{ fontSize: 12 }}>{formatDateTime(row.surfaceReviewedAt)}</Text>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: copy.colActions,
        key: 'actions',
        width: 220,
        fixed: 'right' as const,
        render: (_, row) => (
          <Space size={6} wrap>
            {row.pendingCommands.length > 0 ? (
              <Button
                type="primary"
                size="small"
                icon={<CheckOutlined aria-hidden />}
                loading={approvingNodeId === row.node.id}
                data-testid={`approve-surface-${row.node.id}`}
                onClick={() => void handleQuickApproveSurface(row)}
              >
                {copy.approveSurfaceBtn}
              </Button>
            ) : null}
            <Button
              size="small"
              icon={<SettingOutlined aria-hidden />}
              data-testid={`inspect-surface-${row.node.id}`}
              onClick={() => void openSurfaceDrawer(row)}
            >
              {copy.reviewSurfaceBtn}
            </Button>
          </Space>
        ),
      },
    ],
    [approvingNodeId, copy, handleQuickApproveSurface, openSurfaceDrawer],
  );

  return (
    <Space
      orientation="vertical"
      size={16}
      style={{ width: '100%' }}
      data-testid="node-pairing-governance-card"
    >
      {/* 区块 1：两阶段设备配对审批 */}
      <Card
        variant="borderless"
        title={
          <Space size={8} wrap>
            <SafetyCertificateOutlined style={{ color: 'var(--acf-color-primary)' }} aria-hidden />
            <span>{copy.pairingTitle}</span>
            {activePendingCount > 0 ? (
              <Badge count={activePendingCount} color="var(--acf-color-warning)" />
            ) : null}
          </Space>
        }
        extra={
          <Space size={8} wrap>
            <Segmented
              size="small"
              value={statusFilter}
              onChange={(val) => setStatusFilter(val as ListNodePairingStatusFilter)}
              options={[
                { label: copy.filterPending, value: 'pending' },
                { label: copy.filterAll, value: 'all' },
              ]}
            />
            <Button
              size="small"
              icon={<ReloadOutlined aria-hidden />}
              loading={loadingRequests}
              onClick={() => void loadRequests(statusFilter)}
            >
              {copy.refresh}
            </Button>
          </Space>
        }
      >
        <Text
          style={{
            display: 'block',
            marginBottom: 14,
            fontSize: 13,
            color: 'var(--acf-color-text-secondary)',
          }}
        >
          {copy.pairingSubtitle}
        </Text>

        {requestsError ? (
          <Alert
            type="warning"
            showIcon
            title={requestsError}
            style={{ marginBottom: 12 }}
            action={
              <Button size="small" onClick={() => void loadRequests(statusFilter)}>
                {copy.refresh}
              </Button>
            }
          />
        ) : null}

        {loadingRequests && requests.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : requests.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              statusFilter === 'pending' ? copy.noPendingPairings : copy.noPairingsHistory
            }
          />
        ) : (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            {requests.map((req) => {
              const isPending = req.status === 'pending';
              const expMs = Date.parse(req.expiresAt);
              const remainingSec = Number.isFinite(expMs)
                ? Math.floor((expMs - nowMs) / 1000)
                : 0;
              const isExpired = isPending && Number.isFinite(expMs) && remainingSec <= 0;
              const isUrgent = isPending && remainingSec > 0 && remainingSec <= 60;
              const selectedCmds = selectedCommandsMap[req.id] ?? req.requestedCommands;
              const busy = actingRequestId === req.id;

              return (
                <div
                  key={req.id}
                  data-testid={`pairing-request-card-${req.id}`}
                  style={{
                    padding: 14,
                    borderRadius: 'var(--acf-radius-md)',
                    border: `1px solid ${
                      isPending && !isExpired
                        ? 'var(--acf-color-warning-border)'
                        : 'var(--acf-color-border)'
                    }`,
                    backgroundColor: 'var(--acf-color-surface-raised)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  {/* 顶栏：设备名 / 平台 / 状态 / 滑动 TTL 倒计时 */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <Space size={8} wrap>
                      <DesktopOutlined
                        style={{ color: 'var(--acf-color-primary)' }}
                        aria-hidden
                      />
                      <Text strong style={{ fontSize: 14, color: 'var(--acf-color-text)' }}>
                        {req.deviceName}
                      </Text>
                      <Tag style={{ marginInlineEnd: 0, fontFamily: 'var(--acf-font-family-mono)' }}>
                        {req.platform}
                      </Tag>
                      <Tag
                        color={isExpired ? 'default' : PAIRING_STATUS_COLOR[req.status]}
                        style={{ marginInlineEnd: 0 }}
                      >
                        {isExpired ? copy.ttlExpired : copy.statusLabels[req.status]}
                      </Tag>
                    </Space>

                    {isPending ? (
                      <span
                        data-testid="pairing-ttl-badge"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '2px 8px',
                          borderRadius: 'var(--acf-radius-sm)',
                          fontSize: 12,
                          fontFamily: 'var(--acf-font-family-mono)',
                          fontWeight: 500,
                          backgroundColor: isExpired
                            ? 'var(--acf-color-danger-bg)'
                            : isUrgent
                              ? 'var(--acf-color-warning-bg)'
                              : 'var(--acf-color-info-bg)',
                          border: `1px solid ${
                            isExpired
                              ? 'var(--acf-color-danger-border)'
                              : isUrgent
                                ? 'var(--acf-color-warning-border)'
                                : 'var(--acf-color-info-border)'
                          }`,
                          color: isExpired
                            ? 'var(--acf-color-danger-text)'
                            : isUrgent
                              ? 'var(--acf-color-warning-text)'
                              : 'var(--acf-color-info-text)',
                        }}
                      >
                        <ClockCircleOutlined aria-hidden />
                        <span>
                          {isExpired ? copy.ttlExpired : copy.ttlLeft(formatCountdown(remainingSec))}
                        </span>
                      </span>
                    ) : req.reviewedAt ? (
                      <Text style={{ fontSize: 12, color: 'var(--acf-color-text-secondary)' }}>
                        {copy.reviewedAtLabel}: {formatDateTime(req.reviewedAt)}
                      </Text>
                    ) : null}
                  </div>

                  {/* 设备标识行：指纹 / 归属用户 / 公钥摘要 */}
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 14,
                      fontSize: 12,
                      color: 'var(--acf-color-text-secondary)',
                    }}
                  >
                    <span>
                      {copy.fingerprintLabel}:{' '}
                      <Text
                        copyable={{ text: req.deviceFingerprint }}
                        style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 12 }}
                      >
                        {req.deviceFingerprint}
                      </Text>
                    </span>
                    <span>
                      {copy.ownerLabel}: <Text strong>#{req.ownerUserId}</Text>
                    </span>
                    {req.publicKeySha256 ? (
                      <Tooltip title={req.publicKeySha256}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontFamily: 'var(--acf-font-family-mono)',
                          }}
                        >
                          <KeyOutlined aria-hidden />
                          <span>
                            {copy.publicKeyLabel}: {req.publicKeySha256.slice(0, 12)}…
                          </span>
                        </span>
                      </Tooltip>
                    ) : null}
                  </div>

                  {/* 申请命令面芯片 + 初始放行子集勾选 */}
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--acf-radius-sm)',
                      backgroundColor: 'var(--acf-color-surface)',
                      border: '1px solid var(--acf-color-border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: 500 }}>
                        {copy.requestedCommandsLabel}
                      </Text>
                      {isPending && req.requestedCommands.length > 0 ? (
                        <Space size={4}>
                          <Button
                            size="small"
                            type="link"
                            style={{ paddingInline: 4, height: 22 }}
                            onClick={() =>
                              setSelectedCommandsMap((prev) => ({
                                ...prev,
                                [req.id]: [...req.requestedCommands],
                              }))
                            }
                          >
                            {copy.selectAll}
                          </Button>
                          <Button
                            size="small"
                            type="link"
                            style={{ paddingInline: 4, height: 22 }}
                            onClick={() =>
                              setSelectedCommandsMap((prev) => ({
                                ...prev,
                                [req.id]: [],
                              }))
                            }
                          >
                            {copy.clearSelection}
                          </Button>
                        </Space>
                      ) : null}
                    </div>

                    {req.requestedCommands.length === 0 ? (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.noRequestedCommands}
                      </Text>
                    ) : isPending ? (
                      <>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {req.requestedCommands.map((cmd) => {
                            const checked = selectedCmds.includes(cmd);
                            return (
                              <label
                                key={cmd}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  padding: '3px 8px',
                                  borderRadius: 'var(--acf-radius-sm)',
                                  cursor: isExpired || busy ? 'not-allowed' : 'pointer',
                                  backgroundColor: checked
                                    ? 'var(--acf-color-success-bg)'
                                    : 'var(--acf-color-warning-bg)',
                                  border: `1px solid ${
                                    checked
                                      ? 'var(--acf-color-success-border)'
                                      : 'var(--acf-color-warning-border)'
                                  }`,
                                  color: checked
                                    ? 'var(--acf-color-success-text)'
                                    : 'var(--acf-color-warning-text)',
                                  fontFamily: 'var(--acf-font-family-mono)',
                                  fontSize: 12,
                                }}
                              >
                                <Checkbox
                                  checked={checked}
                                  disabled={isExpired || busy}
                                  onChange={(e) =>
                                    handleToggleCommand(req.id, cmd, e.target.checked)
                                  }
                                />
                                <span>{cmd}</span>
                              </label>
                            );
                          })}
                        </div>
                        <Text style={{ fontSize: 12, color: 'var(--acf-color-text-secondary)' }}>
                          {copy.subsetHint(selectedCmds.length, req.requestedCommands.length)}
                        </Text>
                      </>
                    ) : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {req.requestedCommands.map((cmd) => (
                          <CommandChip key={cmd} command={cmd} tone="neutral" />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 审批操作行或历史备注 */}
                  {isPending ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <Input
                        size="small"
                        maxLength={500}
                        placeholder={copy.reviewNotePlaceholder}
                        value={reviewNoteMap[req.id] ?? ''}
                        disabled={busy}
                        onChange={(e) =>
                          setReviewNoteMap((prev) => ({ ...prev, [req.id]: e.target.value }))
                        }
                        style={{ flex: '1 1 240px', maxWidth: 420 }}
                      />
                      <Space size={8}>
                        <Button
                          size="small"
                          danger
                          icon={<CloseCircleOutlined aria-hidden />}
                          loading={busy}
                          disabled={isExpired}
                          data-testid={`reject-pairing-${req.id}`}
                          onClick={() => handleConfirmReject(req)}
                        >
                          {copy.rejectPairingBtn}
                        </Button>
                        <Button
                          size="small"
                          type="primary"
                          icon={<CheckCircleOutlined aria-hidden />}
                          loading={busy}
                          disabled={isExpired}
                          data-testid={`approve-pairing-${req.id}`}
                          onClick={() => void handleApprovePairing(req)}
                        >
                          {copy.approvePairingBtn}
                        </Button>
                      </Space>
                    </div>
                  ) : req.reviewNote ? (
                    <Text style={{ fontSize: 12, color: 'var(--acf-color-text-secondary)' }}>
                      {copy.reviewNoteLabel}: {req.reviewNote}
                    </Text>
                  ) : null}
                </div>
              );
            })}
          </Space>
        )}
      </Card>

      {/* 区块 2：节点命令面治理（Approved 绿 vs Pending 琥珀 + 一键批准新增命令面） */}
      <Card
        variant="borderless"
        title={
          <Space size={8} wrap>
            <ExclamationCircleOutlined
              style={{
                color:
                  driftRows.length > 0
                    ? 'var(--acf-color-warning)'
                    : 'var(--acf-color-success)',
              }}
              aria-hidden
            />
            <span>{copy.surfaceTitle}</span>
            {driftRows.length > 0 ? (
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                {copy.driftBadgeText(driftRows.length)}
              </Tag>
            ) : null}
          </Space>
        }
        extra={
          <Segmented
            size="small"
            value={surfaceScope}
            onChange={(val) => setSurfaceScope(val as 'drift' | 'all')}
            options={[
              {
                label: `${copy.surfaceFilterDrift} (${driftRows.length})`,
                value: 'drift',
              },
              {
                label: `${copy.surfaceFilterAll} (${governedRows.length})`,
                value: 'all',
              },
            ]}
          />
        }
      >
        <Text
          style={{
            display: 'block',
            marginBottom: 14,
            fontSize: 13,
            color: 'var(--acf-color-text-secondary)',
          }}
        >
          {copy.surfaceSubtitle}
        </Text>

        {visibleSurfaceRows.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={surfaceScope === 'drift' ? copy.noDriftNodes : copy.noGovernedNodes}
          />
        ) : isMobile ? (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            {visibleSurfaceRows.map((row) => (
              <Card
                key={row.node.id}
                size="small"
                title={
                  <Text
                    copyable={{ text: row.node.deviceFingerprint }}
                    style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 12 }}
                  >
                    {row.node.deviceFingerprint}
                  </Text>
                }
              >
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  <div>
                    <Text
                      style={{
                        display: 'block',
                        fontSize: 12,
                        marginBottom: 4,
                        color: 'var(--acf-color-text-secondary)',
                      }}
                    >
                      {copy.colApproved}
                    </Text>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {row.approvedCommands.length > 0 ? (
                        row.approvedCommands.map((cmd) => (
                          <CommandChip key={cmd} command={cmd} tone="approved" />
                        ))
                      ) : (
                        <Text type="secondary">{copy.emptyCommands}</Text>
                      )}
                    </div>
                  </div>
                  <div>
                    <Text
                      style={{
                        display: 'block',
                        fontSize: 12,
                        marginBottom: 4,
                        color: 'var(--acf-color-text-secondary)',
                      }}
                    >
                      {copy.colPending}
                    </Text>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {row.pendingCommands.length > 0 ? (
                        row.pendingCommands.map((cmd) => (
                          <CommandChip key={cmd} command={cmd} tone="pending" />
                        ))
                      ) : (
                        <Text type="secondary">{copy.emptyCommands}</Text>
                      )}
                    </div>
                  </div>
                  <Space size={8} wrap>
                    {row.pendingCommands.length > 0 ? (
                      <Button
                        type="primary"
                        size="small"
                        icon={<CheckOutlined aria-hidden />}
                        loading={approvingNodeId === row.node.id}
                        onClick={() => void handleQuickApproveSurface(row)}
                      >
                        {copy.approveSurfaceBtn}
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      icon={<SettingOutlined aria-hidden />}
                      onClick={() => void openSurfaceDrawer(row)}
                    >
                      {copy.reviewSurfaceBtn}
                    </Button>
                  </Space>
                </Space>
              </Card>
            ))}
          </Space>
        ) : (
          <Table<GovernedNodeRow>
            rowKey={(row) => row.node.id}
            data-testid="command-surface-table"
            size="middle"
            dataSource={visibleSurfaceRows}
            columns={surfaceColumns}
            pagination={false}
            scroll={{ x: 960 }}
          />
        )}
      </Card>

      {/* 命令面精细治理抽屉 */}
      <Drawer
        open={drawerNode !== null}
        onClose={closeSurfaceDrawer}
        title={copy.drawerTitle}
        size={540}
        footer={
          drawerSurface ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button onClick={closeSurfaceDrawer}>{copy.cancel}</Button>
              <Button
                type="primary"
                loading={drawerSubmitting}
                data-testid="surface-drawer-apply"
                onClick={() => void handleApplyDrawerDecision()}
              >
                {copy.drawerApplyBtn}
              </Button>
            </div>
          ) : null
        }
      >
        {drawerLoading && !drawerSurface ? (
          <div style={{ padding: 24, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : drawerSurface ? (
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <div>
              <Text
                copyable={{ text: drawerSurface.deviceFingerprint }}
                strong
                style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 13 }}
              >
                {drawerSurface.deviceFingerprint}
              </Text>
              {drawerSurface.surfaceReviewedAt ? (
                <Text
                  style={{
                    display: 'block',
                    marginTop: 4,
                    fontSize: 12,
                    color: 'var(--acf-color-text-secondary)',
                  }}
                >
                  {copy.colReviewedAt}: {formatDateTime(drawerSurface.surfaceReviewedAt)}
                </Text>
              ) : null}
            </div>

            {drawerError ? <Alert type="warning" showIcon title={drawerError} /> : null}

            {/* 生效三方交集 */}
            <div>
              <Space size={6} style={{ marginBottom: 6 }} wrap>
                <Text strong style={{ fontSize: 13 }}>
                  {copy.drawerEffectiveTitle}
                </Text>
                <Text
                  style={{
                    fontSize: 11,
                    fontFamily: 'var(--acf-font-family-mono)',
                    color: 'var(--acf-color-text-secondary)',
                  }}
                >
                  {copy.drawerEffectiveHint}
                </Text>
              </Space>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {drawerSurface.effectiveCommands.length > 0 ? (
                  drawerSurface.effectiveCommands.map((cmd) => (
                    <CommandChip key={cmd} command={cmd} tone="effective" />
                  ))
                ) : (
                  <Text type="secondary">{copy.emptyCommands}</Text>
                )}
              </div>
            </div>

            <Divider style={{ marginBlock: 4 }} />

            {/* 待审批命令逐条决策 */}
            <div>
              <Text strong style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>
                {copy.drawerPendingTitle} ({drawerSurface.pendingCommands.length})
              </Text>
              {drawerSurface.pendingCommands.length === 0 ? (
                <Text type="secondary">{copy.emptyCommands}</Text>
              ) : (
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  {drawerSurface.pendingCommands.map((cmd) => (
                    <div
                      key={cmd}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 'var(--acf-radius-sm)',
                        backgroundColor: 'var(--acf-color-surface-raised)',
                        border: '1px solid var(--acf-color-border)',
                      }}
                    >
                      <CommandChip command={cmd} tone="pending" />
                      <Segmented
                        size="small"
                        value={pendingDecisions[cmd] ?? 'defer'}
                        onChange={(val) =>
                          setPendingDecisions((prev) => ({
                            ...prev,
                            [cmd]: val as PendingCommandDecision,
                          }))
                        }
                        options={[
                          { label: copy.drawerApproveChoice, value: 'approve' },
                          { label: copy.drawerRejectChoice, value: 'reject' },
                          { label: copy.drawerKeepPendingChoice, value: 'defer' },
                        ]}
                      />
                    </div>
                  ))}
                </Space>
              )}
            </div>

            <Divider style={{ marginBlock: 4 }} />

            {/* 已批命令（支持即时回收） */}
            <div>
              <Text strong style={{ display: 'block', marginBottom: 4, fontSize: 13 }}>
                {copy.drawerApprovedTitle} ({drawerSurface.approvedCommands.length})
              </Text>
              <Text
                style={{
                  display: 'block',
                  marginBottom: 8,
                  fontSize: 12,
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {copy.drawerRevokeHint}
              </Text>
              {drawerSurface.approvedCommands.length === 0 ? (
                <Text type="secondary">{copy.emptyCommands}</Text>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {drawerSurface.approvedCommands.map((cmd) => {
                    const markedRevoke = revokeSet.includes(cmd);
                    return (
                      <label
                        key={cmd}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '3px 8px',
                          borderRadius: 'var(--acf-radius-sm)',
                          cursor: 'pointer',
                          backgroundColor: markedRevoke
                            ? 'var(--acf-color-danger-bg)'
                            : 'var(--acf-color-success-bg)',
                          border: `1px solid ${
                            markedRevoke
                              ? 'var(--acf-color-danger-border)'
                              : 'var(--acf-color-success-border)'
                          }`,
                          color: markedRevoke
                            ? 'var(--acf-color-danger-text)'
                            : 'var(--acf-color-success-text)',
                          fontFamily: 'var(--acf-font-family-mono)',
                          fontSize: 12,
                        }}
                      >
                        <Checkbox
                          checked={markedRevoke}
                          onChange={(e) => {
                            setRevokeSet((prev) =>
                              e.target.checked
                                ? [...prev, cmd]
                                : prev.filter((item) => item !== cmd),
                            );
                          }}
                        />
                        <span>{cmd}</span>
                        {markedRevoke ? (
                          <span style={{ fontSize: 11, fontFamily: 'var(--acf-font-family-body)' }}>
                            ({copy.drawerRevokeToggle})
                          </span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {drawerSurface.platformAllowlist.length > 0 ? (
              <>
                <Divider style={{ marginBlock: 4 }} />
                <div>
                  <Text
                    style={{
                      display: 'block',
                      marginBottom: 6,
                      fontSize: 12,
                      color: 'var(--acf-color-text-secondary)',
                    }}
                  >
                    {copy.drawerAllowlistTitle} ({drawerSurface.platformAllowlist.length})
                  </Text>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {drawerSurface.platformAllowlist.map((cmd) => (
                      <CommandChip key={cmd} command={cmd} tone="neutral" />
                    ))}
                  </div>
                </div>
              </>
            ) : null}

            <Input.TextArea
              rows={2}
              maxLength={500}
              placeholder={copy.reviewNotePlaceholder}
              value={drawerNote}
              onChange={(e) => setDrawerNote(e.target.value)}
            />
          </Space>
        ) : null}
      </Drawer>
    </Space>
  );
}
