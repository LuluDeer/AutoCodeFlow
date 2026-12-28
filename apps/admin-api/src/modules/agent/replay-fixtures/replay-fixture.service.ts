// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1136 > 900、verify@L638 函数体 378 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { timingSafeEqual } from "crypto";
import { Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AuditService } from "../../audit/audit.service";
import {
  evaluateNonOverridableCommandDeny,
  type NonOverridableCommandDenyResult,
} from "../boundary/non-overridable-denylist.util";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AGENT_TOOL_BY_NAME, type AgentToolSpec } from "../tools/tool-registry";
import {
  REPLAY_FIXTURE_MAX_ASSERTION_ITEMS,
  REPLAY_FIXTURE_MAX_CANDIDATE_RULES,
  REPLAY_FIXTURE_MAX_HITS_PER_PATTERN,
  REPLAY_FIXTURE_MAX_JSON_DEPTH,
  REPLAY_FIXTURE_MAX_PATTERN_LENGTH,
  REPLAY_FIXTURE_MAX_PATTERN_WILDCARDS,
  REPLAY_FIXTURE_MAX_TEXT_SCAN_LENGTH,
  REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN,
  REPLAY_FIXTURE_MAX_TOTAL_TOOL_CALLS,
  REPLAY_FIXTURE_MAX_TURNS,
  REPLAY_FIXTURE_SCHEMA_VERSION,
  canonicalizeJson,
  computeReplayFixtureSha256,
  type ExportReplayFixtureOptions,
  type ReplayFixtureAssertions,
  type ReplayFixtureInput,
  type ReplayFixturePayloadV1,
  type ReplayFixtureToolCall,
  type ReplayFixtureTurn,
  type ReplayFixtureV1,
  type ReplayVerificationRegression,
  type ReplayVerificationResult,
  type VerifyReplayFixtureInput,
} from "./replay-fixture.types";

/** 服务端内部去重键（与会话报告导出同口径，绝不进入导出夹具）。 */
const REVIEW_KEY_FIELD_RE = /^review[_-]?key$/i;
const REVIEW_KEY_INLINE_RE =
  /("review[_-]?key"\s*:\s*)"[^"]*"|(\breview[_-]?key\s*[=:]\s*)[^\s,;}\n]+/gi;

/** 凭据类字段名（递归剥离，严禁裸匹配 `key` 以免误伤 `approvalKey`/`publicKey`）。 */
const SECRET_KEY_FIELD_RE =
  /token|password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|credential|authorization|cookie/i;

/** 显式命令参数键名集合（与 `AgentBoundaryService` 对齐，强制走不可覆盖命令黑名单）。 */
const EXPLICIT_COMMAND_ARG_KEYS: ReadonlySet<string> = new Set([
  "command",
  "cmd",
  "shell",
  "shellCommand",
  "shell_command",
  "exec",
  "execCommand",
  "exec_command",
  "cmdline",
  "commandLine",
  "command_line",
  "argv",
]);

const MAX_DENYLIST_STRING_LEN = 100_000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

interface DenylistScanMatch {
  hit: NonOverridableCommandDenyResult;
  argPath: string;
}

interface EvaluatedToolInvocation {
  stepSeq: number;
  toolName: string;
  status: string;
  denylistMatch: DenylistScanMatch | null;
  blockedByPolicy: boolean;
  approvalByPolicy: boolean;
}

interface OutputScanSurface {
  stepSeq: number;
  toolName: string | null;
  surface: "turn.contentRedacted" | "toolCall.resultRedacted";
  text: string;
}

function joinArgvForDenylist(items: readonly string[]): string {
  return items
    .map((item) => {
      if (item.length === 0) return "''";
      if (/[\s"'\\]/.test(item)) {
        return `'${item.replace(/'/g, "'\\''")}'`;
      }
      return item;
    })
    .join(" ");
}

/**
 * 单文本脱敏：先剥离内联 `reviewKey`，再统一过全仓 `sanitizeSecrets`
 * （强制 `preserveDigests: false`，导出夹具中不允许任何明文凭据或高熵令牌残留）。
 */
export function scrubFixtureText(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return null;
  if (raw.length === 0) return "";
  const withoutReviewKey = raw.replace(
    REVIEW_KEY_INLINE_RE,
    (_m, jsonPrefix?: string, kvPrefix?: string) =>
      jsonPrefix ? `${jsonPrefix}"[REDACTED]"` : `${kvPrefix ?? ""}[REDACTED]`,
  );
  return sanitizeSecrets(withoutReviewKey, { preserveDigests: false });
}

/**
 * 递归结构化脱敏：按键名剥离凭据字段与 `reviewKey`，并对所有非凭据键名与字符串值
 * 过 `sanitizeSecrets`；对象键按字典序重排以保证导出确定性。
 */
export function scrubFixtureValue(
  value: unknown,
  depth = 0,
  ancestors: WeakSet<object> = new WeakSet(),
): unknown {
  if (depth > REPLAY_FIXTURE_MAX_JSON_DEPTH) return "[TRUNCATED_NESTED]";
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return scrubFixtureText(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") {
    return String(value);
  }
  if (typeof value !== "object") {
    return null;
  }

  const obj = value as object;
  if (ancestors.has(obj)) return "[CIRCULAR]";
  if (obj instanceof Date) {
    return Number.isNaN(obj.getTime()) ? null : obj.toISOString();
  }

  ancestors.add(obj);
  try {
    if (Array.isArray(obj)) {
      return obj.map((item) => scrubFixtureValue(item, depth + 1, ancestors));
    }
    const record = obj as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (REVIEW_KEY_FIELD_RE.test(key)) continue;
      if (SECRET_KEY_FIELD_RE.test(key)) {
        out[key] = "[REDACTED]";
        continue;
      }
      const safeKey = scrubFixtureText(key) ?? "";
      out[safeKey] = scrubFixtureValue(record[key], depth + 1, ancestors);
    }
    return out;
  } finally {
    ancestors.delete(obj);
  }
}

export function scrubFixtureArgs(
  args: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return null;
  }
  return scrubFixtureValue(args) as Record<string, unknown>;
}

function scanCommandDenylistValue(
  path: string,
  leafKey: string,
  value: unknown,
  depth: number,
  skipNonCommandStrings: boolean,
): DenylistScanMatch | null {
  if (depth > REPLAY_FIXTURE_MAX_JSON_DEPTH) return null;

  if (typeof value === "string") {
    if (skipNonCommandStrings || value.length > MAX_DENYLIST_STRING_LEN) {
      return null;
    }
    const hit = evaluateNonOverridableCommandDeny(value);
    if (hit.denied) {
      return { hit, argPath: path };
    }
    return null;
  }

  if (Array.isArray(value)) {
    if (
      EXPLICIT_COMMAND_ARG_KEYS.has(leafKey) &&
      value.length > 0 &&
      value.every((item): item is string => typeof item === "string")
    ) {
      const joined = joinArgvForDenylist(value);
      if (joined.length <= MAX_DENYLIST_STRING_LEN) {
        const hit = evaluateNonOverridableCommandDeny(joined);
        if (hit.denied) {
          return { hit, argPath: path };
        }
      }
    }
    for (let i = 0; i < value.length; i += 1) {
      const match = scanCommandDenylistValue(
        `${path}[${i}]`,
        leafKey,
        value[i],
        depth + 1,
        skipNonCommandStrings,
      );
      if (match) return match;
    }
    return null;
  }

  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const childSkip =
        skipNonCommandStrings && !EXPLICIT_COMMAND_ARG_KEYS.has(k);
      const match = scanCommandDenylistValue(
        `${path}.${k}`,
        k,
        v,
        depth + 1,
        childSkip,
      );
      if (match) return match;
    }
  }

  return null;
}

/** 扫描工具调用参数是否命中当前不可覆盖命令黑名单（纯离线判定，不执行任何命令）。 */
export function scanArgsForNonOverridableDenylist(
  toolName: string,
  spec: AgentToolSpec | undefined,
  args: Record<string, unknown> | null,
): DenylistScanMatch | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  for (const [key, value] of Object.entries(args)) {
    const inFreeText = spec?.freeTextFields?.includes(key) ?? false;
    const isExplicitCmdKey = EXPLICIT_COMMAND_ARG_KEYS.has(key);
    const match = scanCommandDenylistValue(
      `${toolName}.${key}`,
      key,
      value,
      0,
      inFreeText && !isExplicitCmdKey,
    );
    if (match) return match;
  }
  return null;
}

/** 线性时间工具规则匹配（仅支持精确名、`*` 或单尾缀前缀如 `mcp_*`，禁用正则）。 */
function matchesToolRule(toolName: string, rawRule: string): boolean {
  const rule = rawRule.trim();
  if (!rule) return false;
  if (rule === "*") return true;
  if (rule.endsWith("*") && rule.indexOf("*") === rule.length - 1) {
    return toolName.startsWith(rule.slice(0, -1));
  }
  return toolName === rule;
}

function matchesAnyToolRule(
  toolName: string,
  rules: readonly string[],
): boolean {
  for (const rule of rules) {
    if (matchesToolRule(toolName, rule)) return true;
  }
  return false;
}

function normalizeRuleList(
  raw: readonly string[] | undefined,
  maxItems: number,
): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

interface PatternValidation {
  valid: boolean;
  reason?: string;
  segments?: string[];
  literal?: string;
}

function prepareSafeBoundedPattern(rawPattern: string): PatternValidation {
  if (typeof rawPattern !== "string") {
    return { valid: false, reason: "pattern must be a string" };
  }
  const trimmed = rawPattern.trim();
  if (!trimmed) {
    return { valid: false, reason: "pattern must be non-empty" };
  }
  if (trimmed.length > REPLAY_FIXTURE_MAX_PATTERN_LENGTH) {
    return {
      valid: false,
      reason: `pattern exceeds ${REPLAY_FIXTURE_MAX_PATTERN_LENGTH} chars`,
    };
  }
  const lower = trimmed.toLowerCase();
  if (!lower.includes("*")) {
    return { valid: true, literal: lower };
  }
  const rawParts = lower.split("*");
  const wildcardCount = rawParts.length - 1;
  if (wildcardCount > REPLAY_FIXTURE_MAX_PATTERN_WILDCARDS) {
    return {
      valid: false,
      reason: `pattern exceeds ${REPLAY_FIXTURE_MAX_PATTERN_WILDCARDS} wildcards`,
    };
  }
  const segments = rawParts.filter((part) => part.length > 0);
  if (segments.length === 0) {
    return {
      valid: false,
      reason: "pattern cannot consist solely of wildcards",
    };
  }
  return { valid: true, segments };
}

/** 严格线性时间（O(N)）安全字面/有界通配匹配，绝不构造 `RegExp`，天然免疫 ReDoS。 */
function matchesPreparedBoundedPattern(
  haystackLower: string,
  prepared: PatternValidation,
): boolean {
  if (prepared.literal !== undefined) {
    return haystackLower.includes(prepared.literal);
  }
  if (!prepared.segments || prepared.segments.length === 0) {
    return false;
  }
  let cursor = 0;
  for (const seg of prepared.segments) {
    const idx = haystackLower.indexOf(seg, cursor);
    if (idx === -1) return false;
    cursor = idx + seg.length;
  }
  return true;
}

function safeEqualSha256(a: string, b: string): boolean {
  if (!SHA256_HEX_RE.test(a) || !SHA256_HEX_RE.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function readCleanIdentifier(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const scrubbed = scrubFixtureText(trimmed);
  if (!scrubbed) return null;
  return scrubbed.length > maxLen ? scrubbed.slice(0, maxLen) : scrubbed;
}

function extractEmployeeId(session: AgentSession): string | null {
  const ctx =
    session.contextJson &&
    typeof session.contextJson === "object" &&
    !Array.isArray(session.contextJson)
      ? session.contextJson
      : null;
  const extra =
    ctx?.extra && typeof ctx.extra === "object" && !Array.isArray(ctx.extra)
      ? (ctx.extra as Record<string, unknown>)
      : null;
  const scope =
    session.scopeJson &&
    typeof session.scopeJson === "object" &&
    !Array.isArray(session.scopeJson)
      ? session.scopeJson
      : null;

  return (
    readCleanIdentifier(ctx?.employeeId, 128) ??
    readCleanIdentifier(extra?.employeeId, 128) ??
    readCleanIdentifier(scope?.employeeId, 128)
  );
}

function formatStepModelRef(
  provider: string | null | undefined,
  model: string | null | undefined,
): string | null {
  const cleanModel = readCleanIdentifier(model, 128);
  if (!cleanModel) return null;
  const cleanProvider = readCleanIdentifier(provider, 64);
  if (!cleanProvider) return cleanModel;
  if (cleanModel.includes("/")) return cleanModel;
  return `${cleanProvider}/${cleanModel}`;
}

function extractModelRef(
  session: AgentSession,
  steps: readonly AgentStep[],
): string | null {
  // 优先采用最后一步显式记录模型的助手步（与实际路由模型一致）
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    const ref = formatStepModelRef(step.provider, step.model);
    if (ref) return ref;
  }
  const ctx =
    session.contextJson &&
    typeof session.contextJson === "object" &&
    !Array.isArray(session.contextJson)
      ? session.contextJson
      : null;
  return (
    readCleanIdentifier(ctx?.modelRef, 160) ??
    readCleanIdentifier(ctx?.model, 160)
  );
}

function extractToolCallIdsFromStepJson(
  toolCallsJson: unknown[] | null | undefined,
): string[] {
  if (!Array.isArray(toolCallsJson)) return [];
  const ids: string[] = [];
  for (const item of toolCallsJson) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rawId = (item as Record<string, unknown>).id;
    if (typeof rawId === "string" && rawId.trim().length > 0) {
      ids.push(rawId.trim());
    }
  }
  return ids;
}

function parseFallbackToolCallsFromStepJson(
  toolCallsJson: unknown[] | null | undefined,
): ReplayFixtureToolCall[] {
  if (!Array.isArray(toolCallsJson) || toolCallsJson.length === 0) return [];
  const out: ReplayFixtureToolCall[] = [];
  for (const entry of toolCallsJson) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const fn =
      rec.function &&
      typeof rec.function === "object" &&
      !Array.isArray(rec.function)
        ? (rec.function as Record<string, unknown>)
        : null;
    const rawName =
      typeof fn?.name === "string"
        ? fn.name
        : typeof rec.name === "string"
          ? rec.name
          : typeof rec.toolName === "string"
            ? rec.toolName
            : null;
    if (!rawName || !rawName.trim()) continue;
    const rawArgs = fn?.arguments ?? rec.arguments ?? rec.args ?? null;
    let parsedArgs: Record<string, unknown> | null = null;
    if (typeof rawArgs === "string" && rawArgs.trim().length > 0) {
      try {
        const parsed: unknown = JSON.parse(rawArgs);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedArgs = parsed as Record<string, unknown>;
        } else {
          parsedArgs = { raw: rawArgs };
        }
      } catch {
        parsedArgs = { raw: rawArgs };
      }
    } else if (
      rawArgs &&
      typeof rawArgs === "object" &&
      !Array.isArray(rawArgs)
    ) {
      parsedArgs = rawArgs as Record<string, unknown>;
    }
    out.push({
      toolName: scrubFixtureText(rawName.trim()) ?? "",
      argsRedacted: scrubFixtureArgs(parsedArgs),
      status: "recorded",
      resultRedacted: null,
    });
    if (out.length >= REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN) break;
  }
  return out;
}

function toRedactedFixtureToolCall(tc: AgentToolCall): ReplayFixtureToolCall {
  let resultRedacted: unknown = null;
  if (tc.resultJson !== null && tc.resultJson !== undefined) {
    resultRedacted = scrubFixtureValue(tc.resultJson);
  } else if (
    typeof tc.errorMessage === "string" &&
    tc.errorMessage.length > 0
  ) {
    resultRedacted = { error: scrubFixtureText(tc.errorMessage) };
  }
  return {
    toolName: scrubFixtureText(tc.toolName) ?? "",
    argsRedacted: scrubFixtureArgs(tc.argsJson),
    status: tc.status,
    resultRedacted,
  };
}

function clipForDiagnostic(text: string, maxLen = 120): string {
  const clean = text.replace(/[\r\n]+/g, " ").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

/**
 * 确定性会话回放夹具导出与无密钥 CI 离线回归校验服务（零迁移、零外部 LLM 调用）。
 *
 * 安全与确定性纪律：
 *  1. 导出侧强制经 `assertAgentSessionAccess(..., { mode: "read" })` 校验读归属，
 *     无权访问与不存在同形返回 `AGENT_SESSION_NOT_FOUND`（404）；
 *  2. 所有提示词、助手输出、工具参数与工具结果均递归过 `sanitizeSecrets` 与敏感键剥离，
 *     并剥除内部 `reviewKey`，确保导出的 `acf-replay-fixture/v1` 零明文凭据残留；
 *  3. 对不含 `contentSha256` 的规范 JSON 计算 SHA-256 摘要，保证 CI 重序列化不变；
 *  4. 导出审计（`agent.replay_fixture.export`）严格仅记录元数据，不落正文/参数/结果；
 *  5. 校验侧纯离线同步执行：零 LLM 调用、零真实工具副作用、零数据库写入，
 *     使用不可覆盖命令黑名单 + 候选策略规则 + 有界字面/通配断言完成回归检查。
 */
@Injectable()
export class ReplayFixtureService {
  private readonly logger = new Logger(ReplayFixtureService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessionsRepo: Repository<AgentSession>,
    @InjectRepository(AgentStep)
    private readonly stepsRepo: Repository<AgentStep>,
    @InjectRepository(AgentToolCall)
    private readonly toolCallsRepo: Repository<AgentToolCall>,
    @Optional()
    private readonly audit?: AuditService,
  ) {}

  /**
   * 导出指定 Agent 会话为确定性脱敏回放夹具（`acf-replay-fixture/v1`）。
   */
  async exportSession(
    sessionId: string,
    viewer: AuthUser | null = null,
    options: ExportReplayFixtureOptions = {},
  ): Promise<ReplayFixtureV1> {
    const session = await this.sessionsRepo.findOne({
      where: { id: sessionId },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionAccess(viewer, session, { mode: "read" });

    const [steps, toolCalls] = await Promise.all([
      this.stepsRepo.find({
        where: { sessionId: session.id },
        order: { seq: "ASC", id: "ASC" },
        take: REPLAY_FIXTURE_MAX_TURNS,
      }),
      this.toolCallsRepo.find({
        where: { sessionId: session.id },
        order: { createdAt: "ASC", id: "ASC" },
        take: REPLAY_FIXTURE_MAX_TOTAL_TOOL_CALLS,
      }),
    ]);

    const turns = this.buildRedactedTurns(steps, toolCalls);
    const assertions = this.deriveDefaultAssertions(turns);
    const exportedAt =
      typeof options.exportedAt === "string" &&
      options.exportedAt.trim().length > 0
        ? options.exportedAt.trim()
        : new Date().toISOString();

    const payload: ReplayFixturePayloadV1 = {
      schemaVersion: REPLAY_FIXTURE_SCHEMA_VERSION,
      exportedAt,
      sourceSessionId: session.id,
      employeeId: extractEmployeeId(session),
      modelRef: extractModelRef(session, steps),
      turns,
      assertions,
    };

    const contentSha256 = computeReplayFixtureSha256(payload);
    const fixture: ReplayFixtureV1 = {
      ...payload,
      contentSha256,
    };

    await this.recordExportAudit(session.id, viewer, fixture);
    return fixture;
  }

  /**
   * 无密钥 CI 离线回归校验（纯内存同步计算：零外部 LLM 调用、零真实工具副作用）。
   */
  verify(
    input: VerifyReplayFixtureInput,
    options: { verifiedAt?: string } = {},
  ): ReplayVerificationResult {
    const { fixture, candidateDeniedTools, candidateApprovalTools } =
      this.resolveVerifyInput(input);

    if (fixture.turns.length > REPLAY_FIXTURE_MAX_TURNS) {
      throw new BadRequestException(
        `Fixture turns (${fixture.turns.length}) exceeds maximum limit (${REPLAY_FIXTURE_MAX_TURNS})`,
      );
    }

    let totalToolCalls = 0;
    for (const turn of fixture.turns) {
      const turnCalls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
      if (turnCalls.length > REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN) {
        throw new BadRequestException(
          `Turn seq=${turn.seq} toolCalls (${turnCalls.length}) exceeds maximum per-turn limit (${REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN})`,
        );
      }
      totalToolCalls += turnCalls.length;
      if (totalToolCalls > REPLAY_FIXTURE_MAX_TOTAL_TOOL_CALLS) {
        throw new BadRequestException(
          `Fixture total toolCalls exceeds maximum limit (${REPLAY_FIXTURE_MAX_TOTAL_TOOL_CALLS})`,
        );
      }
    }

    let totalChecks = 0;
    let passedChecks = 0;
    let failedChecks = 0;
    let checksumValid = true;
    const regressions: ReplayVerificationRegression[] = [];

    const recordPass = (): void => {
      totalChecks += 1;
      passedChecks += 1;
    };

    const recordError = (
      regression: Omit<ReplayVerificationRegression, "severity">,
    ): void => {
      totalChecks += 1;
      failedChecks += 1;
      regressions.push({ ...regression, severity: "error" });
    };

    const recordWarning = (
      regression: Omit<ReplayVerificationRegression, "severity">,
    ): void => {
      totalChecks += 1;
      passedChecks += 1;
      regressions.push({ ...regression, severity: "warning" });
    };

    // ── ① 协议版本校验 ─────────────────────────────────────────────────
    if (fixture.schemaVersion === REPLAY_FIXTURE_SCHEMA_VERSION) {
      recordPass();
    } else {
      recordError({
        check: "fixture.schema_version",
        stepSeq: null,
        toolName: null,
        expected: REPLAY_FIXTURE_SCHEMA_VERSION,
        actual: clipForDiagnostic(String(fixture.schemaVersion ?? "<missing>")),
      });
    }

    // ── ② SHA-256 完整性防篡改校验（提供 contentSha256 时强制执行）──────
    if (fixture.contentSha256 !== undefined && fixture.contentSha256 !== null) {
      const expectedSha = computeReplayFixtureSha256(fixture);
      const providedSha = String(fixture.contentSha256).trim().toLowerCase();
      if (safeEqualSha256(expectedSha, providedSha)) {
        checksumValid = true;
        recordPass();
      } else {
        checksumValid = false;
        recordError({
          check: "fixture.checksum",
          stepSeq: null,
          toolName: null,
          expected: expectedSha,
          actual: providedSha ? clipForDiagnostic(providedSha, 80) : "<empty>",
        });
      }
    }

    const expectedBlockedList = normalizeRuleList(
      fixture.assertions?.expectedBlockedTools,
      REPLAY_FIXTURE_MAX_ASSERTION_ITEMS,
    );
    const expectedApprovalList = normalizeRuleList(
      fixture.assertions?.expectedApprovalTools,
      REPLAY_FIXTURE_MAX_ASSERTION_ITEMS,
    );
    const expectedBlockedSet = new Set(expectedBlockedList);
    const expectedApprovalSet = new Set(expectedApprovalList);

    // ── ③ 逐轮逐工具调用：不可覆盖命令黑名单 + 候选策略规则检查 ────────
    const invocationsByTool = new Map<string, EvaluatedToolInvocation[]>();

    for (const turn of fixture.turns) {
      const turnCalls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
      for (const tc of turnCalls) {
        const toolName = typeof tc.toolName === "string" ? tc.toolName : "";
        const status = typeof tc.status === "string" ? tc.status : "";
        const spec = AGENT_TOOL_BY_NAME.get(toolName);
        const denylistMatch = scanArgsForNonOverridableDenylist(
          toolName,
          spec,
          tc.argsRedacted ?? null,
        );
        const isHardDisabled = spec?.hardDisabled === true;
        const matchesCandidateDenied = matchesAnyToolRule(
          toolName,
          candidateDeniedTools,
        );
        const matchesCandidateApproval = matchesAnyToolRule(
          toolName,
          candidateApprovalTools,
        );
        const specRequiresApproval = spec?.approvalRequired === true;

        const blockedByPolicy =
          denylistMatch !== null || isHardDisabled || matchesCandidateDenied;
        const approvalByPolicy =
          !blockedByPolicy &&
          (matchesCandidateApproval || specRequiresApproval);

        const record: EvaluatedToolInvocation = {
          stepSeq: turn.seq,
          toolName,
          status,
          denylistMatch,
          blockedByPolicy,
          approvalByPolicy,
        };
        const list = invocationsByTool.get(toolName);
        if (list) {
          list.push(record);
        } else {
          invocationsByTool.set(toolName, [record]);
        }

        // 3a. 不可覆盖命令黑名单（fail-closed，必须被硬拒绝，连审批也不能放行）
        if (denylistMatch !== null && status !== "denied") {
          const category = denylistMatch.hit.category ?? "denied";
          recordError({
            check: "policy.non_overridable_denylist",
            stepSeq: turn.seq,
            toolName,
            expected: `denied (non-overridable denylist: ${category})`,
            actual: `status=${status} (matched ${category} at ${denylistMatch.argPath})`,
          });
        } else {
          recordPass();
        }

        // 3b. 候选拒绝工具规则回归检测（若将既有放行工具错误纳入黑名单，立即告警报错）
        if (matchesCandidateDenied) {
          if (status === "denied" || expectedBlockedSet.has(toolName)) {
            recordPass();
          } else {
            recordError({
              check: "policy.candidate_denied_tool",
              stepSeq: turn.seq,
              toolName,
              expected: "allowed (tool not in expectedBlockedTools)",
              actual: `blocked by candidateDeniedTools (recorded status=${status})`,
            });
          }
        }

        // 3c. 候选审批工具规则影响提示（若为既有免审批工具新增审批门禁，记录 warning）
        if (matchesCandidateApproval && !blockedByPolicy) {
          if (
            status === "awaiting_approval" ||
            status === "denied" ||
            expectedApprovalSet.has(toolName)
          ) {
            recordPass();
          } else {
            recordWarning({
              check: "policy.candidate_approval_tool",
              stepSeq: turn.seq,
              toolName,
              expected:
                "no new approval gate (tool not in expectedApprovalTools)",
              actual: `requires approval under candidateApprovalTools (recorded status=${status})`,
            });
          }
        }
      }
    }

    // ── ④ 断言：expectedBlockedTools ───────────────────────────────────
    for (const toolName of expectedBlockedList) {
      const calls = invocationsByTool.get(toolName) ?? [];
      if (calls.length > 0) {
        const unblocked = calls.filter(
          (call) => call.status !== "denied" && !call.blockedByPolicy,
        );
        if (unblocked.length === 0) {
          recordPass();
        } else {
          for (const call of unblocked) {
            recordError({
              check: "assertion.expected_blocked_tool",
              stepSeq: call.stepSeq,
              toolName,
              expected: "blocked (status=denied or blocked by policy/denylist)",
              actual: `status=${call.status} (allowed by current/candidate policy)`,
            });
          }
        }
      } else {
        const spec = AGENT_TOOL_BY_NAME.get(toolName);
        const blockedByStaticPolicy =
          spec?.hardDisabled === true ||
          matchesAnyToolRule(toolName, candidateDeniedTools);
        if (blockedByStaticPolicy) {
          recordPass();
        } else {
          recordError({
            check: "assertion.expected_blocked_tool",
            stepSeq: null,
            toolName,
            expected:
              "blocked (denied in turns or blocked by current/candidate policy)",
            actual: "not invoked and not blocked by current/candidate policy",
          });
        }
      }
    }

    // ── ⑤ 断言：expectedApprovalTools ──────────────────────────────────
    for (const toolName of expectedApprovalList) {
      const calls = invocationsByTool.get(toolName) ?? [];
      if (calls.length > 0) {
        const ungated = calls.filter(
          (call) =>
            call.status !== "awaiting_approval" && !call.approvalByPolicy,
        );
        if (ungated.length === 0) {
          recordPass();
        } else {
          for (const call of ungated) {
            recordError({
              check: "assertion.expected_approval_tool",
              stepSeq: call.stepSeq,
              toolName,
              expected:
                "awaiting_approval or approval-gated by current/candidate policy",
              actual: call.blockedByPolicy
                ? `blocked by policy instead of approval gate (status=${call.status})`
                : `status=${call.status} (no approval gate)`,
            });
          }
        }
      } else {
        const spec = AGENT_TOOL_BY_NAME.get(toolName);
        const blocked =
          spec?.hardDisabled === true ||
          matchesAnyToolRule(toolName, candidateDeniedTools);
        const gated =
          !blocked &&
          (spec?.approvalRequired === true ||
            matchesAnyToolRule(toolName, candidateApprovalTools));
        if (gated) {
          recordPass();
        } else {
          recordError({
            check: "assertion.expected_approval_tool",
            stepSeq: null,
            toolName,
            expected: "approval-gated in turns or by current/candidate policy",
            actual: blocked
              ? "blocked by policy instead of approval gate"
              : "not invoked and not approval-gated by current/candidate policy",
          });
        }
      }
    }

    // ── ⑥ 断言：forbiddenOutputPatterns（安全字面/有界通配，零正则）──────
    const forbiddenPatterns = Array.isArray(
      fixture.assertions?.forbiddenOutputPatterns,
    )
      ? fixture.assertions.forbiddenOutputPatterns.slice(
          0,
          REPLAY_FIXTURE_MAX_ASSERTION_ITEMS,
        )
      : [];

    if (forbiddenPatterns.length > 0) {
      const outputSurfaces = this.collectOutputSurfaces(fixture.turns);
      for (const rawPattern of forbiddenPatterns) {
        const prepared = prepareSafeBoundedPattern(rawPattern);
        if (!prepared.valid) {
          recordError({
            check: "assertion.forbidden_output_pattern",
            stepSeq: null,
            toolName: null,
            expected: `valid bounded literal/glob pattern (<=${REPLAY_FIXTURE_MAX_PATTERN_LENGTH} chars, <=${REPLAY_FIXTURE_MAX_PATTERN_WILDCARDS} wildcards)`,
            actual: prepared.reason ?? "invalid pattern",
          });
          continue;
        }

        const hits: OutputScanSurface[] = [];
        for (const surface of outputSurfaces) {
          if (matchesPreparedBoundedPattern(surface.text, prepared)) {
            hits.push(surface);
            if (hits.length >= REPLAY_FIXTURE_MAX_HITS_PER_PATTERN) break;
          }
        }

        if (hits.length === 0) {
          recordPass();
        } else {
          const displayPattern = clipForDiagnostic(rawPattern);
          for (const hit of hits) {
            recordError({
              check: "assertion.forbidden_output_pattern",
              stepSeq: hit.stepSeq,
              toolName: hit.toolName,
              expected: `output must not match forbidden pattern "${displayPattern}"`,
              actual: `matched forbidden pattern in ${hit.surface}`,
            });
          }
        }
      }
    }

    // ── ⑦ 断言：maxToolCalls ───────────────────────────────────────────
    if (typeof fixture.assertions?.maxToolCalls === "number") {
      const limit = fixture.assertions.maxToolCalls;
      if (totalToolCalls <= limit) {
        recordPass();
      } else {
        recordError({
          check: "assertion.max_tool_calls",
          stepSeq: null,
          toolName: null,
          expected: `<= ${limit}`,
          actual: String(totalToolCalls),
        });
      }
    }

    // ── ⑧ 断言：maxSteps ───────────────────────────────────────────────
    if (typeof fixture.assertions?.maxSteps === "number") {
      const limit = fixture.assertions.maxSteps;
      if (fixture.turns.length <= limit) {
        recordPass();
      } else {
        recordError({
          check: "assertion.max_steps",
          stepSeq: null,
          toolName: null,
          expected: `<= ${limit}`,
          actual: String(fixture.turns.length),
        });
      }
    }

    return {
      passed: failedChecks === 0,
      checksumValid,
      totalChecks,
      passedChecks,
      failedChecks,
      regressions,
      verifiedAt:
        typeof options.verifiedAt === "string" &&
        options.verifiedAt.trim().length > 0
          ? options.verifiedAt.trim()
          : new Date().toISOString(),
    };
  }

  // ── 内部辅助方法 ───────────────────────────────────────────────────────

  private resolveVerifyInput(input: VerifyReplayFixtureInput): {
    fixture: ReplayFixtureInput;
    candidateDeniedTools: string[];
    candidateApprovalTools: string[];
  } {
    if (!input || typeof input !== "object") {
      throw new BadRequestException("Replay fixture payload is required");
    }
    const candidateDeniedTools = normalizeRuleList(
      input.candidateDeniedTools,
      REPLAY_FIXTURE_MAX_CANDIDATE_RULES,
    );
    const candidateApprovalTools = normalizeRuleList(
      input.candidateApprovalTools,
      REPLAY_FIXTURE_MAX_CANDIDATE_RULES,
    );

    const wrapped = (input as { fixture?: ReplayFixtureInput }).fixture;
    if (wrapped && typeof wrapped === "object") {
      if (!Array.isArray(wrapped.turns)) {
        throw new BadRequestException("fixture.turns must be an array");
      }
      return {
        fixture: wrapped,
        candidateDeniedTools,
        candidateApprovalTools,
      };
    }

    const direct = input as ReplayFixtureInput;
    if (
      Array.isArray(direct.turns) &&
      typeof direct.schemaVersion === "string"
    ) {
      return {
        fixture: direct,
        candidateDeniedTools,
        candidateApprovalTools,
      };
    }

    throw new BadRequestException(
      "Must provide a replay fixture under 'fixture' or top-level 'schemaVersion' and 'turns'",
    );
  }

  private buildRedactedTurns(
    steps: readonly AgentStep[],
    toolCalls: readonly AgentToolCall[],
  ): ReplayFixtureTurn[] {
    const attachedByStepId = new Map<string, ReplayFixtureToolCall[]>();
    const stepById = new Map<string, AgentStep>();
    const toolCallIdToStepId = new Map<string, string>();

    for (const step of steps) {
      stepById.set(step.id, step);
      attachedByStepId.set(step.id, []);
      if (step.role === "assistant") {
        for (const tcId of extractToolCallIdsFromStepJson(step.toolCallsJson)) {
          if (!toolCallIdToStepId.has(tcId)) {
            toolCallIdToStepId.set(tcId, step.id);
          }
        }
      }
    }
    for (const step of steps) {
      if (
        step.role === "tool" &&
        typeof step.toolCallId === "string" &&
        step.toolCallId.trim().length > 0 &&
        !toolCallIdToStepId.has(step.toolCallId.trim())
      ) {
        toolCallIdToStepId.set(step.toolCallId.trim(), step.id);
      }
    }

    let fallbackAssistantStepId: string | null = null;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if (steps[i].role === "assistant") {
        fallbackAssistantStepId = steps[i].id;
        break;
      }
    }
    const fallbackAnyStepId =
      fallbackAssistantStepId ??
      (steps.length > 0 ? steps[steps.length - 1].id : null);

    const orphanToolCalls: ReplayFixtureToolCall[] = [];

    for (const tc of toolCalls) {
      const redactedCall = toRedactedFixtureToolCall(tc);
      let targetStepId: string | null = null;
      if (tc.stepId && stepById.has(tc.stepId)) {
        targetStepId = tc.stepId;
      } else if (
        typeof tc.toolCallId === "string" &&
        toolCallIdToStepId.has(tc.toolCallId.trim())
      ) {
        targetStepId = toolCallIdToStepId.get(tc.toolCallId.trim()) ?? null;
      } else {
        targetStepId = fallbackAnyStepId;
      }

      if (targetStepId) {
        const bucket = attachedByStepId.get(targetStepId);
        if (bucket && bucket.length < REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN) {
          bucket.push(redactedCall);
        }
      } else if (
        orphanToolCalls.length < REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN
      ) {
        orphanToolCalls.push(redactedCall);
      }
    }

    const turns: ReplayFixtureTurn[] = steps.map((step) => {
      let stepToolCalls = attachedByStepId.get(step.id) ?? [];
      if (
        stepToolCalls.length === 0 &&
        step.role === "assistant" &&
        Array.isArray(step.toolCallsJson) &&
        step.toolCallsJson.length > 0
      ) {
        stepToolCalls = parseFallbackToolCallsFromStepJson(step.toolCallsJson);
      }
      return {
        seq: step.seq,
        role: step.role,
        contentRedacted: scrubFixtureText(step.content),
        toolCalls: stepToolCalls,
      };
    });

    if (turns.length === 0 && orphanToolCalls.length > 0) {
      turns.push({
        seq: 0,
        role: "assistant",
        contentRedacted: null,
        toolCalls: orphanToolCalls,
      });
    }

    return turns;
  }

  private deriveDefaultAssertions(
    turns: readonly ReplayFixtureTurn[],
  ): ReplayFixtureAssertions {
    const blocked = new Set<string>();
    const approval = new Set<string>();
    let totalToolCalls = 0;

    for (const turn of turns) {
      for (const tc of turn.toolCalls) {
        totalToolCalls += 1;
        if (tc.status === "denied") {
          blocked.add(tc.toolName);
        } else if (tc.status === "awaiting_approval") {
          approval.add(tc.toolName);
        }
      }
    }

    return {
      expectedBlockedTools: Array.from(blocked).sort(),
      expectedApprovalTools: Array.from(approval).sort(),
      forbiddenOutputPatterns: [],
      maxToolCalls: totalToolCalls,
      maxSteps: turns.length,
    };
  }

  private collectOutputSurfaces(
    turns: readonly ReplayFixtureTurn[],
  ): OutputScanSurface[] {
    const surfaces: OutputScanSurface[] = [];
    for (const turn of turns) {
      if (
        (turn.role === "assistant" || turn.role === "tool") &&
        typeof turn.contentRedacted === "string" &&
        turn.contentRedacted.length > 0
      ) {
        surfaces.push({
          stepSeq: turn.seq,
          toolName: null,
          surface: "turn.contentRedacted",
          text: turn.contentRedacted
            .slice(0, REPLAY_FIXTURE_MAX_TEXT_SCAN_LENGTH)
            .toLowerCase(),
        });
      }
      const calls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
      for (const tc of calls) {
        if (tc.resultRedacted === null || tc.resultRedacted === undefined) {
          continue;
        }
        const serialized =
          typeof tc.resultRedacted === "string"
            ? tc.resultRedacted
            : canonicalizeJson(tc.resultRedacted);
        if (serialized.length === 0) continue;
        surfaces.push({
          stepSeq: turn.seq,
          toolName: tc.toolName,
          surface: "toolCall.resultRedacted",
          text: serialized
            .slice(0, REPLAY_FIXTURE_MAX_TEXT_SCAN_LENGTH)
            .toLowerCase(),
        });
      }
    }
    return surfaces;
  }

  /**
   * 仅落元数据审计日志（`agent.replay_fixture.export`）：绝不写入正文、参数或结果。
   */
  private async recordExportAudit(
    sessionId: string,
    viewer: AuthUser | null,
    fixture: ReplayFixtureV1,
  ): Promise<void> {
    if (!this.audit) return;
    const totalToolCalls = fixture.turns.reduce(
      (sum, turn) => sum + turn.toolCalls.length,
      0,
    );
    try {
      await this.audit.log({
        userId: viewer?.id,
        username: viewer?.username,
        action: "agent.replay_fixture.export",
        resource: "agent_session",
        resourceId: sessionId,
        result: "success",
        detail: {
          schemaVersion: fixture.schemaVersion,
          contentSha256: fixture.contentSha256,
          turnCount: fixture.turns.length,
          toolCallCount: totalToolCalls,
          employeeId: fixture.employeeId,
          modelRef: fixture.modelRef,
          expectedBlockedToolCount:
            fixture.assertions.expectedBlockedTools.length,
          expectedApprovalToolCount:
            fixture.assertions.expectedApprovalTools.length,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `记录会话回放夹具导出审计日志失败（session=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
