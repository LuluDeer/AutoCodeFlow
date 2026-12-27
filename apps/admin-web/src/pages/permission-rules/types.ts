/**
 * Declarative Permission Rules Studio — Frontend Contract Types.
 *
 * All interface and type declarations for `/permission-rules` live here and are
 * re-exported via `export type` from `src/api/permissionRules.ts` to keep
 * `check-web-type-drift` at 0.
 */

/** Bilingual helper function driven by current i18n language. */
export type BiFn = (zh: string, en: string) => string;

/** Scope granularity of a declarative permission rule. */
export type PermissionRuleScope = 'global' | 'project' | 'employee';

/** Action verdict enforced when a rule matches a tool call. */
export type PermissionRuleEffect = 'allow' | 'ask' | 'deny';

/** Final simulation verdict returned by `POST /permission-rules/test`. */
export type PermissionTestVerdict =
  | 'allow'
  | 'ask'
  | 'deny'
  | 'default_fallback';

/** Single declarative permission rule entity returned by `/permission-rules`. */
export interface PermissionRuleItem {
  id: string;
  name: string;
  description?: string | null;
  scope: PermissionRuleScope;
  /** Optional target entity ID when scope is `project` or `employee`. */
  scopeId?: string | null;
  /** Optional explicit project ID field if returned by backend view DTO. */
  projectId?: string | null;
  /** Optional explicit employee ID field if returned by backend view DTO. */
  employeeId?: string | null;
  effect: PermissionRuleEffect;
  priority: number;
  enabled: boolean;
  /** Glob pattern matching tool names (e.g. `execute_command`, `write_*`, `*`). */
  toolPattern: string;
  /** Optional glob pattern matching shell/CLI command strings. */
  commandPattern?: string | null;
  /** Optional path prefix / glob matching file system targets. */
  pathPrefix?: string | null;
  /** Optional glob pattern matching target egress hostnames/IPs. */
  hostPattern?: string | null;
  /** Optional rationale displayed in approvals or deny feedback. */
  reason?: string | null;
  /** Optional safety warning when an allow rule overlaps non-overridable denylist patterns. */
  securityWarning?: string | null;
  createdBy?: string | number | null;
  updatedBy?: string | number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/** Conflict / shadowing pair detected across active permission rules. */
export interface PermissionRuleConflict {
  ruleAId: string;
  ruleBId: string;
  reason: string;
}

/** Response envelope for `GET /permission-rules`. */
export interface PermissionRuleListResponse {
  items: PermissionRuleItem[];
  total: number;
  conflicts: PermissionRuleConflict[];
}

/** Query parameters for `GET /permission-rules`. */
export interface ListPermissionRulesQuery {
  scope?: PermissionRuleScope;
  effect?: PermissionRuleEffect;
  enabled?: boolean;
}

/** Request payload for `POST /permission-rules`. */
export interface CreatePermissionRulePayload {
  name: string;
  description?: string | null;
  scope: PermissionRuleScope;
  scopeId?: string | null;
  effect: PermissionRuleEffect;
  priority?: number;
  enabled?: boolean;
  toolPattern: string;
  commandPattern?: string | null;
  pathPrefix?: string | null;
  hostPattern?: string | null;
  reason?: string | null;
}

/** Request payload for `PATCH /permission-rules/:id`. */
export type UpdatePermissionRulePayload = Partial<CreatePermissionRulePayload>;

/** Response payload for `DELETE /permission-rules/:id`. */
export interface DeletePermissionRuleResponse {
  deleted?: boolean;
  id?: string;
}

/** Request payload for `POST /permission-rules/reorder`. */
export interface ReorderPermissionRulesPayload {
  orderedIds: string[];
}

/** Response payload for `POST /permission-rules/reorder`. */
export interface ReorderPermissionRulesResponse {
  items?: PermissionRuleItem[];
  updated?: number;
}

/** Request payload for `POST /permission-rules/test`. */
export interface TestPermissionRuleRequest {
  toolName: string;
  command?: string;
  filePath?: string;
  targetHost?: string;
  projectId?: string;
  employeeId?: string;
}

/** Step-by-step rule evaluation trace item returned by `POST /permission-rules/test`. */
export interface PermissionRuleTraceEntry {
  ruleId: string;
  name: string;
  priority: number;
  effect: PermissionRuleEffect;
  matched: boolean;
  reason: string;
}

/** Response payload for `POST /permission-rules/test`. */
export interface TestPermissionRuleResponse {
  verdict: PermissionTestVerdict;
  matchedRule: PermissionRuleItem | null;
  trace: PermissionRuleTraceEntry[];
  nonOverridableBlocked?: boolean;
  nonOverridableReason?: string | null;
  evaluatedAt?: string;
}

/** Quick-fill preset template shown in the Create/Edit rule modal. */
export interface PermissionRulePreset {
  key: string;
  labelZh: string;
  labelEn: string;
  hintZh: string;
  hintEn: string;
  effect: PermissionRuleEffect;
  values: {
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    scope: PermissionRuleScope;
    effect: PermissionRuleEffect;
    priority: number;
    enabled: boolean;
    toolPattern: string;
    commandPattern?: string;
    pathPrefix?: string;
    hostPattern?: string;
    reasonZh?: string;
    reasonEn?: string;
  };
}

/** Client filter bar state for PermissionRulesPage. */
export interface PermissionRuleFilters {
  scope?: PermissionRuleScope;
  effect?: PermissionRuleEffect;
  enabled?: boolean;
  search: string;
}
