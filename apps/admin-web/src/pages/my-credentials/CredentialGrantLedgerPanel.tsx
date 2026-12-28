// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1498 > 900、CredentialGrantLedgerPanel@L318 函数体 1305 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UI-13：凭据按员工作用域授权台账与临期轮换预警面板（对接 W44-12）。
 *
 * 能力闭环：
 * - 顶部安全态势 KPI 卡：在用凭据数、有效授权数、7 天临期、30 天临期、超 90 天未轮换；
 * - 临期与超期轮换预警横幅（`/api/user-credentials/expiring?withinDays=14`），支持一键筛选与展开预警凭据明细；
 * - 多维筛选授权台账表（关键字、员工、状态、7d/14d/30d 临期快选、仅看超期未轮换），只显示脱敏掩码；
 * - 行操作一键「撤销授权」弹窗（可选撤销原因），调用 `revoke-by-id` 后实时刷新台账与预警。
 *
 * 自包含中英双语自适应（跟随全局 `i18n.language` 实时切换），无需修改共享 locale 文件即可接入。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Descriptions,
  Empty,
  Form,
  Input,
  Modal,
  Result,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  FilterOutlined,
  GlobalOutlined,
  KeyOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  SyncOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_EXPIRING_ALERT_DAYS,
  credentialLedgerApi,
} from '../../api/credentialLedger';
import LoadingState from '../../components/LoadingState';
import { getErrMsg, showApiError } from '../../utils/error';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import type { CredentialKind, GrantSubjectKind } from './types';

const { Text } = Typography;

// ── W44-12 后端契约类型（与 credential-grant-ledger.dto.ts 逐字段对齐） ───────

export type CredentialGrantExpiryState =
  | 'active'
  | 'expiring_soon'
  | 'expired'
  | 'revoked';

export type CredentialAlertSeverity = 'critical' | 'high' | 'medium';

export interface CredentialGrantLedgerQuery {
  employeeId?: string;
  status?: CredentialGrantExpiryState;
  expiringWithinDays?: number;
  search?: string;
}

export interface CredentialGrantLedgerItem {
  grantId: string;
  credentialId: string;
  credentialName: string;
  providerKey: string;
  credentialLabel: string;
  credentialKind: CredentialKind;
  ownerUserId: number;
  version: number;
  maskedPreview: string;
  granteeType: GrantSubjectKind;
  granteeId: string;
  granteeName: string | null;
  hostAllowlist: string[];
  expiresAt: string | null;
  daysUntilExpiry: number | null;
  expiryState: CredentialGrantExpiryState;
  rotationOverdue: boolean;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CredentialGrantLedgerSummary {
  totalCredentials: number;
  totalActiveGrants: number;
  expiringIn7Days: number;
  expiringIn30Days: number;
  expiredGrants: number;
  rotationOverdueCount: number;
}

export interface CredentialGrantLedgerResponse {
  items: CredentialGrantLedgerItem[];
  total: number;
  summary: CredentialGrantLedgerSummary;
}

export interface ExpiringCredentialAlertItem {
  credentialId: string;
  credentialName: string;
  providerKey: string;
  credentialLabel: string;
  credentialKind: CredentialKind;
  ownerUserId: number;
  version: number;
  maskedPreview: string;
  expiresAt: string | null;
  daysUntilExpiry: number | null;
  severity: CredentialAlertSeverity;
  rotationOverdue: boolean;
  activeGrantCount: number;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface CredentialExpiringAlertsResponse {
  withinDays: number;
  checkedAt: string;
  credentials: ExpiringCredentialAlertItem[];
  grants: CredentialGrantLedgerItem[];
  rotationOverdueCredentials: ExpiringCredentialAlertItem[];
  expiringCredentialCount: number;
  expiringGrantCount: number;
  rotationOverdueCount: number;
}

export interface RevokeGrantByIdBody {
  reason?: string;
}

export interface RevokeGrantByIdResponse {
  grantId: string;
  credentialId: string;
  revoked: boolean;
  alreadyRevoked: boolean;
  revokedAt: string;
}

export interface CredentialGrantLedgerPanelProps {
  /** 撤销授权成功后的可选回调（例如同步刷新父页凭据列表）。 */
  onGrantRevoked?: () => void;
}

// ── 内部常量与展示辅助 ────────────────────────────────────────────────────────

type StatusFilter = 'all' | CredentialGrantExpiryState;
type QuickExpiringDays = 7 | 14 | 30;

const QUICK_EXPIRING_OPTIONS: readonly QuickExpiringDays[] = [7, 14, 30];
const MAX_VISIBLE_HOSTS = 3;
const SEARCH_DEBOUNCE_MS = 280;

interface RevokeFormValues {
  reason?: string;
}

interface EmployeeOption {
  id: string;
  name: string;
}

const EMPTY_SUMMARY: CredentialGrantLedgerSummary = {
  totalCredentials: 0,
  totalActiveGrants: 0,
  expiringIn7Days: 0,
  expiringIn30Days: 0,
  expiredGrants: 0,
  rotationOverdueCount: 0,
};

function shortenId(id: string): string {
  if (id.length <= 16) return id;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

function severityTagColor(severity: CredentialAlertSeverity): string {
  if (severity === 'critical') return 'red';
  if (severity === 'high') return 'orange';
  return 'gold';
}

function statusTagColor(item: CredentialGrantLedgerItem): string {
  if (item.expiryState === 'active') return 'green';
  if (item.expiryState === 'revoked') return 'default';
  if (item.expiryState === 'expired') return 'volcano';
  if (item.daysUntilExpiry !== null && item.daysUntilExpiry <= 3) return 'red';
  if (item.daysUntilExpiry !== null && item.daysUntilExpiry <= 7) {
    return 'orange';
  }
  return 'gold';
}

function kindLabel(kind: CredentialKind, isEn: boolean): string {
  if (kind === 'oauth2') return 'OAuth2';
  if (kind === 'api_key') return 'API Key';
  return isEn ? 'Basic Auth' : '账密';
}

function subjectKindMeta(kind: GrantSubjectKind, isEn: boolean) {
  if (kind === 'employee') {
    return {
      color: 'blue',
      icon: <TeamOutlined aria-hidden />,
      text: isEn ? 'Employee' : '数字员工',
    };
  }
  if (kind === 'agent_session') {
    return {
      color: 'purple',
      icon: <RobotOutlined aria-hidden />,
      text: isEn ? 'Session' : '会话',
    };
  }
  return {
    color: 'cyan',
    icon: <UserOutlined aria-hidden />,
    text: isEn ? 'User' : '用户',
  };
}

function statusText(state: CredentialGrantExpiryState, isEn: boolean): string {
  switch (state) {
    case 'active':
      return isEn ? 'Active' : '生效中';
    case 'expiring_soon':
      return isEn ? 'Expiring Soon' : '即将到期';
    case 'expired':
      return isEn ? 'Expired' : '已过期';
    case 'revoked':
      return isEn ? 'Revoked' : '已撤销';
  }
}

function formatCountdown(
  item: CredentialGrantLedgerItem,
  isEn: boolean,
): { text: string; tone: 'danger' | 'warning' | 'secondary' } {
  if (item.expiryState === 'revoked') {
    return {
      text: item.revokedAt
        ? isEn
          ? `Revoked ${formatDateTime(item.revokedAt)}`
          : `撤销于 ${formatDateTime(item.revokedAt)}`
        : isEn
          ? 'Revoked'
          : '已撤销',
      tone: 'secondary',
    };
  }
  if (!item.expiresAt) {
    return {
      text: isEn ? 'No expiration' : '长期有效',
      tone: 'secondary',
    };
  }

  const diffMs = new Date(item.expiresAt).getTime() - Date.now();
  const days = item.daysUntilExpiry;

  if (item.expiryState === 'expired' || (days !== null && days <= 0)) {
    const overdueDays =
      days !== null ? Math.abs(days) : Math.max(0, Math.floor(-diffMs / 86_400_000));
    if (overdueDays === 0) {
      return {
        text: isEn ? 'Expired today' : '今日已过期',
        tone: 'danger',
      };
    }
    return {
      text: isEn
        ? `Expired ${overdueDays}d ago`
        : `已过期 ${overdueDays} 天`,
      tone: 'danger',
    };
  }

  if (Number.isFinite(diffMs) && diffMs > 0 && diffMs < 86_400_000) {
    const hours = Math.max(1, Math.ceil(diffMs / 3_600_000));
    return {
      text: isEn ? `${hours}h remaining` : `剩余 ${hours} 小时`,
      tone: 'danger',
    };
  }

  const leftDays = days ?? Math.max(1, Math.ceil(diffMs / 86_400_000));
  const tone =
    leftDays <= 3 ? 'danger' : leftDays <= 30 ? 'warning' : 'secondary';
  return {
    text: isEn ? `${leftDays}d remaining` : `剩余 ${leftDays} 天`,
    tone,
  };
}

// ── 主面板组件 ────────────────────────────────────────────────────────────────

export function CredentialGrantLedgerPanel({
  onGrantRevoked,
}: CredentialGrantLedgerPanelProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');

  const bi = useCallback(
    (zh: string, en: string) => (isEn ? en : zh),
    [isEn],
  );

  // ── 筛选状态 ──
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [expiringWithinDays, setExpiringWithinDays] = useState<
    number | undefined
  >(undefined);
  const [employeeIdFilter, setEmployeeIdFilter] = useState<string | undefined>(
    undefined,
  );
  const [rotationOverdueOnly, setRotationOverdueOnly] = useState(false);

  // ── 数据状态 ──
  const [ledgerData, setLedgerData] =
    useState<CredentialGrantLedgerResponse | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(true);
  const [ledgerError, setLedgerError] = useState<string | null>(null);

  const [alertsData, setAlertsData] =
    useState<CredentialExpiringAlertsResponse | null>(null);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [alertsExpanded, setAlertsExpanded] = useState(false);

  // 从台账与预警中累积可选数字员工，方便在筛选后仍保留选项展示
  const [knownEmployees, setKnownEmployees] = useState<
    Record<string, EmployeeOption>
  >({});

  const [reloadToken, setReloadToken] = useState(0);

  // ── 撤销授权弹窗状态 ──
  const [revokeTarget, setRevokeTarget] =
    useState<CredentialGrantLedgerItem | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeForm] = Form.useForm<RevokeFormValues>();

  // 关键字搜索防抖
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // 拉取授权台账
  useEffect(() => {
    const controller = new AbortController();
    setLedgerLoading(true);
    setLedgerError(null);

    credentialLedgerApi
      .getLedger(
        {
          ...(employeeIdFilter ? { employeeId: employeeIdFilter } : {}),
          ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
          ...(expiringWithinDays !== undefined ? { expiringWithinDays } : {}),
          ...(debouncedSearch ? { search: debouncedSearch } : {}),
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setLedgerData(res);
        setKnownEmployees((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const item of res.items) {
            if (item.granteeType === 'employee' && item.granteeId) {
              const displayName = item.granteeName || shortenId(item.granteeId);
              if (!next[item.granteeId] || next[item.granteeId].name !== displayName) {
                next[item.granteeId] = { id: item.granteeId, name: displayName };
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setLedgerError(getErrMsg(err));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLedgerLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    employeeIdFilter,
    statusFilter,
    expiringWithinDays,
    debouncedSearch,
    reloadToken,
  ]);

  // 拉取 14 天临期 & 超 90 天未轮换预警
  useEffect(() => {
    const controller = new AbortController();
    setAlertsError(null);

    credentialLedgerApi
      .getExpiring(DEFAULT_EXPIRING_ALERT_DAYS, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setAlertsData(res);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setAlertsError(getErrMsg(err));
        }
      });

    return () => controller.abort();
  }, [reloadToken]);

  const reloadAll = useCallback(() => {
    setReloadToken((v) => v + 1);
  }, []);

  // ── 筛选交互（互斥条件自动消解，防止无意组出必空交集） ──

  const handleStatusChange = useCallback((next: StatusFilter) => {
    setStatusFilter(next);
    if (next === 'expired' || next === 'revoked') {
      setExpiringWithinDays(undefined);
    }
  }, []);

  const handleQuickExpiringToggle = useCallback((days: number) => {
    setRotationOverdueOnly(false);
    setExpiringWithinDays((prev) => {
      if (prev === days) return undefined;
      return days;
    });
    setStatusFilter((prev) =>
      prev === 'expired' || prev === 'revoked' ? 'all' : prev,
    );
  }, []);

  const handleApplyExpiringFilter = useCallback((days: number) => {
    setStatusFilter('all');
    setRotationOverdueOnly(false);
    setExpiringWithinDays(days);
  }, []);

  const handleToggleRotationOverdue = useCallback(() => {
    setRotationOverdueOnly((prev) => {
      const next = !prev;
      if (next) {
        setStatusFilter('all');
        setExpiringWithinDays(undefined);
      }
      return next;
    });
  }, []);

  const handleFocusRotationOverdue = useCallback(() => {
    setStatusFilter('all');
    setExpiringWithinDays(undefined);
    setRotationOverdueOnly(true);
  }, []);

  const handleResetFilters = useCallback(() => {
    setSearchInput('');
    setDebouncedSearch('');
    setStatusFilter('all');
    setExpiringWithinDays(undefined);
    setEmployeeIdFilter(undefined);
    setRotationOverdueOnly(false);
  }, []);

  const handleSearchSubmit = useCallback((value: string) => {
    setSearchInput(value);
    setDebouncedSearch(value.trim());
  }, []);

  // ── 撤销授权流程 ──

  const openRevokeModal = useCallback(
    (row: CredentialGrantLedgerItem) => {
      revokeForm.resetFields();
      setRevokeTarget(row);
    },
    [revokeForm],
  );

  const closeRevokeModal = useCallback(() => {
    if (revoking) return;
    setRevokeTarget(null);
    revokeForm.resetFields();
  }, [revoking, revokeForm]);

  const handleConfirmRevoke = useCallback(async () => {
    if (!revokeTarget) return;
    let values: RevokeFormValues;
    try {
      values = await revokeForm.validateFields();
    } catch {
      return;
    }

    setRevoking(true);
    try {
      const reason = values.reason?.trim();
      const res = await credentialLedgerApi.revokeGrantById(
        revokeTarget.grantId,
        reason ? { reason } : undefined,
      );
      if (res.alreadyRevoked) {
        message.info(
          bi(
            '该授权此前已被撤销，已为您同步最新状态',
            'This grant was already revoked; ledger refreshed.',
          ),
        );
      } else {
        message.success(
          bi('授权已撤销，关联主体访问权限已失效', 'Grant revoked successfully.'),
        );
      }
      setRevokeTarget(null);
      revokeForm.resetFields();
      reloadAll();
      onGrantRevoked?.();
    } catch (err: unknown) {
      showApiError(
        err,
        bi('撤销授权失败，请稍后重试', 'Failed to revoke grant.'),
      );
    } finally {
      setRevoking(false);
    }
  }, [revokeTarget, revokeForm, bi, reloadAll, onGrantRevoked]);

  // ── 派生视图数据 ──

  const summary = ledgerData?.summary ?? EMPTY_SUMMARY;

  const visibleItems = useMemo(() => {
    const raw = ledgerData?.items ?? [];
    if (!rotationOverdueOnly) return raw;
    return raw.filter((item) => item.rotationOverdue);
  }, [ledgerData, rotationOverdueOnly]);

  const employeeOptions = useMemo(() => {
    return Object.values(knownEmployees)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((emp) => ({
        value: emp.id,
        label:
          emp.name === shortenId(emp.id)
            ? emp.id
            : `${emp.name} (${shortenId(emp.id)})`,
      }));
  }, [knownEmployees]);

  const hasActiveFilter =
    debouncedSearch.length > 0 ||
    statusFilter !== 'all' ||
    expiringWithinDays !== undefined ||
    Boolean(employeeIdFilter) ||
    rotationOverdueOnly;

  const totalAlertSignals =
    (alertsData?.expiringCredentialCount ?? 0) +
    (alertsData?.expiringGrantCount ?? 0) +
    (alertsData?.rotationOverdueCount ?? 0);

  const hasCriticalAlert = useMemo(() => {
    if (!alertsData) return false;
    if (alertsData.credentials.some((c) => c.severity === 'critical')) {
      return true;
    }
    return alertsData.grants.some(
      (g) => g.daysUntilExpiry !== null && g.daysUntilExpiry <= 3,
    );
  }, [alertsData]);

  // ── 表格列定义 ──

  const columns = useMemo<ColumnsType<CredentialGrantLedgerItem>>(
    () => [
      {
        title: bi('凭据与掩码预览', 'Credential & Mask'),
        key: 'credential',
        width: 260,
        render: (_, row) => (
          <Space orientation="vertical" size={2} style={{ maxWidth: 245 }}>
            <Space size={6} wrap>
              <Text strong ellipsis={{ tooltip: row.credentialName }}>
                {row.credentialLabel}
              </Text>
              <Tag style={{ marginInlineEnd: 0 }}>
                {kindLabel(row.credentialKind, isEn)}
              </Tag>
            </Space>
            <Text type="secondary" code style={{ fontSize: 12 }}>
              {row.providerKey}
            </Text>
            {row.maskedPreview ? (
              <Tooltip title={row.maskedPreview}>
                <Text
                  type="secondary"
                  ellipsis
                  style={{
                    fontSize: 12,
                    fontFamily: 'monospace',
                    maxWidth: 240,
                    display: 'block',
                  }}
                >
                  {row.maskedPreview}
                </Text>
              </Tooltip>
            ) : (
              <Text type="secondary" style={{ fontSize: 12 }}>
                —
              </Text>
            )}
          </Space>
        ),
      },
      {
        title: bi('版本 / 轮换', 'Version / Rotation'),
        key: 'version',
        width: 150,
        render: (_, row) => (
          <Space orientation="vertical" size={4}>
            <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
              v{row.version}
            </Tag>
            {row.rotationOverdue ? (
              <Tooltip
                title={bi(
                  '该凭据已超过 90 天未轮换，建议尽快在凭据列表执行轮换',
                  'This credential has not been rotated for over 90 days. Rotation recommended.',
                )}
              >
                <Tag
                  color="error"
                  icon={<ExclamationCircleOutlined aria-hidden />}
                  style={{ marginInlineEnd: 0 }}
                >
                  {bi('超 90 天未轮换', 'Rotation overdue')}
                </Tag>
              </Tooltip>
            ) : (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('轮换周期正常', 'Within 90d cycle')}
              </Text>
            )}
          </Space>
        ),
      },
      {
        title: bi('被授权员工 / 主体', 'Grantee Scope'),
        key: 'grantee',
        width: 220,
        render: (_, row) => {
          const meta = subjectKindMeta(row.granteeType, isEn);
          const isEmployee = row.granteeType === 'employee';
          return (
            <Space orientation="vertical" size={2}>
              <Space size={6} wrap>
                <Tag
                  color={meta.color}
                  icon={meta.icon}
                  style={{ marginInlineEnd: 0 }}
                >
                  {meta.text}
                </Tag>
                {row.granteeName ? (
                  isEmployee ? (
                    <Tooltip
                      title={bi(
                        '点击按该数字员工筛选',
                        'Click to filter by this employee',
                      )}
                    >
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto', fontWeight: 500 }}
                        onClick={() => setEmployeeIdFilter(row.granteeId)}
                      >
                        {row.granteeName}
                      </Button>
                    </Tooltip>
                  ) : (
                    <Text strong>{row.granteeName}</Text>
                  )
                ) : null}
              </Space>
              <Tooltip title={row.granteeId}>
                <Text
                  type="secondary"
                  code
                  style={{ fontSize: 12 }}
                >
                  {shortenId(row.granteeId)}
                </Text>
              </Tooltip>
            </Space>
          );
        },
      },
      {
        title: bi('允许访问主机白名单', 'Host Allowlist'),
        dataIndex: 'hostAllowlist',
        key: 'hostAllowlist',
        width: 230,
        render: (hosts: string[]) => {
          if (!hosts || hosts.length === 0) {
            return <Text type="secondary">—</Text>;
          }
          const head = hosts.slice(0, MAX_VISIBLE_HOSTS);
          const rest = hosts.slice(MAX_VISIBLE_HOSTS);
          return (
            <Space size={[4, 4]} wrap>
              {head.map((host) => (
                <Tag
                  key={host}
                  icon={<GlobalOutlined aria-hidden />}
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                >
                  {host}
                </Tag>
              ))}
              {rest.length > 0 && (
                <Tooltip title={hosts.join(', ')}>
                  <Tag color="blue">+{rest.length}</Tag>
                </Tooltip>
              )}
            </Space>
          );
        },
      },
      {
        title: bi('状态与剩余有效期', 'Status & Validity'),
        key: 'validity',
        width: 195,
        render: (_, row) => {
          const countdown = formatCountdown(row, isEn);
          const countdownColor =
            countdown.tone === 'danger'
              ? token.colorError
              : countdown.tone === 'warning'
                ? token.colorWarning
                : token.colorTextSecondary;
          return (
            <Space orientation="vertical" size={2}>
              <Tag color={statusTagColor(row)} style={{ marginInlineEnd: 0 }}>
                {statusText(row.expiryState, isEn)}
              </Tag>
              <Tooltip
                title={
                  row.expiresAt
                    ? bi(
                        `到期时刻：${formatDateTime(row.expiresAt)}`,
                        `Expires at: ${formatDateTime(row.expiresAt)}`,
                      )
                    : undefined
                }
              >
                <Text
                  style={{
                    fontSize: 12,
                    color: countdownColor,
                    fontWeight: countdown.tone === 'danger' ? 600 : 400,
                  }}
                >
                  {countdown.text}
                </Text>
              </Tooltip>
            </Space>
          );
        },
      },
      {
        title: bi('最近使用', 'Last Used'),
        key: 'lastUsedAt',
        width: 175,
        render: (_, row) => (
          <Space orientation="vertical" size={2}>
            {row.lastUsedAt ? (
              <Tooltip title={formatDateTime(row.lastUsedAt)}>
                <Text>{formatRelativeTime(row.lastUsedAt)}</Text>
              </Tooltip>
            ) : (
              <Text type="secondary">{bi('尚未使用', 'Never used')}</Text>
            )}
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi(
                `授权于 ${formatDateTime(row.createdAt)}`,
                `Granted ${formatDateTime(row.createdAt)}`,
              )}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('操作', 'Action'),
        key: 'action',
        fixed: 'right',
        width: 112,
        render: (_, row) =>
          row.expiryState === 'revoked' ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('已撤销', 'Revoked')}
            </Text>
          ) : (
            <Button
              type="link"
              danger
              size="small"
              icon={<StopOutlined aria-hidden />}
              onClick={() => openRevokeModal(row)}
            >
              {bi('撤销授权', 'Revoke')}
            </Button>
          ),
      },
    ],
    [bi, isEn, openRevokeModal, token.colorError, token.colorTextSecondary, token.colorWarning],
  );

  // ── KPI 卡片样式助手 ──
  const kpiCardStyle = (active: boolean, accentColor?: string) => ({
    cursor: 'pointer' as const,
    height: '100%',
    borderColor: active ? accentColor ?? token.colorPrimary : undefined,
    boxShadow: active
      ? `0 0 0 1px ${accentColor ?? token.colorPrimary}`
      : undefined,
    transition: 'border-color 0.2s, box-shadow 0.2s',
  });

  // ── 预警横幅描述区 ──
  const renderAlertDetails = () => {
    if (!alertsData) return null;
    const parts: string[] = [];
    if (alertsData.expiringCredentialCount > 0) {
      parts.push(
        bi(
          `${alertsData.expiringCredentialCount} 项凭据将在 ${alertsData.withinDays} 天内到期`,
          `${alertsData.expiringCredentialCount} credential(s) expiring within ${alertsData.withinDays}d`,
        ),
      );
    }
    if (alertsData.expiringGrantCount > 0) {
      parts.push(
        bi(
          `${alertsData.expiringGrantCount} 条有效授权即将到期`,
          `${alertsData.expiringGrantCount} active grant(s) expiring soon`,
        ),
      );
    }
    if (alertsData.rotationOverdueCount > 0) {
      parts.push(
        bi(
          `${alertsData.rotationOverdueCount} 项在用凭据超过 90 天未轮换`,
          `${alertsData.rotationOverdueCount} active credential(s) overdue for 90d+ rotation`,
        ),
      );
    }

    const hasDetailItems =
      alertsData.credentials.length > 0 ||
      alertsData.rotationOverdueCredentials.length > 0;

    return (
      <Space orientation="vertical" size={8} style={{ width: '100%' }}>
        <Space wrap size={8} align="center">
          <Text>{parts.join(isEn ? ' · ' : '；')}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi(
              `巡检时间：${formatDateTime(alertsData.checkedAt)}`,
              `Checked ${formatDateTime(alertsData.checkedAt)}`,
            )}
          </Text>
        </Space>

        <Space wrap size={8}>
          {summary.expiringIn7Days > 0 && (
            <Button
              size="small"
              danger
              onClick={() => handleApplyExpiringFilter(7)}
            >
              {bi(
                `筛选 7 天内临期 (${summary.expiringIn7Days})`,
                `Filter 7d Expiring (${summary.expiringIn7Days})`,
              )}
            </Button>
          )}
          {alertsData.expiringGrantCount > 0 && (
            <Button
              size="small"
              onClick={() =>
                handleApplyExpiringFilter(alertsData.withinDays)
              }
            >
              {bi(
                `筛选 ${alertsData.withinDays} 天临期授权 (${alertsData.expiringGrantCount})`,
                `Filter ${alertsData.withinDays}d Expiring (${alertsData.expiringGrantCount})`,
              )}
            </Button>
          )}
          {alertsData.rotationOverdueCount > 0 && (
            <Button
              size="small"
              onClick={handleFocusRotationOverdue}
            >
              {bi(
                `筛选超 90 天未轮换 (${alertsData.rotationOverdueCount})`,
                `Filter 90d+ Overdue (${alertsData.rotationOverdueCount})`,
              )}
            </Button>
          )}
          {hasDetailItems && (
            <Button
              type="link"
              size="small"
              style={{ paddingInline: 4 }}
              onClick={() => setAlertsExpanded((v) => !v)}
            >
              {alertsExpanded
                ? bi('收起预警凭据清单', 'Hide credential breakdown')
                : bi('查看预警凭据明细', 'View affected credentials')}
            </Button>
          )}
        </Space>

        {alertsExpanded && hasDetailItems && (
          <div
            style={{
              marginTop: 4,
              paddingTop: 8,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Space orientation="vertical" size={6} style={{ width: '100%' }}>
              {alertsData.credentials.length > 0 && (
                <div>
                  <Text strong style={{ fontSize: 12, marginRight: 8 }}>
                    {bi('临期凭据：', 'Expiring credentials:')}
                  </Text>
                  <Space size={[6, 6]} wrap>
                    {alertsData.credentials.map((cred) => (
                      <Tooltip
                        key={cred.credentialId}
                        title={
                          cred.maskedPreview
                            ? `${cred.maskedPreview} · ${bi(
                                `生效授权 ${cred.activeGrantCount} 条`,
                                `${cred.activeGrantCount} active grant(s)`,
                              )}`
                            : bi(
                                `生效授权 ${cred.activeGrantCount} 条`,
                                `${cred.activeGrantCount} active grant(s)`,
                              )
                        }
                      >
                        <Tag
                          color={severityTagColor(cred.severity)}
                          style={{ cursor: 'pointer' }}
                          onClick={() => {
                            handleResetFilters();
                            setSearchInput(cred.credentialName);
                            setDebouncedSearch(cred.credentialName);
                          }}
                        >
                          {cred.credentialName} (v{cred.version} ·{' '}
                          {cred.daysUntilExpiry !== null
                            ? bi(
                                `剩 ${cred.daysUntilExpiry} 天`,
                                `${cred.daysUntilExpiry}d left`,
                              )
                            : '—'}
                          )
                        </Tag>
                      </Tooltip>
                    ))}
                  </Space>
                </div>
              )}

              {alertsData.rotationOverdueCredentials.length > 0 && (
                <div>
                  <Text strong style={{ fontSize: 12, marginRight: 8 }}>
                    {bi('超 90 天未轮换：', 'Rotation overdue (>90d):')}
                  </Text>
                  <Space size={[6, 6]} wrap>
                    {alertsData.rotationOverdueCredentials.map((cred) => (
                      <Tooltip
                        key={cred.credentialId}
                        title={bi(
                          `有效授权 ${cred.activeGrantCount} 条 · 创建于 ${formatDateTime(cred.createdAt)}`,
                          `${cred.activeGrantCount} active grant(s) · created ${formatDateTime(cred.createdAt)}`,
                        )}
                      >
                        <Tag
                          color="warning"
                          icon={<SyncOutlined aria-hidden />}
                          style={{ cursor: 'pointer' }}
                          onClick={() => {
                            handleResetFilters();
                            setSearchInput(cred.credentialName);
                            setDebouncedSearch(cred.credentialName);
                          }}
                        >
                          {cred.credentialName} (v{cred.version} ·{' '}
                          {bi(
                            `${cred.activeGrantCount} 授权`,
                            `${cred.activeGrantCount} grants`,
                          )}
                          )
                        </Tag>
                      </Tooltip>
                    ))}
                  </Space>
                </div>
              )}
            </Space>
          </div>
        )}
      </Space>
    );
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {/* 1. 顶部安全态势 KPI 卡 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))',
          gap: 12,
        }}
      >
        <Card
          size="small"
          hoverable
          style={kpiCardStyle(!hasActiveFilter, token.colorPrimary)}
          onClick={handleResetFilters}
        >
          <Statistic
            title={
              <Text type="secondary" style={{ fontSize: 13 }}>
                {bi('在用凭据数', 'Credentials in Scope')}
              </Text>
            }
            value={summary.totalCredentials}
            prefix={
              <KeyOutlined
                aria-hidden
                style={{ color: token.colorPrimary }}
              />
            }
            styles={{ content: { fontSize: 24 } }}
          />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi('当前可见范围总量', 'Total visible credentials')}
          </Text>
        </Card>

        <Card
          size="small"
          hoverable
          style={kpiCardStyle(
            statusFilter === 'active' && !expiringWithinDays && !rotationOverdueOnly,
            token.colorSuccess,
          )}
          onClick={() => {
            setExpiringWithinDays(undefined);
            setRotationOverdueOnly(false);
            setStatusFilter((prev) => (prev === 'active' ? 'all' : 'active'));
          }}
        >
          <Statistic
            title={
              <Text type="secondary" style={{ fontSize: 13 }}>
                {bi('有效授权数', 'Active Grants')}
              </Text>
            }
            value={summary.totalActiveGrants}
            prefix={
              <SafetyCertificateOutlined
                aria-hidden
                style={{ color: token.colorSuccess }}
              />
            }
            styles={{
              content: {
                fontSize: 24,
                color: token.colorSuccess,
              },
            }}
          />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {summary.expiredGrants > 0
              ? bi(
                  `另有 ${summary.expiredGrants} 条已过期未撤销`,
                  `${summary.expiredGrants} expired & unrevoked`,
                )
              : bi('未撤销且未过期授权', 'Non-revoked & unexpired')}
          </Text>
        </Card>

        <Card
          size="small"
          hoverable
          style={kpiCardStyle(
            expiringWithinDays === 7,
            summary.expiringIn7Days > 0 ? token.colorError : token.colorWarning,
          )}
          onClick={() => handleQuickExpiringToggle(7)}
        >
          <Statistic
            title={
              <Text type="secondary" style={{ fontSize: 13 }}>
                {bi('7 天内临期', 'Expiring ≤ 7d')}
              </Text>
            }
            value={summary.expiringIn7Days}
            prefix={
              <ClockCircleOutlined
                aria-hidden
                style={{
                  color:
                    summary.expiringIn7Days > 0
                      ? token.colorError
                      : token.colorTextQuaternary,
                }}
              />
            }
            styles={{
              content: {
                fontSize: 24,
                color:
                  summary.expiringIn7Days > 0
                    ? token.colorError
                    : token.colorText,
              },
            }}
          />
          <Text
            type={summary.expiringIn7Days > 0 ? 'danger' : 'secondary'}
            style={{ fontSize: 12 }}
          >
            {summary.expiringIn7Days > 0
              ? bi('高优先级，建议尽快续期或轮换', 'Urgent: renew or rotate soon')
              : bi('暂无 7 天内到期授权', 'No grants expiring in 7d')}
          </Text>
        </Card>

        <Card
          size="small"
          hoverable
          style={kpiCardStyle(expiringWithinDays === 30, token.colorWarning)}
          onClick={() => handleQuickExpiringToggle(30)}
        >
          <Statistic
            title={
              <Text type="secondary" style={{ fontSize: 13 }}>
                {bi('30 天内临期', 'Expiring ≤ 30d')}
              </Text>
            }
            value={summary.expiringIn30Days}
            prefix={
              <CalendarOutlined
                aria-hidden
                style={{
                  color:
                    summary.expiringIn30Days > 0
                      ? token.colorWarning
                      : token.colorTextQuaternary,
                }}
              />
            }
            styles={{
              content: {
                fontSize: 24,
                color:
                  summary.expiringIn30Days > 0
                    ? token.colorWarning
                    : token.colorText,
              },
            }}
          />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi('点击快速筛选 30 天临期授权', 'Click to filter 30d expiring')}
          </Text>
        </Card>

        <Card
          size="small"
          hoverable
          style={kpiCardStyle(
            rotationOverdueOnly,
            summary.rotationOverdueCount > 0
              ? token.colorError
              : token.colorWarning,
          )}
          onClick={handleToggleRotationOverdue}
        >
          <Statistic
            title={
              <Space size={6}>
                <Text type="secondary" style={{ fontSize: 13 }}>
                  {bi('超 90 天未轮换', 'Rotation Overdue (>90d)')}
                </Text>
                {summary.rotationOverdueCount > 0 && (
                  <Badge status="error" />
                )}
              </Space>
            }
            value={summary.rotationOverdueCount}
            prefix={
              <ExclamationCircleOutlined
                aria-hidden
                style={{
                  color:
                    summary.rotationOverdueCount > 0
                      ? token.colorWarning
                      : token.colorTextQuaternary,
                }}
              />
            }
            styles={{
              content: {
                fontSize: 24,
                color:
                  summary.rotationOverdueCount > 0
                    ? token.colorWarning
                    : token.colorText,
              },
            }}
          />
          <Text
            type={summary.rotationOverdueCount > 0 ? 'warning' : 'secondary'}
            style={{ fontSize: 12 }}
          >
            {summary.rotationOverdueCount > 0
              ? bi('存在超期在用凭据，请及时轮换', 'Action advised: rotate stale keys')
              : bi('全部在用凭据轮换周期健康', 'All active keys within 90d')}
          </Text>
        </Card>
      </div>

      {/* 2. 临期与超期轮换提醒横幅（来自 /api/user-credentials/expiring） */}
      {alertsError && (
        <Alert
          type="warning"
          showIcon
          title={bi('临期巡检预警加载失败', 'Failed to load expiring alerts')}
          description={alertsError}
          action={
            <Button size="small" onClick={reloadAll}>
              {bi('重试', 'Retry')}
            </Button>
          }
        />
      )}

      {!alertsError && alertsData && totalAlertSignals > 0 && (
        <Alert
          type={hasCriticalAlert ? 'error' : 'warning'}
          showIcon
          title={
            hasCriticalAlert
              ? bi(
                  '存在高危临期凭据或授权（≤ 3 天到期），请立即处理',
                  'Critical credential or grant expiration detected (≤ 3 days)',
                )
              : bi(
                  '凭据临期与轮换安全提醒',
                  'Credential expiration & rotation hygiene reminder',
                )
          }
          description={renderAlertDetails()}
        />
      )}

      {!alertsError &&
        alertsData &&
        totalAlertSignals === 0 &&
        summary.totalCredentials > 0 && (
          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined aria-hidden />}
            title={bi(
              `未来 ${alertsData.withinDays} 天内无临期凭据或授权，且无超 90 天未轮换凭据`,
              `All clear: no credentials or grants expiring within ${alertsData.withinDays}d, and none overdue for rotation`,
            )}
          />
        )}

      {/* 3. 筛选栏 + 授权台账表 */}
      <Card variant="borderless">
        <Space
          orientation="vertical"
          size={12}
          style={{ width: '100%', marginBottom: 16 }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 10,
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Space wrap size={10}>
              <Input.Search
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onSearch={handleSearchSubmit}
                allowClear
                placeholder={bi(
                  '搜索凭据名、员工名/ID、白名单主机…',
                  'Search credential, employee, or host...',
                )}
                style={{ width: 270 }}
              />

              <Select<StatusFilter>
                value={statusFilter}
                onChange={handleStatusChange}
                style={{ width: 150 }}
                options={[
                  { value: 'all', label: bi('全部状态', 'All statuses') },
                  { value: 'active', label: bi('生效中', 'Active') },
                  {
                    value: 'expiring_soon',
                    label: bi('即将到期 (≤30天)', 'Expiring Soon'),
                  },
                  { value: 'expired', label: bi('已过期', 'Expired') },
                  { value: 'revoked', label: bi('已撤销', 'Revoked') },
                ]}
              />

              {employeeOptions.length > 0 && (
                <Select<string>
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  value={employeeIdFilter}
                  onChange={(val) => setEmployeeIdFilter(val)}
                  placeholder={bi('按数字员工筛选', 'Filter by employee')}
                  style={{ minWidth: 190 }}
                  options={employeeOptions}
                />
              )}

              <Space size={6} wrap>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  <FilterOutlined aria-hidden style={{ marginRight: 4 }} />
                  {bi('临期快选：', 'Expiring:')}
                </Text>
                {QUICK_EXPIRING_OPTIONS.map((days) => {
                  const selected = expiringWithinDays === days;
                  return (
                    <Button
                      key={days}
                      size="small"
                      type={selected ? 'primary' : 'default'}
                      ghost={selected}
                      onClick={() => handleQuickExpiringToggle(days)}
                    >
                      {days}d
                    </Button>
                  );
                })}
              </Space>

              <Button
                size="small"
                type={rotationOverdueOnly ? 'primary' : 'default'}
                danger={rotationOverdueOnly}
                icon={<ExclamationCircleOutlined aria-hidden />}
                onClick={handleToggleRotationOverdue}
              >
                {bi('仅看超 90 天未轮换', 'Rotation Overdue')}
              </Button>
            </Space>

            <Space size={8}>
              {hasActiveFilter && (
                <Button size="small" onClick={handleResetFilters}>
                  {bi('重置筛选', 'Reset')}
                </Button>
              )}
              <Button
                icon={<ReloadOutlined aria-hidden />}
                loading={ledgerLoading}
                onClick={reloadAll}
              >
                {bi('刷新', 'Refresh')}
              </Button>
            </Space>
          </div>

          {employeeIdFilter && (
            <Space size={6} wrap>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('当前员工过滤：', 'Employee scope:')}
              </Text>
              <Tag
                color="blue"
                closable
                onClose={() => setEmployeeIdFilter(undefined)}
              >
                {knownEmployees[employeeIdFilter]?.name ??
                  shortenId(employeeIdFilter)}
              </Tag>
            </Space>
          )}
        </Space>

        {ledgerLoading && !ledgerData ? (
          <LoadingState
            ariaLabel={bi('正在加载凭据授权台账', 'Loading credential grant ledger')}
          />
        ) : ledgerError && !ledgerData ? (
          <Result
            status="warning"
            title={bi('凭据授权台账加载失败', 'Failed to load grant ledger')}
            subTitle={ledgerError}
            extra={
              <Button type="primary" onClick={reloadAll}>
                {bi('重试', 'Retry')}
              </Button>
            }
          />
        ) : (
          <>
            {ledgerError && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                title={bi('刷新台账失败，当前显示上次缓存结果', 'Refresh failed; showing previous snapshot')}
                description={ledgerError}
                action={
                  <Button size="small" onClick={reloadAll}>
                    {bi('重试', 'Retry')}
                  </Button>
                }
              />
            )}

            {visibleItems.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  hasActiveFilter
                    ? bi(
                        '当前筛选条件下没有匹配的授权记录',
                        'No credential grants match the current filters',
                      )
                    : bi(
                        '暂无凭据授权台账记录',
                        'No credential grant records found yet',
                      )
                }
              >
                {hasActiveFilter && (
                  <Button onClick={handleResetFilters}>
                    {bi('清空筛选条件', 'Clear filters')}
                  </Button>
                )}
              </Empty>
            ) : (
              <Table<CredentialGrantLedgerItem>
                rowKey="grantId"
                size="middle"
                loading={ledgerLoading}
                dataSource={visibleItems}
                columns={columns}
                scroll={{ x: 1180 }}
                pagination={{
                  defaultPageSize: 15,
                  showSizeChanger: true,
                  pageSizeOptions: [15, 30, 50, 100],
                  showTotal: (total) =>
                    bi(`共 ${total} 条授权记录`, `${total} grant record(s)`),
                }}
              />
            )}
          </>
        )}
      </Card>

      {/* 4. 一键撤销授权 Modal */}
      <Modal
        title={bi('撤销凭据授权', 'Revoke Credential Grant')}
        open={revokeTarget !== null}
        onOk={() => void handleConfirmRevoke()}
        onCancel={closeRevokeModal}
        confirmLoading={revoking}
        okText={bi('确认撤销', 'Revoke Grant')}
        cancelText={bi('取消', 'Cancel')}
        okButtonProps={{ danger: true }}
        mask={{ closable: !revoking }}
        destroyOnHidden
        width={540}
      >
        {revokeTarget && (
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <Alert
              type="warning"
              showIcon
              title={bi(
                '撤销操作立即生效且不可逆',
                'Revocation takes effect immediately and cannot be undone',
              )}
              description={bi(
                '撤销后被授权主体将无法继续使用该凭据访问白名单主机，本次操作将记录至审计日志。',
                'The grantee will immediately lose access to the allowlisted hosts via this grant. This action is audited.',
              )}
            />

            <Descriptions size="small" column={1} bordered>
              <Descriptions.Item label={bi('凭据', 'Credential')}>
                <Space size={6} wrap>
                  <Text strong>{revokeTarget.credentialName}</Text>
                  <Tag color="geekblue">v{revokeTarget.version}</Tag>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={bi('被授权主体', 'Grantee')}>
                <Space size={6} wrap>
                  <Tag color={subjectKindMeta(revokeTarget.granteeType, isEn).color}>
                    {subjectKindMeta(revokeTarget.granteeType, isEn).text}
                  </Tag>
                  {revokeTarget.granteeName && (
                    <Text strong>{revokeTarget.granteeName}</Text>
                  )}
                  <Text type="secondary" code>
                    {revokeTarget.granteeId}
                  </Text>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={bi('主机白名单', 'Host Allowlist')}>
                {revokeTarget.hostAllowlist.length > 0 ? (
                  <Space size={[4, 4]} wrap>
                    {revokeTarget.hostAllowlist.map((h) => (
                      <Tag key={h} style={{ fontFamily: 'monospace' }}>
                        {h}
                      </Tag>
                    ))}
                  </Space>
                ) : (
                  <Text type="secondary">—</Text>
                )}
              </Descriptions.Item>
            </Descriptions>

            <Form form={revokeForm} layout="vertical" preserve={false}>
              <Form.Item
                name="reason"
                label={bi('撤销原因（可选）', 'Revocation reason (optional)')}
                rules={[
                  {
                    max: 200,
                    message: bi(
                      '撤销原因最多 200 个字符',
                      'Reason must be 200 characters or fewer',
                    ),
                  },
                ]}
              >
                <Input.TextArea
                  rows={3}
                  maxLength={200}
                  showCount
                  placeholder={bi(
                    '例如：员工调岗回收权限、凭据疑似泄露紧急吊销…',
                    'e.g., Employee offboarded, routine least-privilege cleanup...',
                  )}
                />
              </Form.Item>
            </Form>
          </Space>
        )}
      </Modal>
    </Space>
  );
}

export default CredentialGrantLedgerPanel;
