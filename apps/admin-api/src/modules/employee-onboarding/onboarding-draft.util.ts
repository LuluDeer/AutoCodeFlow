import { createHmac, timingSafeEqual } from "node:crypto";

import { isValidCron5Field } from "../personal-automations/personal-automation-schedule.cron";
import {
  ONBOARDING_DRAFT_TOKEN_TTL_MS,
  ONBOARDING_MAX_CAPABILITY_KEY_LENGTH,
  ONBOARDING_MAX_CAPABILITY_SET,
  ONBOARDING_MAX_GRANT_REASON_LENGTH,
  ONBOARDING_MAX_GRANT_REQUESTS,
  ONBOARDING_MAX_NAME_LENGTH,
  ONBOARDING_MAX_PERSONA_LENGTH,
  ONBOARDING_MAX_POLICY_JSON_LENGTH,
  ONBOARDING_MAX_RISK_LENGTH,
  ONBOARDING_MAX_RISKS,
  ONBOARDING_MAX_TITLE_LENGTH,
  ONBOARDING_MAX_TRIGGERS,
} from "./dto/employee-onboarding.dto";

/**
 * Wave 63 · 一句话雇员工草稿（合同 docs/plan/digital-employee-closeloop-v1.md §3）。
 *
 * 纯函数层：草稿令牌签名/校验、确定性规则兜底、AI 输出归一化。零 Nest / TypeORM
 * 依赖，可单测；服务层只做 IO 编排。
 */

export type OnboardingDraftSource = "ai" | "heuristic";

export interface OnboardingTriggerConfig {
  kind: "cron";
  expression: string;
  timezone: string;
  params?: Record<string, unknown>;
}

export interface OnboardingGrantRequest {
  capabilityKey: string;
  reason: string;
}

export interface OnboardingCapabilityCandidate {
  key: string;
  label?: string | null;
  description?: string | null;
}

/** 草稿卡（apply 之前由前端展示/确认）。 */
export interface OnboardingDraftFields {
  name: string;
  title: string;
  personaPrompt: string;
  capabilitySet: string[];
  triggerConfig: OnboardingTriggerConfig[];
  memoryPolicy: Record<string, unknown>;
  approvalPolicy: Record<string, unknown>;
  grantRequests: OnboardingGrantRequest[];
  risks: string[];
  source: OnboardingDraftSource;
}

/** 令牌载荷：apply 所需的最小事实集 + 过期时刻（epoch ms）。无状态、不落表。 */
export interface OnboardingDraftPayload {
  v: 1;
  exp: number;
  projectId: string | null;
  source: OnboardingDraftSource;
  name: string;
  title: string;
  personaPrompt: string;
  capabilitySet: string[];
  triggerConfig: OnboardingTriggerConfig[];
  memoryPolicy: Record<string, unknown>;
  approvalPolicy: Record<string, unknown>;
}

const DEFAULT_TIMEZONE = "Asia/Shanghai";
const MAX_TOKEN_LENGTH = 16_000;
const MAX_CRON_LENGTH = 128;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_TITLE_RULES: ReadonlyArray<{ pattern: RegExp; title: string }> = [
  {
    pattern: /告警|值班|值守|oncall|on-call|alert|监控/i,
    title: "告警值守专员",
  },
  {
    pattern: /日报|周报|简报|摘要|总结|汇总|digest|summary|report/i,
    title: "简报汇总专员",
  },
  { pattern: /知识库|问答|答疑|检索|knowledge|\bkb\b/i, title: "知识库专员" },
  { pattern: /巡检|质检|检查|测试|test|inspection/i, title: "巡检专员" },
  { pattern: /研发|代码|评审|code|review/i, title: "研发协作专员" },
  { pattern: /客服|咨询/i, title: "客服专员" },
  { pattern: /数据|报表|分析|指标|data|analytics/i, title: "数据分析专员" },
];
const CAPABILITY_HINTS: ReadonlyArray<{
  words: RegExp;
  hints: readonly string[];
}> = [
  {
    words: /知识库|文档|知识|问答|检索|资料|knowledge|\bkb\b/i,
    hints: ["kb", "knowledge", "doc", "search", "retrieval", "rag"],
  },
  {
    words: /告警|值班|值守|oncall|on-call|alert|监控/i,
    hints: ["alert", "oncall", "incident", "duty", "monitor"],
  },
  {
    words: /通知|提醒|播报|推送|消息|notify|notification/i,
    hints: ["notify", "notification", "message", "im", "email", "mail"],
  },
  {
    words: /摘要|日报|周报|简报|总结|汇总|digest|summary|report/i,
    hints: ["digest", "summary", "report", "brief"],
  },
  {
    words: /审批|批准|审核|approval|review/i,
    hints: ["approval", "review", "audit"],
  },
  {
    words: /代码|编程|仓库|研发|\bcode\b|\bgit\b|\brepo\b/i,
    hints: ["code", "git", "repo", "shell", "terminal", "patch"],
  },
  {
    words: /文件|目录|读写|\bfile\b/i,
    hints: ["file", "filesystem", "fs", "workspace", "artifact"],
  },
  {
    words: /网页|浏览|抓取|http|url|\bweb\b|browser/i,
    hints: ["browser", "web", "http", "fetch", "crawl"],
  },
  { words: /记忆|记住|memory/i, hints: ["memory"] },
  {
    words: /日程|日历|排期|calendar|schedule/i,
    hints: ["calendar", "schedule", "plan"],
  },
  {
    words: /数据|报表|指标|分析|\bdata\b|metric/i,
    hints: ["data", "analytics", "metric", "report", "sql"],
  },
];

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 策略对象白名单净化：只留普通对象且序列化长度受限，超限一律退化为 {}。 */
export function sanitizePolicyObject(
  value: unknown,
  maxJsonLength: number = ONBOARDING_MAX_POLICY_JSON_LENGTH,
): Record<string, unknown> {
  if (!isPlainRecord(value)) return {};
  try {
    const json = JSON.stringify(value);
    if (typeof json !== "string" || json.length > maxJsonLength) return {};
    const parsed: unknown = JSON.parse(json);
    return isPlainRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeTimezone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const tz = raw.trim();
  if (!tz || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date(0));
    return tz;
  } catch {
    return null;
  }
}

/** 触发器配置净化：仅接受合法 5 段 cron + 合法时区；非法项直接丢弃。 */
export function sanitizeTriggerConfig(
  raw: unknown,
  maxCount: number = ONBOARDING_MAX_TRIGGERS,
): OnboardingTriggerConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: OnboardingTriggerConfig[] = [];
  for (const item of raw) {
    if (out.length >= maxCount) break;
    if (!isPlainRecord(item)) continue;
    if (item.kind !== "cron") continue;
    const expression =
      typeof item.expression === "string" ? item.expression.trim() : "";
    if (
      !expression ||
      expression.length > MAX_CRON_LENGTH ||
      !isValidCron5Field(expression)
    ) {
      continue;
    }
    const timezone = normalizeTimezone(item.timezone) ?? DEFAULT_TIMEZONE;
    const cfg: OnboardingTriggerConfig = {
      kind: "cron",
      expression,
      timezone,
    };
    if (isPlainRecord(item.params)) {
      const params = sanitizePolicyObject(item.params, 300);
      if (Object.keys(params).length > 0) cfg.params = params;
    }
    out.push(cfg);
  }
  return out;
}

export function buildGrantRequests(
  capabilitySet: readonly string[],
  reasonByKey?: ReadonlyMap<string, string> | null,
): OnboardingGrantRequest[] {
  return capabilitySet
    .slice(0, ONBOARDING_MAX_GRANT_REQUESTS)
    .map((capabilityKey) => {
      const custom = reasonByKey?.get(capabilityKey);
      const rawReason =
        typeof custom === "string" && custom.trim().length > 0
          ? custom.trim()
          : `使用「${capabilityKey}」能力需要授权（发布后由使用者逐项申请）`;
      return {
        capabilityKey,
        reason: rawReason.slice(0, ONBOARDING_MAX_GRANT_REASON_LENGTH),
      };
    });
}

function buildDefaultRisks(input: {
  capabilitySet: readonly string[];
  triggerConfig: readonly OnboardingTriggerConfig[];
  source: OnboardingDraftSource;
}): string[] {
  const risks: string[] = [
    "草稿员工尚未发布：发布前不可被会话使用，也不会触发定时任务。",
  ];
  if (input.capabilitySet.length === 0) {
    risks.push("未匹配到可用能力：请人工补充能力集，否则发布后无法执行任务。");
  } else {
    risks.push("能力尚未授权：发布后仍需由使用者逐项申请并经审批。");
  }
  if (input.triggerConfig.length > 0) {
    risks.push("已按描述生成定时触发器：请确认 cron 表达式与执行时区。");
  }
  if (input.source === "heuristic") {
    risks.push(
      "本卡由规则模板生成（AI 不可用或输出非法）：请人工复核岗位描述与能力集。",
    );
  }
  return risks
    .slice(0, ONBOARDING_MAX_RISKS)
    .map((risk) => risk.slice(0, ONBOARDING_MAX_RISK_LENGTH));
}

/** 从描述里挑候选能力：命中 key/label 或领域关键词，确定性排序（分数降序、key 升序）。 */
export function pickHeuristicCapabilities(
  description: string,
  candidates: readonly OnboardingCapabilityCandidate[],
): string[] {
  const desc = description.toLowerCase();
  const activeHints = CAPABILITY_HINTS.filter((h) =>
    h.words.test(description),
  ).flatMap((h) => h.hints);
  const scored: Array<{ key: string; score: number }> = [];
  for (const candidate of candidates) {
    const key = typeof candidate?.key === "string" ? candidate.key.trim() : "";
    if (!key || key.length > ONBOARDING_MAX_CAPABILITY_KEY_LENGTH) continue;
    const keyLower = key.toLowerCase();
    const label =
      typeof candidate.label === "string" ? candidate.label.trim() : "";
    let score = 0;
    if (desc.includes(keyLower)) score += 4;
    if (label.length >= 2 && description.includes(label)) score += 4;
    const haystack = `${keyLower} ${label.toLowerCase()}`;
    for (const hint of activeHints) {
      if (haystack.includes(hint)) score += 1;
    }
    if (score > 0) scored.push({ key, score });
  }
  scored.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  const out: string[] = [];
  for (const item of scored) {
    if (!out.includes(item.key)) out.push(item.key);
  }
  return out.slice(0, Math.min(5, ONBOARDING_MAX_CAPABILITY_SET));
}

function parseClock(description: string): { hour: number; minute: number } {
  const clock =
    /(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2})\s*(?:点|时|:|：)\s*(\d{1,2})?/.exec(
      description,
    );
  if (!clock) return { hour: 9, minute: 0 };
  let hour = Number(clock[2]);
  const minute = clock[3] ? Number(clock[3]) : 0;
  const period = clock[1];
  if (
    (period === "下午" || period === "傍晚" || period === "晚上") &&
    hour < 12
  ) {
    hour += 12;
  }
  if (period === "中午" && hour < 11) hour += 12;
  if (period === "凌晨" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return { hour: 9, minute: 0 };
  return { hour, minute };
}

/** 从描述里推断一条确定性 cron 触发器（只认中文/英文常见时间措辞）。 */
export function inferHeuristicTriggerConfig(
  description: string,
): OnboardingTriggerConfig[] {
  let expression: string | null = null;
  if (/每小时|每个小时|hourly|every hour/i.test(description)) {
    expression = "0 * * * *";
  } else if (/工作日|weekdays?/i.test(description)) {
    const { hour, minute } = parseClock(description);
    expression = `${minute} ${hour} * * 1-5`;
  } else if (/每周|每星期|weekly/i.test(description)) {
    const dayMap: Record<string, number> = {
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      日: 0,
      天: 0,
    };
    const dayMatch = /(?:周|星期)([一二三四五六日天])/.exec(description);
    const dayChar = dayMatch ? dayMatch[1] : "一";
    const dow = dayMap[dayChar] ?? 1;
    const { hour, minute } = parseClock(description);
    expression = `${minute} ${hour} * * ${dow}`;
  } else if (/每月|monthly/i.test(description)) {
    const dateMatch = /(\d{1,2})\s*[号日]/.exec(description);
    const dom = dateMatch ? Number(dateMatch[1]) : 1;
    if (dom >= 1 && dom <= 28) {
      const { hour, minute } = parseClock(description);
      expression = `${minute} ${hour} ${dom} * *`;
    }
  } else if (/每天|每日|天天|daily|every day/i.test(description)) {
    const { hour, minute } = parseClock(description);
    expression = `${minute} ${hour} * * *`;
  }
  if (!expression || !isValidCron5Field(expression)) return [];
  return [
    {
      kind: "cron",
      expression,
      timezone: DEFAULT_TIMEZONE,
      params: { goal: description.trim().slice(0, 200) },
    },
  ];
}

/** 确定性规则兜底：AI 不可用/超时/输出非法时，仍产出可用的员工草稿卡。 */
export function buildHeuristicOnboardingDraft(
  description: string,
  candidates: readonly OnboardingCapabilityCandidate[],
): OnboardingDraftFields {
  const explicitName =
    /(?:名叫|名字叫|名字是|名字为)\s*([\u4e00-\u9fa5A-Za-z0-9_-]{2,16})/.exec(
      description,
    );
  const titleRule = ROLE_TITLE_RULES.find((rule) =>
    rule.pattern.test(description),
  );
  const title = (titleRule?.title ?? "综合助理").slice(
    0,
    ONBOARDING_MAX_TITLE_LENGTH,
  );
  const name = (explicitName?.[1] ?? title).slice(
    0,
    ONBOARDING_MAX_NAME_LENGTH,
  );
  const capabilitySet = pickHeuristicCapabilities(description, candidates);
  const triggerConfig = inferHeuristicTriggerConfig(description);
  const personaPrompt = [
    `你是「${name}」，岗位是「${title}」。`,
    `岗位目标：${description.trim()}`,
    "工作原则：仅使用已授权的能力与数据；不确定时先向发起人确认；涉及写入、外发或高风险操作前先请求审批；输出结论时说明依据与下一步建议。",
  ]
    .join("\n")
    .slice(0, ONBOARDING_MAX_PERSONA_LENGTH);
  return {
    name,
    title,
    personaPrompt,
    capabilitySet,
    triggerConfig,
    memoryPolicy: {},
    approvalPolicy: {},
    grantRequests: buildGrantRequests(capabilitySet),
    risks: buildDefaultRisks({
      capabilitySet,
      triggerConfig,
      source: "heuristic",
    }),
    source: "heuristic",
  };
}

export function extractJsonObject(
  raw: unknown,
): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  if (!text) return null;
  if (text.startsWith("```")) {
    text = text
      .replace(/^```[a-zA-Z]*\s*/, "")
      .replace(/```\s*$/, "")
      .trim();
  }
  const parse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return isPlainRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  const direct = parse(text);
  if (direct) return direct;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) return parse(text.slice(start, end + 1));
  return null;
}

/**
 * 归一化 AI 输出：name/personaPrompt 是硬性字段，缺一返回 null（调用方走启发式兜底）；
 * capabilitySet 只保留候选能力集内已存在的 key；触发器逐条校验、非法项丢弃。
 */
export function normalizeAiOnboardingDraft(
  content: unknown,
  candidateKeys: ReadonlySet<string>,
  fallback: OnboardingDraftFields,
): OnboardingDraftFields | null {
  const raw = extractJsonObject(content);
  if (!raw) return null;
  const name =
    typeof raw.name === "string"
      ? raw.name.trim().slice(0, ONBOARDING_MAX_NAME_LENGTH)
      : "";
  const personaPrompt =
    typeof raw.personaPrompt === "string"
      ? raw.personaPrompt.trim().slice(0, ONBOARDING_MAX_PERSONA_LENGTH)
      : "";
  if (!name || !personaPrompt) return null;
  const title =
    typeof raw.title === "string" && raw.title.trim().length > 0
      ? raw.title.trim().slice(0, ONBOARDING_MAX_TITLE_LENGTH)
      : fallback.title;
  const capabilitySet: string[] = [];
  if (Array.isArray(raw.capabilitySet)) {
    for (const value of raw.capabilitySet) {
      if (typeof value !== "string") continue;
      const key = value.trim();
      if (
        !key ||
        key.length > ONBOARDING_MAX_CAPABILITY_KEY_LENGTH ||
        !candidateKeys.has(key) ||
        capabilitySet.includes(key)
      ) {
        continue;
      }
      capabilitySet.push(key);
      if (capabilitySet.length >= ONBOARDING_MAX_CAPABILITY_SET) break;
    }
  }
  const triggerConfig = sanitizeTriggerConfig(raw.triggerConfig);
  const memoryPolicy = sanitizePolicyObject(raw.memoryPolicy);
  const approvalPolicy = sanitizePolicyObject(raw.approvalPolicy);
  const reasonByKey = new Map<string, string>();
  if (Array.isArray(raw.grantRequests)) {
    for (const item of raw.grantRequests) {
      if (!isPlainRecord(item)) continue;
      if (
        typeof item.capabilityKey !== "string" ||
        typeof item.reason !== "string"
      ) {
        continue;
      }
      if (!reasonByKey.has(item.capabilityKey)) {
        reasonByKey.set(item.capabilityKey, item.reason);
      }
    }
  }
  const grantRequests = buildGrantRequests(capabilitySet, reasonByKey);
  const risks: string[] = [];
  if (Array.isArray(raw.risks)) {
    for (const entry of raw.risks) {
      if (typeof entry !== "string") continue;
      const text = entry.trim().slice(0, ONBOARDING_MAX_RISK_LENGTH);
      if (text && !risks.includes(text)) risks.push(text);
      if (risks.length >= ONBOARDING_MAX_RISKS) break;
    }
  }
  return {
    name,
    title,
    personaPrompt,
    capabilitySet,
    triggerConfig,
    memoryPolicy,
    approvalPolicy,
    grantRequests,
    risks:
      risks.length > 0
        ? risks
        : buildDefaultRisks({ capabilitySet, triggerConfig, source: "ai" }),
    source: "ai",
  };
}

/** 生成员工草稿令牌：base64url(JSON) + "." + base64url(HMAC-SHA256)。 */
export function signOnboardingDraftToken(
  payload: OnboardingDraftPayload,
  secret: string,
): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = createHmac("sha256", secret)
    .update(body)
    .digest("base64url");
  return `${body}.${signature}`;
}

/** 构造载荷（exp = now + 30 分钟）。 */
export function buildOnboardingDraftPayload(input: {
  fields: OnboardingDraftFields;
  projectId: string | null;
  nowMs?: number;
}): OnboardingDraftPayload {
  const now = input.nowMs ?? Date.now();
  return {
    v: 1,
    exp: now + ONBOARDING_DRAFT_TOKEN_TTL_MS,
    projectId: input.projectId,
    source: input.fields.source,
    name: input.fields.name,
    title: input.fields.title,
    personaPrompt: input.fields.personaPrompt,
    capabilitySet: input.fields.capabilitySet,
    triggerConfig: input.fields.triggerConfig,
    memoryPolicy: input.fields.memoryPolicy,
    approvalPolicy: input.fields.approvalPolicy,
  };
}

/** 草稿令牌校验失败原因：过期与无效分开，调用方据此给出可恢复路径。 */
export type OnboardingDraftTokenFailureReason =
  | "DRAFT_EXPIRED"
  | "DRAFT_INVALID";

/** 草稿令牌校验结果（成功带载荷，失败带稳定原因）。 */
export type OnboardingDraftTokenCheck =
  | { ok: true; payload: OnboardingDraftPayload }
  | { ok: false; reason: OnboardingDraftTokenFailureReason };

/**
 * 校验草稿令牌并区分「过期」与「无效」。
 *
 * 签名/形状非法 ⇒ DRAFT_INVALID；签名合法且 v1 载荷的 exp 已到 ⇒ DRAFT_EXPIRED
 * （先验签再看 exp：被篡改的过期令牌仍按无效处理，不能冒充「只是过期」）。
 */
export function inspectOnboardingDraftToken(
  token: unknown,
  secret: string,
  nowMs: number = Date.now(),
): OnboardingDraftTokenCheck {
  if (typeof token !== "string") return { ok: false, reason: "DRAFT_INVALID" };
  if (token.length < 8 || token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, reason: "DRAFT_INVALID" };
  }
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) {
    return { ok: false, reason: "DRAFT_INVALID" };
  }
  const body = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = createHmac("sha256", secret)
    .update(body)
    .digest("base64url");
  const providedBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { ok: false, reason: "DRAFT_INVALID" };
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "DRAFT_INVALID" };
  }
  if (
    isPlainRecord(decoded) &&
    decoded.v === 1 &&
    typeof decoded.exp === "number" &&
    Number.isFinite(decoded.exp) &&
    decoded.exp <= nowMs
  ) {
    return { ok: false, reason: "DRAFT_EXPIRED" };
  }
  const payload = normalizeDraftPayload(decoded, nowMs);
  if (!payload) return { ok: false, reason: "DRAFT_INVALID" };
  return { ok: true, payload };
}

/**
 * 显式收窄：admin-api 的 tsconfig 关着 strictNullChecks，`!check.ok` 不会做判别收窄
 * （与 app-authorizations 的 isPkceRejected 同一做法）。
 */
export function isOnboardingDraftTokenRejected(
  check: OnboardingDraftTokenCheck,
): check is { ok: false; reason: OnboardingDraftTokenFailureReason } {
  return check.ok === false;
}

/** 校验草稿令牌：签名不符 / 过期 / 形状非法一律返回 null（调用方 400）。 */
export function verifyOnboardingDraftToken(
  token: unknown,
  secret: string,
  nowMs: number = Date.now(),
): OnboardingDraftPayload | null {
  const checked = inspectOnboardingDraftToken(token, secret, nowMs);
  return checked.ok ? checked.payload : null;
}

function normalizeDraftPayload(
  raw: unknown,
  nowMs: number,
): OnboardingDraftPayload | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.v !== 1) return null;
  if (
    typeof raw.exp !== "number" ||
    !Number.isFinite(raw.exp) ||
    raw.exp <= nowMs
  ) {
    return null;
  }
  let projectId: string | null;
  if (raw.projectId === null) {
    projectId = null;
  } else if (typeof raw.projectId === "string" && UUID_RE.test(raw.projectId)) {
    projectId = raw.projectId;
  } else {
    return null;
  }
  if (raw.source !== "ai" && raw.source !== "heuristic") return null;
  if (
    typeof raw.name !== "string" ||
    raw.name.trim().length === 0 ||
    raw.name.length > ONBOARDING_MAX_NAME_LENGTH
  ) {
    return null;
  }
  if (
    typeof raw.title !== "string" ||
    raw.title.length > ONBOARDING_MAX_TITLE_LENGTH
  ) {
    return null;
  }
  if (
    typeof raw.personaPrompt !== "string" ||
    raw.personaPrompt.trim().length === 0 ||
    raw.personaPrompt.length > ONBOARDING_MAX_PERSONA_LENGTH
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.capabilitySet) ||
    raw.capabilitySet.length > ONBOARDING_MAX_CAPABILITY_SET
  ) {
    return null;
  }
  const capabilitySet: string[] = [];
  for (const value of raw.capabilitySet) {
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > ONBOARDING_MAX_CAPABILITY_KEY_LENGTH
    ) {
      return null;
    }
    if (!capabilitySet.includes(value)) capabilitySet.push(value);
  }
  return {
    v: 1,
    exp: raw.exp,
    projectId,
    source: raw.source,
    name: raw.name,
    title: raw.title,
    personaPrompt: raw.personaPrompt,
    capabilitySet,
    triggerConfig: sanitizeTriggerConfig(raw.triggerConfig),
    memoryPolicy: sanitizePolicyObject(raw.memoryPolicy),
    approvalPolicy: sanitizePolicyObject(raw.approvalPolicy),
  };
}

export const ONBOARDING_DRAFT_TOKEN_MAX_LENGTH = MAX_TOKEN_LENGTH;
