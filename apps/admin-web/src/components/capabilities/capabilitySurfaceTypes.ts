/**
 * Capability Surface Diff, Upgrade Widening Consent Gate, and Static Code-Safety
 * Scanner types, constants, and pure display helpers.
 *
 * Mirrors BE-9 (`apps/admin-api/src/modules/capability/surface-diff/**`,
 * controller `@Controller("capabilities/surface")`).
 *
 * All interface/type declarations live here and are re-exported strictly via
 * `export type` from `apps/admin-web/src/api/capabilitySurface.ts` to keep
 * `scripts/check-web-type-drift.mjs` at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export const SURFACE_WIDENING_RISK_LEVELS = [
  'none',
  'low',
  'medium',
  'high',
] as const;
export type SurfaceWideningRiskLevel =
  (typeof SURFACE_WIDENING_RISK_LEVELS)[number];

export const CODE_SAFETY_SEVERITIES = [
  'critical',
  'high',
  'medium',
  'low',
] as const;
export type CodeSafetySeverity = (typeof CODE_SAFETY_SEVERITIES)[number];

export const CODE_SAFETY_RULE_IDS = [
  'dynamic-code-eval',
  'child-process-shell-interpolation',
  'process-env-bulk-dump',
  'path-symlink-traversal',
  'unpinned-latest-spec',
  'runtime-env-tampering',
] as const;
export type CodeSafetyRuleId = (typeof CODE_SAFETY_RULE_IDS)[number];

export const SURFACE_SCAN_MAX_FILES = 50;
export const SURFACE_SCAN_MAX_TOTAL_BYTES = 524_288; // 512 KiB

export interface CapabilityDeclaredSurface {
  tools: string[];
  egressHosts: string[];
  hooks: string[];
  mcpServers: string[];
  envKeys: string[];
  fsScopes: string[];
  dangerousFlags: string[];
}

export type CapabilitySurfaceDimensionKey = keyof CapabilityDeclaredSurface;

export const CAPABILITY_SURFACE_DIMENSIONS: readonly CapabilitySurfaceDimensionKey[] =
  [
    'tools',
    'dangerousFlags',
    'egressHosts',
    'envKeys',
    'fsScopes',
    'hooks',
    'mcpServers',
  ] as const;

export interface DiffCapabilitySurfaceRequest {
  previousManifest: Record<string, unknown>;
  nextManifest: Record<string, unknown>;
  acceptedSurfaceHash?: string;
}

export interface WideningConsentPayload {
  statusCode: 409;
  code: 'CAPABILITY_SURFACE_WIDENING_CONSENT_REQUIRED';
  requiredSurfaceHash: string;
  riskLevel: SurfaceWideningRiskLevel;
  added: CapabilityDeclaredSurface;
  highRiskReasons: string[];
  message: string;
}

export interface CapabilitySurfaceDiffResponse {
  hasWidening: boolean;
  added: CapabilityDeclaredSurface;
  removed: CapabilityDeclaredSurface;
  previousSurface: CapabilityDeclaredSurface;
  nextSurface: CapabilityDeclaredSurface;
  previousHash: string;
  nextHash: string;
  riskLevel: SurfaceWideningRiskLevel;
  highRiskReasons: string[];
  acceptedSurfaceHash: string | null;
  requiresConsent: boolean;
  consent: WideningConsentPayload | null;
}

export interface CodeSafetyScanFileInput {
  path: string;
  content: string;
}

export interface ScanCapabilityCodeRequest {
  files: CodeSafetyScanFileInput[];
}

export interface CodeSafetyFinding {
  ruleId: CodeSafetyRuleId;
  severity: CodeSafetySeverity;
  path: string;
  line: number;
  message: string;
}

export interface CapabilityCodeSafetyScanResponse {
  safe: boolean;
  riskScore: number;
  scannedFiles: number;
  totalBytes: number;
  findings: CodeSafetyFinding[];
}

export interface CapabilitySurfaceInspectResponse {
  key: string;
  version: string;
  declaredSurface: CapabilityDeclaredSurface;
  declaredSurfaceHash: string;
}

export interface CapabilitySurfaceConsentConfirmResult {
  acceptedSurfaceHash: string;
  riskLevel: SurfaceWideningRiskLevel;
  hasWidening: boolean;
  adminOverrideUsed: boolean;
  diff: CapabilitySurfaceDiffResponse | null;
  scan: CapabilityCodeSafetyScanResponse | null;
}

export function surfaceRiskLabel(
  level: SurfaceWideningRiskLevel,
  bi: BiFn,
): string {
  switch (level) {
    case 'none':
      return bi('无权限扩展', 'No Widening');
    case 'low':
      return bi('低风险扩展', 'Low Risk');
    case 'medium':
      return bi('中风险扩展', 'Medium Risk');
    case 'high':
      return bi('高风险扩展', 'High Risk');
  }
}

export function surfaceRiskTagColor(level: SurfaceWideningRiskLevel): string {
  switch (level) {
    case 'none':
      return 'success';
    case 'low':
      return 'blue';
    case 'medium':
      return 'warning';
    case 'high':
      return 'error';
  }
}

export function surfaceDimensionLabel(
  dim: CapabilitySurfaceDimensionKey,
  bi: BiFn,
): string {
  switch (dim) {
    case 'tools':
      return bi('声明工具 (Tools)', 'Declared Tools');
    case 'dangerousFlags':
      return bi('高危权限标记', 'Dangerous Flags');
    case 'egressHosts':
      return bi('出站外联域名', 'Outbound Egress Hosts');
    case 'envKeys':
      return bi('环境变量 / 密钥键', 'Env Secrets / Keys');
    case 'fsScopes':
      return bi('文件系统作用域', 'Filesystem Scopes');
    case 'hooks':
      return bi('生命周期钩子', 'Lifecycle Hooks');
    case 'mcpServers':
      return bi('MCP 服务依赖', 'MCP Servers');
  }
}

export function isHighRiskDimension(
  dim: CapabilitySurfaceDimensionKey,
): boolean {
  return (
    dim === 'dangerousFlags' ||
    dim === 'egressHosts' ||
    dim === 'envKeys' ||
    dim === 'fsScopes'
  );
}

export function codeSafetySeverityLabel(
  severity: CodeSafetySeverity,
  bi: BiFn,
): string {
  switch (severity) {
    case 'critical':
      return bi('严重阻断', 'Critical');
    case 'high':
      return bi('高危', 'High');
    case 'medium':
      return bi('中危', 'Medium');
    case 'low':
      return bi('低危', 'Low');
  }
}

export function codeSafetySeverityTagColor(
  severity: CodeSafetySeverity,
): string {
  switch (severity) {
    case 'critical':
      return 'error';
    case 'high':
      return 'volcano';
    case 'medium':
      return 'warning';
    case 'low':
      return 'blue';
  }
}

export function codeSafetyRuleLabel(ruleId: CodeSafetyRuleId, bi: BiFn): string {
  switch (ruleId) {
    case 'dynamic-code-eval':
      return bi('动态代码执行 (eval/Function)', 'Dynamic Code Execution');
    case 'child-process-shell-interpolation':
      return bi(
        '子进程 Shell 命令插值注入',
        'Child-Process Shell Interpolation',
      );
    case 'process-env-bulk-dump':
      return bi('环境变量全量外泄风险', 'Bulk Process Env Dump');
    case 'path-symlink-traversal':
      return bi('路径 / 符号链接穿越', 'Path / Symlink Traversal');
    case 'unpinned-latest-spec':
      return bi('未锁定依赖版本 (latest)', 'Unpinned Latest Dependency');
    case 'runtime-env-tampering':
      return bi('运行时环境变量篡改', 'Runtime Env Tampering');
  }
}

export function countSurfaceItems(surface: CapabilityDeclaredSurface): number {
  return CAPABILITY_SURFACE_DIMENSIONS.reduce(
    (sum, dim) => sum + (surface[dim]?.length ?? 0),
    0,
  );
}

export function countFindingsBySeverity(
  findings: readonly CodeSafetyFinding[],
): Record<CodeSafetySeverity, number> {
  const counts: Record<CodeSafetySeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  for (const finding of findings) {
    if (finding.severity in counts) {
      counts[finding.severity] += 1;
    }
  }
  return counts;
}

export function shortSurfaceHash(hash: string | null | undefined): string {
  if (!hash) return '—';
  return hash.length > 16 ? `${hash.slice(0, 12)}…${hash.slice(-4)}` : hash;
}
