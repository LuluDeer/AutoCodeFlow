import {
  csvTruncationMarker,
  toCsvRow,
} from "../../common/utils/csv-export.util";

/**
 * 切片 C（契约 §2.3-C2）：`GET /employees/:id/usage/export` 的 CSV 列定义与组装
 * （纯函数，无 IO、无 Nest 依赖）。
 *
 * 列集合与使用情况列表投影对齐；时间落 ISO-8601 UTC 串。
 * 每个单元格都走 `toCsvRow` → `escapeCsvCell`：公式注入前缀（`= + - @ \t \r`）
 * 先加单引号，再按 RFC 4180 包裹逗号/双引号/换行——这里是安全边界，不允许短路。
 */

/** 固定列序（中文表头，契约逐字对齐）。 */
export const USAGE_EXPORT_CSV_HEADER = [
  "会话ID",
  "线程ID",
  "用户ID",
  "用户名",
  "标题",
  "状态",
  "创建时间",
  "最近活跃时间",
] as const;

/** CSV 行形状：服务端投影后的白名单字段（日期可为 Date / ISO 串 / null）。 */
export interface UsageExportRow {
  sessionId: string | null;
  threadId: string;
  userId: number | null;
  username: string | null;
  title: string | null;
  status: string | null;
  createdAt: Date | string | null;
  lastActiveAt: Date | string | null;
}

/** 时间列：ISO-8601 UTC；null/非法值 → 空串（不写 `Invalid Date`）。 */
function isoOrEmpty(value: Date | string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** 一行 → CSV 文本行（不含换行符）；单元格逐个走 `escapeCsvCell`。 */
export function usageExportToCsvRow(row: UsageExportRow): string {
  return toCsvRow([
    row.sessionId ?? "",
    row.threadId,
    row.userId ?? "",
    row.username ?? "",
    row.title ?? "",
    row.status ?? "",
    isoOrEmpty(row.createdAt),
    isoOrEmpty(row.lastActiveAt),
  ]);
}

/** 表头行（同样走转义——口径统一，不特殊化表头）。 */
export function usageExportCsvHeaderRow(): string {
  return toCsvRow(USAGE_EXPORT_CSV_HEADER);
}

/** CSV 组装结果：文本 + 机器可读的导出元数据（供响应头/审计使用）。 */
export interface UsageExportCsvBuildResult {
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
 * 入参行数超过 `limit` 时只保留前 `limit` 行并追加 `# truncated at <limit> rows`
 * 有痕截断注释；恰好 limit 行不出现标记（与「全量恰好上限行」可区分）。
 * `rowCount` / `truncated` 与 `csv` 来自同一次截断判定，避免响应头/审计与文件
 * 内容各算一遍后漂移。
 *
 * @param rows 服务端已按 limit+1 拉回的行；本函数负责截断与标记，不发查询。
 */
export function buildUsageExportCsvWithMeta(
  rows: readonly UsageExportRow[],
  limit: number,
): UsageExportCsvBuildResult {
  const truncated = rows.length > limit;
  const visible = truncated ? rows.slice(0, limit) : rows;
  const lines = [
    usageExportCsvHeaderRow(),
    ...visible.map(usageExportToCsvRow),
    ...(truncated ? [csvTruncationMarker(limit)] : []),
  ];
  return {
    csv: `\uFEFF${lines.join("\n")}\n`,
    rowCount: visible.length,
    limit,
    truncated,
  };
}
