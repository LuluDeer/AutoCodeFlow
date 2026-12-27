// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1747 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 凭据轮换/撤销影响面预检抽屉（FEAT-CRED-IMPACT-UI）。
 *
 * 对接 `GET /api/user-credentials/:id/impact`（`CredentialImpactResponseDto`），
 * 在执行高危吊销或轮换前呈现完整的爆炸半径与依赖明细：
 * - 顶部爆炸半径风险横幅（`none` 绿 / `low` 蓝 / `medium` 橙 / `high` 红 + 引用总数 + 凭据状态/到期）；
 * - fail-open 降级提示横幅（当 `degradedSections` 非空时醒目提示哪些聚合段未完整返回）；
 * - 三块受影响资源明细表：受影响数字员工环境变量绑定（可点击跳 `/employees/:id`）、
 *   活跃员工授权、关联 MCP 服务；
 * - 底部交互式「安全轮换操作核对清单（Rotation Playbook Checklist）」（优先承接后端动态生成的
 *   `checklistZh` / `checklistEn`，可逐项勾选确认）+ 「全部确认后继续吊销/轮换」动作回调 `onProceedRevoke`。
 *
 * 内置中英双语自适应（跟随全局 `i18n.language`），零未注册全局 i18n key，
 * 零硬编码色值，适配亮/暗主题与 `prefers-reduced-motion`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Drawer,
  Empty,
  Progress,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ApiOutlined,
  ArrowRightOutlined,
  CheckCircleFilled,
  CheckSquareOutlined,
  ExclamationCircleFilled,
  InfoCircleFilled,
  KeyOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { Link, useInRouterContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getCredentialImpact } from '../../api/credentialImpact';
import StateError from '../../components/StateError';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import { useIsMobile } from '../../hooks/useIsMobile';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { FONT_STACKS, SEMANTIC_TEXT } from '../../theme/tokens';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import type { CredentialKind, GrantSubjectKind, UserCredential } from './types';
import '../../i18n';

const { Text } = Typography;

// ─── 契约类型（单源定义，由 src/api/credentialImpact.ts 重导出） ─────────────

export type CredentialImpactRiskLevel = 'none' | 'low' | 'medium' | 'high';

export type CredentialImpactStatus =
  | 'active'
  | 'revoked'
  | 'expired'
  | 'refresh_failed';

export type CredentialImpactMcpStatus =
  | 'connected'
  | 'connecting'
  | 'disconnected'
  | 'error'
  | string;

export interface CredentialImpactSummary {
  totalReferences: number;
  envBindingCount: number;
  activeGrantCount: number;
  mcpServerCount: number;
  affectedEmployeeCount?: number;
}

export interface CredentialImpactEnvBinding {
  id?: string;
  bindingId?: string;
  employeeId: string;
  employeeName?: string | null;
  envKey?: string;
  key?: string;
  enabled?: boolean;
  description?: string | null;
  updatedAt?: string | null;
}

export interface CredentialImpactGrant {
  id?: string;
  grantId?: string;
  subjectKind?: GrantSubjectKind | string;
  granteeType?: GrantSubjectKind | string;
  subjectId?: string;
  granteeId?: string;
  employeeId?: string;
  subjectName?: string | null;
  granteeName?: string | null;
  employeeName?: string | null;
  allow?: string[];
  hostAllowlist?: string[];
  expiresAt?: string | null;
  expired?: boolean;
  createdAt?: string | null;
}

export interface CredentialImpactMcpServer {
  id?: string;
  serverId?: string;
  name?: string;
  serverName?: string;
  url?: string;
  endpoint?: string;
  status?: CredentialImpactMcpStatus;
  enabled?: boolean;
  toolCount?: number;
  lastError?: string | null;
}

export interface CredentialRotationPlaybookStep {
  id: string;
  title?: string;
  titleZh?: string;
  titleEn?: string;
  description?: string;
  descriptionZh?: string;
  descriptionEn?: string;
  required?: boolean;
}

export interface CredentialImpactCredentialMeta {
  id?: string;
  label?: string;
  providerKey?: string;
  kind?: CredentialKind;
  version?: number;
  expiresAt?: string | null;
  revokedAt?: string | null;
}

export interface CredentialImpactResponse {
  credentialId?: string;
  /** 后端 `CredentialImpactResponseDto.name`（`providerKey/label`）。 */
  name?: string;
  credentialLabel?: string;
  label?: string;
  credentialName?: string;
  providerKey?: string;
  kind?: CredentialKind;
  status?: CredentialImpactStatus;
  expiresAt?: string | null;
  version?: number;
  credential?: CredentialImpactCredentialMeta;
  riskLevel?: CredentialImpactRiskLevel;
  blastRadius?: CredentialImpactRiskLevel;
  totalReferences?: number;
  totalAffected?: number;
  summary?: Partial<CredentialImpactSummary>;
  /** 后端 `CredentialImpactResponseDto.employeeEnvBindings`。 */
  employeeEnvBindings?: CredentialImpactEnvBinding[];
  envBindings?: CredentialImpactEnvBinding[];
  affectedEnvBindings?: CredentialImpactEnvBinding[];
  /** 后端 `CredentialImpactResponseDto.activeGrants`。 */
  activeGrants?: CredentialImpactGrant[];
  employeeGrants?: CredentialImpactGrant[];
  grants?: CredentialImpactGrant[];
  /** 后端 `CredentialImpactResponseDto.mcpServers`。 */
  mcpServers?: CredentialImpactMcpServer[];
  linkedMcpServers?: CredentialImpactMcpServer[];
  affectedMcpServers?: CredentialImpactMcpServer[];
  /** 后端动态生成的中英文核查清单。 */
  checklistZh?: string[];
  checklistEn?: string[];
  playbook?: CredentialRotationPlaybookStep[];
  rotationChecklist?: CredentialRotationPlaybookStep[];
  /** fail-open 降级段短码（`employee_env_bindings` / `active_grants` / `mcp_servers`）。 */
  degradedSections?: string[];
  checkedAt?: string;
  generatedAt?: string;
}

export interface CredentialImpactDrawerProps {
  /** 是否打开抽屉；若省略则默认根据是否存在有效 `credentialId` / `credential` 自动判定。 */
  open?: boolean;
  /** 关闭抽屉回调。 */
  onClose: () => void;
  /** 目标凭据 UUID（优先于 `credential?.id`）。 */
  credentialId?: string | null;
  /** 可选凭据行对象（便于与 `MyCredentialsPage` 的行状态直接接线）。 */
  credential?: Pick<UserCredential, 'id' | 'label' | 'providerKey' | 'kind' | 'version'> | null;
  /** 可选凭据展示名。 */
  credentialLabel?: string;
  /** 可选凭据提供方标识。 */
  providerKey?: string;
  /** 操作模式：`revoke`（默认，兼容吊销/轮换预检）或 `rotate`。 */
  mode?: 'revoke' | 'rotate';
  /** 全部核对项勾选确认后点击「继续吊销/轮换」触发的回调。 */
  onProceedRevoke?: (credentialId: string) => void;
  /** 可选自定义跳转员工详情回调（用于定制路由跳转或在非路由环境中接管点击）。 */
  onNavigateEmployee?: (employeeId: string) => void;
}

// ─── 内部规范化结构 ──────────────────────────────────────────────────────────

interface NormalizedEnvBinding {
  rowKey: string;
  employeeId: string;
  employeeName: string | null;
  envKey: string;
  enabled: boolean;
  description: string | null;
  updatedAt: string | null;
}

interface NormalizedGrant {
  rowKey: string;
  grantId: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string | null;
  allow: string[];
  expiresAt: string | null;
  expired: boolean;
}

interface NormalizedMcpServer {
  rowKey: string;
  serverId: string;
  name: string;
  url: string;
  status: string | null;
  enabled: boolean;
  toolCount: number | null;
  lastError: string | null;
}

interface NormalizedPlaybookItem {
  id: string;
  titleZh: string;
  titleEn: string;
  descriptionZh?: string;
  descriptionEn?: string;
  required: boolean;
}

interface NormalizedImpactData {
  credentialId: string;
  credentialLabel?: string;
  providerKey?: string;
  kind?: CredentialKind;
  status?: CredentialImpactStatus;
  expiresAt?: string | null;
  version?: number;
  riskLevel: CredentialImpactRiskLevel;
  totalReferences: number;
  affectedEmployeeCount: number;
  envBindings: NormalizedEnvBinding[];
  activeGrants: NormalizedGrant[];
  mcpServers: NormalizedMcpServer[];
  playbook: NormalizedPlaybookItem[];
  degradedSections: string[];
  checkedAt?: string;
}

// ─── 内置双语词典 [zh, en]（零未注册全局 i18n key） ─────────────────────────

const COPY = {
  drawerTitle: ['凭据影响面预检', 'Credential Impact Preview'],
  loadingTip: ['正在分析凭据引用与爆炸半径…', 'Analyzing credential references and blast radius…'],
  loadErrorTitle: ['影响面预检加载失败', 'Failed to load credential impact'],
  recheck: ['重新检测', 'Re-check'],
  close: ['关闭', 'Close'],

  // 凭据状态 / 类型
  credStatusActive: ['生效中', 'Active'],
  credStatusRevoked: ['已吊销', 'Revoked'],
  credStatusExpired: ['已过期', 'Expired'],
  credStatusRefreshFailed: ['刷新失败', 'Refresh Failed'],
  credKindOauth2: ['OAuth 2.0', 'OAuth 2.0'],
  credKindApiKey: ['API Key', 'API Key'],
  credKindBasic: ['账密凭据', 'Basic Auth'],
  credExpiresLabel: ['到期 {{time}}', 'Expires {{time}}'],

  // 顶部爆炸半径风险横幅
  totalRefsLabel: ['引用总数', 'Total References'],
  riskTagNone: ['无影响', 'None'],
  riskTagLow: ['低风险', 'Low'],
  riskTagMedium: ['中风险', 'Medium'],
  riskTagHigh: ['高风险', 'High'],
  riskTitleNone: ['无爆炸半径，可安全操作', 'No Blast Radius — Safe to Proceed'],
  riskDescNone: [
    '当前未检测到任何数字员工环境变量、活跃授权或 MCP 服务引用此凭据。',
    'No digital employee env bindings, active grants, or linked MCP servers reference this credential.',
  ],
  riskTitleLow: ['低影响面风险', 'Low Blast Radius'],
  riskDescLow: [
    '存在 {{total}} 处受影响引用，请确认相关依赖已完成替换窗口沟通后再执行操作。',
    '{{total}} active reference(s) detected. Verify replacement readiness before proceeding.',
  ],
  riskTitleMedium: ['中度影响面风险', 'Medium Blast Radius'],
  riskDescMedium: [
    '存在 {{total}} 处受影响引用（涉及多类绑定或服务），立即吊销将导致关联任务失败，请逐项核对轮换清单。',
    '{{total}} active reference(s) span multiple dependencies. Immediate revocation will disrupt linked workloads; review the checklist carefully.',
  ],
  riskTitleHigh: ['高危爆炸半径警告', 'High Blast Radius Warning'],
  riskDescHigh: [
    '检测到 {{total}} 处关键引用，贸然吊销或失效将引发多条业务链路中断，请严格执行下方安全轮换核对清单。',
    '{{total}} critical reference(s) depend on this credential. Revoking without staged rotation may cause widespread outage; complete every playbook check below.',
  ],
  chipEnvBindings: ['环境变量绑定 {{count}}', 'Env Bindings {{count}}'],
  chipActiveGrants: ['活跃授权 {{count}}', 'Active Grants {{count}}'],
  chipMcpServers: ['关联 MCP {{count}}', 'MCP Servers {{count}}'],
  chipAffectedEmployees: ['涉及员工 {{count}} 名', '{{count}} Employee(s)'],
  checkedAtLabel: ['检测时间 {{time}}', 'Checked {{time}}'],

  // fail-open 降级横幅
  degradedTitle: [
    '部分影响面聚合查询已降级，当前引用总数可能不完整',
    'Some impact queries degraded — reference count may be incomplete',
  ],
  degradedDesc: [
    '以下依赖维度的实时查询未成功返回，建议稍后重试或人工二次复核后再吊销：',
    'The following dependency dimensions failed to load in real time. Retry or verify manually before revoking:',
  ],
  degradedSectionEnv: ['数字员工环境变量绑定', 'Employee Env Bindings'],
  degradedSectionGrants: ['活跃员工授权', 'Active Grants'],
  degradedSectionMcp: ['关联 MCP 服务', 'Linked MCP Servers'],

  // 分区 1：受影响数字员工环境变量绑定
  sectionEnvTitle: ['受影响数字员工环境变量绑定', 'Affected Digital Employee Env Bindings'],
  sectionEnvEmpty: [
    '暂无数字员工环境变量引用此凭据。',
    'No digital employee environment bindings reference this credential.',
  ],
  colEmployee: ['数字员工', 'Digital Employee'],
  colEnvKey: ['环境变量键名', 'Env Key'],
  colBindingStatus: ['绑定状态', 'Status'],
  colBindingDetail: ['说明 / 更新时间', 'Notes / Updated'],
  statusEnabled: ['已启用', 'Enabled'],
  statusDisabled: ['已停用', 'Disabled'],
  viewEmployeeHint: ['前往数字员工详情', 'Open employee details'],

  // 分区 2：活跃员工授权
  sectionGrantsTitle: ['活跃员工授权', 'Active Employee Grants'],
  sectionGrantsEmpty: [
    '暂无活跃的凭据授权记录。',
    'No active credential grants found.',
  ],
  colGrantee: ['授权主体', 'Grantee'],
  colGrantScope: ['授权记录 / 允许主机', 'Grant ID / Allowed Hosts'],
  colExpiresAt: ['到期时间', 'Expires At'],
  subjectEmployee: ['数字员工', 'Employee'],
  subjectUser: ['用户', 'User'],
  subjectAgentSession: ['Agent 会话', 'Agent Session'],
  neverExpires: ['永不过期', 'Never expires'],
  expiredBadge: ['已过期', 'Expired'],

  // 分区 3：关联 MCP 服务
  sectionMcpTitle: ['关联 MCP 服务', 'Linked MCP Servers'],
  sectionMcpEmpty: [
    '暂无关联的外部 MCP 服务使用此凭据。',
    'No external MCP servers are bound to this credential.',
  ],
  colMcpServer: ['MCP 服务', 'MCP Server'],
  colMcpStatus: ['启用 / 连接状态', 'Status'],
  colMcpTools: ['工具数', 'Tools'],
  mcpStatusConnected: ['已连接', 'Connected'],
  mcpStatusConnecting: ['连接中', 'Connecting'],
  mcpStatusDisconnected: ['未连接', 'Disconnected'],
  mcpStatusError: ['异常', 'Error'],
  mcpToolCount: ['{{count}} 个工具', '{{count}} tool(s)'],

  // 底部安全轮换操作核对清单
  playbookTitle: ['安全轮换操作核对清单', 'Rotation Playbook Checklist'],
  playbookSubtitle: [
    '请逐项核对并勾选确认，全部完成后解锁操作按钮。',
    'Review and confirm every item below to unlock the action button.',
  ],
  playbookProgress: ['已确认 {{checked}} / {{total}} 项', 'Confirmed {{checked}} / {{total}}'],
  playbookRequiredTag: ['必选', 'Required'],
  playbookReset: ['重置勾选', 'Reset'],
  playbookAllConfirmed: ['全部核对项已确认，可继续操作', 'All checklist items confirmed'],
  playbookPendingHint: [
    '尚有 {{remaining}} 项必选核对未勾选，完成后即可继续。',
    '{{remaining}} required check(s) remaining before proceeding.',
  ],
  proceedRevokeLabel: ['全部确认后继续吊销/轮换', 'Confirm All & Proceed to Revoke / Rotate'],
  proceedRotateLabel: ['全部确认后继续轮换', 'Confirm All & Proceed to Rotate'],

  // 默认核对清单步骤（后端未返回 checklistZh/checklistEn 时兜底）
  stepPrepareTitle: [
    '已准备好替代新凭据或完成上游密钥签发',
    'Prepared replacement secret or issued new upstream credential',
  ],
  stepPrepareDesc: [
    '确保新凭据的提供方权限范围（scopes）不小于当前凭据，避免切换后出现 403 权限不足。',
    'Verify the replacement credential covers the required provider scopes to avoid 403 failures after cutover.',
  ],
  stepEnvImpactTitle: [
    '已核对 {{count}} 条受影响数字员工环境变量绑定',
    'Reviewed {{count}} affected digital employee env binding(s)',
  ],
  stepEnvImpactDesc: [
    '若执行不可逆吊销，请先将受影响员工的环境变量切换至新凭据，或在变更窗口内同步完成更新。',
    'Before irrevocable revocation, rebind affected employee env vars to the new credential or coordinate a maintenance window.',
  ],
  stepEnvZeroTitle: [
    '已确认当前无数字员工环境变量依赖此凭据',
    'Verified zero digital employee env bindings depend on this credential',
  ],
  stepGrantsMcpImpactTitle: [
    '已评估 {{grants}} 条活跃授权与 {{mcp}} 个关联 MCP 服务的中断影响',
    'Assessed impact on {{grants}} active grant(s) and {{mcp}} linked MCP server(s)',
  ],
  stepGrantsMcpImpactDesc: [
    '吊销或轮换后请及时验证关联 MCP 连接探活与受授权员工的后续调用是否恢复正常。',
    'After revocation or rotation, verify linked MCP server health probes and granted employee calls recover cleanly.',
  ],
  stepGrantsMcpZeroTitle: [
    '已确认无活跃授权或关联 MCP 服务受本次操作影响',
    'Verified no active grants or linked MCP servers will be disrupted',
  ],
  stepIrreversibleTitle: [
    '已了解吊销为不可逆终态（轮换将使旧值立即失效）并准备好操作后验证',
    'Understood revocation is irreversible (rotation invalidates old secret immediately) and ready for post-action verification',
  ],
} as const;

type MessageKey = keyof typeof COPY;
type TextFn = (key: MessageKey, params?: Record<string, string | number>) => string;

function useImpactText(): { isZh: boolean; tx: TextFn } {
  const { i18n } = useTranslation();
  const isZh = !(i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const tx = useCallback<TextFn>(
    (key, params) => {
      const tpl = COPY[key][isZh ? 0 : 1];
      if (!params) return tpl;
      return tpl.replace(/\{\{(\w+)\}\}/g, (_match, k: string) =>
        params[k] !== undefined ? String(params[k]) : `{{${k}}}`,
      );
    },
    [isZh],
  );
  return { isZh, tx };
}

// ─── 规范化与纯辅助逻辑 ──────────────────────────────────────────────────────

function isRiskLevel(value: unknown): value is CredentialImpactRiskLevel {
  return value === 'none' || value === 'low' || value === 'medium' || value === 'high';
}

function isImpactStatus(value: unknown): value is CredentialImpactStatus {
  return (
    value === 'active' ||
    value === 'revoked' ||
    value === 'expired' ||
    value === 'refresh_failed'
  );
}

function deriveRiskLevel(
  totalReferences: number,
  mcpServers: NormalizedMcpServer[],
): CredentialImpactRiskLevel {
  if (totalReferences <= 0) return 'none';
  if (totalReferences >= 6) return 'high';
  if (
    totalReferences >= 3 ||
    mcpServers.some((s) => s.enabled && (s.status === null || s.status === 'connected'))
  ) {
    return 'medium';
  }
  return 'low';
}

function inferGrantSubjectKind(item: CredentialImpactGrant): string {
  const explicit = item.subjectKind ?? item.granteeType;
  if (explicit) return explicit;
  const rawName = (item.employeeName ?? item.subjectName ?? item.granteeName ?? '').trim();
  if (rawName.startsWith('user:')) return 'user';
  if (rawName.startsWith('agent_session:')) return 'agent_session';
  return 'employee';
}

function buildDefaultPlaybook(
  envCount: number,
  grantCount: number,
  mcpCount: number,
): NormalizedPlaybookItem[] {
  const replaceParams = (tpl: string, params: Record<string, number>) =>
    tpl.replace(/\{\{(\w+)\}\}/g, (_m, k: string) =>
      params[k] !== undefined ? String(params[k]) : `{{${k}}}`,
    );

  return [
    {
      id: 'prepare-replacement',
      titleZh: COPY.stepPrepareTitle[0],
      titleEn: COPY.stepPrepareTitle[1],
      descriptionZh: COPY.stepPrepareDesc[0],
      descriptionEn: COPY.stepPrepareDesc[1],
      required: true,
    },
    envCount > 0
      ? {
          id: 'review-env-bindings',
          titleZh: replaceParams(COPY.stepEnvImpactTitle[0], { count: envCount }),
          titleEn: replaceParams(COPY.stepEnvImpactTitle[1], { count: envCount }),
          descriptionZh: COPY.stepEnvImpactDesc[0],
          descriptionEn: COPY.stepEnvImpactDesc[1],
          required: true,
        }
      : {
          id: 'review-env-bindings',
          titleZh: COPY.stepEnvZeroTitle[0],
          titleEn: COPY.stepEnvZeroTitle[1],
          required: true,
        },
    grantCount > 0 || mcpCount > 0
      ? {
          id: 'review-grants-mcp',
          titleZh: replaceParams(COPY.stepGrantsMcpImpactTitle[0], {
            grants: grantCount,
            mcp: mcpCount,
          }),
          titleEn: replaceParams(COPY.stepGrantsMcpImpactTitle[1], {
            grants: grantCount,
            mcp: mcpCount,
          }),
          descriptionZh: COPY.stepGrantsMcpImpactDesc[0],
          descriptionEn: COPY.stepGrantsMcpImpactDesc[1],
          required: true,
        }
      : {
          id: 'review-grants-mcp',
          titleZh: COPY.stepGrantsMcpZeroTitle[0],
          titleEn: COPY.stepGrantsMcpZeroTitle[1],
          required: true,
        },
    {
      id: 'confirm-irreversible',
      titleZh: COPY.stepIrreversibleTitle[0],
      titleEn: COPY.stepIrreversibleTitle[1],
      required: true,
    },
  ];
}

function buildPlaybookFromResponse(
  safe: CredentialImpactResponse,
  envCount: number,
  grantCount: number,
  mcpCount: number,
): NormalizedPlaybookItem[] {
  const zhList = Array.isArray(safe.checklistZh)
    ? safe.checklistZh.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];
  const enList = Array.isArray(safe.checklistEn)
    ? safe.checklistEn.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];
  const checklistLen = Math.max(zhList.length, enList.length);
  if (checklistLen > 0) {
    return Array.from({ length: checklistLen }, (_, idx) => ({
      id: `checklist-${idx + 1}`,
      titleZh: zhList[idx] ?? enList[idx] ?? `Step ${idx + 1}`,
      titleEn: enList[idx] ?? zhList[idx] ?? `Step ${idx + 1}`,
      required: true,
    }));
  }

  const rawPlaybook = safe.playbook ?? safe.rotationChecklist;
  if (Array.isArray(rawPlaybook) && rawPlaybook.length > 0) {
    return rawPlaybook.map((step, idx) => ({
      id: step.id || `step-${idx + 1}`,
      titleZh: step.titleZh ?? step.title ?? step.titleEn ?? `Step ${idx + 1}`,
      titleEn: step.titleEn ?? step.title ?? step.titleZh ?? `Step ${idx + 1}`,
      descriptionZh: step.descriptionZh ?? step.description ?? step.descriptionEn,
      descriptionEn: step.descriptionEn ?? step.description ?? step.descriptionZh,
      required: step.required !== false,
    }));
  }

  return buildDefaultPlaybook(envCount, grantCount, mcpCount);
}

function normalizeImpactResponse(
  raw: CredentialImpactResponse | null | undefined,
  fallbackCredentialId: string,
): NormalizedImpactData {
  const safe = raw ?? {};
  const rawBindings =
    safe.employeeEnvBindings ?? safe.envBindings ?? safe.affectedEnvBindings ?? [];
  const rawGrants = safe.activeGrants ?? safe.employeeGrants ?? safe.grants ?? [];
  const rawMcp = safe.mcpServers ?? safe.linkedMcpServers ?? safe.affectedMcpServers ?? [];

  const envBindings: NormalizedEnvBinding[] = Array.isArray(rawBindings)
    ? rawBindings.map((item, idx) => ({
        rowKey: item.id ?? item.bindingId ?? `${item.employeeId}-${item.envKey ?? item.key ?? idx}`,
        employeeId: String(item.employeeId ?? ''),
        employeeName: item.employeeName ?? null,
        envKey: item.envKey ?? item.key ?? '',
        enabled: item.enabled !== false,
        description: item.description ?? null,
        updatedAt: item.updatedAt ?? null,
      }))
    : [];

  const activeGrants: NormalizedGrant[] = Array.isArray(rawGrants)
    ? rawGrants.map((item, idx) => {
        const subjectId = item.subjectId ?? item.granteeId ?? item.employeeId ?? '';
        const subjectKind = inferGrantSubjectKind(item);
        const grantId = item.grantId ?? item.id ?? '';
        return {
          rowKey: grantId || `${subjectKind}-${subjectId}-${idx}`,
          grantId,
          subjectKind,
          subjectId,
          subjectName: item.subjectName ?? item.granteeName ?? item.employeeName ?? null,
          allow: Array.isArray(item.allow)
            ? item.allow
            : Array.isArray(item.hostAllowlist)
              ? item.hostAllowlist
              : [],
          expiresAt: item.expiresAt ?? null,
          expired: Boolean(item.expired),
        };
      })
    : [];

  const mcpServers: NormalizedMcpServer[] = Array.isArray(rawMcp)
    ? rawMcp.map((item, idx) => {
        const serverId = item.serverId ?? item.id ?? '';
        return {
          rowKey: serverId || `mcp-${idx}`,
          serverId,
          name: item.name ?? item.serverName ?? `MCP #${idx + 1}`,
          url: item.url ?? item.endpoint ?? '',
          status: typeof item.status === 'string' ? item.status : null,
          enabled: item.enabled !== false,
          toolCount:
            typeof item.toolCount === 'number' && Number.isFinite(item.toolCount)
              ? Math.max(0, Math.round(item.toolCount))
              : null,
          lastError: item.lastError ?? null,
        };
      })
    : [];

  const computedTotal = envBindings.length + activeGrants.length + mcpServers.length;
  const rawTotal =
    safe.totalReferences ?? safe.totalAffected ?? safe.summary?.totalReferences;
  const totalReferences =
    typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 0
      ? Math.round(rawTotal)
      : computedTotal;

  const uniqueEmployeeIds = new Set<string>();
  for (const b of envBindings) {
    if (b.employeeId) uniqueEmployeeIds.add(b.employeeId);
  }
  for (const g of activeGrants) {
    if (g.subjectKind === 'employee' && g.subjectId) uniqueEmployeeIds.add(g.subjectId);
  }
  const affectedEmployeeCount =
    typeof safe.summary?.affectedEmployeeCount === 'number' &&
    Number.isFinite(safe.summary.affectedEmployeeCount)
      ? Math.max(0, Math.round(safe.summary.affectedEmployeeCount))
      : uniqueEmployeeIds.size;

  const candidateRisk = safe.riskLevel ?? safe.blastRadius;
  const riskLevel: CredentialImpactRiskLevel = isRiskLevel(candidateRisk)
    ? candidateRisk
    : deriveRiskLevel(totalReferences, mcpServers);

  // `name` from CredentialImpactResponseDto is formatted as `providerKey/label`
  let parsedProvider: string | undefined;
  let parsedLabel: string | undefined;
  if (typeof safe.name === 'string' && safe.name.trim()) {
    const slashIdx = safe.name.indexOf('/');
    if (slashIdx > 0 && slashIdx < safe.name.length - 1) {
      parsedProvider = safe.name.slice(0, slashIdx);
      parsedLabel = safe.name.slice(slashIdx + 1);
    } else {
      parsedLabel = safe.name;
    }
  }

  const degradedSections = Array.isArray(safe.degradedSections)
    ? safe.degradedSections.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];

  return {
    credentialId: safe.credentialId ?? safe.credential?.id ?? fallbackCredentialId,
    credentialLabel:
      safe.credentialLabel ??
      safe.label ??
      safe.credentialName ??
      safe.credential?.label ??
      parsedLabel,
    providerKey: safe.providerKey ?? safe.credential?.providerKey ?? parsedProvider,
    kind: safe.kind ?? safe.credential?.kind,
    status: isImpactStatus(safe.status) ? safe.status : undefined,
    expiresAt: safe.expiresAt !== undefined ? safe.expiresAt : safe.credential?.expiresAt,
    version: safe.version ?? safe.credential?.version,
    riskLevel,
    totalReferences,
    affectedEmployeeCount,
    envBindings,
    activeGrants,
    mcpServers,
    playbook: buildPlaybookFromResponse(
      safe,
      envBindings.length,
      activeGrants.length,
      mcpServers.length,
    ),
    degradedSections,
    checkedAt: safe.checkedAt ?? safe.generatedAt,
  };
}

// ─── 子组件：安全员工详情跳转链接（兼容 Router 与独立测试渲染） ──────────────

function EmployeeDetailLink({
  employeeId,
  employeeName,
  hint,
  testId,
  onClose,
  onNavigateEmployee,
}: {
  employeeId: string;
  employeeName: string | null;
  hint: string;
  testId: string;
  onClose: () => void;
  onNavigateEmployee?: (employeeId: string) => void;
}) {
  const inRouter = useInRouterContext();
  const { token } = theme.useToken();
  const targetPath = `/employees/${encodeURIComponent(employeeId)}`;
  const trimmedName = employeeName?.trim() ?? '';
  const primaryLabel = trimmedName || employeeId;
  const showIdSubtext = Boolean(trimmedName && trimmedName !== employeeId);

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (onNavigateEmployee) {
      event.preventDefault();
      onNavigateEmployee(employeeId);
      onClose();
      return;
    }
    if (inRouter) {
      onClose();
    }
  };

  const innerContent = (
    <Space size={6} align="center">
      <RobotOutlined style={{ color: token.colorPrimary }} aria-hidden />
      <span style={{ fontWeight: 500 }}>{primaryLabel}</span>
      <ArrowRightOutlined style={{ fontSize: 11 }} aria-hidden />
    </Space>
  );

  const linkNode =
    inRouter && !onNavigateEmployee ? (
      <Link
        to={targetPath}
        onClick={handleClick}
        data-testid={testId}
        style={{ color: token.colorLink, display: 'inline-flex', alignItems: 'center' }}
      >
        {innerContent}
      </Link>
    ) : (
      <a
        href={targetPath}
        onClick={handleClick}
        data-testid={testId}
        style={{ color: token.colorLink, display: 'inline-flex', alignItems: 'center' }}
      >
        {innerContent}
      </a>
    );

  return (
    <Space orientation="vertical" size={2}>
      <Tooltip title={hint}>{linkNode}</Tooltip>
      {showIdSubtext && (
        <Text
          type="secondary"
          code
          style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
        >
          {employeeId}
        </Text>
      )}
    </Space>
  );
}

// ─── 子组件 1：顶部爆炸半径风险横幅 + 降级提醒 ──────────────────────────────

function BlastRadiusBanner({
  data,
  isDark,
  reducedMotion,
  tx,
}: {
  data: NormalizedImpactData;
  isDark: boolean;
  reducedMotion: boolean;
  tx: TextFn;
}) {
  const { token } = theme.useToken();

  const riskMeta = {
    none: {
      bg: token.colorSuccessBg,
      border: token.colorSuccessBorder,
      accent: token.colorSuccess,
      text: isDark ? SEMANTIC_TEXT.success.dark : SEMANTIC_TEXT.success.light,
      tagColor: 'success' as const,
      tagLabel: tx('riskTagNone'),
      icon: <CheckCircleFilled />,
      title: tx('riskTitleNone'),
      desc: tx('riskDescNone'),
    },
    low: {
      bg: token.colorInfoBg,
      border: token.colorInfoBorder,
      accent: token.colorInfo,
      text: isDark ? SEMANTIC_TEXT.info.dark : SEMANTIC_TEXT.info.light,
      tagColor: 'processing' as const,
      tagLabel: tx('riskTagLow'),
      icon: <InfoCircleFilled />,
      title: tx('riskTitleLow'),
      desc: tx('riskDescLow', { total: data.totalReferences }),
    },
    medium: {
      bg: token.colorWarningBg,
      border: token.colorWarningBorder,
      accent: token.colorWarning,
      text: isDark ? SEMANTIC_TEXT.warning.dark : SEMANTIC_TEXT.warning.light,
      tagColor: 'warning' as const,
      tagLabel: tx('riskTagMedium'),
      icon: <WarningFilled />,
      title: tx('riskTitleMedium'),
      desc: tx('riskDescMedium', { total: data.totalReferences }),
    },
    high: {
      bg: token.colorErrorBg,
      border: token.colorErrorBorder,
      accent: token.colorError,
      text: isDark ? SEMANTIC_TEXT.danger.dark : SEMANTIC_TEXT.danger.light,
      tagColor: 'error' as const,
      tagLabel: tx('riskTagHigh'),
      icon: <ExclamationCircleFilled />,
      title: tx('riskTitleHigh'),
      desc: tx('riskDescHigh', { total: data.totalReferences }),
    },
  }[data.riskLevel];

  const bannerStyle: CSSProperties = {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 18,
    padding: '16px 20px',
    borderRadius: token.borderRadiusLG,
    backgroundColor: riskMeta.bg,
    border: `1px solid ${riskMeta.border}`,
    borderInlineStart: `4px solid ${riskMeta.accent}`,
    transition: reducedMotion
      ? 'none'
      : 'background-color 150ms ease, border-color 150ms ease',
  };

  const countBadgeStyle: CSSProperties = {
    minWidth: 88,
    padding: '10px 14px',
    borderRadius: token.borderRadius,
    backgroundColor: token.colorBgContainer,
    border: `1px solid ${riskMeta.border}`,
    textAlign: 'center',
    flexShrink: 0,
  };

  return (
    <div
      style={bannerStyle}
      role="status"
      aria-live="polite"
      data-testid="credential-impact-risk-banner"
      data-risk-level={data.riskLevel}
    >
      <div style={countBadgeStyle} data-testid="credential-impact-total-refs">
        <div
          style={{
            fontSize: 28,
            fontWeight: 700,
            lineHeight: 1.1,
            fontVariantNumeric: 'tabular-nums',
            color: riskMeta.text,
          }}
        >
          {data.totalReferences}
        </div>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {tx('totalRefsLabel')}
        </Text>
      </div>

      <div style={{ flex: 1, minWidth: 220 }}>
        <Space size={8} wrap align="center" style={{ marginBottom: 4 }}>
          <Tag
            color={riskMeta.tagColor}
            icon={riskMeta.icon}
            style={{ marginInlineEnd: 0, fontWeight: 600 }}
            data-testid="credential-impact-risk-tag"
          >
            {riskMeta.tagLabel}
          </Tag>
          <Text strong style={{ fontSize: 16, color: riskMeta.text }}>
            {riskMeta.title}
          </Text>
        </Space>
        <div
          style={{
            color: token.colorText,
            fontSize: 13,
            lineHeight: 1.55,
            marginBottom: 10,
          }}
        >
          {riskMeta.desc}
        </div>
        <Space size={[6, 6]} wrap>
          <Tag style={{ marginInlineEnd: 0 }}>
            {tx('chipEnvBindings', { count: data.envBindings.length })}
          </Tag>
          <Tag style={{ marginInlineEnd: 0 }}>
            {tx('chipActiveGrants', { count: data.activeGrants.length })}
          </Tag>
          <Tag style={{ marginInlineEnd: 0 }}>
            {tx('chipMcpServers', { count: data.mcpServers.length })}
          </Tag>
          {data.affectedEmployeeCount > 0 && (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {tx('chipAffectedEmployees', { count: data.affectedEmployeeCount })}
            </Tag>
          )}
          {data.expiresAt && (
            <Tag color="gold" style={{ marginInlineEnd: 0 }}>
              {tx('credExpiresLabel', { time: formatDateTime(data.expiresAt) })}
            </Tag>
          )}
          {data.checkedAt && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {tx('checkedAtLabel', { time: formatDateTime(data.checkedAt) })}
            </Text>
          )}
        </Space>
      </div>
    </div>
  );
}

function DegradedSectionsAlert({
  sections,
  tx,
}: {
  sections: string[];
  tx: TextFn;
}) {
  if (sections.length === 0) return null;

  const labelFor = (code: string): string => {
    if (code === 'employee_env_bindings') return tx('degradedSectionEnv');
    if (code === 'active_grants') return tx('degradedSectionGrants');
    if (code === 'mcp_servers') return tx('degradedSectionMcp');
    return code;
  };

  return (
    <Alert
      type="warning"
      showIcon
      data-testid="credential-impact-degraded-alert"
      title={tx('degradedTitle')}
      description={
        <Space orientation="vertical" size={6} style={{ width: '100%' }}>
          <span>{tx('degradedDesc')}</span>
          <Space size={[6, 6]} wrap>
            {sections.map((section) => (
              <Tag key={section} color="warning" style={{ marginInlineEnd: 0 }}>
                {labelFor(section)}
              </Tag>
            ))}
          </Space>
        </Space>
      }
    />
  );
}

// ─── 子组件 2：三块受影响资源明细表 ──────────────────────────────────────────

function AffectedEnvBindingsCard({
  rows,
  tx,
  onClose,
  onNavigateEmployee,
}: {
  rows: NormalizedEnvBinding[];
  tx: TextFn;
  onClose: () => void;
  onNavigateEmployee?: (employeeId: string) => void;
}) {
  const { token } = theme.useToken();
  const hasDetailColumn = rows.some((r) => Boolean(r.description || r.updatedAt));

  const columns: ColumnsType<NormalizedEnvBinding> = [
    {
      title: tx('colEmployee'),
      dataIndex: 'employeeId',
      key: 'employee',
      render: (_val: string, row: NormalizedEnvBinding) => (
        <EmployeeDetailLink
          employeeId={row.employeeId}
          employeeName={row.employeeName}
          hint={tx('viewEmployeeHint')}
          testId={`impact-env-employee-link-${row.employeeId}`}
          onClose={onClose}
          onNavigateEmployee={onNavigateEmployee}
        />
      ),
    },
    {
      title: tx('colEnvKey'),
      dataIndex: 'envKey',
      key: 'envKey',
      render: (envKey: string) =>
        envKey ? (
          <Text code style={{ fontFamily: FONT_STACKS.mono }}>
            {envKey}
          </Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: tx('colBindingStatus'),
      dataIndex: 'enabled',
      key: 'enabled',
      width: 110,
      render: (enabled: boolean) => (
        <Tag color={enabled ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
          {enabled ? tx('statusEnabled') : tx('statusDisabled')}
        </Tag>
      ),
    },
    ...(hasDetailColumn
      ? [
          {
            title: tx('colBindingDetail'),
            key: 'detail',
            render: (_val: unknown, row: NormalizedEnvBinding) => (
              <Space orientation="vertical" size={0}>
                {row.description ? (
                  <Text style={{ fontSize: 12, wordBreak: 'break-word' }}>
                    {row.description}
                  </Text>
                ) : null}
                {row.updatedAt ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {formatDateTime(row.updatedAt)}
                  </Text>
                ) : !row.description ? (
                  <Text type="secondary">—</Text>
                ) : null}
              </Space>
            ),
          },
        ]
      : []),
  ];

  return (
    <Card
      size="small"
      data-testid="credential-impact-env-bindings-section"
      title={
        <Space size={8}>
          <KeyOutlined style={{ color: token.colorPrimary }} aria-hidden />
          <span>{tx('sectionEnvTitle')}</span>
          <Badge
            count={rows.length}
            showZero
            color={rows.length > 0 ? token.colorWarning : token.colorTextQuaternary}
          />
        </Space>
      }
    >
      {rows.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={tx('sectionEnvEmpty')}
        />
      ) : (
        <Table<NormalizedEnvBinding>
          size="small"
          rowKey="rowKey"
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 'max-content' }}
          data-testid="credential-impact-env-table"
        />
      )}
    </Card>
  );
}

function ActiveGrantsCard({
  rows,
  tx,
  onClose,
  onNavigateEmployee,
}: {
  rows: NormalizedGrant[];
  tx: TextFn;
  onClose: () => void;
  onNavigateEmployee?: (employeeId: string) => void;
}) {
  const { token } = theme.useToken();

  const subjectKindLabel = (kind: string): { label: string; color: string } => {
    if (kind === 'employee') return { label: tx('subjectEmployee'), color: 'blue' };
    if (kind === 'user') return { label: tx('subjectUser'), color: 'geekblue' };
    if (kind === 'agent_session') {
      return { label: tx('subjectAgentSession'), color: 'purple' };
    }
    return { label: kind || '—', color: 'default' };
  };

  const columns: ColumnsType<NormalizedGrant> = [
    {
      title: tx('colGrantee'),
      key: 'grantee',
      render: (_val: unknown, row: NormalizedGrant) => {
        const meta = subjectKindLabel(row.subjectKind);
        return (
          <Space orientation="vertical" size={4}>
            <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
              {meta.label}
            </Tag>
            {row.subjectKind === 'employee' && row.subjectId ? (
              <EmployeeDetailLink
                employeeId={row.subjectId}
                employeeName={row.subjectName}
                hint={tx('viewEmployeeHint')}
                testId={`impact-grant-employee-link-${row.subjectId}`}
                onClose={onClose}
                onNavigateEmployee={onNavigateEmployee}
              />
            ) : (
              <Space orientation="vertical" size={0}>
                {row.subjectName && <Text strong>{row.subjectName}</Text>}
                {row.subjectId && row.subjectName !== row.subjectId && (
                  <Text
                    type="secondary"
                    code
                    style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}
                  >
                    {row.subjectId}
                  </Text>
                )}
              </Space>
            )}
          </Space>
        );
      },
    },
    {
      title: tx('colGrantScope'),
      key: 'scope',
      render: (_val: unknown, row: NormalizedGrant) => (
        <Space orientation="vertical" size={4}>
          {row.allow.length > 0 && (
            <Space size={[4, 4]} wrap>
              {row.allow.map((host) => (
                <Tag
                  key={host}
                  style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}
                >
                  {host}
                </Tag>
              ))}
            </Space>
          )}
          {row.grantId ? (
            <Text
              type="secondary"
              code
              style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
            >
              {row.grantId}
            </Text>
          ) : row.allow.length === 0 ? (
            <Text type="secondary">—</Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: tx('colExpiresAt'),
      key: 'expiresAt',
      width: 170,
      render: (_val: unknown, row: NormalizedGrant) => (
        <Space size={4} wrap>
          <Text style={{ fontSize: 12 }}>
            {row.expiresAt ? formatDateTime(row.expiresAt) : tx('neverExpires')}
          </Text>
          {row.expired && (
            <Tag color="orange" style={{ marginInlineEnd: 0 }}>
              {tx('expiredBadge')}
            </Tag>
          )}
        </Space>
      ),
    },
  ];

  return (
    <Card
      size="small"
      data-testid="credential-impact-grants-section"
      title={
        <Space size={8}>
          <TeamOutlined style={{ color: token.colorPrimary }} aria-hidden />
          <span>{tx('sectionGrantsTitle')}</span>
          <Badge
            count={rows.length}
            showZero
            color={rows.length > 0 ? token.colorInfo : token.colorTextQuaternary}
          />
        </Space>
      }
    >
      {rows.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={tx('sectionGrantsEmpty')}
        />
      ) : (
        <Table<NormalizedGrant>
          size="small"
          rowKey="rowKey"
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 'max-content' }}
          data-testid="credential-impact-grants-table"
        />
      )}
    </Card>
  );
}

function LinkedMcpServersCard({
  rows,
  tx,
}: {
  rows: NormalizedMcpServer[];
  tx: TextFn;
}) {
  const { token } = theme.useToken();
  const hasToolCounts = rows.some((r) => r.toolCount !== null);

  const mcpStatusMeta = (status: string): { label: string; color: string } => {
    switch (status) {
      case 'connected':
        return { label: tx('mcpStatusConnected'), color: 'success' };
      case 'connecting':
        return { label: tx('mcpStatusConnecting'), color: 'processing' };
      case 'error':
        return { label: tx('mcpStatusError'), color: 'error' };
      default:
        return { label: tx('mcpStatusDisconnected'), color: 'default' };
    }
  };

  const columns: ColumnsType<NormalizedMcpServer> = [
    {
      title: tx('colMcpServer'),
      key: 'server',
      render: (_val: unknown, row: NormalizedMcpServer) => (
        <Space orientation="vertical" size={2}>
          <Text strong>{row.name}</Text>
          {row.url ? (
            <Tooltip title={row.url}>
              <Text
                type="secondary"
                style={{
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  maxWidth: 320,
                  display: 'inline-block',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {row.url}
              </Text>
            </Tooltip>
          ) : row.serverId ? (
            <Text
              type="secondary"
              code
              style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
            >
              {row.serverId}
            </Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: tx('colMcpStatus'),
      key: 'status',
      width: 170,
      render: (_val: unknown, row: NormalizedMcpServer) => {
        const connMeta = row.status ? mcpStatusMeta(row.status) : null;
        const connTag = connMeta ? (
          <Tag color={connMeta.color} style={{ marginInlineEnd: 0 }}>
            {connMeta.label}
          </Tag>
        ) : null;
        return (
          <Space size={6} wrap>
            <Tag
              color={row.enabled ? 'green' : 'default'}
              style={{ marginInlineEnd: 0 }}
            >
              {row.enabled ? tx('statusEnabled') : tx('statusDisabled')}
            </Tag>
            {connTag &&
              (row.lastError ? <Tooltip title={row.lastError}>{connTag}</Tooltip> : connTag)}
          </Space>
        );
      },
    },
    ...(hasToolCounts
      ? [
          {
            title: tx('colMcpTools'),
            dataIndex: 'toolCount',
            key: 'toolCount',
            width: 110,
            render: (toolCount: number | null) =>
              toolCount !== null ? (
                <Tag style={{ marginInlineEnd: 0 }}>
                  {tx('mcpToolCount', { count: toolCount })}
                </Tag>
              ) : (
                <Text type="secondary">—</Text>
              ),
          },
        ]
      : []),
  ];

  return (
    <Card
      size="small"
      data-testid="credential-impact-mcp-section"
      title={
        <Space size={8}>
          <ApiOutlined style={{ color: token.colorPrimary }} aria-hidden />
          <span>{tx('sectionMcpTitle')}</span>
          <Badge
            count={rows.length}
            showZero
            color={rows.length > 0 ? token.colorError : token.colorTextQuaternary}
          />
        </Space>
      }
    >
      {rows.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={tx('sectionMcpEmpty')}
        />
      ) : (
        <Table<NormalizedMcpServer>
          size="small"
          rowKey="rowKey"
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 'max-content' }}
          data-testid="credential-impact-mcp-table"
        />
      )}
    </Card>
  );
}

// ─── 子组件 3：底部交互式「安全轮换操作核对清单」 ──────────────────────────

function RotationPlaybookChecklistCard({
  steps,
  checkedIds,
  onToggle,
  onReset,
  mode,
  loading,
  isZh,
  isDark,
  reducedMotion,
  tx,
  onClose,
  onProceed,
  hasProceedCallback,
}: {
  steps: NormalizedPlaybookItem[];
  checkedIds: ReadonlySet<string>;
  onToggle: (stepId: string) => void;
  onReset: () => void;
  mode: 'revoke' | 'rotate';
  loading: boolean;
  isZh: boolean;
  isDark: boolean;
  reducedMotion: boolean;
  tx: TextFn;
  onClose: () => void;
  onProceed: () => void;
  hasProceedCallback: boolean;
}) {
  const { token } = theme.useToken();
  const requiredSteps = useMemo(() => steps.filter((s) => s.required), [steps]);
  const checkedRequiredCount = useMemo(
    () => requiredSteps.filter((s) => checkedIds.has(s.id)).length,
    [requiredSteps, checkedIds],
  );
  const totalCheckedCount = useMemo(
    () => steps.filter((s) => checkedIds.has(s.id)).length,
    [steps, checkedIds],
  );
  const allRequiredConfirmed =
    requiredSteps.length === 0 || checkedRequiredCount === requiredSteps.length;
  const remainingRequired = Math.max(0, requiredSteps.length - checkedRequiredCount);
  const progressPercent =
    steps.length > 0 ? Math.round((totalCheckedCount / steps.length) * 100) : 100;

  const successText = isDark ? SEMANTIC_TEXT.success.dark : SEMANTIC_TEXT.success.light;

  return (
    <Card
      size="small"
      data-testid="credential-impact-playbook-card"
      title={
        <Space size={8} wrap>
          <CheckSquareOutlined style={{ color: token.colorPrimary }} aria-hidden />
          <span>{tx('playbookTitle')}</span>
          <Tag
            color={allRequiredConfirmed ? 'success' : 'default'}
            style={{ marginInlineEnd: 0 }}
            data-testid="credential-impact-playbook-progress"
          >
            {tx('playbookProgress', {
              checked: totalCheckedCount,
              total: steps.length,
            })}
          </Tag>
        </Space>
      }
      extra={
        totalCheckedCount > 0 ? (
          <Button
            type="link"
            size="small"
            onClick={onReset}
            data-testid="credential-impact-playbook-reset-btn"
          >
            {tx('playbookReset')}
          </Button>
        ) : null
      }
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <div>
          <Text type="secondary" style={{ fontSize: 13 }}>
            {tx('playbookSubtitle')}
          </Text>
          <Progress
            percent={progressPercent}
            showInfo={false}
            size="small"
            strokeColor={allRequiredConfirmed ? token.colorSuccess : token.colorPrimary}
            railColor={token.colorFillSecondary}
            style={{ marginTop: 6, marginBottom: 0 }}
          />
        </div>

        <Space orientation="vertical" size={8} style={{ width: '100%' }}>
          {steps.map((step) => {
            const checked = checkedIds.has(step.id);
            const title = isZh ? step.titleZh : step.titleEn;
            const description = isZh ? step.descriptionZh : step.descriptionEn;
            const itemStyle: CSSProperties = {
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              padding: '10px 12px',
              borderRadius: token.borderRadius,
              border: `1px solid ${checked ? token.colorSuccessBorder : token.colorBorderSecondary}`,
              backgroundColor: checked ? token.colorSuccessBg : token.colorBgContainer,
              cursor: 'pointer',
              transition: reducedMotion
                ? 'none'
                : 'background-color 150ms ease, border-color 150ms ease',
            };

            return (
              <div
                key={step.id}
                style={itemStyle}
                data-testid={`credential-impact-check-item-${step.id}`}
                data-checked={checked ? 'true' : 'false'}
              >
                <Checkbox
                  checked={checked}
                  onChange={() => onToggle(step.id)}
                  style={{ width: '100%', alignItems: 'flex-start' }}
                  data-testid={`credential-impact-checkbox-${step.id}`}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <Space size={6} wrap>
                      <Text
                        strong
                        style={{
                          color: checked ? successText : token.colorText,
                          textDecoration: checked ? 'line-through' : 'none',
                        }}
                      >
                        {title}
                      </Text>
                      {step.required && !checked && (
                        <Tag
                          color="warning"
                          style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}
                        >
                          {tx('playbookRequiredTag')}
                        </Tag>
                      )}
                    </Space>
                    {description && (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {description}
                      </Text>
                    )}
                  </div>
                </Checkbox>
              </div>
            );
          })}
        </Space>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 12,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Text
            style={{
              fontSize: 12,
              color: allRequiredConfirmed ? successText : token.colorTextSecondary,
            }}
            data-testid="credential-impact-playbook-status"
          >
            {allRequiredConfirmed
              ? tx('playbookAllConfirmed')
              : tx('playbookPendingHint', { remaining: remainingRequired })}
          </Text>

          <Space size={8} wrap>
            <Button onClick={onClose} data-testid="credential-impact-close-btn">
              {tx('close')}
            </Button>
            {hasProceedCallback && (
              <Button
                type="primary"
                danger={mode !== 'rotate'}
                disabled={!allRequiredConfirmed || loading}
                onClick={onProceed}
                data-testid="credential-impact-proceed-btn"
              >
                {mode === 'rotate'
                  ? tx('proceedRotateLabel')
                  : tx('proceedRevokeLabel')}
              </Button>
            )}
          </Space>
        </div>
      </Space>
    </Card>
  );
}

// ─── 主抽屉组件：凭据影响面预检抽屉 ──────────────────────────────────────────

export function CredentialImpactDrawer({
  open,
  onClose,
  credentialId,
  credential,
  credentialLabel,
  providerKey,
  mode = 'revoke',
  onProceedRevoke,
  onNavigateEmployee,
}: CredentialImpactDrawerProps) {
  const { isZh, tx } = useImpactText();
  const { token } = theme.useToken();
  const isDark = useThemeStore(selectResolvedTheme) === 'dark';
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();
  const drawerA11y = useDrawerA11y();
  const raceGuard = useRaceGuard();
  const abortRef = useRef<AbortController | null>(null);

  const resolvedCredentialId = (credentialId ?? credential?.id ?? '').trim();
  const isOpen = open ?? Boolean(resolvedCredentialId);

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<NormalizedImpactData | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());

  const fetchImpact = useCallback(
    async (targetId: string) => {
      if (!targetId) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = raceGuard.next();

      setLoading(true);
      setLoadError(null);
      try {
        const res = await getCredentialImpact(targetId, controller.signal);
        if (!raceGuard.isLatest(seq)) return;
        setData(normalizeImpactResponse(res, targetId));
        setCheckedIds(new Set());
      } catch (err: unknown) {
        if (controller.signal.aborted || !raceGuard.isLatest(seq)) return;
        setLoadError(err);
      } finally {
        if (raceGuard.isLatest(seq)) setLoading(false);
      }
    },
    [raceGuard],
  );

  useEffect(() => {
    if (!isOpen || !resolvedCredentialId) {
      abortRef.current?.abort();
      return undefined;
    }
    setData(null);
    setLoadError(null);
    setCheckedIds(new Set());
    void fetchImpact(resolvedCredentialId);
    return () => {
      abortRef.current?.abort();
    };
  }, [isOpen, resolvedCredentialId, fetchImpact]);

  const handleRecheck = useCallback(() => {
    if (!resolvedCredentialId) return;
    void fetchImpact(resolvedCredentialId);
  }, [fetchImpact, resolvedCredentialId]);

  const handleToggleStep = useCallback((stepId: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
  }, []);

  const handleResetChecklist = useCallback(() => {
    setCheckedIds(new Set());
  }, []);

  const handleProceed = useCallback(() => {
    if (!resolvedCredentialId || !onProceedRevoke) return;
    onProceedRevoke(resolvedCredentialId);
  }, [onProceedRevoke, resolvedCredentialId]);

  const displayLabel =
    credentialLabel ?? credential?.label ?? data?.credentialLabel;
  const displayProvider =
    providerKey ?? credential?.providerKey ?? data?.providerKey;
  const displayKind = credential?.kind ?? data?.kind;
  const displayVersion = credential?.version ?? data?.version;

  const statusTagMeta = data?.status
    ? {
        active: { color: 'green', label: tx('credStatusActive') },
        revoked: { color: 'default', label: tx('credStatusRevoked') },
        expired: { color: 'orange', label: tx('credStatusExpired') },
        refresh_failed: { color: 'red', label: tx('credStatusRefreshFailed') },
      }[data.status]
    : null;

  const kindLabel = displayKind
    ? {
        oauth2: tx('credKindOauth2'),
        api_key: tx('credKindApiKey'),
        basic: tx('credKindBasic'),
      }[displayKind]
    : null;

  return (
    <Drawer
      open={isOpen}
      onClose={onClose}
      afterOpenChange={drawerA11y.afterOpenChange}
      size={isMobile ? '100%' : 840}
      destroyOnHidden
      title={
        <Space size={8} wrap data-testid="credential-impact-drawer-title">
          <SafetyCertificateOutlined
            style={{ color: token.colorPrimary }}
            aria-hidden
          />
          <span>{tx('drawerTitle')}</span>
          {displayLabel && <Tag style={{ marginInlineEnd: 0 }}>{displayLabel}</Tag>}
          {displayProvider && (
            <Tag
              color="blue"
              style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}
            >
              {displayProvider}
            </Tag>
          )}
          {kindLabel && <Tag style={{ marginInlineEnd: 0 }}>{kindLabel}</Tag>}
          {statusTagMeta && (
            <Tag color={statusTagMeta.color} style={{ marginInlineEnd: 0 }}>
              {statusTagMeta.label}
            </Tag>
          )}
          {typeof displayVersion === 'number' && (
            <Tag style={{ marginInlineEnd: 0 }}>{`v${displayVersion}`}</Tag>
          )}
        </Space>
      }
      extra={
        resolvedCredentialId ? (
          <Button
            size="small"
            icon={<ReloadOutlined aria-hidden />}
            loading={loading}
            onClick={handleRecheck}
            data-testid="credential-impact-recheck-btn"
          >
            {tx('recheck')}
          </Button>
        ) : null
      }
    >
      <div
        ref={drawerA11y.contentRef}
        data-testid="credential-impact-drawer"
        data-reduced-motion={reducedMotion ? 'true' : 'false'}
        style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
      >
        {loading && data === null ? (
          <div
            role="status"
            aria-live="polite"
            aria-busy="true"
            data-testid="credential-impact-loading"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '48px 16px',
              gap: 12,
            }}
          >
            <Spin size="medium" />
            <Text type="secondary">{tx('loadingTip')}</Text>
          </div>
        ) : loadError !== null && data === null ? (
          <StateError
            error={loadError}
            title={tx('loadErrorTitle')}
            onRetry={handleRecheck}
          />
        ) : (
          <>
            {loadError !== null && data !== null && (
              <StateError
                error={loadError}
                title={tx('loadErrorTitle')}
                onRetry={handleRecheck}
              />
            )}
            {data && (
              <Spin spinning={loading}>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 16,
                  }}
                >
                  <BlastRadiusBanner
                    data={data}
                    isDark={isDark}
                    reducedMotion={reducedMotion}
                    tx={tx}
                  />

                  <DegradedSectionsAlert
                    sections={data.degradedSections}
                    tx={tx}
                  />

                  <AffectedEnvBindingsCard
                    rows={data.envBindings}
                    tx={tx}
                    onClose={onClose}
                    onNavigateEmployee={onNavigateEmployee}
                  />

                  <ActiveGrantsCard
                    rows={data.activeGrants}
                    tx={tx}
                    onClose={onClose}
                    onNavigateEmployee={onNavigateEmployee}
                  />

                  <LinkedMcpServersCard rows={data.mcpServers} tx={tx} />

                  <RotationPlaybookChecklistCard
                    steps={data.playbook}
                    checkedIds={checkedIds}
                    onToggle={handleToggleStep}
                    onReset={handleResetChecklist}
                    mode={mode}
                    loading={loading}
                    isZh={isZh}
                    isDark={isDark}
                    reducedMotion={reducedMotion}
                    tx={tx}
                    onClose={onClose}
                    onProceed={handleProceed}
                    hasProceedCallback={Boolean(onProceedRevoke)}
                  />
                </div>
              </Spin>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}

export default CredentialImpactDrawer;
