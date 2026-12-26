import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import type { DataSource } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { RuntimeSecretScrubber } from "../../../common/utils/runtime-secret-scrubber.util";
import {
  AiService,
  type MultimodalMessage,
  type MultimodalRequest,
  type MultimodalResponse,
  type ToolCall,
} from "../../ai/ai.service";
import { parseProviderModelVariant } from "../../ai/provider-ref";
import type { PriceBook } from "../../cost-attribution/cost-attribution.pricing";
import {
  resolveAliasChain,
  type LlmGatewayAliasMap,
} from "../../llm-gateway/llm-gateway-alias";
import { LlmGatewayAliasService } from "../../llm-gateway/llm-gateway-alias.service";
import {
  estimateCostMicroUsdFromBook,
  loadDiagnosticsPriceBook,
  toNonNegativeInt,
} from "../diagnostics/agent-diagnostics.metrics.util";
import type { AgentSession } from "../entities/agent-session.entity";
import type { AgentStep } from "../entities/agent-step.entity";
import type { AgentToolCall } from "../entities/agent-tool-call.entity";
import type { AvailableModelsResponseDto } from "../model-preference/dto/session-model-preference.dto";
import { SESSION_MODEL_ALIAS_KEYS } from "../model-preference/entities/agent-session-model-preference.entity";
import {
  extractSessionEmployeeId,
  formatProviderModelRef,
} from "../model-preference/model-catalog.util";
import { SessionModelPreferenceService } from "../model-preference/session-model-preference.service";
import { resolveSystemContent } from "../runtime/agent-runtime-realtime.collaborator";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  ArenaCompareRequestDto,
  ArenaCompareResponseDto,
  ArenaCompareSummaryDto,
  ArenaModelResultDto,
} from "./dto/arena.dto";

const PROMPT_MAX_CHARS = 16_000;
const SYSTEM_PROMPT_MAX_CHARS = 8_000;
const MODEL_REF_MAX_CHARS = 160;
const MIN_MODEL_REFS = 2;
const MAX_MODEL_REFS = 4;
const MAX_TOKENS_LIMIT = 8_192;

const MAX_CONTEXT_STEPS = 16;
const MAX_CONTEXT_CHARS = 24_000;
const MAX_HISTORY_MESSAGE_CHARS = 4_000;
const TOOL_ARGS_PREVIEW_MAX_CHARS = 320;
const ERROR_MESSAGE_MAX_CHARS = 360;

const DEFAULT_LANE_TIMEOUT_MS = 60_000;
const MIN_LANE_TIMEOUT_MS = 100;
const MAX_LANE_TIMEOUT_MS = 180_000;

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STANDARD_ALIAS_SET = new Set<string>(SESSION_MODEL_ALIAS_KEYS);

/** 扩展请求形态：兼容 `AiService` 请求并在底层支持时透传可选 temperature。 */
type ArenaMultimodalRequest = MultimodalRequest & {
  temperature?: number;
};

/** 扩展响应形态：透传上游或流式适配层可能返回的 finishReason。 */
type ArenaMultimodalResponse = MultimodalResponse & {
  finishReason?: string;
};

type ResolvedLanePlan =
  | {
      ok: true;
      modelRef: string;
      providerRef: string;
      resolvedProvider?: string;
      resolvedModel?: string;
    }
  | {
      ok: false;
      modelRef: string;
      resolvedProvider?: string;
      resolvedModel?: string;
      errorMessage: string;
    };

function isLaneFailure(
  plan: ResolvedLanePlan,
): plan is Extract<ResolvedLanePlan, { ok: false }> {
  return !plan.ok;
}

interface SessionContextLoadResult {
  historyMessages: MultimodalMessage[];
  defaultSystemPrompt: string | null;
  employeeId?: string;
}

function isEmptyModelResponse(res: ArenaMultimodalResponse): boolean {
  const hasContent = Boolean(res.content && res.content.length > 0);
  const hasTools = Boolean(res.toolCalls && res.toolCalls.length > 0);
  const hasModel = Boolean(res.model && res.model.trim().length > 0);
  const tokensIn = toNonNegativeInt(res.usage?.tokensIn);
  const tokensOut = toNonNegativeInt(res.usage?.tokensOut);
  return (
    !hasContent && !hasTools && !hasModel && tokensIn === 0 && tokensOut === 0
  );
}

function formatHistoricalToolCalls(
  rawCalls: unknown[] | null | undefined,
  scrubber: RuntimeSecretScrubber,
): string {
  if (!Array.isArray(rawCalls) || rawCalls.length === 0) return "";
  const lines: string[] = [];
  for (const item of rawCalls) {
    if (!item || typeof item !== "object") continue;
    const call = item as Partial<ToolCall>;
    const name =
      typeof call.function?.name === "string" && call.function.name.trim()
        ? call.function.name.trim()
        : "unknown_tool";
    const rawArgs =
      typeof call.function?.arguments === "string"
        ? call.function.arguments
        : "";
    const safeArgs = scrubber.scrub(rawArgs, {
      preserveDigests: true,
      maxLength: TOOL_ARGS_PREVIEW_MAX_CHARS,
    });
    lines.push(`- ${name}(${safeArgs || "{}"})`);
  }
  if (lines.length === 0) return "";
  return `[历史工具调用记录（对比模式已禁用外部工具）]\n${lines.join("\n")}`;
}

function formatToolLedgerSummary(
  row: AgentToolCall | undefined,
  scrubber: RuntimeSecretScrubber,
): string {
  if (!row) return "【历史工具结果未记录】";
  if (row.status === "ok") {
    const rawText =
      typeof row.resultJson === "string"
        ? row.resultJson
        : JSON.stringify(row.resultJson ?? {});
    return scrubber.scrub(rawText, {
      preserveDigests: true,
      maxLength: MAX_HISTORY_MESSAGE_CHARS,
    });
  }
  const errNote = row.errorMessage
    ? `：${scrubber.scrub(row.errorMessage, { maxLength: ERROR_MESSAGE_MAX_CHARS })}`
    : "";
  return `【历史工具调用状态：${row.status}${errNote}】`;
}

/**
 * FEAT-MULTI-MODEL-ARENA：多模型并行对比竞技场服务。
 *
 * 硬性隔离不变量：
 *  1. 强制 `tools: []`、`toolChoice: "none"` 且 `sessionId: null`，绝不执行任何外部工具，
 *     绝不写入 `agent_steps`，绝不修改原会话状态，也不污染原会话的用量台账；
 *  2. 传入可选 `sessionId` 时先经 `assertAgentSessionAccess(viewer, session, { mode: "read" })`
 *     校验属主（非属主同形 404），仅只读加载脱敏后的最近若干轮上下文作为背景；
 *  3. 通过 `Promise.allSettled` 与单路独立超时信号并行调用 2..4 路模型，单路超时或异常
 *     绝不中断兄弟模型返回；
 *  4. 历史上下文、模型正文与错误文案均通过 `RuntimeSecretScrubber` 做兜底脱敏。
 */
@Injectable()
export class AgentArenaService {
  private readonly logger = new Logger(AgentArenaService.name);

  constructor(
    @Optional() private readonly aiService?: AiService,
    @Optional() private readonly sessions?: AgentSessionService,
    @Optional()
    private readonly modelPreferences?: SessionModelPreferenceService,
    @Optional() private readonly aliasService?: LlmGatewayAliasService,
    @Optional() @InjectDataSource() private readonly dataSource?: DataSource,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  async compare(
    dto: ArenaCompareRequestDto,
    viewer: AuthUser | null | undefined,
  ): Promise<ArenaCompareResponseDto> {
    const prompt = this.validatePrompt(dto?.prompt);
    const systemPromptOverride = this.validateSystemPrompt(dto?.systemPrompt);
    const modelRefs = this.validateAndDedupeModelRefs(dto?.modelRefs);
    const temperature = this.validateTemperature(dto?.temperature);
    const maxTokens = this.validateMaxTokens(dto?.maxTokens);
    const sessionId = this.validateSessionId(dto?.sessionId);

    const scrubber = new RuntimeSecretScrubber();

    let sessionContext: SessionContextLoadResult | null = null;
    if (sessionId) {
      sessionContext = await this.loadReadOnlySessionContext(
        sessionId,
        viewer ?? null,
        scrubber,
      );
    }

    const sharedMessages = this.buildArenaMessages(
      prompt,
      systemPromptOverride,
      sessionContext,
    );

    const [catalog, fallbackAliasMap, priceBook] = await Promise.all([
      this.loadAvailableModelsCatalog(
        viewer ?? null,
        sessionContext?.employeeId,
      ),
      this.modelPreferences ? Promise.resolve(null) : this.loadAliasMap(),
      loadDiagnosticsPriceBook(this.dataSource, this.logger),
    ]);

    const lanePlans = modelRefs.map((ref) =>
      this.resolveLanePlan(ref, catalog, fallbackAliasMap),
    );

    const laneTimeoutMs = this.resolveLaneTimeoutMs();
    const wallStartedAt = Date.now();

    const settled = await Promise.allSettled(
      lanePlans.map((plan) =>
        this.executeLane(plan, {
          messages: sharedMessages,
          temperature,
          maxTokens,
          laneTimeoutMs,
          priceBook,
          scrubber,
        }),
      ),
    );

    const totalWallMs = Math.max(0, Date.now() - wallStartedAt);

    const results: ArenaModelResultDto[] = settled.map((entry, idx) => {
      if (entry.status === "fulfilled") {
        return entry.value;
      }
      const plan = lanePlans[idx];
      const safeErr = scrubber.scrubError(entry.reason, {
        maxLength: ERROR_MESSAGE_MAX_CHARS,
      });
      return this.buildErrorResult({
        modelRef: plan.modelRef,
        resolvedProvider: plan.resolvedProvider,
        resolvedModel: plan.resolvedModel,
        errorMessage: safeErr || "模型调用发生未知异常",
        latencyMs: totalWallMs,
      });
    });

    const summary = this.buildSummary(results, totalWallMs);

    return {
      results,
      summary,
      ...(sessionId
        ? {
            sessionId,
            contextMessageCount: sessionContext?.historyMessages.length ?? 0,
          }
        : {}),
    };
  }

  // ── 1. 输入校验与模型引用去重 ────────────────────────────────────────────

  private validatePrompt(raw: unknown): string {
    if (typeof raw !== "string") {
      throw new BadRequestException("prompt 必填且必须为字符串");
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw new BadRequestException("prompt 不能为空白字符串");
    }
    if (raw.length > PROMPT_MAX_CHARS) {
      throw new BadRequestException(
        `prompt 长度不能超过 ${PROMPT_MAX_CHARS} 字符`,
      );
    }
    return trimmed;
  }

  private validateSystemPrompt(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new BadRequestException("systemPrompt 必须为字符串");
    }
    if (raw.length > SYSTEM_PROMPT_MAX_CHARS) {
      throw new BadRequestException(
        `systemPrompt 长度不能超过 ${SYSTEM_PROMPT_MAX_CHARS} 字符`,
      );
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private validateAndDedupeModelRefs(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
      throw new BadRequestException("modelRefs 必填且必须为字符串数组");
    }
    if (raw.length < MIN_MODEL_REFS) {
      throw new BadRequestException(
        `modelRefs 至少需要 ${MIN_MODEL_REFS} 个模型或别名引用`,
      );
    }

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== "string") {
        throw new BadRequestException("modelRefs 每一项均必须为非空字符串");
      }
      const trimmed = item.trim();
      if (!trimmed) {
        throw new BadRequestException("modelRefs 中不能包含空白模型引用");
      }
      if (trimmed.length > MODEL_REF_MAX_CHARS) {
        throw new BadRequestException(
          `modelRefs 单项长度不能超过 ${MODEL_REF_MAX_CHARS} 字符`,
        );
      }
      const normalized = STANDARD_ALIAS_SET.has(trimmed.toLowerCase())
        ? trimmed.toLowerCase()
        : trimmed;
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      deduped.push(normalized);
    }

    if (deduped.length < MIN_MODEL_REFS || deduped.length > MAX_MODEL_REFS) {
      throw new BadRequestException(
        `modelRefs 去重后须保留 ${MIN_MODEL_REFS} 至 ${MAX_MODEL_REFS} 个不同的模型或别名引用（当前去重后为 ${deduped.length} 个）`,
      );
    }
    return deduped;
  }

  private validateTemperature(raw: unknown): number | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (
      typeof raw !== "number" ||
      !Number.isFinite(raw) ||
      raw < 0 ||
      raw > 2
    ) {
      throw new BadRequestException("temperature 必须位于 [0, 2] 区间内");
    }
    return raw;
  }

  private validateMaxTokens(raw: unknown): number | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (
      typeof raw !== "number" ||
      !Number.isSafeInteger(raw) ||
      raw < 1 ||
      raw > MAX_TOKENS_LIMIT
    ) {
      throw new BadRequestException(
        `maxTokens 必须为 1..${MAX_TOKENS_LIMIT} 的正整数`,
      );
    }
    return raw;
  }

  private validateSessionId(raw: unknown): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string") {
      throw new BadRequestException("sessionId 必须为合法 UUID 字符串");
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!UUID_SHAPE_RE.test(trimmed)) {
      throw new BadRequestException("sessionId 格式非法，必须为合法 UUID");
    }
    return trimmed;
  }

  // ── 2. 可选会话只读上下文加载与脱敏 ──────────────────────────────────────

  private async loadReadOnlySessionContext(
    sessionId: string,
    viewer: AuthUser | null,
    scrubber: RuntimeSecretScrubber,
  ): Promise<SessionContextLoadResult> {
    if (!this.sessions) {
      throw new BadRequestException(
        "当前运行环境未装配会话服务，无法带入 sessionId 历史上下文",
      );
    }
    const session: AgentSession = await this.sessions.requireById(sessionId);
    // 严格校验属主（非属主与不存在同形 404），只读访问绝不修改原会话。
    assertAgentSessionAccess(viewer, session, { mode: "read" });

    const [steps, toolCalls] = await Promise.all([
      this.sessions.listSteps(sessionId),
      this.sessions.listToolCalls(sessionId),
    ]);

    const historyMessages = this.reconstructSanitizedRecentHistory(
      steps,
      toolCalls,
      scrubber,
    );
    const rawSystem = resolveSystemContent(session);
    const defaultSystemPrompt = rawSystem
      ? scrubber.scrub(rawSystem, {
          preserveDigests: true,
          maxLength: SYSTEM_PROMPT_MAX_CHARS,
        })
      : null;

    const employeeId =
      extractSessionEmployeeId(session.contextJson) ?? undefined;
    return {
      historyMessages,
      defaultSystemPrompt: defaultSystemPrompt || null,
      employeeId,
    };
  }

  private reconstructSanitizedRecentHistory(
    steps: readonly AgentStep[],
    toolCalls: readonly AgentToolCall[],
    scrubber: RuntimeSecretScrubber,
  ): MultimodalMessage[] {
    if (!Array.isArray(steps) || steps.length === 0) return [];

    const sorted = [...steps].sort((a, b) => a.seq - b.seq);
    const nonSystem = sorted.filter((s) => s.role !== "system");
    const recentSteps = nonSystem.slice(-MAX_CONTEXT_STEPS);

    const answeredCallIds = new Set(
      recentSteps
        .filter((s) => s.role === "tool" && s.toolCallId)
        .map((s) => s.toolCallId as string),
    );
    const ledgerByCallId = new Map<string, AgentToolCall>();
    for (const tc of toolCalls) {
      if (tc.toolCallId) ledgerByCallId.set(tc.toolCallId, tc);
    }

    const candidates: MultimodalMessage[] = [];
    const pushSafe = (role: "user" | "assistant", raw: string) => {
      const cleaned = scrubber
        .scrub(raw, {
          preserveDigests: true,
          maxLength: MAX_HISTORY_MESSAGE_CHARS,
        })
        .trim();
      if (!cleaned) return;
      candidates.push({ role, content: cleaned });
    };

    for (const step of recentSteps) {
      if (step.summary) {
        const foldedRole = step.role === "assistant" ? "assistant" : "user";
        pushSafe(foldedRole, `[阶段小结] ${step.summary}`);
        continue;
      }
      if (step.role === "user") {
        pushSafe("user", step.content ?? "");
        continue;
      }
      if (step.role === "tool") {
        const label = step.toolCallId
          ? `[历史工具输出 ${step.toolCallId}]`
          : "[历史工具输出]";
        pushSafe("user", `${label}\n${step.content ?? ""}`);
        continue;
      }
      if (step.role === "assistant") {
        const textPart = (step.content ?? "").trim();
        const callsNote = formatHistoricalToolCalls(
          step.toolCallsJson,
          scrubber,
        );
        const combined = [textPart, callsNote].filter(Boolean).join("\n\n");
        if (combined) {
          pushSafe("assistant", combined);
        }

        const calls = Array.isArray(step.toolCallsJson)
          ? (step.toolCallsJson as ToolCall[])
          : [];
        for (const call of calls) {
          if (!call?.id || answeredCallIds.has(call.id)) continue;
          const row = ledgerByCallId.get(call.id);
          if (!row) continue;
          const toolName = call.function?.name ?? row.toolName ?? "tool";
          pushSafe(
            "user",
            `[历史工具输出 ${toolName}/${call.id}]\n${formatToolLedgerSummary(row, scrubber)}`,
          );
          answeredCallIds.add(call.id);
        }
      }
    }

    // 倒序按字符预算裁剪（优先保留最近轮次），最终还原时间正序。
    const bounded: MultimodalMessage[] = [];
    let usedChars = 0;
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const msg = candidates[i];
      const len = typeof msg.content === "string" ? msg.content.length : 0;
      if (usedChars > 0 && usedChars + len > MAX_CONTEXT_CHARS) {
        break;
      }
      bounded.push(msg);
      usedChars += len;
    }
    bounded.reverse();
    return bounded;
  }

  private buildArenaMessages(
    prompt: string,
    systemPromptOverride: string | null,
    sessionContext: SessionContextLoadResult | null,
  ): MultimodalMessage[] {
    const messages: MultimodalMessage[] = [];
    const effectiveSystem =
      systemPromptOverride ?? sessionContext?.defaultSystemPrompt ?? null;
    if (effectiveSystem) {
      messages.push({ role: "system", content: effectiveSystem });
    }
    if (sessionContext && sessionContext.historyMessages.length > 0) {
      messages.push(...sessionContext.historyMessages);
    }
    messages.push({ role: "user", content: prompt });
    return messages;
  }

  // ── 3. 可用模型与别名解析（复用 SessionModelPreferenceService） ───────────

  private async loadAvailableModelsCatalog(
    viewer: AuthUser | null,
    employeeId?: string,
  ): Promise<AvailableModelsResponseDto | null> {
    if (!this.modelPreferences) return null;
    try {
      return await this.modelPreferences.listAvailableModels(
        viewer as AuthUser,
        employeeId,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `arena listAvailableModels failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private async loadAliasMap(): Promise<LlmGatewayAliasMap> {
    if (!this.aliasService) return {};
    try {
      return await this.aliasService.readAliasMap();
    } catch (err: unknown) {
      this.logger.warn(
        `arena readAliasMap failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {};
    }
  }

  private resolveLanePlan(
    modelRef: string,
    catalog: AvailableModelsResponseDto | null,
    fallbackAliasMap: LlmGatewayAliasMap | null,
  ): ResolvedLanePlan {
    // 1. 优先复用 SessionModelPreferenceService 产出的受控可用模型清单与别名映射。
    if (catalog) {
      return this.resolveLanePlanFromCatalog(modelRef, catalog);
    }

    // 2. 轻量单测 / 未装配 SessionModelPreferenceService 时的兼容回退路径。
    if (/[/#]/.test(modelRef)) {
      const parsed = parseProviderModelVariant(modelRef);
      if (!parsed) {
        return {
          ok: false,
          modelRef,
          errorMessage: `模型引用「${modelRef}」格式非法，应为标准别名、providerId、provider/model 或 provider/model#variant`,
        };
      }
      return {
        ok: true,
        modelRef,
        providerRef: modelRef,
        resolvedProvider: parsed.provider,
        resolvedModel: parsed.model,
      };
    }

    if (fallbackAliasMap && modelRef in fallbackAliasMap) {
      try {
        const resolved = resolveAliasChain(fallbackAliasMap, modelRef);
        const providerId = resolved.providerId?.trim().toLowerCase();
        const model = resolved.model.trim();
        if (providerId && model) {
          return {
            ok: true,
            modelRef,
            providerRef: formatProviderModelRef(providerId, model),
            resolvedProvider: providerId,
            resolvedModel: model,
          };
        }
      } catch (err: unknown) {
        return {
          ok: false,
          modelRef,
          errorMessage: `模型别名「${modelRef}」解析失败：${
            err instanceof Error ? err.message : String(err)
          }`,
        };
      }
    }

    return {
      ok: true,
      modelRef,
      providerRef: modelRef,
    };
  }

  private resolveLanePlanFromCatalog(
    modelRef: string,
    catalog: AvailableModelsResponseDto,
  ): ResolvedLanePlan {
    // A. 标准档位别名（fast / balanced / reasoning）
    if (STANDARD_ALIAS_SET.has(modelRef)) {
      const aliasOpt = catalog.aliases.find((a) => a.alias === modelRef);
      if (!aliasOpt) {
        return {
          ok: false,
          modelRef,
          errorMessage: `标准档位「${modelRef}」不在当前企业策略允许范围内`,
        };
      }
      if (!aliasOpt.configured || !aliasOpt.target) {
        return {
          ok: false,
          modelRef,
          errorMessage: `标准档位「${modelRef}」尚未映射到可用模型，或目标 Provider 已禁用`,
        };
      }
      const provider = aliasOpt.target.provider.trim().toLowerCase();
      const model = aliasOpt.target.model.trim();
      return {
        ok: true,
        modelRef,
        providerRef: formatProviderModelRef(provider, model),
        resolvedProvider: provider,
        resolvedModel: model,
      };
    }

    // B. 显式 provider/model 或 provider/model#variant
    if (/[/#]/.test(modelRef)) {
      const parsed = parseProviderModelVariant(modelRef);
      if (!parsed) {
        return {
          ok: false,
          modelRef,
          errorMessage: `模型引用「${modelRef}」格式非法，应为标准别名、providerId、provider/model 或 provider/model#variant`,
        };
      }
      const exact = catalog.models.find(
        (m) => m.provider === parsed.provider && m.model === parsed.model,
      );
      if (exact) {
        const providerRef = parsed.variant
          ? `${parsed.provider}/${parsed.model}#${parsed.variant}`
          : formatProviderModelRef(parsed.provider, parsed.model);
        return {
          ok: true,
          modelRef,
          providerRef,
          resolvedProvider: parsed.provider,
          resolvedModel: parsed.model,
        };
      }
      if (catalog.restrictedByPolicy) {
        return {
          ok: false,
          modelRef,
          resolvedProvider: parsed.provider,
          resolvedModel: parsed.model,
          errorMessage: `模型「${modelRef}」不在当前策略允许的可用模型清单内`,
        };
      }
      const providerUsable = catalog.models.some(
        (m) => m.provider === parsed.provider,
      );
      if (!providerUsable) {
        return {
          ok: false,
          modelRef,
          resolvedProvider: parsed.provider,
          resolvedModel: parsed.model,
          errorMessage: `模型「${modelRef}」对应的 Provider「${parsed.provider}」不可用、已禁用或未配置密钥`,
        };
      }
      return {
        ok: true,
        modelRef,
        providerRef: modelRef,
        resolvedProvider: parsed.provider,
        resolvedModel: parsed.model,
      };
    }

    // C. 裸 providerId（优先选该 provider 的默认模型，否则首条可用模型）
    const normalizedProvider = modelRef.toLowerCase();
    const byProvider = catalog.models.filter(
      (m) => m.provider === normalizedProvider,
    );
    if (byProvider.length > 0) {
      const picked = byProvider.find((m) => m.isDefault) ?? byProvider[0];
      return {
        ok: true,
        modelRef,
        providerRef: formatProviderModelRef(picked.provider, picked.model),
        resolvedProvider: picked.provider,
        resolvedModel: picked.model,
      };
    }

    // D. 裸 model 名称（唯一命中或存在默认命中时自动解析）
    const byModel = catalog.models.filter((m) => m.model === modelRef);
    if (byModel.length === 1) {
      const picked = byModel[0];
      return {
        ok: true,
        modelRef,
        providerRef: formatProviderModelRef(picked.provider, picked.model),
        resolvedProvider: picked.provider,
        resolvedModel: picked.model,
      };
    }
    if (byModel.length > 1) {
      const defaultHit = byModel.find((m) => m.isDefault);
      if (defaultHit) {
        return {
          ok: true,
          modelRef,
          providerRef: formatProviderModelRef(
            defaultHit.provider,
            defaultHit.model,
          ),
          resolvedProvider: defaultHit.provider,
          resolvedModel: defaultHit.model,
        };
      }
      const providers = byModel.map((m) => m.provider).join("、");
      return {
        ok: false,
        modelRef,
        errorMessage: `模型名「${modelRef}」命中多个 Provider（${providers}），请使用 provider/model 形式明确指定`,
      };
    }

    return {
      ok: false,
      modelRef,
      errorMessage: `模型引用「${modelRef}」不在当前可用模型清单内（可能不存在、已禁用或受企业策略限制）`,
    };
  }

  // ── 4. 单路隔离调用与超时/脱敏/度量 ──────────────────────────────────────

  private resolveLaneTimeoutMs(): number {
    const raw = this.configService?.get<unknown>("agent.arena.laneTimeoutMs");
    const parsed = Number(raw);
    if (
      Number.isFinite(parsed) &&
      parsed >= MIN_LANE_TIMEOUT_MS &&
      parsed <= MAX_LANE_TIMEOUT_MS
    ) {
      return Math.trunc(parsed);
    }
    return DEFAULT_LANE_TIMEOUT_MS;
  }

  private async executeLane(
    plan: ResolvedLanePlan,
    ctx: {
      messages: readonly MultimodalMessage[];
      temperature?: number;
      maxTokens?: number;
      laneTimeoutMs: number;
      priceBook: PriceBook;
      scrubber: RuntimeSecretScrubber;
    },
  ): Promise<ArenaModelResultDto> {
    if (isLaneFailure(plan)) {
      return this.buildErrorResult({
        modelRef: plan.modelRef,
        resolvedProvider: plan.resolvedProvider,
        resolvedModel: plan.resolvedModel,
        errorMessage: ctx.scrubber.scrub(plan.errorMessage, {
          maxLength: ERROR_MESSAGE_MAX_CHARS,
        }),
        latencyMs: 0,
      });
    }

    if (!this.aiService) {
      return this.buildErrorResult({
        modelRef: plan.modelRef,
        resolvedProvider: plan.resolvedProvider,
        resolvedModel: plan.resolvedModel,
        errorMessage: "当前运行环境未装配 AiService 上游模型服务",
        latencyMs: 0,
      });
    }

    const request: ArenaMultimodalRequest = {
      // 每路使用独立浅拷贝，防止底层适配修改消息数组波及兄弟模型。
      messages: ctx.messages.map((m) => ({ ...m })),
      // 硬性零副作用：强制禁用全部外部工具并置 sessionId=null。
      tools: [],
      toolChoice: "none",
      purpose: "agent",
      provider: plan.providerRef,
      ...(ctx.maxTokens !== undefined ? { maxTokens: ctx.maxTokens } : {}),
      ...(ctx.temperature !== undefined
        ? { temperature: ctx.temperature }
        : {}),
      sessionId: null,
    };

    const controller = new AbortController();
    const laneStartedAt = Date.now();
    let firstTokenAt: number | null = null;
    const markFirstToken = () => {
      if (firstTokenAt === null) firstTokenAt = Date.now();
    };

    const invokeAi = (): Promise<ArenaMultimodalResponse> => {
      if (typeof this.aiService!.chatMultimodalStream === "function") {
        return this.aiService!.chatMultimodalStream(request, {
          onDelta: (text) => {
            if (text) markFirstToken();
          },
          onReasoningDelta: (text) => {
            if (text) markFirstToken();
          },
          onToolCallDelta: () => {
            markFirstToken();
          },
          signal: controller.signal,
        }) as Promise<ArenaMultimodalResponse>;
      }
      return this.aiService!.chatMultimodal(
        request,
      ) as Promise<ArenaMultimodalResponse>;
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const callPromise = invokeAi();
      // 防止超时胜出后慢请求晚归抛出未捕获拒绝。
      void callPromise.catch((): void => {});

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(
            `模型调用超时（超过 ${ctx.laneTimeoutMs}ms）`,
          );
          timeoutErr.name = "ArenaTimeoutError";
          controller.abort(timeoutErr);
          reject(timeoutErr);
        }, ctx.laneTimeoutMs);
      });

      const response = await Promise.race([callPromise, timeoutPromise]);
      const latencyMs = Math.max(0, Date.now() - laneStartedAt);
      const ttftMs =
        firstTokenAt !== null
          ? Math.max(0, firstTokenAt - laneStartedAt)
          : undefined;

      if (isEmptyModelResponse(response)) {
        return this.buildErrorResult({
          modelRef: plan.modelRef,
          resolvedProvider: response.provider?.trim() || plan.resolvedProvider,
          resolvedModel: response.model?.trim() || plan.resolvedModel,
          errorMessage:
            "模型路由不可用（未配置 API Key、Provider 已禁用或不支持 OpenAI 兼容对话面）",
          latencyMs,
          ttftMs,
        });
      }

      const resolvedProvider =
        response.provider?.trim() || plan.resolvedProvider;
      const resolvedModel = response.model?.trim() || plan.resolvedModel;
      const promptTokens = toNonNegativeInt(response.usage?.tokensIn);
      const completionTokens = toNonNegativeInt(response.usage?.tokensOut);
      const estimatedCost = estimateCostMicroUsdFromBook(
        ctx.priceBook,
        resolvedProvider,
        resolvedModel,
        promptTokens,
        completionTokens,
        new Date(),
      );

      // 通过 RuntimeSecretScrubber 对模型输出正文做兜底脱敏。
      const safeContent = ctx.scrubber.scrub(response.content ?? "", {
        preserveDigests: true,
      });
      const finishReason =
        typeof response.finishReason === "string" &&
        response.finishReason.trim()
          ? response.finishReason.trim()
          : undefined;

      return {
        modelRef: plan.modelRef,
        ...(resolvedProvider ? { resolvedProvider } : {}),
        ...(resolvedModel ? { resolvedModel } : {}),
        status: "ok",
        content: safeContent,
        latencyMs,
        ...(ttftMs !== undefined ? { ttftMs } : {}),
        promptTokens,
        completionTokens,
        ...(estimatedCost !== null
          ? { estimatedCostMicroUsd: estimatedCost }
          : {}),
        ...(finishReason ? { finishReason } : {}),
      };
    } catch (err: unknown) {
      const latencyMs = Math.max(0, Date.now() - laneStartedAt);
      const ttftMs =
        firstTokenAt !== null
          ? Math.max(0, firstTokenAt - laneStartedAt)
          : undefined;
      const safeErr = ctx.scrubber.scrubError(err, {
        maxLength: ERROR_MESSAGE_MAX_CHARS,
      });
      this.logger.warn(
        `arena lane failed (modelRef=${plan.modelRef}, latencyMs=${latencyMs}): ${safeErr}`,
      );
      return this.buildErrorResult({
        modelRef: plan.modelRef,
        resolvedProvider: plan.resolvedProvider,
        resolvedModel: plan.resolvedModel,
        errorMessage: safeErr || "模型调用失败",
        latencyMs,
        ttftMs,
      });
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  private buildErrorResult(input: {
    modelRef: string;
    resolvedProvider?: string;
    resolvedModel?: string;
    errorMessage: string;
    latencyMs: number;
    ttftMs?: number;
  }): ArenaModelResultDto {
    return {
      modelRef: input.modelRef,
      ...(input.resolvedProvider
        ? { resolvedProvider: input.resolvedProvider }
        : {}),
      ...(input.resolvedModel ? { resolvedModel: input.resolvedModel } : {}),
      status: "error",
      content: "",
      errorMessage: input.errorMessage,
      latencyMs: input.latencyMs,
      ...(input.ttftMs !== undefined ? { ttftMs: input.ttftMs } : {}),
    };
  }

  // ── 5. 速度与成本标杆汇总 ────────────────────────────────────────────────

  private buildSummary(
    results: readonly ArenaModelResultDto[],
    totalWallMs: number,
  ): ArenaCompareSummaryDto {
    let succeededCount = 0;
    let failedCount = 0;
    let fastest: ArenaModelResultDto | null = null;
    let cheapest: ArenaModelResultDto | null = null;

    for (const item of results) {
      if (item.status === "ok") {
        succeededCount += 1;
        if (
          !fastest ||
          item.latencyMs < fastest.latencyMs ||
          (item.latencyMs === fastest.latencyMs &&
            (item.ttftMs ?? Number.POSITIVE_INFINITY) <
              (fastest.ttftMs ?? Number.POSITIVE_INFINITY))
        ) {
          fastest = item;
        }
        if (typeof item.estimatedCostMicroUsd === "number") {
          if (
            !cheapest ||
            item.estimatedCostMicroUsd <
              (cheapest.estimatedCostMicroUsd as number) ||
            (item.estimatedCostMicroUsd === cheapest.estimatedCostMicroUsd &&
              item.latencyMs < cheapest.latencyMs)
          ) {
            cheapest = item;
          }
        }
      } else {
        failedCount += 1;
      }
    }

    return {
      ...(fastest ? { fastestModelRef: fastest.modelRef } : {}),
      ...(cheapest ? { cheapestModelRef: cheapest.modelRef } : {}),
      succeededCount,
      failedCount,
      totalWallMs,
      sideEffects: {
        toolsDisabled: true,
        sessionMutated: false,
      },
    };
  }
}
