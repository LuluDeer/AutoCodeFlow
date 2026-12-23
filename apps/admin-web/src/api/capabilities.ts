import type { components } from '../types/generated/api-types';
import type {
  CapabilityInstallation,
  CapabilityInstallationPage,
  CapabilityInstallScopeType,
} from '../types/capability-installation';
import { client } from './client';
// 非组件路径：与 api/client.ts / api/tasks.ts 同款，直接引用 i18n 单例。
import i18n from '../i18n';

/**
 * 中台管控 · 能力注册表前端契约。
 *
 * 后端来源（admin-api/src/modules/capability）：
 *   capability.controller.ts    — 6 条路由（list / resolve / dump / create / update / remove）
 *   dto/create-capability.dto.ts — 创建/更新字段与枚举
 *   dto/resolve-capability.dto.ts — resolve 入参与 fieldRules 取值
 *   scope/scope-engine.ts        — DumpField / Decision / FieldRule
 *
 * client 的 baseURL 已含 /api（见 api/client.ts），故这里只写相对路径。
 * 这些 DTO 在 openapi 里没有可直接消费的生成类型，按后端源码手写并逐一对应。
 */

export type CapabilityKind = 'skill' | 'mcp' | 'agent' | 'provider' | 'template';
export type CapabilityVisibility = 'global' | 'project' | 'private';
export type CapabilityScopeMode = 'managed' | 'supervised' | 'self_service';
export type CapabilityGuidance = 'L1' | 'L2' | 'L3';
// N25：与后端 capability.entity.ts 的 CapabilitySourceType（派生自 source-policy 的
// ExtendedSourceType）同源的 8 源闭包；后端空壳 schema 无法生成精确类型，故此处手写。
export type CapabilitySourceType = 'builtin' | 'registry' | 'git' | 'folder' | 'npm' | 'github' | 'server' | 'mcp:';
export type CapabilityDecision = 'allow' | 'ask' | 'deny';
export type CapabilityFieldRule =
  | 'replace'
  | 'keyMerge'
  | 'append'
  | 'replaceIfSameKey'
  | 'policyTighten';

export interface CapabilityScope {
  mode: CapabilityScopeMode;
  guidance: CapabilityGuidance;
}

export interface CapabilitySource {
  type: CapabilitySourceType;
  ref?: string;
}

/** N16：发布背书声明（合同派生；后端响应 DTO 的 CapabilityAttestationDto）。 */
export type CapabilityAttestation = NonNullable<
  components['schemas']['CapabilityViewDto']['attestation']
>;

/** GET /api/capabilities 返回行（对齐 capability.entity.ts）。 */
export interface Capability {
  id: string;
  key: string;
  kind: string;
  label: string;
  description: string | null;
  version: string;
  source: CapabilitySource;
  visibility: CapabilityVisibility;
  scope: CapabilityScope;
  manifest: Record<string, unknown>;
  /**
   * R38：内容指纹 = sha256(stableStringify({manifest, scope, source}))，服务端派生。
   * 客户端只读：create/update 请求体带 contentHash 会被后端 400（forbidNonWhitelisted）。
   *
   * 可选（后端 @ApiPropertyOptional）：迁移前的历史行与裸 SQL 种子行可能没有该列值，
   * 消费方按 `contentHash ?? '—'` 呈现，不把缺失伪装成空串。
   */
  contentHash?: string | null;
  enabled: boolean;
  createdBy: string | null;
  /** N16：发布者身份键；null = 未声明发布者。 */
  owner: string | null;
  /** N16：部门/角色背书（非个人）；null = 未声明背书。 */
  backer: string | null;
  /** N16：钉死版本（语义化版本或 40/64 位 hex hash）；null = 不钉版本。 */
  versionPin: string | null;
  /** N16：发布背书声明 `{signer, at?, scope?}`；null = 无声明。 */
  attestation: CapabilityAttestation | null;
  createdAt: string;
  updatedAt: string;
}

/** POST /api/capabilities 请求体（scope/source 组合由 service 做确定性校验）。 */
export interface CreateCapabilityPayload {
  key: string;
  kind: CapabilityKind;
  label: string;
  description?: string;
  version?: string;
  source?: CapabilitySource;
  visibility: CapabilityVisibility;
  scope?: CapabilityScope;
  manifest: Record<string, unknown>;
  enabled?: boolean;
  /** N16 发布背书：owner 为发布者，backer 为部门/角色背书（非个人）。 */
  owner?: string;
  backer?: string;
  /** N16 钉死版本（语义化版本或 40/64 位 hex hash）。 */
  versionPin?: string;
  /** N16 签署声明：封闭键 {signer, at?, scope?}，signer 非空。 */
  attestation?: CapabilityAttestation;
}

/**
 * PATCH /api/capabilities/:id 请求体（UpdateCapabilityDto = PartialType）。
 * N16 治理字段列可空：显式传 null 表示清空（service 以 !== undefined 判合并）。
 */
export type UpdateCapabilityPayload = Partial<
  Omit<CreateCapabilityPayload, 'owner' | 'backer' | 'versionPin' | 'attestation'>
> & {
  owner?: string | null;
  backer?: string | null;
  versionPin?: string | null;
  attestation?: CapabilityAttestation | null;
};

/** POST /api/capabilities/resolve 的层（高→低）。 */
export interface ResolveLayer {
  name: string;
  config: Record<string, unknown>;
}

/** 四语义策略层：只影响 decision 判定，不参与配置合并。合同派生，随 openapi 自动同步。 */
export type SemanticPolicyLayer = components['schemas']['SemanticPolicyLayerDto'];

export interface ResolveCapabilityPayload {
  key: string;
  layers: ResolveLayer[];
  fieldRules?: Record<string, CapabilityFieldRule>;
  /** 可选四语义层（1-8 层）：传入时 decision 由 evaluateAll 判定。 */
  semanticLayers?: SemanticPolicyLayer[];
}

export interface CapabilityResolution {
  key: string;
  effective: Record<string, unknown>;
  decision: CapabilityDecision;
  /** R38：注册表里这份声明的内容指纹（与本次 layers 合并结果无关）。 */
  contentHash?: string;
  /** N9：可达性降级编排标记（缺席表示探测口未装配） */
  degradePath?: "direct" | "x11+fromVideo" | "unknown";
  /** N9：降级原因提示「可达性分级:降级编排标记」 */
  degradationHint?: string;
}

/** GET /api/capabilities/:key/dump 三栏审计行（凭据已由后端脱敏）。 */
export interface DumpLayerValue {
  name: string;
  value: unknown;
}

export interface DumpField {
  field: string;
  layers: DumpLayerValue[];
  effective: unknown;
  source: string;
  rule: CapabilityFieldRule | 'default-replace';
}

export interface CapabilityDump {
  key: string;
  dump: DumpField[];
  /** R38：附加字段（三栏契约不动）。 */
  contentHash?: string;
  /** N9：可达性降级编排标记（缺席表示探测口未装配） */
  degradePath?: "direct" | "x11+fromVideo" | "unknown";
  /** N9：降级原因提示「可达性分级:降级编排标记」 */
  degradationHint?: string;
}

/**
 * R38 / P0-1：`GET /api/capabilities` 的过滤 + 分页参数（与后端
 * ListCapabilitiesQueryDto 逐键对应）。
 *
 * 空串/undefined 一律"不携带"——不把过滤写进查询串就不会被服务端当成过滤项，
 * 避免重演 API-07「参数写了但被静默忽略」。`visibility` 是**收窄**：非 ADMIN
 * 传 private 也只能看到自己的私有行。
 */
export interface CapabilityListQuery {
  kind?: CapabilityKind | '';
  visibility?: CapabilityVisibility | '';
  sourceType?: CapabilitySourceType | '';
  q?: string;
  page?: number;
  pageSize?: number;
}

/**
 * 分页信封 = **合同派生**，不是手写镜像。
 *
 * 信封五键（total/page/pageSize/totalPages）与后端 `PaginatedCapabilityListDto` 逐字同源，
 * 所以直接 extends 那层生成类型，只把两个数组元素换成前端的视图模型 `Capability`
 * （它是本文件的**手写视图类型**，见文件头：openapi 里没有可直接消费的生成类型）。
 * 为什么不用 `components['schemas']['PaginatedCapabilityListDto']` 原样：那会把元素类型
 * 钉成 `CapabilityViewDto`，与页面里既有的 `Capability` 用法冲突，等于把生成物的字段
 * 形状泄漏进 UI 代码——这正是 web-type-drift 棘轮想避免的「两套形状漂移」。
 */
export interface CapabilityListResult
  extends Omit<
    components['schemas']['PaginatedCapabilityListDto'],
    'list' | 'items'
  > {
  list: Capability[];
  items: Capability[];
}

/** 浏览面默认页大小（后端 `PageQueryDto` 上限 100）。 */
export const CAPABILITY_PAGE_SIZE = 20;

/** 全量读的内部页大小：取后端上限，减少往返次数。 */
const CAPABILITY_FULL_PAGE_SIZE = 100;

/** 全量读的页数上限（防御失控循环：100 × 20 = 2000 行足够覆盖现网目录）。 */
const CAPABILITY_FULL_MAX_PAGES = 20;

/**
 * 拼查询串：空值不携带；page/pageSize 恒带（服务端要回显钳制后的实际口径）。
 * 与 audit-actions 的 buildAuditActionQuery 同一纪律。
 */
export function buildCapabilityListQuery(query: CapabilityListQuery = {}): string {
  const params = new URLSearchParams();
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? CAPABILITY_PAGE_SIZE));
  if (query.kind) params.set('kind', query.kind);
  if (query.visibility) params.set('visibility', query.visibility);
  if (query.sourceType) params.set('sourceType', query.sourceType);
  const q = query.q?.trim();
  if (q) params.set('q', q);
  return params.toString();
}

/**
 * 信封归一：**只有分页信封**是契约形态。
 *
 * 裸数组兼容是给两类真实场景的兜底：旧后端（滚动升级期间）与路由桩（e2e 的
 * route.fulfill(json([]))）。两者都不该让浏览面白屏；但缺 total 时**不伪造**
 * 总页数——按单页处理，分页器不显示总量。
 */
export function toCapabilityListResult(raw: unknown): CapabilityListResult {
  if (Array.isArray(raw)) {
    const rows = raw as Capability[];
    return {
      list: rows,
      items: rows,
      total: rows.length,
      page: 1,
      pageSize: rows.length,
      totalPages: 1,
    };
  }
  const envelope = (raw ?? {}) as Partial<CapabilityListResult>;
  const rows = envelope.items ?? envelope.list ?? [];
  const pageSize = envelope.pageSize ?? CAPABILITY_PAGE_SIZE;
  const total = envelope.total ?? rows.length;
  return {
    list: rows,
    items: rows,
    total,
    page: envelope.page ?? 1,
    pageSize,
    totalPages: envelope.totalPages ?? Math.ceil(total / pageSize),
  };
}

function parseJsonObject(text: string, fieldName: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(i18n.t('capabilities.invalidJsonObject', { field: fieldName }));
  }
  return parsed as Record<string, unknown>;
}

export const capabilitiesApi = {
  /**
   * GET /capabilities —— 任意登录角色可读，返回**分页信封**（R38 / P0-1）。
   * 浏览面用它做服务端分页 + 过滤；需要"全部行"的治理类视图用下面的 list()。
   */
  page: async (query?: CapabilityListQuery, signal?: AbortSignal): Promise<CapabilityListResult> => {
    const suffix = buildCapabilityListQuery(query);
    const raw = await client.get<unknown>(
      `/capabilities?${suffix}`,
      signal ? { signal } : undefined,
    );
    return toCapabilityListResult(raw);
  },

  /**
   * 全量读（兼容既有调用方：治理表格与 resolve/dump 的下拉需要完整 key 集合）。
   *
   * 内部分页拉全：服务端 pageSize 上限 100，这里按页累加而不是"只取第一页"——
   * 静默截断会让用户在超过 100 条时看不到部分能力，却没有任何信号。
   */
  list: async (signal?: AbortSignal): Promise<Capability[]> => {
    const collected: Capability[] = [];
    for (let page = 1; page <= CAPABILITY_FULL_MAX_PAGES; page += 1) {
      const chunk = await capabilitiesApi.page(
        { page, pageSize: CAPABILITY_FULL_PAGE_SIZE },
        signal,
      );
      collected.push(...chunk.items);
      if (chunk.items.length === 0 || collected.length >= chunk.total) break;
    }
    return collected;
  },

  /**
   * GET /capabilities/:key —— 详情（R38 / P0-1）。
   * 受同一可见性约束：不可见与不存在都是 404（后端 CAPABILITY_NOT_FOUND）。
   */
  detail: (key: string) =>
    client.get<Capability>(`/capabilities/${encodeURIComponent(key)}`),

  /** POST /capabilities —— ADMIN。 */
  create: (data: CreateCapabilityPayload) =>
    client.post<Capability>('/capabilities', data),

  /** PATCH /capabilities/:id —— ADMIN。 */
  update: (id: string, data: UpdateCapabilityPayload) =>
    client.patch<Capability>(`/capabilities/${encodeURIComponent(id)}`, data),

  /** POST /capabilities/:id/transfer —— ADMIN，移交 owner / backer。 */
  transfer: (id: string, data: { owner: string; backer: string }) =>
    client.post<Capability>(`/capabilities/${encodeURIComponent(id)}/transfer`, data),

  /** DELETE /capabilities/:id —— ADMIN。 */
  remove: (id: string) =>
    client.delete<{ ok: true }>(`/capabilities/${encodeURIComponent(id)}`),

  /** POST /capabilities/resolve —— JWT 只读。 */
  resolve: (data: ResolveCapabilityPayload) =>
    client.post<CapabilityResolution>('/capabilities/resolve', data),

  /**
   * GET /capabilities/:key/dump —— JWT 只读。
   * 下层 JSON 作为 query 字符串原样透传，合法性交给后端 parseQueryLayer 裁定；
   * 前端在页面层先做 JSON.parse 预检，避免把明显非法的值发过去。
   */
  dump: (
    key: string,
    layers?: { projectLayer?: string; privateLayer?: string },
  ): Promise<CapabilityDump> => {
    const query = new URLSearchParams();
    if (layers?.projectLayer) query.set('projectLayer', layers.projectLayer);
    if (layers?.privateLayer) query.set('privateLayer', layers.privateLayer);
    const suffix = query.toString();
    return client.get<CapabilityDump>(
      `/capabilities/${encodeURIComponent(key)}/dump${suffix ? `?${suffix}` : ''}`,
    );
  },
};

/**
 * R38 / P0-4：安装（订阅）——把市场里的能力装到我 / 我的项目 / 我的数字员工。
 *
 * 与 `capabilitiesApi` 分开的理由：安装是**订阅**语义（我的这份装了什么版本），
 * 注册表是治理面（ADMIN 建的能力行）。同一个 `/capabilities` 前缀下取数，但两条
 * 生命周期的读写口径不同，混在一个对象里会让人以为"改能力"和"改我的安装"是一件事。
 *
 * ```
 * POST   /capabilities/:key/install   {version?, scopeType, scopeId?}  同目标重复安装幂等
 * GET    /installations?scopeType&scopeId&page&pageSize                按作用域列在装行
 * GET    /me/installations                                            我自己的安装
 * DELETE /installations/:id                                           卸载（软删，可重装）
 * ```
 */
/**
 * 「我的安装」的 queryKey 前缀（安装/升级/卸载后统一失效它）。
 *
 * 放在 API 层而不是组件里：三处消费（市场三态列、已装列表、安装回调）必须用**同一个**
 * key，任何一处拼错都会看到"装完没反应"的旧数据。
 */
export const MY_INSTALLATIONS_KEY = ['capability-installations', 'mine'] as const;

export const installationsApi = {
  /**
   * 安装 / 升级。**同一个按钮**：已装且版本落后时后端就地升级（同一行改写版本），
   * 前端不需要第二条"升级"请求。
   */
  install: (
    key: string,
    body: { scopeType: CapabilityInstallScopeType; scopeId?: string; version?: string },
  ) =>
    client.post<CapabilityInstallation>(
      `/capabilities/${encodeURIComponent(key)}/install`,
      body,
    ),

  /** 按作用域列在装行（缺省为我自己的个人安装；ADMIN 不传作用域时可见全部）。 */
  page: async (
    query: { scopeType?: CapabilityInstallScopeType; scopeId?: string; page?: number; pageSize?: number } = {},
    signal?: AbortSignal,
  ): Promise<CapabilityInstallationPage> => {
    const params = new URLSearchParams();
    params.set('page', String(query.page ?? 1));
    params.set('pageSize', String(query.pageSize ?? CAPABILITY_PAGE_SIZE));
    if (query.scopeType) params.set('scopeType', query.scopeType);
    if (query.scopeId) params.set('scopeId', query.scopeId);
    const raw = await client.get<unknown>(
      `/installations?${params.toString()}`,
      signal ? { signal } : undefined,
    );
    return toInstallationPage(raw);
  },

  /** 我自己的安装（市场页签「已装」列表的默认读面）。 */
  mine: async (
    query: { page?: number; pageSize?: number } = {},
    signal?: AbortSignal,
  ): Promise<CapabilityInstallationPage> => {
    const params = new URLSearchParams();
    params.set('page', String(query.page ?? 1));
    params.set('pageSize', String(query.pageSize ?? CAPABILITY_PAGE_SIZE));
    const raw = await client.get<unknown>(
      `/me/installations?${params.toString()}`,
      signal ? { signal } : undefined,
    );
    return toInstallationPage(raw);
  },

  /** 卸载（软删）：卸载后可以再装回来。 */
  uninstall: (id: string) =>
    client.delete<CapabilityInstallation>(`/installations/${encodeURIComponent(id)}`),
};

/**
 * 信封归一：裸数组兼容是给旧后端与路由桩（e2e 的行内 mock）的兜底，
 * 缺 total 时不伪造总页数（与 `toCapabilityListResult` 同一纪律）。
 */
export function toInstallationPage(raw: unknown): CapabilityInstallationPage {
  if (Array.isArray(raw)) {
    const rows = raw as CapabilityInstallation[];
    return {
      list: rows,
      items: rows,
      total: rows.length,
      page: 1,
      pageSize: rows.length,
      totalPages: 1,
    };
  }
  const envelope = (raw ?? {}) as Partial<CapabilityInstallationPage>;
  const rows = envelope.items ?? envelope.list ?? [];
  const pageSize = envelope.pageSize ?? CAPABILITY_PAGE_SIZE;
  const total = envelope.total ?? rows.length;
  return {
    list: rows,
    items: rows,
    total,
    page: envelope.page ?? 1,
    pageSize,
    totalPages: envelope.totalPages ?? Math.ceil(total / pageSize),
  };
}

export { parseJsonObject };
