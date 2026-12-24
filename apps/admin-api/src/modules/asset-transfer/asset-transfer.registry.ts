import { AppError } from "../../common/errors/app-error";

/**
 * W4-4：可移交资产类别白名单（服务端硬编码，绝不接受外部传入表名 / 列名）。
 *
 * 只收录归属用户列清晰、归属语义明确的业务资产；个人私有密文、凭据、会话偏好、
 * 通知、个人收藏 / 评价等一律排除（见 `EXCLUDED_PRIVATE_ASSETS`）。
 *
 * 盘点与过户全部走参数化 SQL；表名 / 列名在本文件内固定，调用方只能传用户 id 与
 * 快照 id 数组。
 */

/** 样例标签最多保留条数（截断防止清单响应超包）。 */
export const PREVIEW_LABEL_LIMIT = 20;

export interface AssetKindPreview {
  sql: string;
  params: [number];
}

export interface AssetKindTransfer {
  sql: string;
  params: unknown[];
}

export interface AssetKindDef {
  /** 类别稳定标识（落库 items.kind，前端按此分组）。 */
  kind: string;
  /** 表名（白名单常量）。 */
  table: string;
  /** 盘点只读：返回 id / 标签两列。 */
  buildPreview: (ownerId: number) => AssetKindPreview;
  /** 过户：按快照 ids 精确改写归属，$1 = 原持有人 id，$2 = 新属主值，$3 = ids 数组。 */
  buildTransfer: (
    ids: string[],
    fromUserId: number,
    receiver: { id: number; username: string },
  ) => AssetKindTransfer;
}

/** 模板属主键：`user:<id>|<username>`（与 task-template 域同一编码，id 为唯一权威）。 */
function templateOwnerKey(id: number, username: string): string {
  const base = `user:${id}|`;
  const room = 100 - base.length;
  return `${base}${String(username ?? "").slice(0, Math.max(room, 0))}`;
}

/** 个人 SOP 属主键：`user:<id>`（与 sop 域既有写法一致）。 */
function sopOwnerKey(id: number): string {
  return `user:${id}`;
}

export const ASSET_KINDS: readonly AssetKindDef[] = [
  {
    kind: "kb_doc",
    table: "kb_docs",
    buildPreview: (ownerId) => ({
      sql: `SELECT id, title AS label FROM "kb_docs"
        WHERE "ownerUserId" = $1 AND "archivedAt" IS NULL
        ORDER BY "createdAt" DESC`,
      params: [ownerId],
    }),
    buildTransfer: (ids, fromUserId, receiver) => ({
      sql: `UPDATE "kb_docs" SET "ownerUserId" = $2, "updatedAt" = now()
        WHERE "ownerUserId" = $1 AND id = ANY($3::uuid[])`,
      params: [fromUserId, receiver.id, ids],
    }),
  },
  {
    kind: "event_subscription",
    table: "event_subscriptions",
    buildPreview: (ownerId) => ({
      sql: `SELECT id, url AS label FROM "event_subscriptions"
        WHERE "userId" = $1
        ORDER BY "createdAt" DESC`,
      params: [ownerId],
    }),
    buildTransfer: (ids, fromUserId, receiver) => ({
      sql: `UPDATE "event_subscriptions" SET "userId" = $2, "updatedAt" = now()
        WHERE "userId" = $1 AND id = ANY($3::uuid[])`,
      params: [fromUserId, receiver.id, ids],
    }),
  },
  {
    kind: "task_template",
    table: "task_templates",
    buildPreview: (ownerId) => ({
      sql: `SELECT id, name AS label FROM "task_templates"
        WHERE "isOfficial" = false AND "createdBy" LIKE 'user:' || $1 || '|%'
        ORDER BY "createdAt" DESC`,
      params: [ownerId],
    }),
    buildTransfer: (ids, fromUserId, receiver) => ({
      sql: `UPDATE "task_templates" SET "createdBy" = $2, "updatedAt" = now()
        WHERE "createdBy" LIKE 'user:' || $1 || '|%' AND id = ANY($3::uuid[])`,
      params: [
        fromUserId,
        templateOwnerKey(receiver.id, receiver.username),
        ids,
      ],
    }),
  },
  {
    kind: "sop",
    table: "sops",
    buildPreview: (ownerId) => ({
      sql: `SELECT id, title AS label FROM "sops"
        WHERE "createdBy" = 'user:' || $1
        ORDER BY "createdAt" DESC`,
      params: [ownerId],
    }),
    buildTransfer: (ids, fromUserId, receiver) => ({
      sql: `UPDATE "sops" SET "createdBy" = $2, "updatedAt" = now()
        WHERE "createdBy" = $1 AND id = ANY($3::uuid[])`,
      params: [sopOwnerKey(fromUserId), sopOwnerKey(receiver.id), ids],
    }),
  },
];

/** 按标识取类别定义；未知类别 fail-closed。 */
export function findAssetKind(kind: string): AssetKindDef {
  const def = ASSET_KINDS.find((entry) => entry.kind === kind);
  if (!def) {
    throw new AppError("INVALID_VALUE_FORMAT", { field: "kind" });
  }
  return def;
}

/**
 * 明确排除的个人私有资产（盘点 / 过户均不收录）。表名 / 原因仅作审计与前端说明，
 * 不参与任何写路径。
 */
export const EXCLUDED_PRIVATE_ASSETS: readonly {
  kind: string;
  table: string;
  reason: string;
}[] = [
  {
    kind: "user_credential",
    table: "user_credentials",
    reason: "个人凭据密文与密钥，不可过户给他人",
  },
  {
    kind: "api_key",
    table: "api_keys",
    reason: "个人访问密钥，随账号生命周期撤销，不随业务资产移交",
  },
  {
    kind: "app_authorization",
    table: "app_authorizations",
    reason: "第三方应用授权与会话凭据，属个人身份令牌",
  },
  {
    kind: "refresh_token",
    table: "refresh_tokens",
    reason: "登录会话凭据，不参与业务资产移交",
  },
  {
    kind: "notification_pref",
    table: "notification_user_prefs",
    reason: "个人通知偏好设置",
  },
  {
    kind: "deferred_item",
    table: "notification_deferred_items",
    reason: "个人延后提醒队列",
  },
  { kind: "favorite", table: "employee_favorite", reason: "个人收藏夹" },
  {
    kind: "capability_favorite",
    table: "capability_favorite",
    reason: "个人能力收藏",
  },
  {
    kind: "capability_review",
    table: "capability_review",
    reason: "个人能力评价",
  },
  {
    kind: "agent_thread",
    table: "agent_thread",
    reason: "个人会话线程与私有上下文",
  },
  {
    kind: "proactive_mute",
    table: "employee_proactive_mute",
    reason: "个人免打扰标记",
  },
  {
    kind: "executor_binding",
    table: "executor_user_bindings",
    reason: "个人与执行器设备的绑定关系",
  },
];
