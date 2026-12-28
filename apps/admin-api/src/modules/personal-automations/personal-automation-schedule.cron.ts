/**
 * 个人自动化 5 字段 cron 解析与下一次运行时刻计算（Wave 10 / R47）。
 *
 * ## 为什么自己写而不是只调 node-cron.validate
 *
 * 本仓已装 node-cron@4.6，但它的 validate 接受昵称（@hourly）、?、
 * 月份/星期英文名、L/W/# 等扩展语法，并要求 5 或 6 段；个人自动化对外
 * 契约是**严格的 5 字段标准 cron**（分 时 日 月 周，秒恒为 0）。本解析器只接受
 * 标准 5 字段语法：
 *   star、star/slash/n、n、a-b、a-b/slash/n、a,b,n（n/slash/step 以 POSIX n-max/slash/step
 *   等价展开，与 modules/task/cron-normalize.util.ts 同口径），逐字段校验范围
 *   [0-59] [0-23] [1-31] [1-12] [0-7]、步进 ≥ 1、范围不倒序，并处理
 *   node-cron 对 70-59/20 等倒序越界放行的已知缺陷。
 *
 * ## computeNextCronRun 语义
 *
 * 纯函数，按**服务端本地壁钟**（与每分钟 cron 拍同一时区）逐分钟推进，
 * 返回严格大于 from 的最近一次匹配时刻（秒 / 毫秒归零）。日 / 周并存按
 * node-cron v4 的 AND 语义（与本仓 maintenance-window.util.ts 一致）；
 * 7 视同周日 0。扫描上限 4 年（覆盖闰年 2 月 29 日），无匹配返回 null。
 */
import { nodeCron } from "node-cron";

const FIELD_BOUNDS: readonly (readonly [number, number])[] = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // dayOfMonth
  [1, 12], // month
  [0, 7], // dayOfWeek (7 = Sunday)
];

const FIELD_PART_RE = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/;

/** 展开后的合法 5 字段 cron（数值集合）。 */
export interface ParsedCron5Field {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  /** 原始日 / 周字段是否为纯 `*`（决定 AND 语义下的受限方）。 */
  domAll: boolean;
  dowAll: boolean;
}

function parseField(raw: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of raw.split(",")) {
    const m = FIELD_PART_RE.exec(part);
    if (!m) return null;
    const step = m[3] !== undefined ? parseInt(m[3], 10) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== "*") {
      lo = parseInt(m[1], 10);
      // `n/step` 按 POSIX 展开为 `n-max/step`；单纯 `n` 为单点。
      hi =
        m[2] !== undefined ? parseInt(m[2], 10) : m[3] !== undefined ? max : lo;
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
      if (lo < min || hi > max || lo > hi) return null;
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out.size > 0 ? out : null;
}

/**
 * 严格解析 5 字段 cron；非法返回 `null`（供服务层抛 INVALID_CRON 400）。
 */
export function parseCron5Field(expr: unknown): ParsedCron5Field | null {
  if (typeof expr !== "string") return null;
  const trimmed = expr.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return null;
  // 先以严格语法逐字段校验（覆盖 node-cron.validate 对越界 / 倒序范围放行
  // 的已知缺陷，以及昵称 / 6 段 / L W # 等扩展语法），再用 node-cron 校验
  // 不可能日期（如 2 月 30 日），与调度器注册侧保持同一合法性口径。
  const minute = parseField(fields[0], 0, 59);
  const hour = parseField(fields[1], 0, 23);
  const dayOfMonth = parseField(fields[2], 1, 31);
  const month = parseField(fields[3], 1, 12);
  const dayOfWeek = parseField(fields[4], 0, 7);
  if (!minute || !hour || !dayOfMonth || !month || !dayOfWeek) return null;
  // 裸 n/step 需先按 POSIX 展开为 n-max/step 再交给 node-cron 做不可能日期校验。
  const normalized = fields
    .map((field, i) =>
      field
        .split(",")
        .map((part) => {
          const m = /^(\d+)\/(\d+)$/.exec(part);
          return m ? `${m[1]}-${FIELD_BOUNDS[i][1]}/${m[2]}` : part;
        })
        .join(","),
    )
    .join(" ");
  if (!nodeCron.validate(normalized)) return null;
  if (dayOfWeek.has(7)) dayOfWeek.add(0);

  return {
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    domAll: fields[2] === "*",
    dowAll: fields[4] === "*",
  };
}

/** 5 字段 cron 是否合法（调用 `parseCron5Field` 的唯一判据）。 */
export function isValidCron5Field(expr: unknown): boolean {
  return parseCron5Field(expr) !== null;
}

function matchesWallClock(parsed: ParsedCron5Field, minuteTs: number): boolean {
  const d = new Date(minuteTs);
  if (!parsed.minute.has(d.getMinutes())) return false;
  if (!parsed.hour.has(d.getHours())) return false;
  if (!parsed.month.has(d.getMonth() + 1)) return false;
  const domHit = parsed.dayOfMonth.has(d.getDate());
  const dowHit = parsed.dayOfWeek.has(d.getDay());
  if (parsed.domAll && parsed.dowAll) return true;
  if (parsed.domAll) return dowHit;
  if (parsed.dowAll) return domHit;
  return domHit && dowHit;
}

const MAX_SCAN_MINUTES = 4 * 365 * 24 * 60;

/**
 * 计算 `from` 之后的下一次匹配时刻（严格大于 `from`，本地壁钟，秒 / 毫秒归零）。
 * 非法 cron 或无匹配（4 年内）返回 `null`。
 */
export function computeNextCronRun(
  expr: string,
  from: Date = new Date(),
): Date | null {
  const parsed = parseCron5Field(expr);
  if (!parsed) return null;
  const start = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000;
  for (let i = 0; i < MAX_SCAN_MINUTES; i += 1) {
    const candidate = start + i * 60_000;
    if (matchesWallClock(parsed, candidate)) return new Date(candidate);
  }
  return null;
}
