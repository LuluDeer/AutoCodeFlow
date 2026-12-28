/**
 * Enterprise Runbook Pack Catalog & 1-Click Safe Installer types, constants,
 * and pure helpers.
 *
 * Mirrors BE-2 (`apps/admin-api/src/modules/runbook-packs/**`,
 * controller `@Controller("runbook-packs")`).
 *
 * All interface/type declarations live here and are re-exported strictly via
 * `export type` from `apps/admin-web/src/api/runbookPacks.ts` so
 * `scripts/check-web-type-drift.mjs` stays at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export const RUNBOOK_PACK_SCHEMA = 'acf-runbook-pack/1' as const;

export const RUNBOOK_PACK_CATEGORIES = [
  'sre',
  'release',
  'database',
  'security',
  'platform',
  'custom',
] as const;
export type RunbookPackCategory = (typeof RUNBOOK_PACK_CATEGORIES)[number];

export const RUNBOOK_PACK_SOURCES = ['builtin', 'custom'] as const;
export type RunbookPackSource = (typeof RUNBOOK_PACK_SOURCES)[number];

export const RUNBOOK_PACK_INSTALL_STATUSES = [
  'installed',
  'rolled_back',
  'failed',
] as const;
export type RunbookPackInstallStatus =
  (typeof RUNBOOK_PACK_INSTALL_STATUSES)[number];

export const RUNBOOK_PACK_RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RunbookPackRiskLevel = (typeof RUNBOOK_PACK_RISK_LEVELS)[number];

export const RUNBOOK_PACK_COLLISION_STRATEGIES = [
  'fail',
  'suffix',
  'skip',
] as const;
export type RunbookPackCollisionStrategy =
  (typeof RUNBOOK_PACK_COLLISION_STRATEGIES)[number];

export type CatalogFilterPillKey = 'all' | RunbookPackCategory;

export const PRIMARY_CATALOG_PILL_KEYS: readonly CatalogFilterPillKey[] = [
  'all',
  'sre',
  'release',
  'database',
  'security',
  'custom',
] as const;

export interface RunbookPackDeclaredSurface {
  tools: string[];
  egressHosts: string[];
  envKeys: string[];
  dangerousFlags: string[];
}

export interface RunbookPackParameterSpec {
  key: string;
  label: string;
  description: string;
  type: 'string' | 'number' | 'boolean' | string;
  required: boolean;
  defaultValue?: string | number | boolean;
  example?: string | number | boolean;
}

export interface RunbookPackRoleSpec {
  roleKey: string;
  title: string;
  department: string;
  grade: string;
  summary: string;
  personaPrompt: string;
  requiredCapabilities: string[];
  approvalGateRequired: boolean;
  defaultPermissionProfile: string;
}

export interface RunbookPackTriggerTemplate {
  key: string;
  name: string;
  kind: string;
  initialEnabled: false;
  source?: string;
  cronExpression?: string;
  timezone?: string;
  filterSummary: string;
  configTemplate: Record<string, unknown>;
}

export interface RunbookPackSopTemplate {
  slug: string;
  title: string;
  summary: string;
  initialStatus: 'draft';
  frontMatter: Record<string, unknown>;
  bodyMarkdown: string;
}

export interface RunbookPackView {
  slug: string;
  name: string;
  category: RunbookPackCategory;
  version: string;
  description: string;
  source: RunbookPackSource;
  isCustom: boolean;
  schema: string;
  manifestSha256: string;
  verified: boolean;
  tags: string[];
  requiredCapabilities: string[];
  declaredSurface: RunbookPackDeclaredSurface;
  parameters: RunbookPackParameterSpec[];
  roleSpecs: RunbookPackRoleSpec[];
  triggerTemplates: RunbookPackTriggerTemplate[];
  sopTemplates: RunbookPackSopTemplate[];
  sopCount: number;
  roleSpecCount: number;
  triggerTemplateCount: number;
  installCount: number;
  recentInstallCount: number;
  lastInstalledAt: string | null;
  createdBy: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface RunbookPackListResponse {
  items: RunbookPackView[];
  total: number;
  categories: RunbookPackCategory[];
}

export interface ListRunbookPacksQuery {
  category?: RunbookPackCategory;
  search?: string;
  source?: RunbookPackSource;
}

export interface InstalledSopResource {
  id: string | null;
  slug: string;
  title: string;
  status: 'draft';
  action: 'created' | 'planned' | 'skipped';
}

export interface InstalledRoleSpecResource {
  roleKey: string;
  title: string;
  status: 'draft';
  approvalGateRequired: boolean;
  defaultPermissionProfile: string;
}

export interface InstalledTriggerTemplateResource {
  key: string;
  name: string;
  kind: string;
  enabled: false;
  status: 'disabled';
}

export interface RunbookPackCreatedResources {
  sopPersistenceMode: 'persisted' | 'plan_only';
  allDraftOrDisabled: true;
  sops: InstalledSopResource[];
  roleSpecs: InstalledRoleSpecResource[];
  triggerTemplates: InstalledTriggerTemplateResource[];
  warnings: string[];
}

export interface RunbookPackInstallView {
  id: string;
  packSlug: string;
  packVersion: string;
  projectId: string | null;
  manifestSha256: string;
  status: RunbookPackInstallStatus;
  createdResources: RunbookPackCreatedResources;
  installedBy: number | null;
  installedAt: string;
  createdAt: string;
}

export interface RunbookPackInstallListResponse {
  items: RunbookPackInstallView[];
  total: number;
}

export interface ListRunbookPackInstallsQuery {
  packSlug?: string;
  projectId?: string;
  status?: RunbookPackInstallStatus;
  limit?: number;
}

export interface RegisterCustomRunbookPackPayload {
  manifest: Record<string, unknown>;
  expectedManifestSha256?: string;
}

export interface PreflightRunbookPackPayload {
  projectId?: string | null;
  slugPrefix?: string;
  params?: Record<string, string | number | boolean>;
  availableEnvKeys?: string[];
  availableCapabilities?: string[];
}

export interface PlannedSopResource {
  templateSlug: string;
  targetSlug: string;
  title: string;
  initialStatus: 'draft';
  collides: boolean;
  unresolvedParams: string[];
}

export interface PlannedRoleSpecResource {
  roleKey: string;
  title: string;
  status: 'draft';
  approvalGateRequired: boolean;
  defaultPermissionProfile: string;
}

export interface PlannedTriggerTemplateResource {
  key: string;
  name: string;
  kind: string;
  initialEnabled: false;
  status: 'disabled';
}

export interface RunbookPackPreflightResponse {
  packSlug: string;
  packVersion: string;
  packName: string;
  source: RunbookPackSource;
  schema: string;
  manifestSha256: string;
  manifestVerified: boolean;
  dryRunOnly: true;
  zeroDbWrites: true;
  compatible: boolean;
  canInstall: boolean;
  requiresRiskAck: boolean;
  riskLevel: RunbookPackRiskLevel;
  declaredSurface: RunbookPackDeclaredSurface;
  requiredCapabilities: string[];
  availableCapabilities: string[];
  missingCapabilities: string[];
  requiredEnvKeys: string[];
  missingEnvKeys: string[];
  envCheckMode: 'caller_declared' | 'advisory_only';
  missingRequiredParams: string[];
  sopSlugCollisions: string[];
  surfaceWarnings: string[];
  warnings: string[];
  draftNotice: string;
  plannedSops: PlannedSopResource[];
  plannedRoleSpecs: PlannedRoleSpecResource[];
  plannedTriggerTemplates: PlannedTriggerTemplateResource[];
}

export interface InstallRunbookPackPayload {
  projectId?: string | null;
  slugPrefix?: string;
  params?: Record<string, string | number | boolean>;
  collisionStrategy?: RunbookPackCollisionStrategy;
  acknowledgeRisk?: boolean;
}

export interface RunbookPackInstallResponse {
  installId: string;
  packSlug: string;
  packVersion: string;
  projectId: string | null;
  manifestSha256: string;
  status: RunbookPackInstallStatus;
  allDraftOrDisabled: true;
  sopPersistenceMode: 'persisted' | 'plan_only';
  createdResources: RunbookPackCreatedResources;
  warnings: string[];
  installedBy: number | null;
  installedAt: string;
}

export interface ProjectOption {
  id: string;
  name: string;
}

export interface CustomManifestPreview {
  slug: string;
  name: string;
  version: string;
  category: string;
  sopCount: number;
  roleSpecCount: number;
  triggerTemplateCount: number;
  envKeyCount: number;
  dangerousFlagCount: number;
}

export type ParseCustomManifestResult =
  | {
      ok: true;
      manifest: Record<string, unknown>;
      preview: CustomManifestPreview;
    }
  | {
      ok: false;
      errorZh: string;
      errorEn: string;
    };

export const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function shortSha256(
  hash: string | null | undefined,
  length = 12,
): string {
  if (!hash) return '—';
  const clean = hash.trim();
  if (clean.length <= length) return clean;
  return clean.slice(0, length);
}

export function categoryLabel(
  category: CatalogFilterPillKey,
  bi: BiFn,
): string {
  switch (category) {
    case 'all':
      return bi('全部', 'All');
    case 'sre':
      return bi('故障应急', 'Incident Ops');
    case 'release':
      return bi('发布质检', 'Release QA');
    case 'database':
      return bi('数据库运维', 'Database Ops');
    case 'security':
      return bi('安全漂移', 'Security Drift');
    case 'platform':
      return bi('平台工程', 'Platform Ops');
    case 'custom':
      return bi('自定义包', 'Custom');
  }
}

export function categoryTagColor(category: RunbookPackCategory): string {
  switch (category) {
    case 'sre':
      return 'volcano';
    case 'release':
      return 'blue';
    case 'database':
      return 'purple';
    case 'security':
      return 'gold';
    case 'platform':
      return 'cyan';
    case 'custom':
      return 'geekblue';
  }
}

export function riskLevelLabel(level: RunbookPackRiskLevel, bi: BiFn): string {
  switch (level) {
    case 'low':
      return bi('低风险', 'Low Risk');
    case 'medium':
      return bi('中风险', 'Medium Risk');
    case 'high':
      return bi('高风险', 'High Risk');
  }
}

export function riskLevelTagColor(level: RunbookPackRiskLevel): string {
  switch (level) {
    case 'low':
      return 'success';
    case 'medium':
      return 'warning';
    case 'high':
      return 'error';
  }
}

export function installStatusLabel(
  status: RunbookPackInstallStatus,
  bi: BiFn,
): string {
  switch (status) {
    case 'installed':
      return bi('已安全安装', 'Installed (Safe Draft)');
    case 'rolled_back':
      return bi('已回滚', 'Rolled Back');
    case 'failed':
      return bi('安装失败', 'Failed');
  }
}

export function installStatusTagColor(
  status: RunbookPackInstallStatus,
): string {
  switch (status) {
    case 'installed':
      return 'success';
    case 'rolled_back':
      return 'default';
    case 'failed':
      return 'error';
  }
}

export function collisionStrategyLabel(
  strategy: RunbookPackCollisionStrategy,
  bi: BiFn,
): string {
  switch (strategy) {
    case 'fail':
      return bi('严格阻断冲突 (fail)', 'Fail on collision (fail)');
    case 'suffix':
      return bi('自动追加后缀 (suffix)', 'Auto-append suffix (suffix)');
    case 'skip':
      return bi('跳过已存在 SOP (skip)', 'Skip colliding SOPs (skip)');
  }
}

export function countSurfaceEntries(
  surface: RunbookPackDeclaredSurface | null | undefined,
): number {
  if (!surface) return 0;
  return (
    (surface.tools?.length ?? 0) +
    (surface.egressHosts?.length ?? 0) +
    (surface.envKeys?.length ?? 0) +
    (surface.dangerousFlags?.length ?? 0)
  );
}

function hasForbiddenKeysDeep(value: unknown, depth = 0): boolean {
  if (depth > 20 || !value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeysDeep(item, depth + 1));
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) return true;
    if (hasForbiddenKeysDeep(obj[key], depth + 1)) return true;
  }
  return false;
}

export function parseCustomPackManifestJson(
  raw: string,
): ParseCustomManifestResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorZh: '请输入运行手册包 Manifest JSON',
      errorEn: 'Please provide a Runbook Pack manifest JSON payload',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorZh: `JSON 语法无效：${detail}`,
      errorEn: `Invalid JSON syntax: ${detail}`,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      errorZh: 'Manifest 顶层必须为 JSON 对象',
      errorEn: 'Manifest root must be a JSON object',
    };
  }

  if (hasForbiddenKeysDeep(parsed)) {
    return {
      ok: false,
      errorZh: 'Manifest 包含被禁止的键名（__proto__ / constructor / prototype）',
      errorEn:
        'Manifest contains forbidden object keys (__proto__, constructor, or prototype)',
    };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== RUNBOOK_PACK_SCHEMA) {
    return {
      ok: false,
      errorZh: `schema 必须为 "${RUNBOOK_PACK_SCHEMA}"`,
      errorEn: `Field "schema" must equal "${RUNBOOK_PACK_SCHEMA}"`,
    };
  }

  const slug = typeof obj.slug === 'string' ? obj.slug.trim() : '';
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  const category = typeof obj.category === 'string' ? obj.category.trim() : '';
  const description =
    typeof obj.description === 'string' ? obj.description.trim() : '';

  if (!slug || !name || !version || !category || !description) {
    return {
      ok: false,
      errorZh: 'Manifest 缺少必填字段（slug / name / version / category / description）',
      errorEn:
        'Manifest is missing required fields (slug, name, version, category, description)',
    };
  }

  if (
    !RUNBOOK_PACK_CATEGORIES.includes(category as RunbookPackCategory)
  ) {
    return {
      ok: false,
      errorZh: `category 必须为 ${RUNBOOK_PACK_CATEGORIES.join(' / ')} 之一`,
      errorEn: `Field "category" must be one of: ${RUNBOOK_PACK_CATEGORIES.join(', ')}`,
    };
  }

  if (!Array.isArray(obj.sopTemplates) || obj.sopTemplates.length === 0) {
    return {
      ok: false,
      errorZh: 'sopTemplates 至少需要包含 1 条草稿 SOP 模板',
      errorEn: 'Field "sopTemplates" must contain at least 1 draft SOP template',
    };
  }

  for (const sop of obj.sopTemplates) {
    if (
      !sop ||
      typeof sop !== 'object' ||
      (sop as Record<string, unknown>).initialStatus !== 'draft'
    ) {
      return {
        ok: false,
        errorZh: '每条 SOP 模板必须显式声明 initialStatus: "draft"',
        errorEn: 'Every SOP template must explicitly set initialStatus: "draft"',
      };
    }
  }

  const triggerTemplates = Array.isArray(obj.triggerTemplates)
    ? obj.triggerTemplates
    : [];
  for (const trg of triggerTemplates) {
    if (
      !trg ||
      typeof trg !== 'object' ||
      (trg as Record<string, unknown>).initialEnabled !== false
    ) {
      return {
        ok: false,
        errorZh: '每条触发器模板必须显式声明 initialEnabled: false',
        errorEn:
          'Every trigger template must explicitly set initialEnabled: false',
      };
    }
  }

  const roleSpecs = Array.isArray(obj.roleSpecs) ? obj.roleSpecs : [];
  const declaredSurface =
    obj.declaredSurface && typeof obj.declaredSurface === 'object'
      ? (obj.declaredSurface as Partial<RunbookPackDeclaredSurface>)
      : {};

  return {
    ok: true,
    manifest: obj,
    preview: {
      slug,
      name,
      version,
      category,
      sopCount: obj.sopTemplates.length,
      roleSpecCount: roleSpecs.length,
      triggerTemplateCount: triggerTemplates.length,
      envKeyCount: Array.isArray(declaredSurface.envKeys)
        ? declaredSurface.envKeys.length
        : 0,
      dangerousFlagCount: Array.isArray(declaredSurface.dangerousFlags)
        ? declaredSurface.dangerousFlags.length
        : 0,
    },
  };
}

export const SAMPLE_CUSTOM_PACK_MANIFEST: Record<string, unknown> = {
  schema: RUNBOOK_PACK_SCHEMA,
  slug: 'custom-redis-failover-kit',
  name: 'Redis Cluster Failover Guard Pack',
  category: 'custom',
  version: '1.0.0',
  description:
    'Portable failover verification SOP, on-call cache SRE spec, and disabled latency alert trigger template.',
  tags: ['redis', 'failover', 'sre'],
  requiredCapabilities: ['metrics.query', 'incident.notify'],
  declaredSurface: {
    tools: ['metrics.query', 'redis.info_readonly', 'incident.notify'],
    egressHosts: ['metrics.internal.example'],
    envKeys: ['REDIS_METRICS_TOKEN'],
    dangerousFlags: [],
  },
  parameters: [
    {
      key: 'clusterName',
      label: 'Cluster Name',
      description: 'Target Redis cluster identifier',
      type: 'string',
      required: true,
      defaultValue: 'prod-cache-primary',
      example: 'prod-cache-primary',
    },
  ],
  roleSpecs: [
    {
      roleKey: 'cache-failover-sre',
      title: 'Cache Failover SRE',
      department: 'Site Reliability',
      grade: 'L5',
      summary: 'Verifies replica lag and coordinates safe failover checks.',
      personaPrompt:
        'You verify Redis cluster health, replication lag, and sentinel quorum before proposing failover steps.',
      requiredCapabilities: ['metrics.query'],
      approvalGateRequired: true,
      defaultPermissionProfile: 'readonly-diagnostics',
    },
  ],
  triggerTemplates: [
    {
      key: 'redis-lag-webhook',
      name: 'Redis Replication Lag Alert',
      kind: 'webhook',
      initialEnabled: false,
      source: 'alertmanager',
      filterSummary: 'alertname == RedisReplicationLagHigh',
      configTemplate: {
        topic: 'ops.cache.lag',
        severity: 'high',
      },
    },
  ],
  sopTemplates: [
    {
      slug: 'redis-failover-verify',
      title: 'Redis Failover Readiness Verification',
      summary:
        'Checks sentinel quorum, replica offset lag, and client error rate for {{clusterName}}.',
      initialStatus: 'draft',
      frontMatter: {
        category: 'database-ops',
        owner: 'sre',
      },
      bodyMarkdown:
        '# Redis Failover Readiness\n\n1. Inspect replication lag on `{{clusterName}}`.\n2. Confirm sentinel quorum.\n3. Request human approval before cutover.',
    },
  ],
};
