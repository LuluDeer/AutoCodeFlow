import {
  toCsvRow,
  csvTruncationMarker,
} from "../../../common/utils/csv-export.util";

/**
 * R314 · `GET /agent/grants/export` 的 CSV **列定义与组装**（纯函数，无 IO、无 Nest 依赖）。
 *
 * ## 与列表 JSON 面的关系
 * 列集合与白名单投影逐字对齐（`AgentGrantInventoryItemDto` 11 键）：机器可读归档口径，
 * 时间落 ISO-8601 UTC（不丢时区、可排序），`usable` 落字面量 `true`/`false`/空串。
 * **不导出** `policyFingerprint` / `preview` / `argsDigest` / `reason` / 原始参数——
 * 连 select 都不读（沿用 service 白名单投影），本模块只收投影后的行。
 *
 * ## 安全边界
 * 每个单元格都走 `toCsvRow` → `escapeCsvCell`：公式注入前缀（`= + - @ \t \r`）先加
 * 单引号，再按 RFC 4180 包裹逗号/双引号/换行。这里是安全边界，不允许给任何列短路。
 */

/** 固定列序（与列表响应键集一致，勿调换）。 */
export const GRANT_INVENTORY_CSV_HEADER = [
  "sessionId",
  "sessionTitle",
  "sessionCreatedBy",
  "approvalKey",
  "toolName",
  "decidedBy",
  "decidedAt",
  "expiresAt",
  "createdAt",
  "policyState",
  "usable",
] as const;

/** CSV 行形状：投影后的白名单字段（日期可为 Date / ISO 串 / null）。 */
export interface GrantInventoryCsvRow {
  sessionId: string;
  sessionTitle: string | null;
  sessionCreatedBy: string | null;
  approvalKey: string;
  toolName: string;
  decidedBy: string | null;
  decidedAt: Date | string | null;
  expiresAt: Date | string | null;
  createdAt: Date | string;
  policyState: "current" | "stale" | "unknown";
  usable: boolean | null;
}

/** 时间列：ISO-8601 UTC；null/非法值 → 空串（不写 `Invalid Date`）。 */
function isoOrEmpty(value: Date | string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** `usable` 三态：null/undefined → 空串；true/false → 字面量 `true`/`false`。 */
function usableCell(value: boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  return value ? "true" : "false";
}

/** 一行 → CSV 文本行（不含换行符）；单元格逐个走 `escapeCsvCell`。 */
export function grantInventoryToCsvRow(row: GrantInventoryCsvRow): string {
  return toCsvRow([
    row.sessionId,
    row.sessionTitle,
    row.sessionCreatedBy,
    row.approvalKey,
    row.toolName,
    row.decidedBy,
    isoOrEmpty(row.decidedAt),
    isoOrEmpty(row.expiresAt),
    isoOrEmpty(row.createdAt),
    row.policyState,
    usableCell(row.usable),
  ]);
}

/** 表头行（同样走转义——口径统一，不特殊化表头）。 */
export function grantInventoryCsvHeaderRow(): string {
  return toCsvRow(GRANT_INVENTORY_CSV_HEADER);
}

/** CSV 组装结果：文本 + 机器可读的导出元数据（供响应头/审计使用）。 */
export interface GrantInventoryCsvBuildResult {
  /** 完整 CSV 文本（含 BOM、表头、数据行、可选截断标记）。 */
  csv: string;
  /** 实际写入的数据行数（不含表头与标记行；截断时等于 cap）。 */
  rowCount: number;
  /** 本次生效的行上限（响应头 `X-Result-Limit` 与审计共用）。 */
  limit: number;
  /** 入参是否超过 cap 并被截断。 */
  truncated: boolean;
}

/**
 * 组装完整 CSV 文本与元数据：UTF-8 BOM + 表头 + 数据行 + 可选截断标记行。
 *
 * 行上限 `cap`（默认 10 000）：入参行数超过 cap 时，只保留前 cap 行并在末尾追加
 * `# truncated at <cap> rows` 有痕截断注释；恰好 cap 行**不**出现标记（与列表「全量
 * 恰好 10 000 行」可区分）。行间与末尾都用 `\n`，末尾保留一个换行。
 *
 * `rowCount` / `truncated` 与 `csv` 来自**同一次**截断判定，避免响应头/审计与文件
 * 内容各算一遍后漂移。
 *
 * @param rows 服务端已按 cap+1 拉回的行；本函数负责截断与标记，不发查询。
 */
export function buildGrantInventoryCsvWithMeta(
  rows: readonly GrantInventoryCsvRow[],
  cap = 10_000,
): GrantInventoryCsvBuildResult {
  const truncated = rows.length > cap;
  const visible = truncated ? rows.slice(0, cap) : rows;
  const lines = [
    grantInventoryCsvHeaderRow(),
    ...visible.map(grantInventoryToCsvRow),
    ...(truncated ? [csvTruncationMarker(cap)] : []),
  ];
  return {
    csv: `\uFEFF${lines.join("\n")}\n`,
    rowCount: visible.length,
    limit: cap,
    truncated,
  };
}

/** 兼容旧调用：只要 CSV 文本时直接取 `csv`。 */
export function buildGrantInventoryCsv(
  rows: readonly GrantInventoryCsvRow[],
  cap = 10_000,
): string {
  return buildGrantInventoryCsvWithMeta(rows, cap).csv;
}
