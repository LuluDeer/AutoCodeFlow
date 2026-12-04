/**
 * ARCH-22: execution_log_lines 按日 RANGE 分区的共享纯函数。
 *
 * 消费方：
 * - 迁移 1789900000002（PartitionExecutionLogLines）：建分区父表 + 预建
 *   today-1 ~ today+7 的日分区；
 * - LogRetentionCleanupService：每日预建未来分区（ensureUpcomingPartitions）
 *   与超期分区 DETACH（cleanupExpiredPartitions）。
 *
 * 边界约定（文档化，docs/operations.md「分区表运维」段）：
 * - 分区按 **UTC 日历日** 切分（本文件所有日期字符串都取 Date 的 UTC 部分）；
 *   DB 侧 createdAt 为无时区 timestamp（DEFAULT now()），日界附近的行归属随 DB
 *   会话时区有几小时偏移，对 30 天保留期的清理判定无实质影响；
 * - 分区命名规范 `execution_log_lines_YYYYMMDD`（迁移与预建 job 统一生成；
 *   人工建的分区命名不同也不影响清理——detach 判定解析的是分区边界
 *   表达式 pg_get_expr(relpartbound)，命名仅是快查习惯）。
 *
 * ## 日键口径必须显式（dead-code.md C-12-D4 / executor-runtime.md 发现 9）
 *
 * 存储口径 = **UTC 日历日 `YYYY-MM-DD`**，与函数入参的时区、进程 TZ、
 * 调用方所在时区**全部无关**（同一瞬间在任何机器上都得到同一个日键）。
 *
 * 跨仓对账：执行器侧 `apps/executor-node/src/file-logger.ts::logDateKey`
 * 是任务日志分片目录名（`<workDir>/logs/<YYYY-MM-DD>/`）的日键生成点，此前用
 * `getFullYear/getMonth/getDate`（**本机时区**）。东八区 00:30 的同一瞬间，
 * 执行器分片落在 D+1、本文件的分区与保留清理落在 D ⇒ 两侧保留边界与分片切换
 * 差一整天。两侧现统一为 UTC 存储口径；**展示层不动**（给人看的日期仍按本地
 * 时区渲染，只影响 UI，不影响落盘/落库口径）。
 *
 * ## 历史分区名 / 目录名兼容（只改「今天起」的生成，旧名按原名处理）
 *
 * 一律**不重命名、不迁移**已存在的分区与日志目录——改名会改变清理范围：
 * - 本文件：分区是否过期由 `parsePartitionUpperBound`（读 DB 实际
 *   `relpartbound`）与 `parseDayFromPartitionName`（规范名快判）判定，两者都只
 *   **读**已有对象；`partitionNameFor` / `partitionRangeFor` 只用于**新建**
 *   未来分区 ⇒ 口径切换只向前生效，历史分区（含人工命名的）照旧被正确 DETACH。
 * - 执行器侧：`logs/<YYYY-MM-DD>/` 的旧目录名由旧实现按本机时区生成，
 *   读路径全量扫描不依赖当前日键，保留清理按目录名解析（已改为 `Date.UTC`），
 *   故旧目录照旧被读、被清理。
 */

/** 分区表名前缀（execution_log_lines_20260908 形态） */
export const LOG_PARTITION_NAME_PREFIX = "execution_log_lines_";

/** 日键存储口径（= 分区命名口径）。显式常量：任何"顺手用本地时区"的改动都会
 *  在 C-12-D4 的跨零点用例上立刻变红。 */
export const PARTITION_DAY_KEY_TIMEZONE = "UTC" as const;

/** 日期字面量格式 YYYY-MM-DD（PG timestamp 字面量） */
export type PartitionDayLiteral = string;

/**
 * 取 day 的 UTC 日历日 YYYY-MM-DD。
 *
 * 显式 UTC：用 `getUTCFullYear/getUTCMonth/getUTCDate`，**不读本机时区**；
 * 因此 `TZ=Asia/Shanghai` 与 `TZ=UTC` 得到同一结果（C-12-D4 的核心断言）。
 * 非法 Date 直接抛 RangeError——静默产出 `NaN-NaN-NaN` 会让分区名/边界全部
 * 失真，且在清理侧表现为"永远不过期"。
 */
export function partitionDayLiteral(day: Date): PartitionDayLiteral {
  if (!(day instanceof Date) || Number.isNaN(day.getTime())) {
    throw new RangeError(`分区日字面量：无效日期（${String(day)}）`);
  }
  const year = day.getUTCFullYear();
  const month = String(day.getUTCMonth() + 1).padStart(2, "0");
  const date = String(day.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${date}`;
}

/** YYYYMMDD 数字串（分区名用） */
export function partitionNameFor(day: Date): string {
  return `${LOG_PARTITION_NAME_PREFIX}${partitionDayLiteral(day).replace(/-/g, "")}`;
}

/** 真实日历日校验（20269999 这类非法月日拒绝） */
function isValidCalendarDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= daysInMonth;
}

/** 分区名 → 该分区 UTC 零点；非本规范命名或非法日期返回 null */
export function parseDayFromPartitionName(name: string): Date | null {
  const m = new RegExp(`^${LOG_PARTITION_NAME_PREFIX}(\\d{8})$`).exec(name);
  if (!m) return null;
  const y = Number(m[1].slice(0, 4));
  const mo = Number(m[1].slice(4, 6));
  const d = Number(m[1].slice(6, 8));
  if (!isValidCalendarDay(y, mo, d)) return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** day 的 UTC 日历日分区边界：[from, to) 字面量（PG FOR VALUES 用） */
export function partitionRangeFor(day: Date): {
  from: PartitionDayLiteral;
  to: PartitionDayLiteral;
} {
  const from = partitionDayLiteral(day);
  const to = partitionDayLiteral(new Date(day.getTime() + 86_400_000));
  return { from, to };
}

/**
 * 从 pg_get_expr(relpartbound, oid) 的输出解析分区上界（TO 侧）。
 * 形如 `FOR VALUES FROM ('2026-09-08 00:00:00') TO ('2026-09-09 00:00:00')`。
 * 上界按 UTC 解释（与 partitionDayLiteral 的 UTC 日历日约定一致）；
 * 解析失败返回 null（调用方视为不可判定，跳过该分区）。
 */
export function parsePartitionUpperBound(boundSql: string): Date | null {
  const m = /\bTO\s*\('([^']+)'\)/.exec(boundSql ?? "");
  if (!m) return null;
  const raw = m[1];
  // 完整时间戳形态 'YYYY-MM-DD [HH:mm:ss[.fff]]'——补齐为 UTC ISO 形态解析
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw}T00:00:00Z`
    : `${raw.replace(" ", "T")}Z`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}
