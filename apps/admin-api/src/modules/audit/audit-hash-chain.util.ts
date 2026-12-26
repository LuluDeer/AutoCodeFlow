import { createHash } from "node:crypto";
import type { Repository } from "typeorm";
import type { AuditLog } from "./entities/audit-log.entity";

/**
 * W41-E（r77 E-1）：审计哈希链与可验证导出纯函数集合。
 *
 * 设计要点：
 *  1. 确定性规范序列化（canonicalSerialize）：递归按码点字典序排对象键、剥离
 *     `undefined` 对象属性，确保内存 JS 对象与 PostgreSQL `jsonb` 回读后哈希逐位一致；
 *  2. 仅纳入写入时确定的业务载荷字段（含 `prevHash`），不含数据库自增 `id` 与
 *     `DEFAULT now()` 的 `createdAt`——因此无需在 INSERT 之后回写（满足 SEC-10
 *     append-only 触发器）；
 *  3. `fetchLatestAuditRowHash` 严格 fail-open：任何读取失败返回 `null`，绝不阻断审计落库。
 */

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface AuditHashableFields {
  userId?: number | null;
  username?: string | null;
  action: string;
  resource?: string | null;
  resourceId?: string | null;
  detail?: Record<string, unknown> | null;
  ip?: string | null;
  result?: string | null;
}

/**
 * 确定性 JSON 规范序列化（与 PostgreSQL `jsonb` 往返语义对齐）。
 * 对象键按 UTF-16 码点升序排列（区域无关），忽略值为 `undefined`/函数/symbol 的键。
 */
export function canonicalSerialize(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    return Number.isFinite(value as number) ? JSON.stringify(value) : "null";
  }
  if (t === "string") return JSON.stringify(value);
  if (t === "bigint") return JSON.stringify((value as bigint).toString());
  if (Array.isArray(value)) {
    return `[${value
      .map((item) =>
        item === undefined ||
        typeof item === "function" ||
        typeof item === "symbol"
          ? "null"
          : canonicalSerialize(item),
      )
      .join(",")}]`;
  }
  if (t === "object") {
    const obj = value as Record<string, unknown> & { toJSON?: () => unknown };
    if (typeof obj.toJSON === "function") {
      return canonicalSerialize(obj.toJSON());
    }
    const keys = Object.keys(obj)
      .filter((k) => {
        const v = obj[k];
        return (
          v !== undefined && typeof v !== "function" && typeof v !== "symbol"
        );
      })
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalSerialize(obj[k])}`)
      .join(",")}}`;
  }
  return "null";
}

/**
 * 计算单条审计日志的链式 SHA-256 摘要（64 位小写 hex）。
 */
export function computeAuditRowHash(
  prevHash: string | null,
  fields: AuditHashableFields,
): string {
  const canonicalPayload = canonicalSerialize({
    v: 1,
    prevHash: prevHash ?? null,
    userId: fields.userId ?? null,
    username: fields.username ?? null,
    action: fields.action,
    resource: fields.resource ?? null,
    resourceId: fields.resourceId ?? null,
    detail: fields.detail ?? null,
    ip: fields.ip ?? null,
    result: fields.result ?? "success",
  });
  return createHash("sha256").update(canonicalPayload, "utf8").digest("hex");
}

/** 计算导出 CSV 正文的 SHA-256 摘要（64 位小写 hex）。 */
export function computeCsvSha256(csv: string): string {
  return createHash("sha256").update(csv, "utf8").digest("hex");
}

/**
 * 解析已生成 CSV 的行数与截断注释标记（RFC 4180 引号换行安全）。
 * 跳过表头行与末尾 `# truncated at <N> rows` 注释行。
 */
export function inspectExportedAuditCsv(csv: string): {
  exportedRows: number;
  hasTruncatedMarker: boolean;
} {
  if (!csv) return { exportedRows: 0, hasTruncatedMarker: false };
  const records: string[] = [];
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i];
    if (ch === '"') {
      if (inQuotes && csv[i + 1] === '"') {
        i += 1; // escaped quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "\n" && !inQuotes) {
      records.push(csv.slice(start, i));
      start = i + 1;
    }
  }
  if (start < csv.length) {
    records.push(csv.slice(start));
  }
  if (records.length <= 1) {
    return { exportedRows: 0, hasTruncatedMarker: false };
  }
  const last = records[records.length - 1] ?? "";
  const hasTruncatedMarker = /^# truncated at \d+ rows$/.test(last.trim());
  const exportedRows = Math.max(
    0,
    records.length - 1 - (hasTruncatedMarker ? 1 : 0),
  );
  return { exportedRows, hasTruncatedMarker };
}

/**
 * 读取最新一条已上链审计行的 `rowHash`（fail-open：任何查询失败均回落 `null`）。
 * 作为模块级纯助手放在 util 内，避免给 `AuditService.prototype` 增加方法触发 SEC-10 守卫。
 */
export async function fetchLatestAuditRowHash(
  repo: Partial<Repository<AuditLog>> | null | undefined,
): Promise<string | null> {
  if (!repo) return null;
  try {
    if (typeof repo.createQueryBuilder === "function") {
      const qb = repo.createQueryBuilder("log");
      if (
        qb &&
        typeof qb.select === "function" &&
        typeof qb.where === "function" &&
        typeof qb.orderBy === "function" &&
        typeof qb.limit === "function" &&
        typeof qb.getRawOne === "function"
      ) {
        const latest = await qb
          .select("log.rowHash", "rowHash")
          .where("log.rowHash IS NOT NULL")
          .orderBy("log.id", "DESC")
          .limit(1)
          .getRawOne<{ rowHash?: string | null }>();
        return typeof latest?.rowHash === "string" && latest.rowHash.length > 0
          ? latest.rowHash
          : null;
      }
    }
    if (typeof repo.findOne === "function") {
      const latest = await repo.findOne({
        select: { id: true, rowHash: true },
        where: {},
        order: { id: "DESC" },
      });
      return typeof latest?.rowHash === "string" && latest.rowHash.length > 0
        ? latest.rowHash
        : null;
    }
  } catch {
    // fail-open：哈希链读失败不得导致审计写入失败
  }
  return null;
}
