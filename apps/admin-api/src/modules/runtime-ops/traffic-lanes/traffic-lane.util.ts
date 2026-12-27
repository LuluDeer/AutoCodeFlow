import type { Request } from "express";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  DEFAULT_SNAPSHOT_REASON_MAX_LENGTH,
  MAX_IDENTIFIER_LENGTH,
  MAX_ROUTE_PATTERN_LENGTH,
  TRAFFIC_LANES,
  type TrafficLane,
  type TrafficLaneStats,
} from "./traffic-lane.types";

/**
 * 控制面保留通道路由前缀（永不削峰，保障鉴权/健康探针/审批/急停/运维排障与执行器关键控制链路始终可达）。
 */
export const CONTROL_LANE_PREFIXES: readonly string[] = [
  "/auth",
  "/health",
  "/approvals",
  "/approval-center",
  "/kill-switch",
  "/agent/kill-switch",
  "/runtime-ops",
  "/executors/pull",
  "/executors/heartbeat",
  "/executors/register",
];

/**
 * 挂载在控制面前缀下但实际属于高开销批量导出的路由例外（需先于通用 `/health` 命中 `background_data`）。
 */
const BACKGROUND_DATA_OVERRIDE_PREFIXES: readonly string[] = [
  "/health/diagnostic-bundle",
];

/**
 * 交互式主链路通道路由前缀（高并发配额，与后台大查询严格隔离）。
 */
export const INTERACTIVE_LANE_PREFIXES: readonly string[] = [
  "/workbench",
  "/agent/sessions",
  "/agent-plan",
  "/agent/goal-controller",
  "/roundtables",
  "/v1/messages",
  "/v1/chat",
];

/**
 * 后台数据/报表/导出通道路由前缀（严格并发硬顶，饱和时 429 + Retry-After 主动削峰）。
 */
export const BACKGROUND_DATA_LANE_PREFIXES: readonly string[] = [
  "/audit",
  "/executions",
  "/cost-attribution",
  "/evals",
  "/activity-replay",
  "/compliance-export",
  "/diagnostic-bundle",
  "/kb-watch",
  "/export",
];

const CONTROL_NESTED_SEGMENTS: ReadonlySet<string> = new Set(["kill-switch"]);

const BACKGROUND_DATA_NESTED_SEGMENTS: ReadonlySet<string> = new Set([
  "compliance-export",
  "diagnostic-bundle",
  "activity-replay",
  "export",
]);

const UUID_SEGMENT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS_SEGMENT_RE = /^\d+$/;
const ROUTE_PARAM_SEGMENT_RE = /^:[A-Za-z0-9_]{1,48}$/;
const OPAQUE_TOKEN_SEGMENT_RE = /^[A-Za-z0-9._~-]{32,}$/;
const VERSION_PREFIX_RE = /^\/v\d+(?=\/|$)/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

/** HTTP 方法归一化为大写 ASCII 动词，缺失时回落 `"UNKNOWN"`。 */
export function normalizeHttpMethod(method: unknown): string {
  if (typeof method !== "string") return "UNKNOWN";
  const cleaned = method
    .replace(CONTROL_CHARS_RE, "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 16) : "UNKNOWN";
}

/** 提取纯 pathname（剥离 query 与 fragment、折叠多斜杠、去尾部斜杠）。 */
export function normalizePathForClassification(rawPath: unknown): string {
  if (typeof rawPath !== "string") return "/";
  const withoutQuery = rawPath.split("?")[0]?.split("#")[0] ?? "";
  const cleaned = withoutQuery
    .replace(CONTROL_CHARS_RE, "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
  if (!cleaned || cleaned === "/") return "/";
  const withLeadingSlash = cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
  const withoutTrailing =
    withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")
      ? withLeadingSlash.slice(0, -1)
      : withLeadingSlash;
  return withoutTrailing.toLowerCase();
}

function stripLeadingApiPrefix(pathname: string): string {
  if (pathname === "/api") return "/";
  if (pathname.startsWith("/api/")) {
    return pathname.slice(4) || "/";
  }
  return pathname;
}

function matchesSegmentPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function hasAnySegment(
  pathname: string,
  segments: ReadonlySet<string>,
): boolean {
  const parts = pathname.split("/");
  for (const part of parts) {
    if (part.length > 0 && segments.has(part)) {
      return true;
    }
  }
  return false;
}

function buildClassificationCandidates(rawPath: string): string[] {
  const normalized = stripLeadingApiPrefix(
    normalizePathForClassification(rawPath),
  );
  const candidates = [normalized];
  if (
    VERSION_PREFIX_RE.test(normalized) &&
    !matchesSegmentPrefix(normalized, "/v1/messages") &&
    !matchesSegmentPrefix(normalized, "/v1/chat")
  ) {
    const versionStripped = normalized.replace(VERSION_PREFIX_RE, "") || "/";
    if (versionStripped !== normalized) {
      candidates.push(versionStripped);
    }
  }
  return candidates;
}

/**
 * 纯函数路由优先级通道分类器：将任意 HTTP 请求精确归类至三级隔离通道。
 *
 * 优先级顺序：
 * 0. 显式重型导出子路由例外：`/health/diagnostic-bundle` → `background_data`（先于通用 `/health`）
 * 1. `control`：机器关键执行器链路（`POST /executions/callback`、`/executors/pull`、
 *    `/executors/heartbeat`、`/executors/register`，先于通用 `/executions`）以及
 *    `/auth`, `/health`, `/approvals`, `/approval-center`, `/kill-switch`, `/runtime-ops`
 *    （含嵌套 `/agent/kill-switch`，控制面始终优先，永不因后台流量过载而被削峰）
 * 2. `background_data`：`/audit`, `/executions`, `/cost-attribution`, `/evals`, `/activity-replay`,
 *    `/compliance-export`, `/diagnostic-bundle`, `/kb-watch`, `/export`
 *    （含嵌套导出口径如 `/audit/compliance-export`、`/employees/:id/activity-replay`）
 * 3. `interactive`：`/workbench`, `/agent/sessions`, `/agent-plan`, `/agent/goal-controller`,
 *    `/roundtables`, `/v1/messages`, `/v1/chat` 及其他常规交互式工作台路由。
 */
export function classifyTrafficLane(method: string, path: string): TrafficLane {
  const normalizedMethod = normalizeHttpMethod(method);
  const candidates = buildClassificationCandidates(path);

  // 0. Heavy diagnostic export under /health MUST route to background_data before /health -> control.
  for (const candidate of candidates) {
    if (
      BACKGROUND_DATA_OVERRIDE_PREFIXES.some((prefix) =>
        matchesSegmentPrefix(candidate, prefix),
      )
    ) {
      return "background_data";
    }
  }

  // 1. Control lane takes strict precedence (including machine-critical executor endpoints
  //    before generic /executions -> background_data).
  for (const candidate of candidates) {
    if (
      (normalizedMethod === "POST" &&
        matchesSegmentPrefix(candidate, "/executions/callback")) ||
      CONTROL_LANE_PREFIXES.some((prefix) =>
        matchesSegmentPrefix(candidate, prefix),
      ) ||
      hasAnySegment(candidate, CONTROL_NESTED_SEGMENTS)
    ) {
      return "control";
    }
  }

  // 2. Background heavy data / reporting / export lane.
  for (const candidate of candidates) {
    if (
      BACKGROUND_DATA_LANE_PREFIXES.some((prefix) =>
        matchesSegmentPrefix(candidate, prefix),
      ) ||
      hasAnySegment(candidate, BACKGROUND_DATA_NESTED_SEGMENTS)
    ) {
      return "background_data";
    }
  }

  // 3. Explicit interactive lane prefixes & safe interactive default.
  for (const candidate of candidates) {
    if (
      INTERACTIVE_LANE_PREFIXES.some((prefix) =>
        matchesSegmentPrefix(candidate, prefix),
      )
    ) {
      return "interactive";
    }
  }

  return "interactive";
}

/**
 * 脱敏并归一化路由模板：
 * - 强制剥离 query string 与 fragment（防止 `?ticket=` / `?token=` / `?api_key=` 泄露）；
 * - 保留 Express 参数占位符（`:id` / `:sessionId`）；
 * - 折叠 UUID / 纯数字 ID / 长不透明令牌，并经 `sanitizeSecrets` 兜底脱敏；
 * - 限制最大长度为 160 字符。
 */
export function sanitizeRoutePattern(rawRoute: unknown): string {
  if (typeof rawRoute !== "string") return "/unmatched";
  const withoutQuery = rawRoute.split("?")[0]?.split("#")[0] ?? "";
  const cleaned = withoutQuery
    .replace(CONTROL_CHARS_RE, "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
  if (!cleaned) return "/unmatched";

  const rawSegments = cleaned.split("/").filter((seg) => seg.length > 0);
  if (rawSegments.length === 0) return "/";

  const safeSegments = rawSegments.map((seg) => {
    if (seg.startsWith(":")) {
      return ROUTE_PARAM_SEGMENT_RE.test(seg) ? seg : ":param";
    }
    if (UUID_SEGMENT_RE.test(seg)) {
      return ":uuid";
    }
    if (DIGITS_SEGMENT_RE.test(seg)) {
      return ":id";
    }
    const secretChecked = sanitizeSecrets(seg);
    if (secretChecked !== seg) {
      return "[REDACTED]";
    }
    if (OPAQUE_TOKEN_SEGMENT_RE.test(seg)) {
      return ":token";
    }
    return seg;
  });

  const joined = `/${safeSegments.join("/")}`;
  return joined.length > MAX_ROUTE_PATTERN_LENGTH
    ? joined.slice(0, MAX_ROUTE_PATTERN_LENGTH)
    : joined;
}

/** 从 Express 请求提取不带 query/fragment 的原始路径，用于准确分类。 */
export function extractRawPathname(
  req: Pick<Request, "originalUrl" | "url" | "path" | "baseUrl" | "route">,
): string {
  const raw =
    typeof req.originalUrl === "string" && req.originalUrl.length > 0
      ? req.originalUrl
      : typeof req.url === "string" && req.url.length > 0
        ? req.url
        : typeof req.path === "string" && req.path.length > 0
          ? `${typeof req.baseUrl === "string" ? req.baseUrl : ""}${req.path}`
          : "/";
  return raw.split("?")[0]?.split("#")[0] || "/";
}

/**
 * 解析脱敏路由模板：优先使用 Express 匹配路由模板（`baseUrl + route.path`），
 * 未命中时退回到严格脱敏后的 pathname，绝不保留查询参数或敏感令牌。
 */
export function resolveExpressRoutePattern(
  req: Pick<Request, "originalUrl" | "url" | "path" | "baseUrl" | "route">,
): string {
  const routePath = req.route?.path;
  const template = Array.isArray(routePath) ? routePath[0] : routePath;
  if (typeof template === "string" && template.length > 0) {
    const base = typeof req.baseUrl === "string" ? req.baseUrl : "";
    return sanitizeRoutePattern(`${base}/${template}`);
  }
  return sanitizeRoutePattern(extractRawPathname(req));
}

/** 脱敏标量标识（reqId / userId），绝不泄露 JWT、API Key 或高熵凭据。 */
export function sanitizeIdentifier(
  value: unknown,
  maxLength: number = MAX_IDENTIFIER_LENGTH,
): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(Math.trunc(value)) : null;
  }
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARS_RE, "").trim();
  if (!cleaned) return null;
  const redacted = sanitizeSecrets(cleaned);
  if (redacted !== cleaned) {
    return "[REDACTED]";
  }
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/** 脱敏快照抓取原因（清理控制字符、脱敏密钥并截断至 200 字符）。 */
export function sanitizeSnapshotReason(reason: unknown): string {
  if (typeof reason !== "string") return "manual";
  const cleaned = reason
    .replace(CONTROL_CHARS_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "manual";
  return sanitizeSecrets(cleaned, {
    maxLength: DEFAULT_SNAPSHOT_REASON_MAX_LENGTH,
  });
}

function toSafeMetricValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : 0;
}

/**
 * 渲染 Prometheus 0.0.4 文本指标：
 * - `acf_traffic_lane_inflight{lane="..."}` (gauge)
 * - `acf_traffic_lane_overflow_total{lane="..."}` (counter)
 *
 * 三条通道按固定顺序全量输出（含 0 值基线），保障抓取侧 series 集合稳定。
 */
export function renderTrafficLanePrometheusMetrics(
  lanes: readonly TrafficLaneStats[],
): string {
  const byLane = new Map<TrafficLane, TrafficLaneStats>();
  for (const item of lanes) {
    byLane.set(item.lane, item);
  }

  const lines: string[] = [
    "# HELP acf_traffic_lane_inflight Current number of in-flight HTTP requests per traffic lane.",
    "# TYPE acf_traffic_lane_inflight gauge",
  ];
  for (const lane of TRAFFIC_LANES) {
    const val = toSafeMetricValue(byLane.get(lane)?.inFlight);
    lines.push(`acf_traffic_lane_inflight{lane="${lane}"} ${val}`);
  }

  lines.push(
    "# HELP acf_traffic_lane_overflow_total Total number of HTTP requests shed with 429 due to traffic lane saturation.",
    "# TYPE acf_traffic_lane_overflow_total counter",
  );
  for (const lane of TRAFFIC_LANES) {
    const val = toSafeMetricValue(byLane.get(lane)?.totalShed);
    lines.push(`acf_traffic_lane_overflow_total{lane="${lane}"} ${val}`);
  }

  return `${lines.join("\n")}\n`;
}
