/**
 * R40-S7：技能大厅（Skill Hub）页面局部窄契约。
 *
 * 后端读面（基址 `/api`）：
 * - `GET    /capabilities`                  目录目录（可见性收窄 + kind/q + 分页）
 * - `GET    /capabilities/:key`              能力详情（同一可见性约束）
 * - `GET    /me/favorite-capabilities`       我的收藏分页（{ items, total }）
 * - `POST   /capabilities/:key/favorite`     收藏（幂等）
 * - `DELETE /capabilities/:key/favorite`     取消收藏（幂等）
 * - `GET    /me/installations`               我的安装（个人作用域）
 * - `POST   /capabilities/:key/install`      安装 / 就地升级（同目标幂等）
 * - `DELETE /installations/:id`              卸载（软删，可重装）
 * - `GET    /capabilities/:key/reviews`      评价列表 + 全量摘要
 * - `POST   /capabilities/:key/reviews`      提交 / 覆盖我的评价
 * - `GET    /me/skill-hub/review-summary`    批量评价摘要（卡片评分合并用）
 *
 * 类型与后端 DTO 逐字段对齐；时间字段前端按 ISO 字符串处理。
 */

/** 能力类型封闭枚举（与后端 CAPABILITY_KINDS 同源）。 */
export type SkillHubKind = 'skill' | 'mcp' | 'agent' | 'provider' | 'template';

/** 可见范围封闭枚举（与后端 CAPABILITY_VISIBILITIES 同源）。 */
export type SkillHubVisibility = 'global' | 'project' | 'private';

/** 安装作用域（与后端迁移 CHECK / InstallCapabilityDto 同源）。 */
export type InstallScopeType = 'user' | 'project' | 'employee';

/** 能力来源 `{ type, ref? }`。 */
export interface SkillHubSource {
  type: string;
  ref?: string;
}

/** 目录 / 详情返回的能力行（对齐后端 CapabilityViewDto）。 */
export interface SkillHubCapability {
  id: string;
  key: string;
  kind: string;
  label: string;
  description: string | null;
  version: string;
  source: SkillHubSource;
  visibility: SkillHubVisibility;
  scope: { mode: string; guidance: string };
  manifest: Record<string, unknown>;
  contentHash?: string | null;
  enabled: boolean;
  createdBy: string | null;
  owner: string | null;
  backer: string | null;
  versionPin: string | null;
  attestation: unknown | null;
  createdAt: string;
  updatedAt: string;
}

/** 分页信封（list/items 双键，与既有列表同形）。 */
export interface SkillHubPageResult<T> {
  list: T[];
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 收藏条目（对齐后端 MyCapabilityCapabilityDto）。 */
export interface FavoriteItem {
  key: string;
  label: string;
  kind: string;
  visibility: string;
  favoritedAt: string;
}

/** 我的收藏分页信封（对齐后端 PaginatedMyFavoriteListDto）。 */
export interface FavoritePageResult {
  items: FavoriteItem[];
  total: number;
}

/** 单条评价摘要（批量摘要条目）。 */
export interface ReviewSummary {
  key: string;
  count: number;
  averageRating: number;
}

/** 一条评价读模型（对齐后端 CapabilityReviewViewDto）。 */
export interface ReviewItem {
  id: string;
  rating: number;
  comment: string | null;
  userName: string;
  createdAt: string;
  updatedAt: string;
}

/** 评价列表信封（含全量摘要）。 */
export interface ReviewListResult {
  items: ReviewItem[];
  summary: { count: number; averageRating: number };
  total: number;
}

/** 安装行（对齐后端 CapabilityInstallationViewDto）。 */
export interface InstallationItem {
  id: string;
  capabilityId: string;
  capabilityKey: string;
  capabilityLabel: string;
  capabilityKind: string;
  capabilitySource: SkillHubSource;
  version: string;
  contentHash: string | null;
  scopeType: InstallScopeType;
  scopeId: string;
  installedBy: string;
  installedAt: string;
  enabled: boolean;
  uninstalledAt: string | null;
  latestVersion: string;
  updateAvailable: boolean;
}

/** 安装列表分页信封（list/items 双键）。 */
export type InstallationPageResult = SkillHubPageResult<InstallationItem>;
