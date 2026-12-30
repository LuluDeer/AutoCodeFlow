// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 909 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UI-20（对接 W45-9）：沙箱姿态策略配置、最严交集合成预演与沙箱拦截审计面板。
 * 含 3 个独立 Tab：沙箱策略管理 / 策略交集预演器 / 沙箱拦截审计；内置中英双语自适应。
 */
import '../../styles/ux-enterprise-pages.css';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert, Badge, Button, Card, Col, Collapse, DatePicker, Descriptions, Divider,
  Drawer, Empty, Form, Input, InputNumber, Row, Segmented, Select,
  Space, Spin, Switch, Table, Tabs, Tag, Tooltip, Typography, theme,
} from 'antd';
import {
  AuditOutlined, CheckCircleOutlined, ClearOutlined, CloseCircleOutlined,
  CodeOutlined, CopyOutlined, DeleteOutlined, EditOutlined, ExperimentOutlined,
  EyeOutlined, FileProtectOutlined, FilterOutlined, GlobalOutlined, LockOutlined,
  PlusOutlined, ReloadOutlined, SafetyCertificateOutlined, SafetyOutlined,
  SearchOutlined, StopOutlined, WarningOutlined,
} from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import PolicyExplainDrawer from './PolicyExplainDrawer';
import StateError from '../../components/StateError';
import { MetricTile, PageCanvas, SectionBlock } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import {
  SANDBOX_AUDIT_ACTIONS, SANDBOX_AUDIT_EVENT_KINDS, SANDBOX_MODES,
  SANDBOX_NETWORK_MODES, SANDBOX_SCOPE_TYPES,
  createSandboxPolicy, deleteSandboxPolicy, listSandboxAuditEvents,
  listSandboxPolicies, resolveSandboxPolicy, updateSandboxPolicy,
  type SandboxAuditAction, type SandboxAuditEventKind, type SandboxMode,
  type SandboxNetworkMode, type SandboxScopeType,
} from '../../api/sandboxPolicies';

const { Text, Paragraph } = Typography;
const { RangePicker } = DatePicker;

const EgressFirewallPanel = lazy(() => import('./EgressFirewallPanel'));

// ── 契约接口定义（由 api/sandboxPolicies.ts 以 export type 重导出）──────────

export interface SandboxPolicyView {
  id: string; scopeType: SandboxScopeType; scopeId: string | null; name: string; mode: SandboxMode; failClosedWhenUnavailable: boolean;
  allowedReadPaths: string[]; allowedWritePaths: string[]; deniedCommands: string[]; networkMode: SandboxNetworkMode; allowedHosts: string[];
  maxMemoryMb: number | null; maxCpuSeconds: number | null; enabled: boolean; updatedBy: number | null; createdAt: string; updatedAt: string;
}
export interface SandboxPolicyListResponse { items: SandboxPolicyView[]; total: number; page: number; pageSize: number; }
export interface CreateSandboxPolicyPayload {
  scopeType: SandboxScopeType; scopeId?: string | null; name: string; mode?: SandboxMode; failClosedWhenUnavailable?: boolean;
  allowedReadPaths?: string[]; allowedWritePaths?: string[]; deniedCommands?: string[]; networkMode?: SandboxNetworkMode; allowedHosts?: string[];
  maxMemoryMb?: number | null; maxCpuSeconds?: number | null; enabled?: boolean;
}
export type UpdateSandboxPolicyPayload = Partial<CreateSandboxPolicyPayload>;
export interface ListSandboxPoliciesQuery { scopeType?: SandboxScopeType; scopeId?: string; mode?: SandboxMode; networkMode?: SandboxNetworkMode; enabled?: boolean; keyword?: string; page?: number; pageSize?: number; }
export interface ResolveSandboxPolicyPayload { projectId?: string | null; employeeId?: string | null; capabilityId?: string | null; }
export interface AppliedSandboxPolicyRef { id: string; name: string; scopeType: SandboxScopeType; scopeId: string | null; mode: SandboxMode; networkMode: SandboxNetworkMode; failClosedWhenUnavailable: boolean; }
export interface SandboxScopeContext { projectId: string | null; employeeId: string | null; capabilityId: string | null; }
export interface EffectiveSandboxPolicy {
  mode: SandboxMode; failClosedWhenUnavailable: boolean; allowedReadPaths: string[]; allowedWritePaths: string[]; deniedCommands: string[];
  networkMode: SandboxNetworkMode; allowedHosts: string[]; maxMemoryMb: number | null; maxCpuSeconds: number | null;
  hasMatchedPolicy: boolean; primaryPolicyId: string | null; matchedScopes: SandboxScopeType[]; appliedPolicies: AppliedSandboxPolicyRef[];
  scopeContext: SandboxScopeContext; snapshotHash: string; resolvedAt: string;
}
export interface ListSandboxAuditEventsQuery { eventKind?: SandboxAuditEventKind; action?: SandboxAuditAction; executorId?: string; employeeId?: string; executionId?: string; sessionId?: string; policyId?: string; keyword?: string; since?: string; until?: string; page?: number; pageSize?: number; }
export interface SandboxAuditEventView { id: string; executionId: string | null; sessionId: string | null; executorId: string | null; employeeId: string | null; policyId: string | null; eventKind: SandboxAuditEventKind; target: string; action: SandboxAuditAction; details: Record<string, unknown>; occurredAt: string; }
export interface SandboxAuditActionCounts { blocked: number; warned: number; allowed: number; }
export interface SandboxAuditKindCounts { fs_denied: number; cmd_denied: number; net_denied: number; sandbox_unavailable: number; policy_applied: number; }
export interface SandboxAuditSummary { total: number; byAction: SandboxAuditActionCounts; byEventKind: SandboxAuditKindCounts; }
export interface SandboxAuditEventListResponse { items: SandboxAuditEventView[]; total: number; page: number; pageSize: number; summary: SandboxAuditSummary; }

// ── 常量、双语辅助与校验纯函数（对齐后端 sandbox-policy-resolver.util.ts）────

type BiFn = (zh: string, en: string) => string;

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const HOST_RE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::\d{1,5})?$/;
const CMD_PRESETS = ['rm -rf', 'curl', 'wget', 'nc', 'ssh', 'scp', 'sudo', 'chmod 777', 'dd'];
const MONO: React.CSSProperties = { fontFamily: 'monospace' };

const EMPTY_SUMMARY: SandboxAuditSummary = {
  total: 0,
  byAction: { blocked: 0, warned: 0, allowed: 0 },
  byEventKind: { fs_denied: 0, cmd_denied: 0, net_denied: 0, sandbox_unavailable: 0, policy_applied: 0 },
};

const SCOPE_COLOR: Record<SandboxScopeType, string> = { global: 'purple', project: 'blue', employee: 'cyan', capability: 'geekblue' };
const MODE_COLOR: Record<SandboxMode, string> = { strict_confined: 'red', workspace_only: 'orange', standard: 'blue', disabled: 'default' };
const NET_COLOR: Record<SandboxNetworkMode, string> = { none: 'volcano', allowlist: 'gold', unrestricted: 'green' };
const ACTION_COLOR: Record<SandboxAuditAction, string> = { blocked: 'red', warned: 'orange', allowed: 'green' };
const KIND_COLOR: Record<SandboxAuditEventKind, string> = {
  fs_denied: 'volcano', cmd_denied: 'red', net_denied: 'magenta', sandbox_unavailable: 'orange', policy_applied: 'blue',
};

const isUuidShape = (v: string) => UUID_RE.test(v.trim());
const shortId = (v: string | null | undefined) => (!v ? '—' : v.length > 13 ? `${v.slice(0, 8)}…${v.slice(-4)}` : v);
const sanitizeList = (list: string[] | undefined) => (Array.isArray(list) ? [...new Set(list.map((s) => s.trim()).filter(Boolean))] : []);

function validatePaths(list: string[] | undefined, bi: BiFn): string | null {
  if (!list?.length) return null;
  if (list.length > 100) return bi('路径白名单最多配置 100 条', 'At most 100 paths allowed');
  for (const raw of list) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 512 || /[\0\r\n]/.test(trimmed)) return bi('路径不能为空、不得含控制字符且不超过 512 字符', 'Path must be 1–512 chars without control chars');
    if (trimmed.replace(/\\/g, '/').replace(/\/{2,}/g, '/').split('/').includes('..')) return bi('路径不得包含越级穿越段 ".."', 'Paths cannot contain traversal segment ".."');
  }
  return null;
}

function validateCommands(list: string[] | undefined, bi: BiFn): string | null {
  if (!list?.length) return null;
  if (list.length > 200) return bi('禁止命令黑名单最多配置 200 条', 'At most 200 denied commands allowed');
  for (const raw of list) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 200 || /[\0\r\n]/.test(trimmed)) return bi('命令不能为空、不得含控制字符且不超过 200 字符', 'Command must be 1–200 chars without control chars');
  }
  return null;
}

function validateHosts(list: string[] | undefined, bi: BiFn): string | null {
  if (!list?.length) return null;
  if (list.length > 200) return bi('允许主机最多配置 200 条', 'At most 200 allowed hosts permitted');
  for (const raw of list) {
    const lower = raw.trim().toLowerCase();
    if (!lower || lower === '*' || lower.length > 253 || !HOST_RE.test(lower)) {
      return bi('主机格式非法：仅允许主机名、IPv4、host:port 或 *.domain，禁用裸 * 及协议/路径', 'Invalid host: hostname, IPv4, host:port, or *.domain only (no bare "*" or scheme)');
    }
    const pm = lower.match(/:(\d+)$/);
    if (pm && (Number(pm[1]) < 1 || Number(pm[1]) > 65535)) return bi('主机端口必须在 1–65535 之间', 'Port must be 1–65535');
  }
  return null;
}

const scopeLabel = (s: SandboxScopeType, bi: BiFn) => ({ global: bi('全局', 'Global'), project: bi('项目', 'Project'), employee: bi('数字员工', 'Employee'), capability: bi('能力', 'Capability') })[s];
const modeLabel = (m: SandboxMode, bi: BiFn) => ({ strict_confined: bi('严格封闭 (strict_confined)', 'Strict Confined'), workspace_only: bi('仅工作区 (workspace_only)', 'Workspace Only'), standard: bi('标准隔离 (standard)', 'Standard'), disabled: bi('不限制 (disabled)', 'Disabled') })[m];
const modeDesc = (m: SandboxMode, bi: BiFn) => ({ strict_confined: bi('最严格：强约束读写路径与命令边界', 'Strictest: tight FS & command boundaries'), workspace_only: bi('推荐默认：限定在工作区与显式白名单内', 'Default: confined to workspace & allowlists'), standard: bi('标准隔离：保留基础系统能力，叠加黑名单', 'Standard: base OS access + denylists'), disabled: bi('关闭隔离：仅受同链路中更严格层约束', 'Disabled: no confinement from this layer') })[m];
const netLabel = (n: SandboxNetworkMode, bi: BiFn) => ({ none: bi('禁止出网 (none)', 'Blocked (none)'), allowlist: bi('白名单放行 (allowlist)', 'Allowlist'), unrestricted: bi('不限出网 (unrestricted)', 'Unrestricted') })[n];
const actionLabel = (a: SandboxAuditAction, bi: BiFn) => ({ blocked: bi('已阻断', 'Blocked'), warned: bi('告警', 'Warned'), allowed: bi('放行', 'Allowed') })[a];
const kindLabel = (k: SandboxAuditEventKind, bi: BiFn) => ({ fs_denied: bi('文件越界', 'File Denied'), cmd_denied: bi('命令拦截', 'Command Denied'), net_denied: bi('网络拦截', 'Network Denied'), sandbox_unavailable: bi('沙箱不可用', 'Sandbox Unavailable'), policy_applied: bi('策略生效', 'Policy Applied') })[k];
const kindIcon = (k: SandboxAuditEventKind) => (k === 'fs_denied' ? <FileProtectOutlined /> : k === 'cmd_denied' ? <CodeOutlined /> : k === 'net_denied' ? <GlobalOutlined /> : k === 'sandbox_unavailable' ? <WarningOutlined /> : <SafetyCertificateOutlined />);
const actionIcon = (a: SandboxAuditAction) => (a === 'blocked' ? <StopOutlined /> : a === 'warned' ? <WarningOutlined /> : <CheckCircleOutlined />);
const formatCaps = (mem: number | null, cpu: number | null, bi: BiFn) => `${mem != null ? `${mem} MB` : bi('不限', 'Unlimited')} / ${cpu != null ? `${cpu}s` : bi('不限', 'Unlimited')}`;

async function copyWithFeedback(text: string, bi: BiFn) {
  if (await copyText(text)) message.success(bi('已复制到剪贴板', 'Copied to clipboard'));
  else message.error(bi('复制失败', 'Failed to copy'));
}

// ── 子组件 1：策略新建 / 编辑抽屉 ────────────────────────────────────────────

interface PolicyFormValues {
  name: string; scopeType: SandboxScopeType; scopeId?: string; enabled: boolean;
  mode: SandboxMode; failClosedWhenUnavailable: boolean;
  allowedReadPaths: string[]; allowedWritePaths: string[]; deniedCommands: string[];
  networkMode: SandboxNetworkMode; allowedHosts: string[];
  maxMemoryMb: number | null; maxCpuSeconds: number | null;
}

function PolicyFormDrawer({ open, editing, onClose, onSaved, bi }: {
  open: boolean; editing: SandboxPolicyView | null; onClose: () => void; onSaved: () => void; bi: BiFn;
}) {
  const [form] = Form.useForm<PolicyFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const scopeType = Form.useWatch('scopeType', form);
  const networkMode = Form.useWatch('networkMode', form);

  useEffect(() => {
    if (!open) return;
    if (editing) form.setFieldsValue({ ...editing, scopeId: editing.scopeId ?? undefined });
    else {
      form.resetFields();
      form.setFieldsValue({
        scopeType: 'global', enabled: true, mode: 'workspace_only', failClosedWhenUnavailable: true,
        allowedReadPaths: [], allowedWritePaths: [], deniedCommands: [], networkMode: 'none', allowedHosts: [],
        maxMemoryMb: null, maxCpuSeconds: null,
      });
    }
  }, [open, editing, form]);

  const handleSubmit = async () => {
    let v: PolicyFormValues;
    try { v = await form.validateFields(); } catch { return; }
    const payload: CreateSandboxPolicyPayload = {
      name: v.name.trim(), scopeType: v.scopeType, scopeId: v.scopeType === 'global' ? null : v.scopeId?.trim() || null,
      enabled: Boolean(v.enabled), mode: v.mode, failClosedWhenUnavailable: Boolean(v.failClosedWhenUnavailable),
      allowedReadPaths: sanitizeList(v.allowedReadPaths), allowedWritePaths: sanitizeList(v.allowedWritePaths),
      deniedCommands: sanitizeList(v.deniedCommands), networkMode: v.networkMode,
      allowedHosts: sanitizeList(v.allowedHosts).map((h) => h.toLowerCase()),
      maxMemoryMb: typeof v.maxMemoryMb === 'number' ? v.maxMemoryMb : null,
      maxCpuSeconds: typeof v.maxCpuSeconds === 'number' ? v.maxCpuSeconds : null,
    };
    setSubmitting(true);
    try {
      if (editing) { await updateSandboxPolicy(editing.id, payload); message.success(bi('沙箱策略已更新', 'Sandbox policy updated')); }
      else { await createSandboxPolicy(payload); message.success(bi('沙箱策略已创建', 'Sandbox policy created')); }
      onClose(); onSaved();
    } catch (err: unknown) { showApiError(err); }
    finally { setSubmitting(false); }
  };

  const makeRule = (fn: (l: string[] | undefined, b: BiFn) => string | null) => ({
    validator: (_: unknown, val: string[] | undefined) => { const err = fn(val, bi); return err ? Promise.reject(new Error(err)) : Promise.resolve(); },
  });

  return (
    <Drawer
      open={open} size={660} destroyOnHidden onClose={onClose}
      title={editing ? bi('编辑沙箱姿态策略', 'Edit Sandbox Policy') : bi('新建沙箱姿态策略', 'Create Sandbox Policy')}
      extra={
        <Space>
          <Button onClick={onClose} disabled={submitting}>{bi('取消', 'Cancel')}</Button>
          <Button type="primary" loading={submitting} onClick={() => void handleSubmit()}>{bi('保存策略', 'Save Policy')}</Button>
        </Space>
      }
    >
      <Form<PolicyFormValues> form={form} layout="vertical">
        <Divider titlePlacement="start" style={{ marginTop: 0 }}>{bi('基础信息与作用域', 'General & Scope')}</Divider>
        <Row gutter={16}>
          <Col xs={24} sm={16}><Form.Item name="name" label={bi('策略名称', 'Policy Name')} rules={[{ required: true, whitespace: true, message: bi('请输入 1–120 字符策略名称', 'Enter policy name (1–120 chars)') }, { max: 120 }]}><Input maxLength={120} placeholder={bi('例如：生产财务数字员工只读沙箱', 'e.g. Production Finance Read-Only Sandbox')} /></Form.Item></Col>
          <Col xs={24} sm={8}><Form.Item name="enabled" label={bi('启用策略', 'Enabled')} valuePropName="checked"><Switch checkedChildren={bi('启用', 'On')} unCheckedChildren={bi('停用', 'Off')} /></Form.Item></Col>
        </Row>
        <Row gutter={16}>
          <Col xs={24} sm={10}>
            <Form.Item name="scopeType" label={bi('作用域类型', 'Scope Type')} rules={[{ required: true }]}>
              <Select<SandboxScopeType> options={SANDBOX_SCOPE_TYPES.map((st) => ({ value: st, label: <Tag color={SCOPE_COLOR[st]} style={{ margin: 0 }}>{scopeLabel(st, bi)}</Tag> }))} onChange={(next) => { if (next === 'global') form.setFieldValue('scopeId', undefined); }} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={14}>
            {scopeType === 'global' ? (
              <Alert type="info" showIcon style={{ marginTop: 4 }} title={bi('全局作用域无需对象 ID，作为全平台基线参与最严交集合成。', 'Global scope requires no target UUID and acts as the platform baseline.')} />
            ) : (
              <Form.Item name="scopeId" label={bi('作用域对象 UUID', 'Target Scope UUID')} rules={[{ required: true, whitespace: true, message: bi('非全局作用域必填对象 UUID', 'Target UUID is required') }, { validator: (_, val: string | undefined) => (!val?.trim() || isUuidShape(val) ? Promise.resolve() : Promise.reject(new Error(bi('需为 8-4-4-4-12 UUID 形态', 'Invalid 8-4-4-4-12 UUID shape')))) }]}>
                <Input placeholder="00000000-0000-0000-0000-000000000001" style={MONO} />
              </Form.Item>
            )}
          </Col>
        </Row>

        <Divider titlePlacement="start">{bi('隔离级别与安全兜底', 'Isolation Mode & Fail-Closed')}</Divider>
        <Row gutter={16}>
          <Col xs={24} sm={15}>
            <Form.Item name="mode" label={bi('隔离模式', 'Isolation Mode')} rules={[{ required: true }]}>
              <Select<SandboxMode> options={SANDBOX_MODES.map((m) => ({ value: m, label: modeLabel(m, bi) }))} optionRender={(opt) => (<div><Tag color={MODE_COLOR[opt.value as SandboxMode]}>{modeLabel(opt.value as SandboxMode, bi)}</Tag><div><Text type="secondary" style={{ fontSize: 12 }}>{modeDesc(opt.value as SandboxMode, bi)}</Text></div></div>)} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={9}>
            <Form.Item name="failClosedWhenUnavailable" label={bi('不可用时 Fail-Closed', 'Fail-Closed')} tooltip={bi('宿主机沙箱驱动不可用时直接拒绝执行；多层合成取逻辑 OR。', 'Reject execution if host sandbox is unavailable; combined via logical OR.')} valuePropName="checked">
              <Switch checkedChildren="Fail-Closed" unCheckedChildren={bi('可降级', 'Fail-Open')} />
            </Form.Item>
          </Col>
        </Row>

        <Divider titlePlacement="start">{bi('文件路径白名单与命令黑名单', 'Filesystem Allowlists & Command Denylist')}</Divider>
        <Form.Item name="allowedReadPaths" label={bi('允许读取路径白名单', 'Allowed Read Paths')} extra={bi('禁含 ".." 越级穿越（最多 100 条）；合成时取目录感知交集。', 'No ".." traversal (max 100). Synthesized via directory-aware intersection.')} rules={[makeRule(validatePaths)]}><Select mode="tags" open={false} suffix={null} tokenSeparators={[',', '\n']} placeholder="/workspace, /data/readonly" /></Form.Item>
        <Form.Item name="allowedWritePaths" label={bi('允许写入路径白名单', 'Allowed Write Paths')} rules={[makeRule(validatePaths)]}><Select mode="tags" open={false} suffix={null} tokenSeparators={[',', '\n']} placeholder="/workspace/output" /></Form.Item>
        <Form.Item name="deniedCommands" label={bi('禁止命令黑名单', 'Denied Commands')} extra={bi('多层合成取并集（任意层禁止即禁止，最多 200 条）。', 'Combined via union across layers (max 200).')} rules={[makeRule(validateCommands)]}><Select mode="tags" tokenSeparators={[',', '\n']} placeholder={bi('选择高危命令或输入后回车', 'Pick presets or type commands')} options={CMD_PRESETS.map((c) => ({ value: c, label: c }))} /></Form.Item>

        <Divider titlePlacement="start">{bi('出站网络与资源配额', 'Outbound Network & Resource Limits')}</Divider>
        <Form.Item name="networkMode" label={bi('出站网络模式', 'Outbound Network Mode')} rules={[{ required: true }]}><Select<SandboxNetworkMode> options={SANDBOX_NETWORK_MODES.map((nm) => ({ value: nm, label: netLabel(nm, bi) }))} /></Form.Item>
        {networkMode && networkMode !== 'allowlist' ? <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={bi('当前非白名单模式，以下主机列表仅作预留保存。', 'Not in Allowlist mode; hosts are stored but inactive.')} /> : null}
        <Form.Item name="allowedHosts" label={bi('允许访问主机白名单', 'Allowed Outbound Hosts')} extra={bi('支持主机名、IPv4、host:port 或 *.domain；禁裸 *、协议前缀与路径。', 'Hostname, IPv4, host:port, or *.domain only. No bare "*", scheme, or path.')} rules={[makeRule(validateHosts)]}><Select mode="tags" open={false} suffix={null} tokenSeparators={[',', '\n']} placeholder="api.github.com, *.internal.corp" /></Form.Item>
        <Row gutter={16}>
          <Col xs={24} sm={12}><Form.Item name="maxMemoryMb" label={bi('内存上限 (MB)', 'Max Memory (MB)')}><InputNumber min={16} max={1048576} precision={0} style={{ width: '100%' }} placeholder={bi('留空不限 (16–1048576)', 'Blank = unlimited')} /></Form.Item></Col>
          <Col xs={24} sm={12}><Form.Item name="maxCpuSeconds" label={bi('CPU 时间上限 (秒)', 'Max CPU Time (s)')}><InputNumber min={1} max={86400} precision={0} style={{ width: '100%' }} placeholder={bi('留空不限 (1–86400)', 'Blank = unlimited')} /></Form.Item></Col>
        </Row>
      </Form>
    </Drawer>
  );
}

// ── 子组件 2：Tab 1 沙箱策略管理 ─────────────────────────────────────────────

function PoliciesTab({ bi, onSimulatePolicy, onCatalogMutated }: {
  bi: BiFn; onSimulatePolicy: (policy: SandboxPolicyView) => void; onCatalogMutated: () => void;
}) {
  const [scopeFilter, setScopeFilter] = useState<'all' | SandboxScopeType>('all');
  const [modeFilter, setModeFilter] = useState<SandboxMode | undefined>(undefined);
  const [networkFilter, setNetworkFilter] = useState<SandboxNetworkMode | undefined>(undefined);
  const [enabledFilter, setEnabledFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [keywordDraft, setKeywordDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const [scopeIdDraft, setScopeIdDraft] = useState('');
  const [scopeId, setScopeId] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [items, setItems] = useState<SandboxPolicyView[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<SandboxPolicyView | null>(null);

  const loadPolicies = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setLoadError(null);
    try {
      const q: ListSandboxPoliciesQuery = { page, pageSize };
      if (scopeFilter !== 'all') q.scopeType = scopeFilter;
      if (modeFilter) q.mode = modeFilter;
      if (networkFilter) q.networkMode = networkFilter;
      if (enabledFilter !== 'all') q.enabled = enabledFilter === 'enabled';
      if (keyword.trim()) q.keyword = keyword.trim();
      if (scopeId.trim()) q.scopeId = scopeId.trim();
      const res = await listSandboxPolicies(q, signal);
      setItems(res.items); setTotal(res.total);
    } catch (err: unknown) { if (!signal?.aborted) setLoadError(err); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [page, pageSize, scopeFilter, modeFilter, networkFilter, enabledFilter, keyword, scopeId]);

  useEffect(() => {
    const controller = new AbortController();
    void loadPolicies(controller.signal);
    return () => controller.abort();
  }, [loadPolicies, reloadSeq]);

  const applySearch = () => {
    const sid = scopeIdDraft.trim();
    if (sid && !isUuidShape(sid)) { message.warning(bi('作用域 ID 必须为合法 UUID 形态', 'Scope ID must be a valid UUID shape')); return; }
    setKeyword(keywordDraft.trim()); setScopeId(sid); setPage(1);
  };

  const resetFilters = () => {
    setScopeFilter('all'); setModeFilter(undefined); setNetworkFilter(undefined); setEnabledFilter('all');
    setKeywordDraft(''); setKeyword(''); setScopeIdDraft(''); setScopeId(''); setPage(1);
  };

  const handleToggle = useCallback(async (row: SandboxPolicyView, checked: boolean) => {
    setTogglingId(row.id);
    try {
      await updateSandboxPolicy(row.id, { enabled: checked });
      message.success(bi('策略启用状态已更新', 'Policy status updated'));
      setReloadSeq((n) => n + 1); onCatalogMutated();
    } catch (err: unknown) { showApiError(err); }
    finally { setTogglingId(null); }
  }, [bi, onCatalogMutated]);

  const handleDelete = useCallback(async (row: SandboxPolicyView) => {
    try {
      await deleteSandboxPolicy(row.id);
      message.success(bi('沙箱策略已删除', 'Sandbox policy deleted'));
      setReloadSeq((n) => n + 1); onCatalogMutated();
    } catch (err: unknown) { showApiError(err); }
  }, [bi, onCatalogMutated]);

  const columns = useMemo<ColumnsType<SandboxPolicyView>>(() => [
    {
      title: bi('策略名称', 'Policy Name'), dataIndex: 'name', width: 215, ellipsis: true,
      render: (_: unknown, r) => (
        <Space orientation="vertical" size={2} style={{ minWidth: 0 }}>
          <Text strong ellipsis={{ tooltip: r.name }}>{r.name}</Text>
          <Tooltip title={r.id}>
            <Text type="secondary" style={{ fontSize: 11, ...MONO, cursor: 'pointer' }} onClick={() => void copyWithFeedback(r.id, bi)}>{shortId(r.id)} <CopyOutlined /></Text>
          </Tooltip>
        </Space>
      ),
    },
    {
      title: bi('作用域', 'Scope'), dataIndex: 'scopeType', width: 175,
      render: (_: unknown, r) => (
        <Space orientation="vertical" size={2}>
          <Tag color={SCOPE_COLOR[r.scopeType]}>{scopeLabel(r.scopeType, bi)}</Tag>
          {r.scopeId ? (
            <Tooltip title={r.scopeId}>
              <Text type="secondary" style={{ fontSize: 11, ...MONO, cursor: 'pointer' }} onClick={() => void copyWithFeedback(r.scopeId ?? '', bi)}>{shortId(r.scopeId)} <CopyOutlined /></Text>
            </Tooltip>
          ) : <Text type="secondary" style={{ fontSize: 12 }}>{bi('全平台生效', 'Platform-wide')}</Text>}
        </Space>
      ),
    },
    {
      title: bi('隔离姿态', 'Posture'), dataIndex: 'mode', width: 205,
      render: (_: unknown, r) => (
        <Space orientation="vertical" size={4}>
          <Tag color={MODE_COLOR[r.mode]}>{modeLabel(r.mode, bi)}</Tag>
          <Tag icon={r.failClosedWhenUnavailable ? <LockOutlined /> : <WarningOutlined />} color={r.failClosedWhenUnavailable ? 'blue' : 'default'} style={{ margin: 0 }}>
            {r.failClosedWhenUnavailable ? 'Fail-Closed' : bi('可降级', 'Fail-Open')}
          </Tag>
        </Space>
      ),
    },
    {
      title: bi('文件与命令边界', 'FS & Command Rules'), key: 'rules', width: 205,
      render: (_: unknown, r) => (
        <Space wrap size={[4, 4]}>
          <Tooltip title={<pre style={{ margin: 0 }}>{r.allowedReadPaths.join('\n') || bi('无', 'None')}</pre>}><Tag color={r.allowedReadPaths.length ? 'geekblue' : 'default'}>{bi(`读 ${r.allowedReadPaths.length}`, `Read ${r.allowedReadPaths.length}`)}</Tag></Tooltip>
          <Tooltip title={<pre style={{ margin: 0 }}>{r.allowedWritePaths.join('\n') || bi('无', 'None')}</pre>}><Tag color={r.allowedWritePaths.length ? 'cyan' : 'default'}>{bi(`写 ${r.allowedWritePaths.length}`, `Write ${r.allowedWritePaths.length}`)}</Tag></Tooltip>
          <Tooltip title={<pre style={{ margin: 0 }}>{r.deniedCommands.join(', ') || bi('无', 'None')}</pre>}><Tag color={r.deniedCommands.length ? 'red' : 'default'}>{bi(`禁令 ${r.deniedCommands.length}`, `Deny ${r.deniedCommands.length}`)}</Tag></Tooltip>
        </Space>
      ),
    },
    {
      title: bi('出站网络', 'Network'), dataIndex: 'networkMode', width: 170,
      render: (_: unknown, r) => (
        <Space orientation="vertical" size={2}>
          <Tag color={NET_COLOR[r.networkMode]}>{netLabel(r.networkMode, bi)}</Tag>
          {r.networkMode === 'allowlist' ? <Tooltip title={r.allowedHosts.join(', ') || bi('无', 'None')}><Text type="secondary" style={{ fontSize: 12 }}>{bi(`${r.allowedHosts.length} 台主机`, `${r.allowedHosts.length} hosts`)}</Text></Tooltip> : null}
        </Space>
      ),
    },
    { title: bi('资源上限', 'Resource Caps'), key: 'limits', width: 140, render: (_: unknown, r) => <Text style={{ fontSize: 12 }}>{formatCaps(r.maxMemoryMb, r.maxCpuSeconds, bi)}</Text> },
    { title: bi('状态', 'Enabled'), dataIndex: 'enabled', width: 85, render: (_: unknown, r) => <Switch size="small" checked={r.enabled} loading={togglingId === r.id} onChange={(c) => void handleToggle(r, c)} /> },
    { title: bi('更新时间', 'Updated At'), dataIndex: 'updatedAt', width: 165, render: (v: string) => <Text type="secondary" style={{ fontSize: 12 }}>{formatDateTime(v)}</Text> },
    {
      title: bi('操作', 'Actions'), key: 'actions', fixed: 'right', width: 175,
      render: (_: unknown, r) => (
        <Space size={4}>
          <Button type="link" size="small" icon={<ExperimentOutlined />} onClick={() => onSimulatePolicy(r)}>{bi('预演', 'Simulate')}</Button>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => { setEditing(r); setDrawerOpen(true); }}>{bi('编辑', 'Edit')}</Button>
          <Button
            type="link"
            size="small"
            danger
            icon={<DeleteOutlined />}
            onClick={(event) => {
              void dangerPopconfirm({
                title: bi('确认删除该沙箱策略？', 'Delete this policy?'),
                description: bi('删除后立即生效，不影响历史审计证据。', 'Immediate effect; audit logs are preserved.'),
                okText: bi('删除', 'Delete'),
                cancelText: bi('取消', 'Cancel'),
                event,
              }).then((confirmed) => {
                if (confirmed) void handleDelete(r);
              });
            }}
          />
        </Space>
      ),
    },
  ], [bi, togglingId, handleToggle, handleDelete, onSimulatePolicy]);

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <SectionBlock>
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <Segmented<'all' | SandboxScopeType>
              value={scopeFilter} onChange={(val) => { setScopeFilter(val); setPage(1); }}
              options={[{ value: 'all', label: bi('全部作用域', 'All Scopes') }, ...SANDBOX_SCOPE_TYPES.map((st) => ({ value: st, label: scopeLabel(st, bi) }))]}
            />
            <Space wrap>
              <Button icon={<ReloadOutlined />} onClick={() => setReloadSeq((n) => n + 1)}>{bi('刷新', 'Refresh')}</Button>
              <Button type="primary" icon={<PlusOutlined />} onClick={() => { setEditing(null); setDrawerOpen(true); }}>{bi('新建策略', 'New Policy')}</Button>
            </Space>
          </div>
          <Space wrap size="small">
            <Input allowClear value={keywordDraft} onChange={(e) => setKeywordDraft(e.target.value)} onPressEnter={applySearch} prefix={<SearchOutlined />} placeholder={bi('搜索策略名称…', 'Search policy name…')} style={{ width: 205 }} />
            <Input allowClear value={scopeIdDraft} onChange={(e) => setScopeIdDraft(e.target.value)} onPressEnter={applySearch} placeholder={bi('作用域 UUID（精确）', 'Exact Scope UUID')} style={{ width: 235, ...MONO }} />
            <Select<SandboxMode> allowClear value={modeFilter} onChange={(v) => { setModeFilter(v); setPage(1); }} placeholder={bi('隔离模式', 'Isolation Mode')} style={{ width: 190 }} options={SANDBOX_MODES.map((m) => ({ value: m, label: modeLabel(m, bi) }))} />
            <Select<SandboxNetworkMode> allowClear value={networkFilter} onChange={(v) => { setNetworkFilter(v); setPage(1); }} placeholder={bi('网络模式', 'Network Mode')} style={{ width: 170 }} options={SANDBOX_NETWORK_MODES.map((nm) => ({ value: nm, label: netLabel(nm, bi) }))} />
            <Select<'all' | 'enabled' | 'disabled'> value={enabledFilter} onChange={(v) => { setEnabledFilter(v); setPage(1); }} style={{ width: 115 }} options={[{ value: 'all', label: bi('全部状态', 'All Status') }, { value: 'enabled', label: bi('已启用', 'Enabled') }, { value: 'disabled', label: bi('已停用', 'Disabled') }]} />
            <Button type="primary" ghost icon={<SearchOutlined />} onClick={applySearch}>{bi('查询', 'Search')}</Button>
            <Button icon={<ClearOutlined />} onClick={resetFilters}>{bi('重置', 'Reset')}</Button>
          </Space>
        </Space>
      </SectionBlock>

      {loadError ? <StateError error={loadError} onRetry={() => setReloadSeq((n) => n + 1)} /> : (
        <SectionBlock>
          <Table<SandboxPolicyView>
            rowKey="id" loading={loading} dataSource={items} columns={columns} scroll={{ x: 1300 }}
            locale={{ emptyText: <Empty description={bi('暂无符合条件的沙箱姿态策略', 'No sandbox policies match current filters')} /> }}
            pagination={{ current: page, pageSize, total, showSizeChanger: true, showTotal: (t) => bi(`共 ${t} 条`, `${t} total`), onChange: (p, ps) => { setPage(p); setPageSize(ps); } }}
          />
        </SectionBlock>
      )}
      <PolicyFormDrawer open={drawerOpen} editing={editing} onClose={() => { setDrawerOpen(false); setEditing(null); }} onSaved={() => { setReloadSeq((n) => n + 1); onCatalogMutated(); }} bi={bi} />
    </Space>
  );
}

// ── 子组件 3：Tab 2 策略交集预演结果视图 & 预演器 ────────────────────────────

function ResolverResultView({ result, bi }: { result: EffectiveSandboxPolicy; bi: BiFn }) {
  const { token } = theme.useToken();

  const hierarchyColumns = useMemo<ColumnsType<AppliedSandboxPolicyRef>>(() => [
    {
      title: bi('作用域', 'Scope'), dataIndex: 'scopeType', width: 170,
      render: (st: SandboxScopeType, row) => (
        <Space size={6}>
          <Tag color={SCOPE_COLOR[st]}>{scopeLabel(st, bi)}</Tag>
          {result.primaryPolicyId === row.id ? <Tag color="gold">{bi('最高优先级', 'Primary')}</Tag> : null}
        </Space>
      ),
    },
    {
      title: bi('策略名称', 'Policy Name'), dataIndex: 'name', ellipsis: true,
      render: (name: string, row) => (
        <Space orientation="vertical" size={0}>
          <Text strong>{name}</Text>
          <Text type="secondary" style={{ fontSize: 11, ...MONO }}>{row.scopeId ?? bi('全平台生效', 'Platform-wide')}</Text>
        </Space>
      ),
    },
    {
      title: bi('隔离姿态', 'Posture'), dataIndex: 'mode', width: 215,
      render: (m: SandboxMode, row) => (
        <Space size={4} wrap>
          <Tag color={MODE_COLOR[m]}>{modeLabel(m, bi)}</Tag>
          <Tag color={row.failClosedWhenUnavailable ? 'blue' : 'default'}>{row.failClosedWhenUnavailable ? 'Fail-Closed' : bi('可降级', 'Fail-Open')}</Tag>
        </Space>
      ),
    },
    { title: bi('出站网络', 'Network'), dataIndex: 'networkMode', width: 170, render: (nm: SandboxNetworkMode) => <Tag color={NET_COLOR[nm]}>{netLabel(nm, bi)}</Tag> },
  ], [bi, result.primaryPolicyId]);

  const constraintCards = [
    {
      key: 'read', title: bi('允许读取路径（目录交集）', 'Allowed Read Paths (Intersection)'),
      items: result.allowedReadPaths, tagColor: 'geekblue', badgeColor: token.colorPrimary,
      emptyText: bi('空集（无显式路径白名单或各层不相交）', 'Empty set (no allowlist or disjoint layers)'),
    },
    {
      key: 'write', title: bi('允许写入路径（目录交集）', 'Allowed Write Paths (Intersection)'),
      items: result.allowedWritePaths, tagColor: 'cyan', badgeColor: token.colorPrimary,
      emptyText: bi('空集（无显式路径白名单或各层不相交）', 'Empty set (no allowlist or disjoint layers)'),
    },
    {
      key: 'cmd', title: bi('禁止执行命令（全层并集）', 'Denied Commands (Union)'),
      items: result.deniedCommands, tagColor: 'red', badgeColor: token.colorError,
      emptyText: bi('未配置显式禁止命令', 'No explicitly denied commands'),
    },
    {
      key: 'hosts', title: bi('允许出站主机（规则交集）', 'Allowed Outbound Hosts (Intersection)'),
      items: result.networkMode === 'allowlist' ? result.allowedHosts : [], tagColor: 'gold', badgeColor: token.colorWarning,
      dangerEmpty: result.networkMode === 'allowlist' && result.allowedHosts.length === 0,
      emptyText: result.networkMode === 'none'
        ? bi('当前为禁止出网 (none)，所有出站主机均阻断。', 'Network mode is none; all outbound hosts blocked.')
        : result.networkMode === 'unrestricted'
          ? bi('当前为不限出网 (unrestricted)，不启用主机白名单。', 'Network mode is unrestricted; host allowlist inactive.')
          : bi('白名单交集为空：无任何允许访问的外部主机（fail-closed）。', 'Empty allowlist intersection: no external hosts permitted (fail-closed).'),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <SectionBlock
        title={bi('合成结果快照', 'Synthesized Policy Snapshot')}
        extra={result.hasMatchedPolicy
          ? <Tag icon={<CheckCircleOutlined />} color="success">{bi(`命中 ${result.appliedPolicies.length} 条启用策略`, `${result.appliedPolicies.length} active policies matched`)}</Tag>
          : <Tag icon={<WarningOutlined />} color="warning">{bi('未命中启用策略（采用缺省基线）', 'No active policy matched (default baseline)')}</Tag>}
      >
        <Descriptions bordered size="small" column={{ xs: 1, md: 2 }}>
          <Descriptions.Item label={bi('快照指纹 (SHA-256)', 'Snapshot Hash (SHA-256)')} span={2}>
            <Space wrap size="small">
              <Text code style={{ ...MONO, wordBreak: 'break-all' }}>{result.snapshotHash}</Text>
              <Button size="small" icon={<CopyOutlined />} onClick={() => void copyWithFeedback(result.snapshotHash, bi)}>{bi('复制', 'Copy')}</Button>
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label={bi('命中层级', 'Matched Scopes')}>
            {result.matchedScopes.length ? (
              <Space size={4} wrap>{result.matchedScopes.map((st, idx) => <Space key={st} size={4}>{idx > 0 ? <Text type="secondary">→</Text> : null}<Tag color={SCOPE_COLOR[st]} style={{ margin: 0 }}>{scopeLabel(st, bi)}</Tag></Space>)}</Space>
            ) : <Text type="secondary">{bi('无', 'None')}</Text>}
          </Descriptions.Item>
          <Descriptions.Item label={bi('合成时间', 'Resolved At')}>{formatDateTime(result.resolvedAt)}</Descriptions.Item>
          <Descriptions.Item label={bi('最终隔离级别', 'Effective Mode')}><Tag color={MODE_COLOR[result.mode]}>{modeLabel(result.mode, bi)}</Tag></Descriptions.Item>
          <Descriptions.Item label={bi('不可用兜底', 'Fail-Closed')}>
            <Tag icon={result.failClosedWhenUnavailable ? <LockOutlined /> : <WarningOutlined />} color={result.failClosedWhenUnavailable ? 'blue' : 'warning'}>
              {result.failClosedWhenUnavailable ? bi('Fail-Closed（拒绝执行）', 'Fail-Closed (Reject)') : bi('允许降级执行', 'Fail-Open')}
            </Tag>
          </Descriptions.Item>
          <Descriptions.Item label={bi('最终网络姿态', 'Effective Network')}><Tag color={NET_COLOR[result.networkMode]}>{netLabel(result.networkMode, bi)}</Tag></Descriptions.Item>
          <Descriptions.Item label={bi('最严资源配额', 'Effective Resource Caps')}><Text strong>{formatCaps(result.maxMemoryMb, result.maxCpuSeconds, bi)}</Text></Descriptions.Item>
        </Descriptions>
      </SectionBlock>

      <Row gutter={[16, 16]}>
        {constraintCards.map((card) => (
          <Col key={card.key} xs={24} md={12}>
            <SectionBlock title={card.title} height="100%" extra={<Badge count={card.items.length} showZero color={card.items.length ? card.badgeColor : token.colorTextQuaternary} />}>
              {card.items.length ? (
                <Space wrap size={[6, 6]}>{card.items.map((v) => <Tag key={v} color={card.tagColor} style={MONO}>{v}</Tag>)}</Space>
              ) : <Text type={card.dangerEmpty ? 'danger' : 'secondary'}>{card.emptyText}</Text>}
            </SectionBlock>
          </Col>
        ))}
      </Row>

      <SectionBlock title={bi('命中的策略层级链（按优先级从高到低）', 'Matched Policy Hierarchy Chain')} description={bi('按 capability > employee > project > global 参与最严交集计算。', 'Evaluated in capability > employee > project > global priority order.')}>
        {result.appliedPolicies.length ? (
          <Table<AppliedSandboxPolicyRef> rowKey="id" size="small" pagination={false} dataSource={result.appliedPolicies} columns={hierarchyColumns} scroll={{ x: 760 }} />
        ) : (
          <Alert type="warning" showIcon title={bi('未命中启用策略，已应用系统缺省基线（workspace_only + network none + fail-closed）。', 'No enabled policies matched; default secure baseline is active.')} />
        )}
      </SectionBlock>

      <Collapse
        size="small"
        items={[{
          key: 'raw-json',
          label: bi('查看完整合成快照 JSON', 'Inspect Full Snapshot JSON'),
          extra: <Button size="small" type="link" icon={<CopyOutlined />} onClick={(e) => { e.stopPropagation(); void copyWithFeedback(JSON.stringify(result, null, 2), bi); }}>{bi('复制 JSON', 'Copy JSON')}</Button>,
          children: <pre style={{ margin: 0, fontSize: 12, ...MONO, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 340, overflow: 'auto', padding: 12, borderRadius: token.borderRadius, background: token.colorFillAlter }}>{JSON.stringify(result, null, 2)}</pre>,
        }]}
      />
    </Space>
  );
}

function ResolverTab({ bi, catalog, prefillContext, prefillVersion }: {
  bi: BiFn; catalog: SandboxPolicyView[]; prefillContext: ResolveSandboxPolicyPayload | null; prefillVersion: number;
}) {
  const [projectId, setProjectId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [capabilityId, setCapabilityId] = useState('');
  const [loading, setLoading] = useState(false);
  const [resolveError, setResolveError] = useState<unknown>(null);
  const [result, setResult] = useState<EffectiveSandboxPolicy | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const runResolve = useCallback(async (ctx: ResolveSandboxPolicyPayload) => {
    const p = ctx.projectId?.trim() || null;
    const e = ctx.employeeId?.trim() || null;
    const c = ctx.capabilityId?.trim() || null;
    if ((p && !isUuidShape(p)) || (e && !isUuidShape(e)) || (c && !isUuidShape(c))) {
      message.warning(bi('请检查 UUID 格式：需为标准 8-4-4-4-12 形态', 'Please enter valid 8-4-4-4-12 UUIDs'));
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true); setResolveError(null);
    try {
      const res = await resolveSandboxPolicy({ ...(p ? { projectId: p } : {}), ...(e ? { employeeId: e } : {}), ...(c ? { capabilityId: c } : {}) }, controller.signal);
      setResult(res);
    } catch (err: unknown) { if (!controller.signal.aborted) setResolveError(err); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [bi]);

  useEffect(() => {
    if (prefillContext) {
      const p = prefillContext.projectId ?? '';
      const e = prefillContext.employeeId ?? '';
      const c = prefillContext.capabilityId ?? '';
      setProjectId(p); setEmployeeId(e); setCapabilityId(c);
      void runResolve({ projectId: p || null, employeeId: e || null, capabilityId: c || null });
    } else void runResolve({});
    return () => { abortRef.current?.abort(); };
  }, [prefillContext, prefillVersion, runResolve]);

  const quickOptions = useMemo(() => {
    const pick = (st: SandboxScopeType) => {
      const seen = new Set<string>();
      return catalog.filter((p) => p.scopeType === st && p.scopeId && !seen.has(p.scopeId) && (seen.add(p.scopeId), true))
        .map((p) => ({ value: p.scopeId as string, label: `${p.name} (${shortId(p.scopeId)})` }));
    };
    return { project: pick('project'), employee: pick('employee'), capability: pick('capability') };
  }, [catalog]);

  const fields = [
    { key: 'project', label: bi('项目 ID (projectId)', 'Project ID (projectId)'), value: projectId, set: setProjectId, opts: quickOptions.project },
    { key: 'employee', label: bi('数字员工 ID (employeeId)', 'Employee ID (employeeId)'), value: employeeId, set: setEmployeeId, opts: quickOptions.employee },
    { key: 'capability', label: bi('能力 ID (capabilityId)', 'Capability ID (capabilityId)'), value: capabilityId, set: setCapabilityId, opts: quickOptions.capability },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Alert
        type="info" showIcon icon={<SafetyOutlined />}
        title={bi('最严交集合成规则（capability > employee > project > global）', 'Strictest-Intersection Synthesis (capability > employee > project > global)')}
        description={bi('隔离级别取最严、Fail-Closed 取 OR、读写路径取目录交集、禁止命令取并集、网络模式取最严且白名单主机取交集、资源上限取最小值，生成 SHA-256 指纹快照。', 'Strictest mode, OR failClosed, directory-aware path intersection, command union, strictest network & host intersection, minimum resource limits — sealed with SHA-256 hash.')}
      />
      <SectionBlock title={bi('输入合成上下文（任意组合，均可选）', 'Scope Context (Any Combination, Optional)')}>
        <Row gutter={[16, 12]}>
          {fields.map((f) => (
            <Col key={f.key} xs={24} md={8}>
              <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                <Text strong>{f.label}</Text>
                <Input allowClear value={f.value} onChange={(e) => f.set(e.target.value)} placeholder={bi('粘贴 UUID 或留空', 'Paste UUID or leave empty')} style={MONO} />
                {f.opts.length > 0 ? <Select allowClear size="small" style={{ width: '100%' }} placeholder={bi('从已有策略快速填入…', 'Quick-fill from existing policy…')} value={f.opts.some((o) => o.value === f.value) ? f.value : undefined} options={f.opts} onChange={(val) => f.set(val ?? '')} /> : null}
              </Space>
            </Col>
          ))}
        </Row>
        <Space wrap style={{ marginTop: 16 }}>
          <Button type="primary" icon={<ExperimentOutlined />} loading={loading} onClick={() => void runResolve({ projectId: projectId || null, employeeId: employeeId || null, capabilityId: capabilityId || null })}>{bi('执行最严交集预演', 'Resolve Effective Policy')}</Button>
          <Button icon={<ClearOutlined />} disabled={loading} onClick={() => { setProjectId(''); setEmployeeId(''); setCapabilityId(''); void runResolve({}); }}>{bi('清空并预演全局基线', 'Reset to Global Baseline')}</Button>
        </Space>
      </SectionBlock>

      {resolveError ? <StateError error={resolveError} onRetry={() => void runResolve({ projectId: projectId || null, employeeId: employeeId || null, capabilityId: capabilityId || null })} /> : null}
      {loading && !result ? <SectionBlock><div style={{ textAlign: 'center', padding: 48 }}><Spin /></div></SectionBlock> : null}
      {result ? <Spin spinning={loading}><ResolverResultView result={result} bi={bi} /></Spin> : null}
    </Space>
  );
}

// ── 子组件 4：Tab 3 沙箱拦截审计（KPI + 详情抽屉 + 流水表）───────────────────

function AuditSummaryBar({ summary, action, eventKind, onSelectAction, onToggleKind, bi }: {
  summary: SandboxAuditSummary; action: SandboxAuditAction | undefined; eventKind: SandboxAuditEventKind | undefined;
  onSelectAction: (a: SandboxAuditAction | undefined) => void; onToggleKind: (k: SandboxAuditEventKind) => void; bi: BiFn;
}) {
  const { token } = theme.useToken();
  const kpis: Array<{ key: string; target: SandboxAuditAction | undefined; label: string; value: number; color?: string; icon: React.ReactNode }> = [
    { key: 'all', target: undefined, label: bi('审计事件总数', 'Total Events'), value: summary.total, icon: <AuditOutlined style={{ color: token.colorPrimary }} /> },
    { key: 'blocked', target: 'blocked', label: bi('已阻断 (blocked)', 'Blocked'), value: summary.byAction.blocked, color: token.colorError, icon: <CloseCircleOutlined style={{ color: token.colorError }} /> },
    { key: 'warned', target: 'warned', label: bi('告警 (warned)', 'Warned'), value: summary.byAction.warned, color: token.colorWarning, icon: <WarningOutlined style={{ color: token.colorWarning }} /> },
    { key: 'allowed', target: 'allowed', label: bi('放行 (allowed)', 'Allowed'), value: summary.byAction.allowed, color: token.colorSuccess, icon: <CheckCircleOutlined style={{ color: token.colorSuccess }} /> },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Row gutter={[16, 16]}>
        {kpis.map((k) => {
          const active = action === k.target;
          const toggle = () => onSelectAction(active && k.target ? undefined : k.target);
          return (
            <Col key={k.key} xs={12} md={6}>
              <div role="button" tabIndex={0} onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggle(); }} style={{ cursor: 'pointer', height: '100%', borderRadius: token.borderRadiusLG, outline: active ? `2px solid ${k.color ?? token.colorPrimaryBorder}` : 'none' }}>
                <MetricTile label={k.label} value={k.value} valueColor={k.color} icon={k.icon} hint={k.target ? bi('点击按该动作筛选', 'Click to filter') : bi('全部事件', 'All events')} />
              </div>
            </Col>
          );
        })}
      </Row>
      <SectionBlock title={bi('按文件 / 命令 / 网络等事件分类汇总（点击切换筛选）', 'Breakdown by Event Kind (Click to Filter)')}>
        <Row gutter={[12, 12]}>
          {SANDBOX_AUDIT_EVENT_KINDS.map((kind) => {
            const active = eventKind === kind;
            return (
              <Col key={kind} xs={12} sm={8} lg={4} style={{ flex: '1 1 170px' }}>
                <Card size="small" hoverable onClick={() => onToggleKind(kind)} style={{ borderColor: active ? token.colorPrimary : token.colorBorderSecondary, background: active ? token.colorPrimaryBg : undefined }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Tag icon={kindIcon(kind)} color={KIND_COLOR[kind]} style={{ margin: 0 }}>{kindLabel(kind, bi)}</Tag>
                    <Text strong style={{ fontSize: 16 }}>{summary.byEventKind[kind] ?? 0}</Text>
                  </div>
                </Card>
              </Col>
            );
          })}
        </Row>
      </SectionBlock>
    </Space>
  );
}

function AuditDetailDrawer({ event, policyNameById, onClose, bi }: {
  event: SandboxAuditEventView | null; policyNameById: ReadonlyMap<string, string>; onClose: () => void; bi: BiFn;
}) {
  const { token } = theme.useToken();
  const hasDetails = event ? Object.keys(event.details ?? {}).length > 0 : false;
  const traceRows = event ? [
    { label: bi('执行器 UUID', 'Executor UUID'), val: event.executorId },
    { label: bi('数字员工 UUID', 'Employee UUID'), val: event.employeeId },
    { label: bi('执行记录 UUID', 'Execution UUID'), val: event.executionId },
    { label: bi('会话 UUID', 'Session UUID'), val: event.sessionId },
  ] : [];

  return (
    <Drawer open={event !== null} title={bi('沙箱审计事件详情', 'Sandbox Audit Event Details')} size={560} onClose={onClose}>
      {event ? (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Descriptions bordered size="small" column={1}>
            <Descriptions.Item label={bi('事件 ID', 'Event ID')}>
              <Space size={6}><Text code style={MONO}>{event.id}</Text><Button type="text" size="small" icon={<CopyOutlined />} onClick={() => void copyWithFeedback(event.id, bi)} /></Space>
            </Descriptions.Item>
            <Descriptions.Item label={bi('发生时间', 'Occurred At')}>{formatDateTime(event.occurredAt)}</Descriptions.Item>
            <Descriptions.Item label={bi('事件类型', 'Event Kind')}><Tag icon={kindIcon(event.eventKind)} color={KIND_COLOR[event.eventKind]}>{kindLabel(event.eventKind, bi)}</Tag></Descriptions.Item>
            <Descriptions.Item label={bi('处置动作', 'Action')}><Tag icon={actionIcon(event.action)} color={ACTION_COLOR[event.action]}>{actionLabel(event.action, bi)}</Tag></Descriptions.Item>
            <Descriptions.Item label={bi('拦截/评估目标', 'Target')}>
              <Space wrap size={6}><Text code style={{ ...MONO, wordBreak: 'break-all' }}>{event.target}</Text><Button type="text" size="small" icon={<CopyOutlined />} onClick={() => void copyWithFeedback(event.target, bi)} /></Space>
            </Descriptions.Item>
            <Descriptions.Item label={bi('命中策略', 'Policy')}>
              {event.policyId ? (
                <Space wrap size={6}>
                  {policyNameById.get(event.policyId) ? <Text strong>{policyNameById.get(event.policyId)}</Text> : null}
                  <Text code style={MONO}>{event.policyId}</Text>
                </Space>
              ) : '—'}
            </Descriptions.Item>
            {traceRows.map((row) => (
              <Descriptions.Item key={row.label} label={row.label}><Text style={MONO}>{row.val ?? '—'}</Text></Descriptions.Item>
            ))}
          </Descriptions>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <Text strong>{bi('扩展上下文 (details JSON)', 'Extended Context (details JSON)')}</Text>
              {hasDetails ? <Button size="small" icon={<CopyOutlined />} onClick={() => void copyWithFeedback(JSON.stringify(event.details, null, 2), bi)}>{bi('复制', 'Copy')}</Button> : null}
            </div>
            {hasDetails ? (
              <pre style={{ margin: 0, fontSize: 12, ...MONO, whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: 12, borderRadius: token.borderRadius, background: token.colorFillAlter }}>{JSON.stringify(event.details, null, 2)}</pre>
            ) : <Paragraph type="secondary" style={{ margin: 0 }}>{bi('无额外扩展字段', 'No additional context fields')}</Paragraph>}
          </div>
        </Space>
      ) : null}
    </Drawer>
  );
}

function AuditEventsTab({ bi, policyNameById }: { bi: BiFn; policyNameById: ReadonlyMap<string, string> }) {
  const [eventKind, setEventKind] = useState<SandboxAuditEventKind | undefined>(undefined);
  const [action, setAction] = useState<SandboxAuditAction | undefined>(undefined);
  const [keywordDraft, setKeywordDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const [timeRange, setTimeRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [uuidDrafts, setUuidDrafts] = useState({ executorId: '', employeeId: '', policyId: '', executionId: '', sessionId: '' });
  const [appliedUuids, setAppliedUuids] = useState<Partial<typeof uuidDrafts>>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [items, setItems] = useState<SandboxAuditEventView[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<SandboxAuditSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [detailEvent, setDetailEvent] = useState<SandboxAuditEventView | null>(null);

  const loadEvents = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setLoadError(null);
    try {
      const q: ListSandboxAuditEventsQuery = { page, pageSize, ...appliedUuids };
      if (eventKind) q.eventKind = eventKind;
      if (action) q.action = action;
      if (keyword.trim()) q.keyword = keyword.trim();
      if (timeRange?.[0]) q.since = timeRange[0].toISOString();
      if (timeRange?.[1]) q.until = timeRange[1].toISOString();
      const res = await listSandboxAuditEvents(q, signal);
      setItems(res.items); setTotal(res.total); setSummary(res.summary ?? EMPTY_SUMMARY);
    } catch (err: unknown) { if (!signal?.aborted) setLoadError(err); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [page, pageSize, eventKind, action, keyword, timeRange, appliedUuids]);

  useEffect(() => {
    const controller = new AbortController();
    void loadEvents(controller.signal);
    return () => controller.abort();
  }, [loadEvents, reloadSeq]);

  const applySearch = () => {
    const next: Partial<typeof uuidDrafts> = {};
    for (const key of ['executorId', 'employeeId', 'policyId', 'executionId', 'sessionId'] as const) {
      const val = uuidDrafts[key].trim();
      if (!val) continue;
      if (!isUuidShape(val)) { message.warning(bi('高级筛选中的 UUID 格式不合法', 'Invalid UUID format in advanced filters')); return; }
      next[key] = val;
    }
    setKeyword(keywordDraft.trim()); setAppliedUuids(next); setPage(1);
  };

  const resetFilters = () => {
    setEventKind(undefined); setAction(undefined); setKeywordDraft(''); setKeyword(''); setTimeRange(null);
    setUuidDrafts({ executorId: '', employeeId: '', policyId: '', executionId: '', sessionId: '' });
    setAppliedUuids({}); setPage(1);
  };

  const columns = useMemo<ColumnsType<SandboxAuditEventView>>(() => [
    { title: bi('发生时间', 'Occurred At'), dataIndex: 'occurredAt', width: 170, render: (v: string) => <Text style={{ fontSize: 12 }}>{formatDateTime(v)}</Text> },
    { title: bi('事件类型', 'Event Kind'), dataIndex: 'eventKind', width: 145, render: (k: SandboxAuditEventKind) => <Tag icon={kindIcon(k)} color={KIND_COLOR[k]}>{kindLabel(k, bi)}</Tag> },
    { title: bi('处置动作', 'Action'), dataIndex: 'action', width: 110, render: (a: SandboxAuditAction) => <Tag icon={actionIcon(a)} color={ACTION_COLOR[a]}>{actionLabel(a, bi)}</Tag> },
    {
      title: bi('目标路径 / 命令 / 主机', 'Target'), dataIndex: 'target', ellipsis: true,
      render: (target: string) => (
        <Tooltip title={target}>
          <Text code style={{ ...MONO, cursor: 'pointer', maxWidth: 320, display: 'inline-block', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'bottom' }} onClick={() => void copyWithFeedback(target, bi)}>{target}</Text>
        </Tooltip>
      ),
    },
    {
      title: bi('执行器 / 员工 / 策略', 'Subjects'), key: 'subjects', width: 225,
      render: (_: unknown, r) => (
        <Space orientation="vertical" size={2}>
          {r.policyId ? <Tooltip title={`policyId: ${r.policyId}`}><Text style={{ fontSize: 12 }}>{policyNameById.get(r.policyId) ?? shortId(r.policyId)}</Text></Tooltip> : null}
          <Space wrap size={4}>
            {r.executorId ? <Tooltip title={`executorId: ${r.executorId}`}><Tag style={{ margin: 0, ...MONO, fontSize: 11 }}>exec:{shortId(r.executorId)}</Tag></Tooltip> : null}
            {r.employeeId ? <Tooltip title={`employeeId: ${r.employeeId}`}><Tag color="cyan" style={{ margin: 0, ...MONO, fontSize: 11 }}>emp:{shortId(r.employeeId)}</Tag></Tooltip> : null}
            {!r.policyId && !r.executorId && !r.employeeId ? <Text type="secondary">—</Text> : null}
          </Space>
        </Space>
      ),
    },
    {
      title: bi('执行 / 会话追踪', 'Trace'), key: 'trace', width: 170,
      render: (_: unknown, r) => (
        <Space orientation="vertical" size={2}>
          {r.executionId ? <Tooltip title={`executionId: ${r.executionId}`}><Text type="secondary" style={{ fontSize: 11, ...MONO }}>run:{shortId(r.executionId)}</Text></Tooltip> : null}
          {r.sessionId ? <Tooltip title={`sessionId: ${r.sessionId}`}><Text type="secondary" style={{ fontSize: 11, ...MONO }}>ses:{shortId(r.sessionId)}</Text></Tooltip> : null}
          {!r.executionId && !r.sessionId ? <Text type="secondary">—</Text> : null}
        </Space>
      ),
    },
    { title: bi('操作', 'Actions'), key: 'actions', fixed: 'right', width: 90, render: (_: unknown, r) => <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => setDetailEvent(r)}>{bi('详情', 'Details')}</Button> },
  ], [bi, policyNameById]);

  const uuidFields: Array<{ key: keyof typeof uuidDrafts; ph: string }> = [
    { key: 'executorId', ph: bi('执行器 UUID', 'Executor UUID') },
    { key: 'employeeId', ph: bi('数字员工 UUID', 'Employee UUID') },
    { key: 'policyId', ph: bi('命中策略 UUID', 'Policy UUID') },
    { key: 'executionId', ph: bi('执行记录 UUID', 'Execution UUID') },
    { key: 'sessionId', ph: bi('会话 UUID', 'Session UUID') },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <AuditSummaryBar summary={summary} action={action} eventKind={eventKind} onSelectAction={(a) => { setAction(a); setPage(1); }} onToggleKind={(k) => { setEventKind((prev) => (prev === k ? undefined : k)); setPage(1); }} bi={bi} />
      <SectionBlock>
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Space wrap size="small">
            <Select<SandboxAuditEventKind> allowClear value={eventKind} onChange={(v) => { setEventKind(v); setPage(1); }} placeholder={bi('事件类型', 'Event Kind')} style={{ width: 160 }} options={SANDBOX_AUDIT_EVENT_KINDS.map((k) => ({ value: k, label: kindLabel(k, bi) }))} />
            <Select<SandboxAuditAction> allowClear value={action} onChange={(v) => { setAction(v); setPage(1); }} placeholder={bi('处置动作', 'Action')} style={{ width: 130 }} options={SANDBOX_AUDIT_ACTIONS.map((a) => ({ value: a, label: actionLabel(a, bi) }))} />
            <Input allowClear value={keywordDraft} onChange={(e) => setKeywordDraft(e.target.value)} onPressEnter={applySearch} prefix={<SearchOutlined />} placeholder={bi('搜索目标路径 / 命令 / 主机…', 'Search target…')} style={{ width: 230 }} />
            <RangePicker showTime value={timeRange} placeholder={[bi('开始时间', 'Since'), bi('截止时间', 'Until')]} onChange={(dates) => { setTimeRange(dates); setPage(1); }} />
            <Button type="primary" ghost icon={<SearchOutlined />} onClick={applySearch}>{bi('查询', 'Search')}</Button>
            <Button icon={<FilterOutlined />} onClick={() => setShowMore((v) => !v)}>{showMore ? bi('收起高级筛选', 'Hide UUID Filters') : bi('高级 UUID 筛选', 'UUID Filters')}</Button>
            <Button icon={<ClearOutlined />} onClick={resetFilters}>{bi('重置', 'Reset')}</Button>
            <Button icon={<ReloadOutlined />} onClick={() => setReloadSeq((n) => n + 1)}>{bi('刷新', 'Refresh')}</Button>
          </Space>
          {showMore ? (
            <Row gutter={[12, 8]} style={{ marginTop: 6 }}>
              {uuidFields.map((f) => (
                <Col key={f.key} xs={24} sm={12} md={8}>
                  <Input allowClear size="small" value={uuidDrafts[f.key]} onChange={(e) => setUuidDrafts((prev) => ({ ...prev, [f.key]: e.target.value }))} onPressEnter={applySearch} placeholder={f.ph} style={MONO} />
                </Col>
              ))}
            </Row>
          ) : null}
        </Space>
      </SectionBlock>

      {loadError ? <StateError error={loadError} onRetry={() => setReloadSeq((n) => n + 1)} /> : (
        <SectionBlock>
          <Table<SandboxAuditEventView>
            rowKey="id" loading={loading} dataSource={items} columns={columns} scroll={{ x: 1160 }}
            locale={{ emptyText: <Empty description={bi('当前筛选范围内暂无沙箱审计事件', 'No sandbox audit events match current filters')} /> }}
            pagination={{ current: page, pageSize, total, showSizeChanger: true, showTotal: (t) => bi(`共 ${t} 条`, `${t} total`), onChange: (p, ps) => { setPage(p); setPageSize(ps); } }}
          />
        </SectionBlock>
      )}
      <AuditDetailDrawer event={detailEvent} policyNameById={policyNameById} onClose={() => setDetailEvent(null)} bi={bi} />
    </Space>
  );
}

// ── 主页面入口组件 ───────────────────────────────────────────────────────────

type SandboxTabKey = 'policies' | 'resolver' | 'audit' | 'egress-firewall';

export default function SandboxPoliciesPage() {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const bi: BiFn = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);
  const user = useAuthStore((s) => s.user);

  const [activeTab, setActiveTab] = useState<SandboxTabKey>('policies');
  const [catalog, setCatalog] = useState<SandboxPolicyView[]>([]);
  const [catalogSeq, setCatalogSeq] = useState(0);
  const [prefillContext, setPrefillContext] = useState<ResolveSandboxPolicyPayload | null>(null);
  const [prefillVersion, setPrefillVersion] = useState(0);
  const [explainOpen, setExplainOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void listSandboxPolicies({ page: 1, pageSize: 100 }, controller.signal)
      .then((res) => { if (!controller.signal.aborted) setCatalog(res.items); })
      .catch(() => { /* 辅助目录失败不阻塞主视图 */ });
    return () => controller.abort();
  }, [catalogSeq]);

  const policyNameById = useMemo(() => new Map(catalog.map((p) => [p.id, p.name])), [catalog]);

  const handleSimulatePolicy = useCallback((policy: SandboxPolicyView) => {
    const next: ResolveSandboxPolicyPayload = {};
    if (policy.scopeType === 'project' && policy.scopeId) next.projectId = policy.scopeId;
    else if (policy.scopeType === 'employee' && policy.scopeId) next.employeeId = policy.scopeId;
    else if (policy.scopeType === 'capability' && policy.scopeId) next.capabilityId = policy.scopeId;
    setPrefillContext(next);
    setPrefillVersion((v) => v + 1);
    setActiveTab('resolver');
  }, []);

  return (
    <PageCanvas testId="sandbox-policies-page">
      <PageHeader
        title={bi('沙箱姿态策略与拦截审计', 'Sandbox Posture Policies & Audit')}
        description={bi('按全局 / 项目 / 数字员工 / 能力四级作用域配置执行器沙箱边界，支持最严交集合成预演与越界拦截审计追溯。', 'Configure multi-scope executor sandbox boundaries (Global / Project / Employee / Capability), preview strictest-intersection synthesis, and audit violation logs.')}
        extra={<Button type="primary" icon={<SearchOutlined />} data-testid="open-policy-explain-btn" onClick={() => setExplainOpen(true)}>{bi('全链路策略溯源', 'Policy Explain')}</Button>}
      />
      <PolicyExplainDrawer open={explainOpen} onClose={() => setExplainOpen(false)} />
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as SandboxTabKey)}
        destroyOnHidden={false}
        items={[
          { key: 'policies', label: <Space size={6}><SafetyOutlined /><span>{bi('沙箱策略管理', 'Sandbox Policies')}</span></Space>, children: <PoliciesTab bi={bi} onSimulatePolicy={handleSimulatePolicy} onCatalogMutated={() => setCatalogSeq((v) => v + 1)} /> },
          { key: 'resolver', label: <Space size={6}><ExperimentOutlined /><span>{bi('策略交集预演器', 'Intersection Simulator')}</span></Space>, children: <ResolverTab bi={bi} catalog={catalog} prefillContext={prefillContext} prefillVersion={prefillVersion} /> },
          { key: 'audit', label: <Space size={6}><AuditOutlined /><span>{bi('沙箱拦截审计', 'Violation Audit Log')}</span></Space>, children: <AuditEventsTab bi={bi} policyNameById={policyNameById} /> },
          {
            key: 'egress-firewall',
            label: <Space size={6}><GlobalOutlined /><span>{bi('出站防火墙与 DLP', 'Egress Firewall & DLP')}</span></Space>,
            children:
              activeTab === 'egress-firewall' ? (
                <Suspense fallback={<Spin />}>
                  <EgressFirewallPanel canManage={isAdminUser(user)} />
                </Suspense>
              ) : null,
          },
        ]}
      />
    </PageCanvas>
  );
}
