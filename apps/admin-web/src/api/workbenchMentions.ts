import { client } from './client';

/**
 * 工作台统一 `@` 业务实体引用检索与上下文解析前端 API 封装。
 *
 * 后端来源：`apps/admin-api/src/modules/workbench/mentions`（W46-8）。
 * `client` 的 `baseURL` 已包含 `/api`，本模块统一使用相对路径。
 */

export const WORKBENCH_MENTION_KINDS = [
  'task',
  'execution',
  'kb',
  'preset',
  'employee',
] as const;

export type WorkbenchMentionKind = (typeof WORKBENCH_MENTION_KINDS)[number];

export const WORKBENCH_MENTION_SEARCH_KINDS = [
  'all',
  ...WORKBENCH_MENTION_KINDS,
] as const;

export type WorkbenchMentionSearchKind =
  (typeof WORKBENCH_MENTION_SEARCH_KINDS)[number];

/** 单次检索缺省与上限条数（对齐后端 `workbench-mentions.format.ts`）。 */
export const WORKBENCH_MENTION_DEFAULT_LIMIT = 8;
export const WORKBENCH_MENTION_MAX_LIMIT = 20;

/** 单条消息最多可挂载的业务实体引用条数（对齐后端 `@ArrayMaxSize(5)`）。 */
export const WORKBENCH_MENTION_MAX_REFERENCES = 5;

/** 与后端 `MENTION_UUID_SHAPE_RE` 保持一致的 UUID 形态校验。 */
export const MENTION_UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WorkbenchMentionsRequestConfig = Parameters<typeof client.get>[1];

export interface WorkbenchMentionSearchParams {
  kind?: WorkbenchMentionSearchKind;
  q?: string;
  limit?: number;
}

export interface WorkbenchMentionItem {
  kind: WorkbenchMentionKind;
  id: string;
  label: string;
  subtitle: string | null;
  badge: string | null;
  insertToken: string;
}

export interface WorkbenchMentionSearchResponse {
  items: WorkbenchMentionItem[];
  degradedKinds: WorkbenchMentionKind[];
  /**
   * R83-Y2：结构化降级事实（与 admin-api workbench-mentions-degradation.util.ts 同型：
   * kind / reason / severity / repair）；旧后端可能缺省。
   * 这里用内联结构而不是新增具名类型：手写类型棘轮只减不增，而生成合同
   * （components['schemas']）尚无该 DTO，等 openapi 刷新后再改合同派生。
   */
  degradations?: Array<{
    kind: WorkbenchMentionKind;
    reason: string;
    severity: string;
    repair: string;
  }>;
}

/** 归一响应里的 degradations（数组 + 每项必需字段为字符串），否则 []。 */
export function normalizeWorkbenchMentionDegradations(
  raw: unknown,
): NonNullable<WorkbenchMentionSearchResponse['degradations']> {
  if (!Array.isArray(raw)) return [];
  const out: NonNullable<WorkbenchMentionSearchResponse['degradations']> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.kind !== 'string' || !rec.kind) continue;
    out.push({
      kind: rec.kind as WorkbenchMentionKind,
      reason: typeof rec.reason === 'string' ? rec.reason : '',
      severity: typeof rec.severity === 'string' ? rec.severity : '',
      repair: typeof rec.repair === 'string' ? rec.repair : '',
    });
  }
  return out;
}

export interface WorkbenchMentionReference {
  kind: WorkbenchMentionKind;
  id: string;
}

export interface ResolvedWorkbenchMentionItem {
  kind: WorkbenchMentionKind;
  id: string;
  label: string;
  insertToken: string;
  summary: string;
  truncated: boolean;
  redacted: boolean;
}

export interface UnresolvedWorkbenchMention {
  kind: WorkbenchMentionKind;
  id: string;
  reason: 'not_found_or_forbidden' | 'query_failed';
}

export interface ResolveWorkbenchMentionsResponse {
  contextBlock: string;
  items: ResolvedWorkbenchMentionItem[];
  unresolved: UnresolvedWorkbenchMention[];
}

const VALID_MENTION_KIND_SET = new Set<string>(WORKBENCH_MENTION_KINDS);

function clampLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return WORKBENCH_MENTION_DEFAULT_LIMIT;
  }
  const int = Math.floor(limit);
  if (int <= 0) return WORKBENCH_MENTION_DEFAULT_LIMIT;
  return Math.min(int, WORKBENCH_MENTION_MAX_LIMIT);
}

/** 按 `kind:id`（忽略大小写）去重并截断到最多 `maxCount` 条。 */
export function dedupeWorkbenchReferences<T extends WorkbenchMentionReference>(
  references: readonly T[],
  maxCount = WORKBENCH_MENTION_MAX_REFERENCES,
): T[] {
  const result: T[] = [];
  const seen = new Set<string>();
  const cap = Math.max(0, Math.floor(maxCount));
  for (const ref of references) {
    if (result.length >= cap) break;
    if (!ref || !VALID_MENTION_KIND_SET.has(ref.kind)) continue;
    const id = typeof ref.id === 'string' ? ref.id.trim() : '';
    if (!id) continue;
    const key = `${ref.kind}:${id.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...ref, id });
  }
  return result;
}

/**
 * `GET /api/workbench/mentions/search`：跨 5 类业务实体执行轻量只读检索。
 * 单路降级时后端仍返回 200 并在 `degradedKinds` 中如实声明。
 */
export async function searchWorkbenchMentions(
  params?: WorkbenchMentionSearchParams,
  config?: WorkbenchMentionsRequestConfig,
): Promise<WorkbenchMentionSearchResponse> {
  const query: Record<string, string | number> = {
    kind: params?.kind ?? 'all',
    limit: clampLimit(params?.limit),
  };
  const keyword = params?.q?.trim().slice(0, 120);
  if (keyword) {
    query.q = keyword;
  }

  const res = await client.get<WorkbenchMentionSearchResponse>(
    '/workbench/mentions/search',
    {
      ...config,
      params: query,
    },
  );

  return {
    items: Array.isArray(res?.items) ? res.items : [],
    degradedKinds: Array.isArray(res?.degradedKinds) ? res.degradedKinds : [],
    // 旧后端缺 degradations 时保持字段缺省（消费方回退到 degradedKinds 旧文案）。
    ...(Array.isArray(res?.degradations)
      ? { degradations: normalizeWorkbenchMentionDegradations(res.degradations) }
      : {}),
  };
}

/**
 * `POST /api/workbench/mentions/resolve`：将最多 5 条业务实体引用解析为脱敏、有界的
 * `<referenced_context>` 摘要块。
 */
export async function resolveWorkbenchMentions(
  references: readonly WorkbenchMentionReference[],
  config?: WorkbenchMentionsRequestConfig,
): Promise<ResolveWorkbenchMentionsResponse> {
  const deduped = dedupeWorkbenchReferences(
    references,
    WORKBENCH_MENTION_MAX_REFERENCES,
  );
  if (deduped.length === 0) {
    return { contextBlock: '', items: [], unresolved: [] };
  }

  const validRefs: WorkbenchMentionReference[] = [];
  const invalidUnresolved: UnresolvedWorkbenchMention[] = [];
  for (const ref of deduped) {
    if (MENTION_UUID_SHAPE_RE.test(ref.id)) {
      validRefs.push({ kind: ref.kind, id: ref.id });
    } else {
      invalidUnresolved.push({
        kind: ref.kind,
        id: ref.id,
        reason: 'not_found_or_forbidden',
      });
    }
  }

  if (validRefs.length === 0) {
    return {
      contextBlock: '',
      items: [],
      unresolved: invalidUnresolved,
    };
  }

  const res = await client.post<ResolveWorkbenchMentionsResponse>(
    '/workbench/mentions/resolve',
    { references: validRefs },
    config,
  );

  return {
    contextBlock: typeof res?.contextBlock === 'string' ? res.contextBlock : '',
    items: Array.isArray(res?.items) ? res.items : [],
    unresolved: [
      ...invalidUnresolved,
      ...(Array.isArray(res?.unresolved) ? res.unresolved : []),
    ],
  };
}

export const workbenchMentionsApi = {
  search: searchWorkbenchMentions,
  resolve: resolveWorkbenchMentions,
};
