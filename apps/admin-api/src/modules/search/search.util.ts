import { AppError } from "../../common/errors/app-error";
import { escapeLikePattern } from "../audit/audit.service";
import {
  MAX_QUERY_LENGTH,
  MIN_QUERY_LENGTH,
  SEARCH_TYPES,
  type SearchType,
} from "./search.constants";

/**
 * W6-5 全局搜索的纯函数边界（校验 / 归一化），零 I/O，便于直接单测。
 *
 * 关键词与 limit 的失败语义：
 *  - 关键词短于 2 字符 → **400 SEARCH_QUERY_TOO_SHORT**（不是空结果）：空结果会
 *    让「还没输入完」与「确实没命中」在 UI 上无法区分；
 *  - 未知类型 → **400 SEARCH_INVALID_TYPE**（不做静默忽略）；
 *  - limit 非法 → **回落到缺省值**并夹到 [1, max]：limit 是展示细节，为用户
 *    手改 URL 报错不划算，而夹取让任何输入都得到有界查询。
 *
 * 抛点直接用 `AppError`（码由 `catalog/search-codes.ts` 定义、合并点已接入），
 * 与 workbench-pins 等既有域同款：字面量码受 `ErrorCode` 联合类型约束，拼错即
 * 编译期报错。
 */

/** trim + 长度校验 + 上限截断；返回用于匹配与回显的关键词。 */
export function normalizeQuery(raw: string | undefined | null): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length < MIN_QUERY_LENGTH) {
    throw new AppError("SEARCH_QUERY_TOO_SHORT", { min: MIN_QUERY_LENGTH });
  }
  return trimmed.slice(0, MAX_QUERY_LENGTH);
}

/**
 * 解析 `types`（逗号分隔，大小写不敏）：缺省 = 全部；顺序按白名单固定，
 * 与调用方书写顺序无关（结果分组顺序稳定，前端不用再排）。
 */
export function parseSearchTypes(raw: string | undefined | null): SearchType[] {
  const tokens = (raw ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return [...SEARCH_TYPES];

  const selected = new Set<SearchType>();
  for (const token of tokens) {
    const normalized = token.toLowerCase();
    const match = SEARCH_TYPES.find(
      (type) => type.toLowerCase() === normalized,
    );
    if (!match) {
      throw new AppError("SEARCH_INVALID_TYPE", {
        type: token,
        allowed: SEARCH_TYPES.join(","),
      });
    }
    selected.add(match);
  }
  return SEARCH_TYPES.filter((type) => selected.has(type));
}

/** 解析 limit：非法值回落缺省，合法值夹到 [1, max]。 */
export function parseLimit(
  raw: string | undefined | null,
  fallback: number,
  max: number,
): number {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  const integer = Math.floor(parsed);
  if (integer <= 0) return fallback;
  return Math.min(integer, max);
}

/**
 * ILIKE 模式串：转义 `%` / `_` / 反斜杠后再包通配符。
 *
 * 转义复用 audit 域的 `escapeLikePattern`（capability-visibility 同款引用），
 * 不在本模块抄第二份——两份实现漂移会让某个入口重新打开「用户输入当通配符」。
 */
export function buildLikePattern(keyword: string): string {
  return `%${escapeLikePattern(keyword)}%`;
}
