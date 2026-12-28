/**
 * 虚拟模型预设页面中英文双语文案与轻量共享校验工具。
 */
import type {
  ModelPresetAccessReasonCode,
  ModelPresetLockableParam,
  ModelPresetReasoningEffort,
} from '../../api/modelPresets';
import type { ModelPresetAccessGrants } from './types';
import { formatDateTime } from '../../utils/timeFormat';

export const UUID_SHAPE_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export const SLUG_SHAPE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,79}$/;

export function isUuidShape(value: string): boolean {
  return UUID_SHAPE_RE.test(value.trim());
}

export function cleanStringList(items?: readonly string[]): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function formatTimestamp(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return formatDateTime(d);
}

export const REASON_CODE_COLOR: Record<ModelPresetAccessReasonCode, string> = {
  preset_disabled: 'default',
  admin_bypass: 'purple',
  denied_by_user: 'red',
  denied_by_role: 'red',
  allowed_by_user: 'green',
  allowed_by_project: 'green',
  allowed_by_group: 'cyan',
  allowed_by_role: 'blue',
  allowed_by_public_to_org: 'geekblue',
  default_deny: 'orange',
};

export interface RbacTagItem {
  key: string;
  color: string;
  text: string;
}

export function summarizeRbacTags(
  grants: ModelPresetAccessGrants | undefined,
  c: ModelPresetsCopy,
): RbacTagItem[] {
  const g = grants ?? {};
  const tags: RbacTagItem[] = [];
  if (g.publicToOrg) {
    tags.push({ key: 'public', color: 'geekblue', text: c.rbacTagPublic });
  }
  const roles = g.allowRoles?.length ?? 0;
  const projects = g.allowProjectIds?.length ?? 0;
  const groups = g.allowGroupIds?.length ?? 0;
  const users = g.allowUserIds?.length ?? 0;
  const denies = (g.denyRoles?.length ?? 0) + (g.denyUserIds?.length ?? 0);

  if (roles > 0) tags.push({ key: 'roles', color: 'blue', text: `${c.rbacTagRoles}: ${roles}` });
  if (projects > 0) tags.push({ key: 'projects', color: 'green', text: `${c.rbacTagProjects}: ${projects}` });
  if (groups > 0) tags.push({ key: 'groups', color: 'cyan', text: `${c.rbacTagGroups}: ${groups}` });
  if (users > 0) tags.push({ key: 'users', color: 'purple', text: `${c.rbacTagUsers}: ${users}` });
  if (denies > 0) tags.push({ key: 'deny', color: 'red', text: `${c.rbacTagDeny}: ${denies}` });
  if (tags.length === 0) {
    tags.push({ key: 'admin-only', color: 'default', text: c.rbacTagAdminOnly });
  }
  return tags;
}

export const COPY = {
  zh: {
    pageTitle: '虚拟模型预设与访问治理',
    pageDesc: '统一管理企业受治理虚拟模型预设（参数锁定、系统提示词前缀、知识库绑定、不可变版本快照）与角色/项目/SCIM 组 deny-wins RBAC 访问控制。',
    viewerNotice: '当前账号为普通成员视图，仅展示您有权使用的已启用虚拟模型预设。',
    kpiTotal: '模型预设总数',
    kpiEnabled: '已启用预设',
    kpiOrgPublic: '全组织公开',
    kpiRestricted: '细粒度 RBAC 管控',
    searchPh: '搜索 slug、名称、描述或基础模型...',
    filterAll: '全部状态',
    filterEnabled: '仅已启用',
    filterDisabled: '仅已禁用',
    refreshBtn: '刷新',
    createBtn: '新建模型预设',
    colPreset: '虚拟模型预设',
    colBaseModel: '基础模型与锁定参数',
    colVersion: '版本',
    colEnabled: '启用状态',
    colRbac: 'RBAC 访问策略',
    colActions: '操作',
    colAccessReason: '放行依据',
    editBtn: '编辑',
    versionsBtn: '版本',
    checkAccessBtn: '权限诊断',
    deleteBtn: '删除',
    deleteConfirmTitle: '确认删除该虚拟模型预设？',
    deleteConfirmDesc: '删除后将同步移除该预设及其全部历史版本快照，不可撤销。',
    deletedToast: '虚拟模型预设已删除',
    toggledToast: '启用状态已更新',
    copiedToast: '已复制',
    copyFailedToast: '复制失败',
    loadFailed: '加载虚拟模型预设失败',
    emptyText: '暂无虚拟模型预设',
    rbacTagPublic: '全组织公开',
    rbacTagRoles: '角色',
    rbacTagProjects: '项目',
    rbacTagGroups: 'SCIM 组',
    rbacTagUsers: '用户',
    rbacTagDeny: '显式拒绝',
    rbacTagAdminOnly: '仅管理员 / 默认拒绝',
    // Editor Modal
    createModalTitle: '新建虚拟模型预设',
    editModalTitle: '编辑虚拟模型预设',
    saveCreateBtn: '创建并发布 v1',
    saveUpdateBtn: '保存为新版本',
    cancelBtn: '取消',
    createdToast: '虚拟模型预设已创建',
    updatedToast: '虚拟模型预设已更新并生成新版本',
    secBasic: '基础信息',
    secParams: '推理参数与锁定',
    secGovernance: '提示词与知识库绑定',
    secRbac: 'RBAC 访问授权（deny-wins）',
    secAudit: '版本变更记录',
    fieldSlug: '唯一标识 (slug)',
    fieldSlugPh: '如 corp-sql-auditor（字母数字开头，可含 . _ -）',
    fieldSlugErr: '2–80 字符，须以字母或数字开头，仅支持字母、数字、.、_、-',
    fieldDisplayName: '展示名称',
    fieldDisplayNamePh: '如 Corporate SQL Auditor',
    fieldDesc: '用途说明',
    fieldDescPh: '描述适用场景、合规边界或团队归属（可选）',
    fieldBaseModel: '基础模型引用 (baseModelRef)',
    fieldBaseModelPh: '如 reasoning、openai/gpt-4.1、onprem/qwen-72b',
    fieldEnabled: '立即启用',
    fieldTemp: '默认温度 (temperature)',
    fieldMaxTokens: '最大输出 Token (maxTokens)',
    fieldEffort: '推理强度 (reasoningEffort)',
    effortUnset: '不限制 / 遵循模型默认',
    effortLabels: { low: '低 (low)', medium: '中 (medium)', high: '高 (high)' } as Record<ModelPresetReasoningEffort, string>,
    fieldLockedParams: '锁定参数（普通调用方不可覆盖）',
    lockParamLabels: {
      temperature: '锁定 temperature',
      maxTokens: '锁定 maxTokens',
      reasoningEffort: '锁定 reasoningEffort',
    } as Record<ModelPresetLockableParam, string>,
    fieldSystemPrompt: '系统提示词前缀 (systemPromptPrefix)',
    fieldSystemPromptPh: '受治理系统提示词前缀（上限 4000 字符，可选）',
    fieldKbDocs: '绑定知识库文档 UUID (boundKbDocIds)',
    fieldKbDocsPh: '输入文档 UUID 后按回车添加',
    fieldGuardrail: '关联内容安全护栏 UUID（可选）',
    fieldGuardrailPh: '可选：护栏策略 UUID',
    rbacDenyWinsHint: '授权按 deny-wins 评估：命中 denyUserIds 或 denyRoles 将压过一切放行规则；ADMIN 始终放行已启用预设。',
    fieldPublicToOrg: '对全组织已认证成员公开 (publicToOrg)',
    fieldAllowRoles: '允许角色 (allowRoles)',
    fieldAllowProjects: '允许项目 UUID (allowProjectIds)',
    fieldAllowGroups: '允许 SCIM 组 ID / externalId (allowGroupIds)',
    fieldAllowUsers: '允许用户 ID (allowUserIds)',
    fieldDenyRoles: '显式拒绝角色 (denyRoles)',
    fieldDenyUsers: '显式拒绝用户 ID (denyUserIds)',
    fieldCommitMessage: '版本提交说明 (commitMessage)',
    fieldCommitMessagePh: '说明本次参数或权限变更原因（可选，上限 300 字符）',
    invalidUuidPrefix: '存在非法 UUID 格式：',
    // Versions Drawer
    versionsTitle: '不可变版本历史与恢复',
    versionsSubtitle: '每次修改或恢复都会递增版本号并落库只读快照，支持一键回滚。',
    versionCurrent: '当前生效',
    versionRestoreBtn: '一键恢复此版本',
    versionRestoreConfirm: '恢复该版本快照为最新版本号？',
    versionRestoreCommitPh: '可选：自定义恢复提交说明',
    versionRestoredToast: '已恢复历史版本并生成新版本号',
    versionAuthor: '操作人 ID',
    versionPreviewTitle: '版本快照预览',
    versionRawJson: '查看完整快照 JSON',
    versionNoCommit: '（无提交说明）',
    // Access Diagnostics Modal
    accessTitle: 'RBAC 权限诊断 (Check Access)',
    accessDesc: '干跑评估任意主体（用户 / 角色 / 项目 / SCIM 目录组）对该预设的访问决策与命中规则，零副作用。',
    accessUserId: '用户 ID (userId)',
    accessUserIdPh: '如 42（留空做纯假设评估）',
    accessRole: '角色 (role)',
    accessRoleAuto: '自动从目录解析 / 未指定',
    accessResolveDir: '自动从数据库目录补齐该用户的真实角色、项目与 SCIM 组',
    accessProjectIds: '覆盖项目 UUID 列表 (projectIds)',
    accessProjectIdsPh: '可选：输入项目 UUID 后回车，留空则走目录解析',
    accessGroupIds: '覆盖 SCIM 组 ID 列表 (scimGroupIds)',
    accessGroupIdsPh: '可选：输入 SCIM 组 ID / externalId 后回车',
    accessRunBtn: '执行权限诊断',
    accessAllowed: '允许访问 (ALLOWED)',
    accessDenied: '拒绝访问 (DENIED)',
    accessDirResolved: '已从数据库目录补齐成员关系',
    accessHypothetical: '纯假设干跑模式',
    accessDisabledExtra: '当前预设处于禁用状态；若启用该预设，按授权规则评估结果为：',
    accessWouldAllow: '放行',
    accessWouldDeny: '拒绝',
    accessMatchedRules: '命中规则',
    accessNoRules: '无显式放行规则命中（默认拒绝）',
    accessSubjectTitle: '最终参与评估的主体上下文',
    reasonLabels: {
      preset_disabled: '预设已禁用',
      admin_bypass: '管理员放行',
      denied_by_user: '用户显式拒绝',
      denied_by_role: '角色显式拒绝',
      allowed_by_user: '用户显式放行',
      allowed_by_project: '项目成员放行',
      allowed_by_group: 'SCIM 目录组放行',
      allowed_by_role: '角色放行',
      allowed_by_public_to_org: '全组织公开',
      default_deny: '默认拒绝',
    } as Record<ModelPresetAccessReasonCode, string>,
  },
  en: {
    pageTitle: 'Virtual Model Presets & RBAC Governance',
    pageDesc: 'Manage governed virtual model presets (parameter locking, system prompt prefixes, KB bindings, immutable versions) with Role/Project/SCIM-Group deny-wins RBAC.',
    viewerNotice: 'Member read-only view: displaying enabled virtual model presets granted to your account.',
    kpiTotal: 'Total Presets',
    kpiEnabled: 'Enabled',
    kpiOrgPublic: 'Org Public',
    kpiRestricted: 'Scoped RBAC',
    searchPh: 'Search slug, display name, description, or base model...',
    filterAll: 'All Status',
    filterEnabled: 'Enabled Only',
    filterDisabled: 'Disabled Only',
    refreshBtn: 'Refresh',
    createBtn: 'New Model Preset',
    colPreset: 'Virtual Model Preset',
    colBaseModel: 'Base Model & Locked Params',
    colVersion: 'Version',
    colEnabled: 'Enabled',
    colRbac: 'RBAC Access Summary',
    colActions: 'Actions',
    colAccessReason: 'Grant Reason',
    editBtn: 'Edit',
    versionsBtn: 'Versions',
    checkAccessBtn: 'Check Access',
    deleteBtn: 'Delete',
    deleteConfirmTitle: 'Delete this virtual model preset?',
    deleteConfirmDesc: 'This permanently deletes the preset and all immutable version snapshots.',
    deletedToast: 'Model preset deleted',
    toggledToast: 'Preset status updated',
    copiedToast: 'Copied',
    copyFailedToast: 'Copy failed',
    loadFailed: 'Failed to load model presets',
    emptyText: 'No model presets yet',
    rbacTagPublic: 'Org Public',
    rbacTagRoles: 'Roles',
    rbacTagProjects: 'Projects',
    rbacTagGroups: 'SCIM Groups',
    rbacTagUsers: 'Users',
    rbacTagDeny: 'Deny',
    rbacTagAdminOnly: 'Admin Only / Default Deny',
    createModalTitle: 'Create Virtual Model Preset',
    editModalTitle: 'Edit Virtual Model Preset',
    saveCreateBtn: 'Create Preset (v1)',
    saveUpdateBtn: 'Save New Version',
    cancelBtn: 'Cancel',
    createdToast: 'Model preset created',
    updatedToast: 'Model preset updated with new version',
    secBasic: 'Basic Identity',
    secParams: 'Inference Params & Locks',
    secGovernance: 'System Prompt & KB Binding',
    secRbac: 'RBAC Access Grants (Deny-Wins)',
    secAudit: 'Version Audit Note',
    fieldSlug: 'Slug',
    fieldSlugPh: 'e.g. corp-sql-auditor (alphanumeric start, . _ - allowed)',
    fieldSlugErr: '2–80 chars, start with letter/digit, only letters, digits, ".", "_", "-"',
    fieldDisplayName: 'Display Name',
    fieldDisplayNamePh: 'e.g. Corporate SQL Auditor',
    fieldDesc: 'Description',
    fieldDescPh: 'Describe intended workload, compliance scope, or owner team (optional)',
    fieldBaseModel: 'Base Model Reference (baseModelRef)',
    fieldBaseModelPh: 'e.g. reasoning, openai/gpt-4.1, onprem/qwen-72b',
    fieldEnabled: 'Enabled',
    fieldTemp: 'Temperature (0–2)',
    fieldMaxTokens: 'Max Output Tokens',
    fieldEffort: 'Reasoning Effort',
    effortUnset: 'Unset / Model default',
    effortLabels: { low: 'Low', medium: 'Medium', high: 'High' } as Record<ModelPresetReasoningEffort, string>,
    fieldLockedParams: 'Locked Params (callers cannot override)',
    lockParamLabels: {
      temperature: 'Lock temperature',
      maxTokens: 'Lock maxTokens',
      reasoningEffort: 'Lock reasoningEffort',
    } as Record<ModelPresetLockableParam, string>,
    fieldSystemPrompt: 'System Prompt Prefix',
    fieldSystemPromptPh: 'Governed system prompt prefix (max 4000 chars, optional)',
    fieldKbDocs: 'Bound KB Document UUIDs (boundKbDocIds)',
    fieldKbDocsPh: 'Enter KB document UUID and press Enter',
    fieldGuardrail: 'Guardrail Profile UUID (optional)',
    fieldGuardrailPh: 'Optional guardrail profile UUID',
    rbacDenyWinsHint: 'Evaluated with deny-wins semantics: explicit denyUserIds or denyRoles override all allow/public rules. ADMIN always accesses enabled presets.',
    fieldPublicToOrg: 'Public to Entire Organization (publicToOrg)',
    fieldAllowRoles: 'Allow Roles (allowRoles)',
    fieldAllowProjects: 'Allow Project UUIDs (allowProjectIds)',
    fieldAllowGroups: 'Allow SCIM Group IDs / externalIds (allowGroupIds)',
    fieldAllowUsers: 'Allow User IDs (allowUserIds)',
    fieldDenyRoles: 'Deny Roles (denyRoles)',
    fieldDenyUsers: 'Deny User IDs (denyUserIds)',
    fieldCommitMessage: 'Commit Message',
    fieldCommitMessagePh: 'Summarize why this preset changed (optional, max 300 chars)',
    invalidUuidPrefix: 'Invalid UUID value(s): ',
    versionsTitle: 'Version History & Restore',
    versionsSubtitle: 'Every update or restore creates a new immutable snapshot. Restore any historical version in one click.',
    versionCurrent: 'Current',
    versionRestoreBtn: 'Restore Version',
    versionRestoreConfirm: 'Restore this snapshot as the next version?',
    versionRestoreCommitPh: 'Optional restore commit message',
    versionRestoredToast: 'Restored historical version as new revision',
    versionAuthor: 'Author User ID',
    versionPreviewTitle: 'Snapshot Preview',
    versionRawJson: 'Inspect Raw Snapshot JSON',
    versionNoCommit: '(no commit message)',
    accessTitle: 'RBAC Access Diagnostics (Check Access)',
    accessDesc: 'Dry-run access evaluation for any user, role, project, or SCIM group against this preset with full rule trace.',
    accessUserId: 'User ID (userId)',
    accessUserIdPh: 'e.g. 42 (leave blank for pure hypothetical test)',
    accessRole: 'Role (role)',
    accessRoleAuto: 'Auto-resolve from directory / unset',
    accessResolveDir: 'Auto-resolve real DB role, projects & SCIM groups when numeric userId is provided',
    accessProjectIds: 'Override Project UUIDs (projectIds)',
    accessProjectIdsPh: 'Optional: press Enter after each project UUID',
    accessGroupIds: 'Override SCIM Group IDs (scimGroupIds)',
    accessGroupIdsPh: 'Optional: press Enter after each SCIM group ID / externalId',
    accessRunBtn: 'Run Check Access',
    accessAllowed: 'ACCESS ALLOWED',
    accessDenied: 'ACCESS DENIED',
    accessDirResolved: 'Resolved from Directory DB',
    accessHypothetical: 'Hypothetical Dry-Run',
    accessDisabledExtra: 'This preset is currently disabled. If enabled, policy evaluation result would be:',
    accessWouldAllow: 'Allowed',
    accessWouldDeny: 'Denied',
    accessMatchedRules: 'Matched Rules',
    accessNoRules: 'No allow rule matched (default deny)',
    accessSubjectTitle: 'Evaluated Subject Context',
    reasonLabels: {
      preset_disabled: 'Preset Disabled',
      admin_bypass: 'Admin Bypass',
      denied_by_user: 'Denied by User',
      denied_by_role: 'Denied by Role',
      allowed_by_user: 'Allowed by User',
      allowed_by_project: 'Allowed by Project',
      allowed_by_group: 'Allowed by SCIM Group',
      allowed_by_role: 'Allowed by Role',
      allowed_by_public_to_org: 'Public to Org',
      default_deny: 'Default Deny',
    } as Record<ModelPresetAccessReasonCode, string>,
  },
} as const;

export type ModelPresetsCopy = (typeof COPY)['zh'] | (typeof COPY)['en'];

export function getModelPresetsCopy(lang?: string): ModelPresetsCopy {
  return lang?.toLowerCase().startsWith('en') ? COPY.en : COPY.zh;
}
