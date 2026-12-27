import { createHash } from "node:crypto";

import * as nodeCron from "node-cron";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { sanitizeLogText } from "../../common/utils/execution-summary.util";
import { RuntimeSecretScrubber } from "../../common/utils/runtime-secret-scrubber.util";
import { CHANNEL_ROUTE_PLATFORMS } from "../im-identity/entities/channel-route-rule.entity";
import { redactUrlForLog } from "../notification/channels/log-safe-url.util";
import {
  isCron5FieldInBounds,
  normalizeCron5Field,
} from "../task/cron-normalize.util";
import { isValidTimeZone } from "../task/maintenance-window.util";
import {
  BRIEFING_DEFAULT_TIMEZONE,
  type BriefingDeliveryChannel,
  type BriefingDigestKind,
} from "./entities/briefing-schedule.entity";

const MS_PER_MINUTE = 60_000;
/** 4 年扫描上限（覆盖闰年 2 月 29 日）。 */
const MAX_CRON_SCAN_MINUTES = 4 * 366 * 24 * 60;
const NUMERIC_FIELD_RE = /^[\d*,\-/]+$/;
const FIELD_PART_RE = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/;

const WEEKDAY_TO_NUMBER: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const ZONE_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat | null>();
const ZONE_FORMATTER_CACHE_MAX = 64;

const EMAIL_RE =
  /^[^\s@,;<>()[\]\\]+@[^\s@,;<>()[\]\\]+\.[^\s@,;<>()[\]\\]{2,}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

const SECRET_QUERY_KEY_RE =
  /(?:pass|passwd|password|secret|token|key|sign|sig|auth|bearer|cred|code|jwt|session)/i;
const HOOK_PREFIX_SEGMENT_RE =
  /^(?:hook|hooks|webhook|webhooks|bot|robot|send|incoming)$/i;
const HIGH_ENTROPY_SEGMENT_RE = /^[A-Za-z0-9_-]{24,}$/;

const CHANNEL_PLATFORM_SET: ReadonlySet<string> = new Set<string>(
  CHANNEL_ROUTE_PLATFORMS,
);

// ── Cron 解析与时区感知的下一次运行时刻计算 ────────────────────────────────

export interface ParsedBriefingCron {
  canonical: string;
  minute: Set<number>;
  sortedMinutes: number[];
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  domAll: boolean;
  dowAll: boolean;
}

interface WallClockWithOffset {
  month: number;
  dayOfMonth: number;
  dayOfWeek: number;
  hour: number;
  minute: number;
  offsetMinutes: number;
}

interface HourWallSegment {
  epochMinStart: number;
  epochMinEnd: number;
  month: number;
  dayOfMonth: number;
  dayOfWeek: number;
  hour: number;
  wallMinuteStart: number;
}

function parseFieldSet(
  raw: string,
  min: number,
  max: number,
): Set<number> | null {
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
      hi =
        m[2] !== undefined ? parseInt(m[2], 10) : m[3] !== undefined ? max : lo;
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
      if (lo < min || hi > max || lo > hi) return null;
    }
    for (let v = lo; v <= hi; v += step) {
      out.add(v);
    }
  }
  return out.size > 0 ? out : null;
}

/**
 * 严格解析标准 5 字段纯数字 Cron（分 时 日 月 周），与全仓任务调度及维护窗口保持同一口径：
 * - 拒绝非 5 字段、昵称（`@daily`）、倒序范围（`12-5`）、越界值、步进 0 及不可能日期（如 2 月 31 日）；
 * - 将裸 `n/step` 规范化为 `n-max/step`；
 * - 将周日 `7` 归一化为 `0`。
 */
export function parseBriefingCron(expr: unknown): ParsedBriefingCron | null {
  if (typeof expr !== "string") return null;
  const trimmed = expr.trim();
  if (!trimmed) return null;
  const rawFields = trimmed.split(/\s+/);
  if (rawFields.length !== 5) return null;
  if (!rawFields.every((f) => NUMERIC_FIELD_RE.test(f))) return null;

  const canonical = normalizeCron5Field(trimmed);
  if (
    canonical === null ||
    !isCron5FieldInBounds(canonical) ||
    !nodeCron.validate(canonical)
  ) {
    return null;
  }

  const fields = canonical.split(" ");
  if (fields.length !== 5) return null;

  const minute = parseFieldSet(fields[0], 0, 59);
  const hour = parseFieldSet(fields[1], 0, 23);
  const dayOfMonth = parseFieldSet(fields[2], 1, 31);
  const month = parseFieldSet(fields[3], 1, 12);
  const dayOfWeek = parseFieldSet(fields[4], 0, 7);
  if (!minute || !hour || !dayOfMonth || !month || !dayOfWeek) return null;

  if (dayOfWeek.has(7)) {
    dayOfWeek.add(0);
    dayOfWeek.delete(7);
  }

  // 检查“不可能日期”组合：例如指定了仅 2 月但最小日期 > 29，或仅 4/6/9/11 月且最小日期 = 31。
  if (!hasAnyReachableCalendarDay(month, dayOfMonth)) {
    return null;
  }

  return {
    canonical,
    minute,
    sortedMinutes: [...minute].sort((a, b) => a - b),
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    domAll: fields[2] === "*",
    dowAll: fields[4] === "*",
  };
}

function maxDaysInMonth(month: number): number {
  if (month === 2) return 29; // 允许闰年 2 月 29 日
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function hasAnyReachableCalendarDay(
  months: Set<number>,
  daysOfMonth: Set<number>,
): boolean {
  for (const m of months) {
    const cap = maxDaysInMonth(m);
    for (const d of daysOfMonth) {
      if (d <= cap) return true;
    }
  }
  return false;
}

/** 严格校验 IANA 时区名（拒绝空串、伪时区与带控制字符的输入）。 */
export function isValidBriefingTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string") return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64 || CONTROL_CHARS_RE.test(trimmed)) {
    return false;
  }
  return isValidTimeZone(trimmed);
}

function getZoneFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const key = timeZone.trim();
  if (!key || key === "UTC" || key === "Etc/UTC") return null;
  if (ZONE_FORMATTER_CACHE.has(key)) {
    return ZONE_FORMATTER_CACHE.get(key) ?? null;
  }
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: key,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
  } catch {
    fmt = null;
  }
  if (ZONE_FORMATTER_CACHE.size >= ZONE_FORMATTER_CACHE_MAX) {
    ZONE_FORMATTER_CACHE.clear();
  }
  ZONE_FORMATTER_CACHE.set(key, fmt);
  return fmt;
}

function extractWallClockWithOffset(
  epochMin: number,
  zoneFmt: Intl.DateTimeFormat | null,
): WallClockWithOffset {
  const d = new Date(epochMin * MS_PER_MINUTE);
  if (!zoneFmt) {
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const dayOfMonth = d.getUTCDate();
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    const dayOfWeek = d.getUTCDay();
    const wallUtcMin = Math.floor(
      Date.UTC(year, month - 1, dayOfMonth, hour, minute) / MS_PER_MINUTE,
    );
    return {
      month,
      dayOfMonth,
      dayOfWeek,
      hour,
      minute,
      offsetMinutes: wallUtcMin - epochMin,
    };
  }

  let year = 1970;
  let month = 1;
  let dayOfMonth = 1;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;
  for (const p of zoneFmt.formatToParts(d)) {
    switch (p.type) {
      case "year":
        year = Number(p.value);
        break;
      case "month":
        month = Number(p.value);
        break;
      case "day":
        dayOfMonth = Number(p.value);
        break;
      case "hour": {
        const h = Number(p.value);
        hour = h === 24 ? 0 : h;
        break;
      }
      case "minute":
        minute = Number(p.value);
        break;
      case "weekday":
        dayOfWeek = WEEKDAY_TO_NUMBER[p.value] ?? 0;
        break;
    }
  }
  const wallUtcMin = Math.floor(
    Date.UTC(year, month - 1, dayOfMonth, hour, minute) / MS_PER_MINUTE,
  );
  return {
    month,
    dayOfMonth,
    dayOfWeek,
    hour,
    minute,
    offsetMinutes: wallUtcMin - epochMin,
  };
}

function matchesCronDay(
  parsed: ParsedBriefingCron,
  dayOfMonth: number,
  dayOfWeek: number,
): boolean {
  const domHit = parsed.dayOfMonth.has(dayOfMonth);
  const dowHit = parsed.dayOfWeek.has(dayOfWeek);
  if (parsed.domAll && parsed.dowAll) return true;
  if (parsed.domAll) return dowHit;
  if (parsed.dowAll) return domHit;
  return domHit && dowHit;
}

function matchesWallClock(
  parsed: ParsedBriefingCron,
  w: Pick<
    WallClockWithOffset,
    "month" | "dayOfMonth" | "dayOfWeek" | "hour" | "minute"
  >,
): boolean {
  if (!parsed.minute.has(w.minute)) return false;
  if (!parsed.hour.has(w.hour)) return false;
  if (!parsed.month.has(w.month)) return false;
  return matchesCronDay(parsed, w.dayOfMonth, w.dayOfWeek);
}

/** 判定给定 UTC 时刻（按分钟截断）是否在目标时区命中 Cron 表达式。 */
export function matchesBriefingCronAt(
  cronExpr: string,
  timeZone: string | null | undefined,
  at: Date,
): boolean {
  const parsed = parseBriefingCron(cronExpr);
  if (!parsed) return false;
  const tz = (timeZone ?? BRIEFING_DEFAULT_TIMEZONE).trim() || "UTC";
  if (!isValidBriefingTimezone(tz)) return false;
  const zoneFmt = getZoneFormatter(tz);
  const epochMin = Math.floor(at.getTime() / MS_PER_MINUTE);
  const wall = extractWallClockWithOffset(epochMin, zoneFmt);
  return matchesWallClock(parsed, wall);
}

/**
 * 计算 `from` 之后（严格大于 `from`，秒/毫秒归零）在目标 IANA 时区内的接下来 `count` 次触发时刻。
 *
 * 性能与夏令时正确性：
 * - 非 DST 切换小时每小时仅调用 2 次 `Intl.DateTimeFormat.formatToParts`，不匹配的小时整段 O(1) 跳过；
 * - DST 偏移变化小时自动回退为逐分钟精确判定，杜绝跳时误命中或回拨漏触发；
 * - 扫描上限 4 年（覆盖闰年 2 月 29 日），非法 Cron/时区返回空数组。
 */
export function computeNextBriefingRuns(
  cronExpr: string,
  timeZone: string | null | undefined,
  from: Date = new Date(),
  count = 1,
): Date[] {
  if (!Number.isInteger(count) || count <= 0) return [];
  const parsed = parseBriefingCron(cronExpr);
  if (!parsed) return [];
  const tz = (timeZone ?? BRIEFING_DEFAULT_TIMEZONE).trim() || "UTC";
  if (!isValidBriefingTimezone(tz)) return [];

  const zoneFmt = getZoneFormatter(tz);
  const startMin = Math.floor(from.getTime() / MS_PER_MINUTE) + 1;
  const endMin = startMin + MAX_CRON_SCAN_MINUTES - 1;
  const results: Date[] = [];

  for (let cur = startMin; cur <= endMin && results.length < count;) {
    const chunkEnd = Math.min(cur + 59, endMin);
    const startWall = extractWallClockWithOffset(cur, zoneFmt);
    const afterWall = extractWallClockWithOffset(chunkEnd + 1, zoneFmt);

    if (startWall.offsetMinutes === afterWall.offsetMinutes) {
      const segs: HourWallSegment[] = [];
      const seg1Len = Math.min(chunkEnd - cur + 1, 60 - startWall.minute);
      const seg1End = cur + seg1Len - 1;
      segs.push({
        epochMinStart: cur,
        epochMinEnd: seg1End,
        month: startWall.month,
        dayOfMonth: startWall.dayOfMonth,
        dayOfWeek: startWall.dayOfWeek,
        hour: startWall.hour,
        wallMinuteStart: startWall.minute,
      });

      if (seg1End < chunkEnd) {
        const seg2Start = seg1End + 1;
        const shifted = new Date(
          (seg2Start + startWall.offsetMinutes) * MS_PER_MINUTE,
        );
        segs.push({
          epochMinStart: seg2Start,
          epochMinEnd: chunkEnd,
          month: shifted.getUTCMonth() + 1,
          dayOfMonth: shifted.getUTCDate(),
          dayOfWeek: shifted.getUTCDay(),
          hour: shifted.getUTCHours(),
          wallMinuteStart: shifted.getUTCMinutes(),
        });
      }

      for (const seg of segs) {
        if (results.length >= count) break;
        if (!parsed.month.has(seg.month)) continue;
        if (!parsed.hour.has(seg.hour)) continue;
        if (!matchesCronDay(parsed, seg.dayOfMonth, seg.dayOfWeek)) continue;

        const segLen = seg.epochMinEnd - seg.epochMinStart + 1;
        const wallMinEnd = seg.wallMinuteStart + segLen - 1;
        for (const targetMin of parsed.sortedMinutes) {
          if (targetMin < seg.wallMinuteStart) continue;
          if (targetMin > wallMinEnd) break;
          const hitEpochMin =
            seg.epochMinStart + (targetMin - seg.wallMinuteStart);
          results.push(new Date(hitEpochMin * MS_PER_MINUTE));
          if (results.length >= count) break;
        }
      }
    } else {
      // DST 切换小时：逐分钟精确匹配
      for (let m = cur; m <= chunkEnd && results.length < count; m += 1) {
        const wall = extractWallClockWithOffset(m, zoneFmt);
        if (matchesWallClock(parsed, wall)) {
          results.push(new Date(m * MS_PER_MINUTE));
        }
      }
    }

    cur = chunkEnd + 1;
  }

  return results;
}

/** 计算下一次预计触发时刻；非法表达式或 4 年内无匹配返回 `null`。 */
export function computeNextBriefingRun(
  cronExpr: string,
  timeZone: string | null | undefined,
  from: Date = new Date(),
): Date | null {
  return computeNextBriefingRuns(cronExpr, timeZone, from, 1)[0] ?? null;
}

// ── 投递目标校验与凭据脱敏 ──────────────────────────────────────────────────

export interface RedactedTargetResult {
  masked: string;
  wasMasked: boolean;
}

/**
 * 脱敏投递目标，确保 Webhook 凭据、查询参数密钥、路径高熵令牌与内嵌 Token 永不回传或落日志。
 */
export function redactDeliveryTarget(
  channel: BriefingDeliveryChannel,
  rawTarget: string | null | undefined,
): RedactedTargetResult {
  const scrubber = new RuntimeSecretScrubber();
  const raw = typeof rawTarget === "string" ? rawTarget.trim() : "";
  if (!raw) return { masked: "", wasMasked: false };

  let result = raw;
  if (channel === "webhook") {
    result = redactWebhookUrl(raw, scrubber);
  } else {
    result = scrubber.scrub(sanitizeLogText(redactUrlForLog(raw)));
  }

  return {
    masked: result,
    wasMasked: result !== raw,
  };
}

function redactWebhookUrl(
  rawUrl: string,
  scrubber: RuntimeSecretScrubber,
): string {
  try {
    const parsed = new URL(rawUrl);
    const hasUserinfo = Boolean(parsed.username || parsed.password);
    const authPrefix = hasUserinfo ? "[redacted]@" : "";

    // 1. 掩码敏感路径段（Slack /services/T/B/tok、Discord /api/webhooks/id/tok、/hook/<tok> 及高熵令牌段）
    const rawSegments = parsed.pathname.split("/");
    const maskedSegments = rawSegments.map((seg, idx) => {
      if (!seg) return seg;
      const prev = idx > 0 ? rawSegments[idx - 1] : "";
      const prev2 = idx > 1 ? rawSegments[idx - 2] : "";
      const prev3 = idx > 2 ? rawSegments[idx - 3] : "";

      // Slack incoming webhook: /services/T.../B.../<secret>
      if (prev3.toLowerCase() === "services" && seg.length >= 8) {
        return "***";
      }
      // Discord / webhook id + token: /webhooks/<id>/<token>
      if (
        (prev2.toLowerCase() === "webhooks" ||
          prev2.toLowerCase() === "webhook") &&
        /^\d+$/.test(prev) &&
        seg.length >= 8
      ) {
        return "***";
      }
      // 通用 /hook/<token>、/hooks/<token>、/bot/<token> 等末段令牌
      if (HOOK_PREFIX_SEGMENT_RE.test(prev) && seg.length >= 12) {
        return "***";
      }
      // 高熵长段（>= 24 字符且包含字母与数字，或纯十六进制 UUID/Token，跳过标准业务词）
      if (
        HIGH_ENTROPY_SEGMENT_RE.test(seg) &&
        /[A-Za-z]/.test(seg) &&
        /\d/.test(seg)
      ) {
        return "***";
      }
      return scrubber.scrub(seg);
    });
    const maskedPath = maskedSegments.join("/");

    // 2. 掩码敏感查询参数（保留非敏感业务参数便于排障，并对非敏感参数值做二次密钥擦除）
    const queryPairs: string[] = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      if (SECRET_QUERY_KEY_RE.test(k) || HIGH_ENTROPY_SEGMENT_RE.test(v)) {
        queryPairs.push(`${encodeURIComponent(k)}=***`);
      } else {
        const scrubbedVal = scrubber.scrub(v);
        queryPairs.push(
          `${encodeURIComponent(k)}=${scrubbedVal === v ? encodeURIComponent(v) : "***"}`,
        );
      }
    }
    const queryStr = queryPairs.length > 0 ? `?${queryPairs.join("&")}` : "";
    const hashStr = parsed.hash ? "#***" : "";
    return `${parsed.protocol}//${authPrefix}${parsed.host}${maskedPath}${queryStr}${hashStr}`;
  } catch {
    return scrubber.scrub(redactUrlForLog(rawUrl));
  }
}

/** 计算投递目标短哈希（12 位 hex），供审计落证改向比对而不暴露明文 URL。 */
export function hashDeliveryTarget(rawTarget: string): string {
  return createHash("sha256").update(rawTarget).digest("hex").slice(0, 12);
}

/** 校验非 Webhook 渠道的投递目标格式，返回规范化目标或错误说明。 */
export function validateNonWebhookTarget(
  channel: Exclude<BriefingDeliveryChannel, "webhook">,
  rawTarget: string,
): { ok: true; normalized: string } | { ok: false; reason: string } {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    return { ok: false, reason: "deliveryTarget 不能为空" };
  }
  if (trimmed.length > 512) {
    return { ok: false, reason: "deliveryTarget 长度不能超过 512 个字符" };
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    return { ok: false, reason: "deliveryTarget 不允许包含控制字符" };
  }

  if (channel === "inbox") {
    if (trimmed === "admins" || trimmed === "self") {
      return { ok: true, normalized: trimmed };
    }
    const single = /^user:(\d+)$/.exec(trimmed);
    if (single) {
      const id = Number(single[1]);
      if (Number.isSafeInteger(id) && id > 0) {
        return { ok: true, normalized: `user:${id}` };
      }
      return { ok: false, reason: "inbox 用户编号必须是正整数" };
    }
    const multi = /^users:(\d+(?:,\d+)*)$/.exec(trimmed);
    if (multi) {
      const ids = Array.from(
        new Set(
          multi[1]
            .split(",")
            .map((v) => Number(v))
            .filter((v) => Number.isSafeInteger(v) && v > 0),
        ),
      );
      if (ids.length === 0 || ids.length > 50) {
        return {
          ok: false,
          reason: "inbox users:<ids> 需提供 1–50 个有效正整数用户编号",
        };
      }
      return { ok: true, normalized: `users:${ids.join(",")}` };
    }
    return {
      ok: false,
      reason: "inbox 目标仅支持 admins、self、user:<正整数> 或 users:<id1,id2>",
    };
  }

  if (channel === "email") {
    const parts = trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0 || parts.length > 20) {
      return { ok: false, reason: "email 目标需包含 1–20 个有效邮箱地址" };
    }
    for (const addr of parts) {
      if (!EMAIL_RE.test(addr)) {
        return { ok: false, reason: `邮箱地址格式无效：${addr}` };
      }
    }
    return { ok: true, normalized: parts.join(",") };
  }

  // im_route: 支持路由规则 UUID、`<platform>:<externalChatId>` 或 `<platform>`
  if (isUuidShape(trimmed)) {
    return { ok: true, normalized: trimmed };
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0) {
    const platform = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const chatId = trimmed.slice(colonIdx + 1).trim();
    if (!CHANNEL_PLATFORM_SET.has(platform)) {
      return {
        ok: false,
        reason: `不支持的 IM 路由平台 "${platform}"（允许：${CHANNEL_ROUTE_PLATFORMS.join(", ")}）`,
      };
    }
    if (!chatId || chatId.length > 160) {
      return { ok: false, reason: "IM 会话/群聊标识长度需在 1–160 之间" };
    }
    return { ok: true, normalized: `${platform}:${chatId}` };
  }

  const lower = trimmed.toLowerCase();
  if (CHANNEL_PLATFORM_SET.has(lower)) {
    return { ok: true, normalized: lower };
  }
  return {
    ok: false,
    reason: `im_route 目标需为路由规则 UUID、"<platform>:<chatId>" 或平台名（${CHANNEL_ROUTE_PLATFORMS.join(", ")}）`,
  };
}

// ── 文本安全与格式化辅助 ────────────────────────────────────────────────────

export function scrubDigestText(
  raw: string | null | undefined,
  maxLen = 180,
): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = sanitizeLogText(raw).trim();
  if (!cleaned) return null;
  const scrubber = new RuntimeSecretScrubber();
  const scrubbed = scrubber.scrub(cleaned);
  if (scrubbed.length <= maxLen) return scrubbed;
  return `${scrubbed.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function escapeMarkdownCell(raw: string): string {
  return raw.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

// ── 四类主动简报的输入快照与纯函数渲染器 ────────────────────────────────────

export interface OpsBriefingDigestData {
  executions: {
    total: number;
    succeeded: number;
    failed: number;
    timeout: number;
    running: number;
  };
  approvals: {
    pendingCount: number;
    oldestPendingMinutes: number | null;
  };
  sessions: {
    totalInWindow: number;
    runningCount: number;
    waitingInputCount: number;
    failedCount: number;
    budgetExceededCount: number;
  };
  triggers: {
    totalRuns: number;
    succeededRuns: number;
    failedRuns: number;
    skippedRuns: number;
  };
  degradedSections: string[];
}

export interface CostAnomalyModelItem {
  providerId: string;
  model: string;
  calls: number;
  failedCalls: number;
  quotaRejectedCalls: number;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  totalTokens: number;
}

export interface CostAnomalyDigestData {
  currentWindow: {
    totalCalls: number;
    failedCalls: number;
    quotaRejectedCalls: number;
    tokensIn: number;
    tokensOut: number;
    cachedTokens: number;
    totalTokens: number;
    avgLatencyMs: number;
    fallbackHopsTotal: number;
  };
  baselineWindow: {
    totalCalls: number;
    totalTokens: number;
  };
  budgetBreachedSessions: number;
  topModels: CostAnomalyModelItem[];
  degradedSections: string[];
}

export interface FailureParetoTaskItem {
  taskId: string;
  taskName: string;
  failCount: number;
  lastError: string | null;
}

export interface FailureParetoReasonItem {
  reason: string;
  count: number;
}

export interface FailureParetoDigestData {
  executionOverview: {
    total: number;
    failed: number;
  };
  topFailingTasks: FailureParetoTaskItem[];
  failureReasons: FailureParetoReasonItem[];
  failingSessions: {
    failedCount: number;
    budgetExceededCount: number;
  };
  degradedSections: string[];
}

export interface DutyFailingTriggerItem {
  triggerId: string;
  employeeId: string;
  status: string;
  summary: string | null;
}

export interface DutyPendingToolItem {
  toolName: string;
  pendingCount: number;
}

export interface DutySummaryDigestData {
  triggerRuns: {
    total: number;
    succeeded: number;
    failed: number;
    skipped: number;
    running: number;
    avgDurationMs: number;
  };
  topFailingTriggers: DutyFailingTriggerItem[];
  approvals: {
    pendingCount: number;
    oldestPendingMinutes: number | null;
    topPendingTools: DutyPendingToolItem[];
  };
  dutySessions: {
    totalInWindow: number;
    runningCount: number;
    waitingInputCount: number;
    succeededCount: number;
    failedCount: number;
  };
  degradedSections: string[];
}

export interface RenderedBriefingDigest {
  digestKind: BriefingDigestKind;
  windowHours: number;
  hasAnomalies: boolean;
  anomalyReasons: string[];
  headline: string;
  markdown: string;
  metrics: Record<string, unknown>;
  degradedSections: string[];
  generatedAt: string;
}

interface RenderMeta {
  scheduleName: string;
  windowHours: number;
  projectId: string | null;
  generatedAt: string;
}

function appendDegradedNote(lines: string[], degradedSections: string[]): void {
  if (degradedSections.length === 0) return;
  lines.push("");
  lines.push(`> Degraded sections (fail-open): ${degradedSections.join(", ")}`);
}

/** 渲染 `ops_briefing`：平台自动化运行态综合简报。 */
export function renderOpsBriefingDigest(
  data: OpsBriefingDigestData,
  meta: RenderMeta,
): RenderedBriefingDigest {
  const anomalyReasons: string[] = [];
  const totalFailedExecs = data.executions.failed;
  const successRate =
    data.executions.total > 0
      ? roundPct(data.executions.succeeded, data.executions.total)
      : 100;

  if (totalFailedExecs > 0) {
    anomalyReasons.push(`task_executions_failed:${totalFailedExecs}`);
  }
  if (data.approvals.pendingCount > 0) {
    anomalyReasons.push(`pending_approvals:${data.approvals.pendingCount}`);
  }
  if (data.sessions.failedCount > 0) {
    anomalyReasons.push(`agent_sessions_failed:${data.sessions.failedCount}`);
  }
  if (data.triggers.failedRuns > 0) {
    anomalyReasons.push(`duty_triggers_failed:${data.triggers.failedRuns}`);
  }

  const hasAnomalies = anomalyReasons.length > 0;
  const headline = hasAnomalies
    ? `[Ops Briefing] ${meta.scheduleName} (${meta.windowHours}h): ${totalFailedExecs} failed execs, ${data.approvals.pendingCount} pending approvals, ${data.sessions.failedCount} failed sessions`
    : `[Ops Briefing] ${meta.scheduleName} (${meta.windowHours}h): All operational signals nominal (${data.executions.total} execs, ${successRate}% success)`;

  const lines: string[] = [
    `# Operational Briefing — ${meta.scheduleName}`,
    "",
    `- **Window**: Last ${meta.windowHours}h | **Generated**: ${meta.generatedAt}${meta.projectId ? ` | **Project**: \`${meta.projectId}\`` : ""}`,
    `- **Status**: ${hasAnomalies ? `ANOMALIES DETECTED (${anomalyReasons.length})` : "HEALTHY (0 anomalies)"}`,
    "",
    "## Key Operational KPIs",
    "",
    "| Domain | Total | Succeeded | Failed / Alert | Active / Pending |",
    "| --- | ---: | ---: | ---: | ---: |",
    `| Task Executions | ${data.executions.total} | ${data.executions.succeeded} (${successRate}%) | ${totalFailedExecs} (${data.executions.timeout} timeout) | ${data.executions.running} running |`,
    `| Agent Sessions | ${data.sessions.totalInWindow} | - | ${data.sessions.failedCount} (${data.sessions.budgetExceededCount} budget) | ${data.sessions.runningCount} running / ${data.sessions.waitingInputCount} waiting |`,
    `| Duty Trigger Runs | ${data.triggers.totalRuns} | ${data.triggers.succeededRuns} | ${data.triggers.failedRuns} failed / ${data.triggers.skippedRuns} skipped | - |`,
    `| Agent Approvals | - | - | ${data.approvals.pendingCount} pending | oldest ${data.approvals.oldestPendingMinutes ?? 0}m |`,
  ];

  if (hasAnomalies) {
    lines.push("", "## Anomaly Signals", "");
    for (const reason of anomalyReasons) {
      lines.push(`- \`${reason}\``);
    }
  }
  appendDegradedNote(lines, data.degradedSections);

  return {
    digestKind: "ops_briefing",
    windowHours: meta.windowHours,
    hasAnomalies,
    anomalyReasons,
    headline,
    markdown: lines.join("\n"),
    metrics: {
      executions: { ...data.executions, successRate },
      approvals: data.approvals,
      sessions: data.sessions,
      triggers: data.triggers,
      anomalyReasons,
      degradedSections: data.degradedSections,
    },
    degradedSections: data.degradedSections,
    generatedAt: meta.generatedAt,
  };
}

/** 渲染 `cost_anomaly`：AI 消耗与成本异动归因简报。 */
export function renderCostAnomalyDigest(
  data: CostAnomalyDigestData,
  meta: RenderMeta,
): RenderedBriefingDigest {
  const cur = data.currentWindow;
  const base = data.baselineWindow;
  const anomalyReasons: string[] = [];

  const tokenSpikeRatio =
    base.totalTokens > 0
      ? Math.round((cur.totalTokens / base.totalTokens) * 100) / 100
      : null;
  const failedCallRate = roundPct(cur.failedCalls, cur.totalCalls);
  const cacheHitRate = roundPct(
    cur.cachedTokens,
    cur.tokensIn + cur.cachedTokens,
  );

  if (cur.quotaRejectedCalls > 0) {
    anomalyReasons.push(`quota_rejected_calls:${cur.quotaRejectedCalls}`);
  }
  if (data.budgetBreachedSessions > 0) {
    anomalyReasons.push(
      `budget_exceeded_sessions:${data.budgetBreachedSessions}`,
    );
  }
  if (cur.totalCalls >= 5 && failedCallRate >= 10) {
    anomalyReasons.push(`high_ai_failure_rate:${failedCallRate}%`);
  }
  if (tokenSpikeRatio !== null && tokenSpikeRatio >= 1.5) {
    anomalyReasons.push(`token_spike_ratio:${tokenSpikeRatio}x`);
  } else if (base.totalTokens === 0 && cur.totalTokens >= 500_000) {
    anomalyReasons.push(`high_new_token_volume:${cur.totalTokens}`);
  }

  const hasAnomalies = anomalyReasons.length > 0;
  const spikeText =
    tokenSpikeRatio !== null
      ? `${tokenSpikeRatio}x vs prior window`
      : "no prior baseline";
  const headline = hasAnomalies
    ? `[Cost Anomaly] ${meta.scheduleName} (${meta.windowHours}h): ${cur.totalTokens} tokens (${spikeText}), ${cur.quotaRejectedCalls} quota rejects, ${data.budgetBreachedSessions} budget breaches`
    : `[Cost Anomaly] ${meta.scheduleName} (${meta.windowHours}h): Spend nominal (${cur.totalCalls} calls, ${cur.totalTokens} tokens, ${spikeText})`;

  const lines: string[] = [
    `# AI Cost & Usage Anomaly Digest — ${meta.scheduleName}`,
    "",
    `- **Window**: Last ${meta.windowHours}h | **Generated**: ${meta.generatedAt}${meta.projectId ? ` | **Project**: \`${meta.projectId}\`` : ""}`,
    `- **Anomaly Status**: ${hasAnomalies ? `ANOMALY (${anomalyReasons.join(", ")})` : "NOMINAL"}`,
    "",
    "## Usage Summary",
    "",
    "| Metric | Current Window | Prior Baseline |",
    "| --- | ---: | ---: |",
    `| Total AI Calls | ${cur.totalCalls} | ${base.totalCalls} |`,
    `| Total Tokens (In + Out) | ${cur.totalTokens} (${cur.tokensIn} in / ${cur.tokensOut} out) | ${base.totalTokens} |`,
    `| Spike Ratio | ${tokenSpikeRatio !== null ? `${tokenSpikeRatio}x` : "N/A"} | 1.00x |`,
    `| Failed / Quota-Rejected Calls | ${cur.failedCalls} (${failedCallRate}%) / ${cur.quotaRejectedCalls} | - |`,
    `| Budget-Exceeded Sessions | ${data.budgetBreachedSessions} | - |`,
    `| Cache Hit Rate / Avg Latency | ${cacheHitRate}% / ${cur.avgLatencyMs}ms (fallback hops: ${cur.fallbackHopsTotal}) | - |`,
  ];

  if (data.topModels.length > 0) {
    lines.push(
      "",
      "## Top Token Consumers",
      "",
      "| Provider | Model | Calls | Failed | Quota Rejected | Total Tokens |",
      "| --- | --- | ---: | ---: | ---: | ---: |",
    );
    for (const m of data.topModels) {
      lines.push(
        `| ${escapeMarkdownCell(m.providerId)} | ${escapeMarkdownCell(m.model || "-")} | ${m.calls} | ${m.failedCalls} | ${m.quotaRejectedCalls} | ${m.totalTokens} |`,
      );
    }
  }
  appendDegradedNote(lines, data.degradedSections);

  return {
    digestKind: "cost_anomaly",
    windowHours: meta.windowHours,
    hasAnomalies,
    anomalyReasons,
    headline,
    markdown: lines.join("\n"),
    metrics: {
      currentWindow: {
        ...cur,
        failedCallRate,
        cacheHitRate,
      },
      baselineWindow: base,
      tokenSpikeRatio,
      budgetBreachedSessions: data.budgetBreachedSessions,
      topModels: data.topModels,
      anomalyReasons,
      degradedSections: data.degradedSections,
    },
    degradedSections: data.degradedSections,
    generatedAt: meta.generatedAt,
  };
}

/** 渲染 `failure_pareto`：失败帕累托（80/20 高频故障任务与成因分桶）简报。 */
export function renderFailureParetoDigest(
  data: FailureParetoDigestData,
  meta: RenderMeta,
): RenderedBriefingDigest {
  const totalFailed = data.executionOverview.failed;
  const failureRate = roundPct(totalFailed, data.executionOverview.total);
  const anomalyReasons: string[] = [];

  if (totalFailed > 0) {
    anomalyReasons.push(`task_failures:${totalFailed}`);
  }
  if (data.failingSessions.failedCount > 0) {
    anomalyReasons.push(`session_failures:${data.failingSessions.failedCount}`);
  }

  const hasAnomalies = anomalyReasons.length > 0;
  const topTask = data.topFailingTasks[0];
  const headline = hasAnomalies
    ? `[Failure Pareto] ${meta.scheduleName} (${meta.windowHours}h): ${totalFailed} failed execs (${failureRate}%)${topTask ? `, top offender "${topTask.taskName}" (${topTask.failCount}x)` : ""}`
    : `[Failure Pareto] ${meta.scheduleName} (${meta.windowHours}h): Zero execution or session failures across ${data.executionOverview.total} runs`;

  let cumulative = 0;
  const paretoTasks = data.topFailingTasks.map((t) => {
    const sharePct = roundPct(t.failCount, Math.max(totalFailed, 1));
    cumulative = Math.min(100, Math.round((cumulative + sharePct) * 10) / 10);
    return {
      ...t,
      sharePct,
      cumulativePct: cumulative,
    };
  });

  const reasonBuckets = data.failureReasons.map((r) => ({
    ...r,
    sharePct: roundPct(r.count, Math.max(totalFailed, 1)),
  }));

  const lines: string[] = [
    `# Failure Pareto Digest — ${meta.scheduleName}`,
    "",
    `- **Window**: Last ${meta.windowHours}h | **Generated**: ${meta.generatedAt}${meta.projectId ? ` | **Project**: \`${meta.projectId}\`` : ""}`,
    `- **Summary**: ${totalFailed}/${data.executionOverview.total} task executions failed (${failureRate}%), ${data.failingSessions.failedCount} failed agent sessions (${data.failingSessions.budgetExceededCount} budget exceeded)`,
  ];

  if (paretoTasks.length > 0) {
    lines.push(
      "",
      "## Top Failing Tasks (Pareto)",
      "",
      "| Task | Failures | Share | Cumulative | Last Error |",
      "| --- | ---: | ---: | ---: | --- |",
    );
    for (const t of paretoTasks) {
      lines.push(
        `| ${escapeMarkdownCell(t.taskName)} | ${t.failCount} | ${t.sharePct}% | ${t.cumulativePct}% | ${escapeMarkdownCell(t.lastError ?? "-")} |`,
      );
    }
  }

  if (reasonBuckets.length > 0) {
    lines.push(
      "",
      "## Failure Reason Distribution",
      "",
      "| Reason | Count | Share |",
      "| --- | ---: | ---: |",
    );
    for (const r of reasonBuckets) {
      lines.push(
        `| ${escapeMarkdownCell(r.reason)} | ${r.count} | ${r.sharePct}% |`,
      );
    }
  }
  appendDegradedNote(lines, data.degradedSections);

  return {
    digestKind: "failure_pareto",
    windowHours: meta.windowHours,
    hasAnomalies,
    anomalyReasons,
    headline,
    markdown: lines.join("\n"),
    metrics: {
      executionOverview: {
        ...data.executionOverview,
        failureRate,
      },
      topFailingTasks: paretoTasks,
      failureReasons: reasonBuckets,
      failingSessions: data.failingSessions,
      anomalyReasons,
      degradedSections: data.degradedSections,
    },
    degradedSections: data.degradedSections,
    generatedAt: meta.generatedAt,
  };
}

/** 渲染 `duty_summary`：数字员工值守运行、审批积压与值班会话汇总简报。 */
export function renderDutySummaryDigest(
  data: DutySummaryDigestData,
  meta: RenderMeta,
): RenderedBriefingDigest {
  const anomalyReasons: string[] = [];

  if (data.triggerRuns.failed > 0) {
    anomalyReasons.push(`duty_trigger_runs_failed:${data.triggerRuns.failed}`);
  }
  if (data.approvals.pendingCount > 0) {
    anomalyReasons.push(`pending_approvals:${data.approvals.pendingCount}`);
  }
  if (data.dutySessions.failedCount > 0) {
    anomalyReasons.push(
      `duty_sessions_failed:${data.dutySessions.failedCount}`,
    );
  }
  if (data.dutySessions.waitingInputCount > 0) {
    anomalyReasons.push(
      `duty_sessions_waiting:${data.dutySessions.waitingInputCount}`,
    );
  }

  const hasAnomalies = anomalyReasons.length > 0;
  const triggerSuccessRate =
    data.triggerRuns.total > 0
      ? roundPct(data.triggerRuns.succeeded, data.triggerRuns.total)
      : 100;
  const headline = hasAnomalies
    ? `[Duty Summary] ${meta.scheduleName} (${meta.windowHours}h): ${data.triggerRuns.failed} failed triggers, ${data.approvals.pendingCount} pending approvals, ${data.dutySessions.waitingInputCount} waiting sessions`
    : `[Duty Summary] ${meta.scheduleName} (${meta.windowHours}h): Duty watch clear (${data.triggerRuns.total} trigger runs, ${triggerSuccessRate}% succeeded, 0 pending approvals)`;

  const lines: string[] = [
    `# Duty Operations Summary — ${meta.scheduleName}`,
    "",
    `- **Window**: Last ${meta.windowHours}h | **Generated**: ${meta.generatedAt}${meta.projectId ? ` | **Project**: \`${meta.projectId}\`` : ""}`,
    `- **Duty Status**: ${hasAnomalies ? `ACTION REQUIRED (${anomalyReasons.join(", ")})` : "ALL CLEAR"}`,
    "",
    "## Duty Execution Metrics",
    "",
    "| Area | Total | Succeeded | Failed | Waiting / Pending |",
    "| --- | ---: | ---: | ---: | ---: |",
    `| Trigger Runs | ${data.triggerRuns.total} | ${data.triggerRuns.succeeded} (${triggerSuccessRate}%) | ${data.triggerRuns.failed} (${data.triggerRuns.skipped} skipped) | ${data.triggerRuns.running} running (avg ${data.triggerRuns.avgDurationMs}ms) |`,
    `| Duty Sessions | ${data.dutySessions.totalInWindow} | ${data.dutySessions.succeededCount} | ${data.dutySessions.failedCount} | ${data.dutySessions.runningCount} running / ${data.dutySessions.waitingInputCount} waiting |`,
    `| Pending Approvals | ${data.approvals.pendingCount} | - | - | oldest ${data.approvals.oldestPendingMinutes ?? 0}m |`,
  ];

  if (data.approvals.topPendingTools.length > 0) {
    lines.push(
      "",
      "## Pending Approvals by Tool",
      "",
      "| Tool | Pending Count |",
      "| --- | ---: |",
    );
    for (const tool of data.approvals.topPendingTools) {
      lines.push(
        `| ${escapeMarkdownCell(tool.toolName)} | ${tool.pendingCount} |`,
      );
    }
  }

  if (data.topFailingTriggers.length > 0) {
    lines.push(
      "",
      "## Recent Failing / Skipped Trigger Runs",
      "",
      "| Trigger ID | Employee ID | Status | Summary |",
      "| --- | --- | --- | --- |",
    );
    for (const tr of data.topFailingTriggers) {
      lines.push(
        `| \`${escapeMarkdownCell(tr.triggerId)}\` | \`${escapeMarkdownCell(tr.employeeId)}\` | ${escapeMarkdownCell(tr.status)} | ${escapeMarkdownCell(tr.summary ?? "-")} |`,
      );
    }
  }
  appendDegradedNote(lines, data.degradedSections);

  return {
    digestKind: "duty_summary",
    windowHours: meta.windowHours,
    hasAnomalies,
    anomalyReasons,
    headline,
    markdown: lines.join("\n"),
    metrics: {
      triggerRuns: { ...data.triggerRuns, successRate: triggerSuccessRate },
      topFailingTriggers: data.topFailingTriggers,
      approvals: data.approvals,
      dutySessions: data.dutySessions,
      anomalyReasons,
      degradedSections: data.degradedSections,
    },
    degradedSections: data.degradedSections,
    generatedAt: meta.generatedAt,
  };
}
