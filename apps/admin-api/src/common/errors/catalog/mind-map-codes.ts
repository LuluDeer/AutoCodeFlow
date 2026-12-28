import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 20（w20-mind-map）：会话探索图（思维导图）错误码分片。
 *
 * 归属：`modules/agent/mind-map/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线（本切片不改该文件）。
 */
export const MIND_MAP_CODES = {
  /** 操作批次不合法：未知操作、非法状态、重复节点键、字段超长、指向不存在的节点等。 */
  MIND_MAP_INVALID_OPS: {
    status: 400,
    zh: "思维导图操作无效：{{reason}}",
    en: "Invalid mind map operations: {{reason}}",
  },
  /** 节点或连线数量已达到会话上限。 */
  MIND_MAP_LIMIT_EXCEEDED: {
    status: 409,
    zh: "思维导图已达上限：{{reason}}",
    en: "Mind map limit reached: {{reason}}",
  },
  /** 新连线会与已有连线组成环（探索图必须保持有向无环）。 */
  MIND_MAP_CYCLE_DETECTED: {
    status: 409,
    zh: "该连线会形成环，已拒绝：{{fromKey}} → {{toKey}}",
    en: "This link would create a cycle and was rejected: {{fromKey}} → {{toKey}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
