import { ILike, In, Like, Raw, type FindOptionsWhere } from "typeorm";
// 元字符转义复用 audit 域的既有实现（artifacts.service 同款引用），不在这里抄第二份。
import { escapeLikePattern } from "../audit/audit.service";
// 枚举与 key 形态的单一事实源在 dto（service / controller / 前端下拉同源）。
import { CAPABILITY_VISIBILITIES } from "./dto/create-capability.dto";
import { UserRole } from "../users/entities/user.entity";
import type { Capability } from "./entities/capability.entity";

/**
 * R38 / P0-1：能力目录的**读面可见性**（纯函数，零 I/O）。
 *
 * ## 为什么谓词住在独立模块而不是 service 里
 *
 * `findAll()` 的"对账用全量"语义被 `resolveFor`/`dumpFor`/inprocess-gate 复用
 * （ADR-040 的注册表对账必须看到全部行，否则一个 private 能力会被判成"未注册"）。
 * 于是收窄不能改 `findAll`，只能是**入口层的谓词**：controller 把调用者身份传进来，
 * 由本模块给出 WHERE 片段与单行判定。两者同一口径，且都能用真值表单测。
 *
 * ## 三种可见性怎么落
 *
 * | visibility | 谁能看到 |
 * |---|---|
 * | `global` | 任何登录主体（含无身份信息的机器凭据） |
 * | `private` | 属主本人：`createdBy`/`owner` 命中 `user:<id>|...` 或历史裸 username |
 * | `project` | **目前仅 ADMIN**（见下） |
 * | 任意 | ADMIN 不受收窄（治理面读者，与 task 域 ADMIN 短路同款） |
 *
 * `project` 行的"项目归属"字段今天**不存在**（`capabilities` 零列改动口径，
 * 归属要等 P0-4 的 `capability_installations` 给出 scopeType/scopeId）。没有归属
 * 就无法判定"我是不是这个项目的人"，因此这里**fail-closed**：非 ADMIN 看不到
 * `project` 行。反过来（先放行、等有归属再收）会让"他项目能力"在市场上完全可见——
 * 那正是 P0-1 要按死的那件事，方向不能反。
 */
export interface CapabilityViewer {
  id?: number;
  username?: string;
  role?: UserRole | string;
}

/** 判定只取这三列，故不必依赖完整实体（单测可只喂最小形状）。 */
export interface CapabilityVisibilityRow {
  visibility: string;
  createdBy: string | null;
  owner: string | null;
}

const GLOBAL: string = CAPABILITY_VISIBILITIES[0];
const PRIVATE: string = CAPABILITY_VISIBILITIES[2];

/** ADMIN 是治理面读者：列表与详情都不做可见性收窄。 */
export function isAdminViewer(viewer?: CapabilityViewer | null): boolean {
  return viewer?.role === UserRole.ADMIN;
}

/**
 * 单行判定：与下面的 WHERE 片段逐条同构（口径由测试的真值表同时钉住两边）。
 *
 * 无身份信息（无 id、无 username）非 ADMIN 主体 ⇒ 只见 `global`。这是 fail-closed：
 * 把"不知道是谁"当成"谁都能看"会让匿名/残缺主体拿到全量目录。
 */
export function canViewCapability(
  row: CapabilityVisibilityRow,
  viewer?: CapabilityViewer | null,
): boolean {
  if (isAdminViewer(viewer)) return true;
  if (row.visibility === GLOBAL) return true;
  if (row.visibility !== PRIVATE) return false;
  return ownerMatches(row.createdBy, viewer) || ownerMatches(row.owner, viewer);
}

/** 属主键判定：`user:<id>|` 前缀（id 权威）或历史裸 username 精确匹配。 */
function ownerMatches(
  value: string | null,
  viewer?: CapabilityViewer | null,
): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  if (viewer?.id !== undefined && value.startsWith(`user:${viewer.id}|`)) {
    return true;
  }
  return viewer?.username !== undefined && value === viewer.username;
}

/**
 * 私人行的属主谓词片段（元素间 OR）：
 * `user:<id>|%` 前缀（比 id，不受改名/截断影响）+ 历史裸 username 精确匹配
 * （与 fill-task-template-owner-keys 迁移记录的 legacy 形态兼容）。
 */
function privateOwnerWhere(
  viewer?: CapabilityViewer | null,
): FindOptionsWhere<Capability>[] {
  const rows: FindOptionsWhere<Capability>[] = [];
  if (viewer?.id !== undefined) {
    // id 是数字，不可能含 LIKE 元字符；这里刻意不走 escapeLikePattern。
    const byId = Like(`user:${viewer.id}|%`);
    rows.push({ createdBy: byId }, { owner: Like(`user:${viewer.id}|%`) });
  }
  if (viewer?.username) {
    rows.push(
      { createdBy: In([viewer.username]) },
      { owner: In([viewer.username]) },
    );
  }
  return rows;
}

/** 调用者能看到的行集合（元素间 OR、元素内 AND）。ADMIN ⇒ 单元素空对象（不过滤）。 */
export function visibleScopeWhere(
  viewer?: CapabilityViewer | null,
): FindOptionsWhere<Capability>[] {
  if (isAdminViewer(viewer)) return [{}];
  const rows: FindOptionsWhere<Capability>[] = [{ visibility: GLOBAL }];
  for (const ownerWhere of privateOwnerWhere(viewer)) {
    rows.push({ ...ownerWhere, visibility: PRIVATE });
  }
  return rows;
}

/**
 * QueryBuilder 可见性谓词片段（与 `visibleScopeWhere` 同一口径，供 join 读面用）。
 *
 * 与 FindOptionsWhere 版本平行存在的原因：QB 原生 where 表达式不解析 Like/In 操作符
 * 对象，join 场景下需要一段可直接拼进 `AND (...)` 的 SQL 片段。两边规则必须保持同构：
 * 改可见性口径时两处一起改，真值表测试钉住 `canViewCapability` 单行判定。
 *
 * @returns `null` = ADMIN，不加谓词（不收窄）；否则返回条件片段与命名参数。
 */
export interface VisibilityScopeSql {
  condition: string;
  params: Record<string, unknown>;
}

export function visibilityScopeSql(
  viewer?: CapabilityViewer | null,
  alias = "cap",
): VisibilityScopeSql | null {
  if (isAdminViewer(viewer)) return null;
  const params: Record<string, unknown> = {};
  const ownerOr: string[] = [];
  if (viewer?.id !== undefined) {
    params.idPrefix = `user:${viewer.id}|%`;
    ownerOr.push(
      `${alias}."createdBy" LIKE :idPrefix`,
      `${alias}."owner" LIKE :idPrefix`,
    );
  }
  if (viewer?.username) {
    params.username = viewer.username;
    ownerOr.push(
      `${alias}."createdBy" = :username`,
      `${alias}."owner" = :username`,
    );
  }
  // 无属主可匹配（无 id、无 username）⇒ private 行一律不可见（fail-closed）。
  const privateMatch = ownerOr.length ? `(${ownerOr.join(" OR ")})` : "FALSE";
  return {
    condition: `(${alias}."visibility" = '${GLOBAL}' OR (${alias}."visibility" = '${PRIVATE}' AND ${privateMatch}))`,
    params,
  };
}

/** `GET /capabilities` 的过滤条件（DTO 已做形态校验，这里只做语义消费）。 */
export interface CapabilityListFilter {
  kind?: string;
  visibility?: string;
  sourceType?: string;
  q?: string;
}

/**
 * `?visibility=` 是**收窄**而非**放宽**：只保留与请求值同值的可见行，
 * ADMIN 的单条空行补上该值。若把它当成"覆盖"，`?visibility=private` 会把
 * 非 ADMIN 的 global 行改写成 private 从而看到**全部**私人行——那是越权读。
 */
function narrowByVisibility(
  scope: FindOptionsWhere<Capability>[],
  visibility?: string,
): FindOptionsWhere<Capability>[] {
  if (!visibility) return scope;
  const kept: FindOptionsWhere<Capability>[] = [];
  for (const row of scope) {
    if (row.visibility === undefined) {
      kept.push({ ...row, visibility });
    } else if (row.visibility === visibility) {
      kept.push(row);
    }
  }
  return kept;
}

/**
 * 列表 WHERE：可见性集合 × (kind/visibility/sourceType 合取) × (q 三列 OR)。
 *
 * `source` 是 jsonb，子键过滤只能下推成 SQL 表达式（`-\>\>'type'`，audit 域同款
 * Raw 用法）；`q` 经 escapeLikePattern 转义，`50%` 按字面量匹配而不是通配。
 */
export function buildCapabilityListWhere(
  viewer?: CapabilityViewer | null,
  filter: CapabilityListFilter = {},
): FindOptionsWhere<Capability>[] {
  const scope = narrowByVisibility(
    visibleScopeWhere(viewer),
    filter.visibility,
  );
  const shared: FindOptionsWhere<Capability> = {};
  if (filter.kind) shared.kind = filter.kind;
  if (filter.sourceType) {
    shared.source = Raw(
      (alias: string) => `${alias} ->> 'type' = :sourceType`,
      { sourceType: filter.sourceType },
    );
  }
  const keyword = filter.q?.trim();
  if (!keyword) return scope.map((row) => ({ ...row, ...shared }));
  const like = ILike(`%${escapeLikePattern(keyword)}%`);
  return scope.flatMap((row) => [
    { ...row, ...shared, key: like },
    { ...row, ...shared, label: like },
    { ...row, ...shared, description: like },
  ]);
}
